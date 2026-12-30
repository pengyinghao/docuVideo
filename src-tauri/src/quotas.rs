//! Local CLI quota queries for Codex (`codex app-server --listen stdio://`) and
//! Gemini/AGY (`agy usage --json`).
//!
//! Security & privacy guarantees:
//! - Reuses `external_agents` config (`executable_path`, `home_dir`) and env helpers.
//! - Official CLIs own authentication; docuVideo never reads, copies, prints, or stores OAuth tokens.
//! - All stderr/error snippets are ANSI-stripped, redacted via `sanitize_cli_output`, and truncated.
//! - Queries run with hard timeouts, `kill_on_drop(true)`, and non-blocking tokio subprocess I/O.

use std::process::Stdio;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command as TokioCommand;

use crate::error::AppResult;
use crate::external_agents::{
    apply_agy_env, apply_codex_env, build_augmented_path, detect_executable, sanitize_cli_output,
    strip_ansi, validate_executable_path,
};
use crate::repo::Repository;
use crate::time_util::now_iso8601;

pub const QUOTA_TIMEOUT_SECS: u64 = 25;
pub const QUOTA_CACHE_TTL_SECS: u64 = 60;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QuotaBucket {
    pub id: String,
    pub name: String,
    pub window: String,
    pub remaining_percent: f64,
    pub reset_time: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QuotaGroup {
    pub name: String,
    pub buckets: Vec<QuotaBucket>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CliQuotaStatus {
    /// "ok" | "unauthenticated" | "unavailable" | "disabled"
    pub status: String,
    pub plan: Option<String>,
    pub email: Option<String>,
    pub groups: Vec<QuotaGroup>,
    pub fetched_at: String,
    pub message: Option<String>,
}

impl CliQuotaStatus {
    pub fn disabled() -> Self {
        Self {
            status: "disabled".to_string(),
            plan: None,
            email: None,
            groups: Vec::new(),
            fetched_at: now_iso8601(),
            message: Some("已在设置中关闭显示".to_string()),
        }
    }

    pub fn unavailable(message: impl Into<String>) -> Self {
        Self {
            status: "unavailable".to_string(),
            plan: None,
            email: None,
            groups: Vec::new(),
            fetched_at: now_iso8601(),
            message: Some(message.into()),
        }
    }

    pub fn unauthenticated(message: impl Into<String>) -> Self {
        Self {
            status: "unauthenticated".to_string(),
            plan: None,
            email: None,
            groups: Vec::new(),
            fetched_at: now_iso8601(),
            message: Some(message.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CliQuotasResponse {
    pub codex: CliQuotaStatus,
    pub gemini: CliQuotaStatus,
}

#[derive(Debug, Clone)]
pub struct QuotaCacheEntry {
    pub stored_at: Instant,
    pub response: CliQuotasResponse,
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn is_auth_error_text(raw: &str) -> bool {
    let lower = strip_ansi(raw).to_ascii_lowercase();
    lower.contains("please sign in")
        || lower.contains("sign in to view")
        || lower.contains("not signed in")
        || lower.contains("not logged in")
        || lower.contains("logged out")
        || lower.contains("authentication required")
        || lower.contains("unauthenticated")
        || lower.contains("unauthorized")
        || lower.contains("login required")
}

/// Parses Codex `account/rateLimits/read` result into normalized quota groups.
/// Absent windows remain absent (never fabricated as 100%).
pub fn parse_codex_usage(value: &Value) -> Result<Vec<QuotaGroup>, String> {
    let mut snapshots: Vec<(&str, &Value)> = Vec::new();
    if let Some(map) = value.get("rateLimitsByLimitId").and_then(Value::as_object) {
        snapshots.extend(map.iter().map(|(k, v)| (k.as_str(), v)));
    }
    if snapshots.is_empty() {
        if let Some(item) = value.get("rateLimits").filter(|v| v.is_object()) {
            snapshots.push(("codex", item));
        }
    }

    let mut groups = Vec::new();
    for (key, item) in snapshots {
        let mut buckets = Vec::new();
        for slot in ["primary", "secondary"] {
            let Some(window) = item.get(slot).filter(|v| v.is_object()) else {
                continue;
            };
            let used = window
                .get("usedPercent")
                .and_then(Value::as_f64)
                .filter(|n| n.is_finite() && (0.0..=100.0).contains(n))
                .ok_or_else(|| "Codex 返回的额度比例无效".to_string())?;
            let mins = window.get("windowDurationMins").and_then(Value::as_i64);
            let label = match mins {
                Some(300) => "5h".to_string(),
                Some(10080) => "本周".to_string(),
                Some(n) if n > 0 && n % 60 == 0 => format!("{}h", n / 60),
                Some(n) if n > 0 => format!("{n}min"),
                _ => {
                    if slot == "primary" {
                        "主要额度".to_string()
                    } else {
                        "次要额度".to_string()
                    }
                }
            };
            let reset_time = window
                .get("resetsAt")
                .and_then(Value::as_i64)
                .filter(|v| *v > 0)
                .map(|v| v.to_string());

            buckets.push(QuotaBucket {
                id: format!("{key}-{slot}"),
                name: label.clone(),
                window: label,
                remaining_percent: round1((100.0 - used).clamp(0.0, 100.0)),
                reset_time,
            });
        }
        if !buckets.is_empty() {
            groups.push(QuotaGroup {
                name: item
                    .get("limitName")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(key)
                    .to_string(),
                buckets,
            });
        }
    }

    Ok(groups)
}

/// Parses AGY `usage --json` stdout into normalized quota groups.
pub fn parse_agy_usage_json(raw: &str) -> Result<Vec<QuotaGroup>, String> {
    let stripped = strip_ansi(raw);
    let trimmed = stripped.trim();
    if trimmed.is_empty() {
        return Err("AGY 额度查询返回为空".to_string());
    }

    let value: Value = serde_json::from_str(trimmed)
        .or_else(|_| {
            trimmed
                .lines()
                .rev()
                .find_map(|line| {
                    let parsed = serde_json::from_str::<Value>(line.trim()).ok()?;
                    if parsed.pointer("/response/command/data/groups").is_some()
                        || parsed.pointer("/command/data/groups").is_some()
                        || parsed.pointer("/data/groups").is_some()
                        || parsed.get("groups").is_some()
                    {
                        Some(parsed)
                    } else {
                        None
                    }
                })
                .ok_or_else(|| "AGY 额度输出不是有效 JSON".to_string())
        })
        .map_err(|_| "AGY 额度输出不是有效 JSON".to_string())?;

    let groups_val = value
        .pointer("/response/command/data/groups")
        .or_else(|| value.pointer("/command/data/groups"))
        .or_else(|| value.pointer("/data/groups"))
        .or_else(|| value.get("groups"))
        .and_then(Value::as_array)
        .ok_or_else(|| "AGY 额度输出缺少预期的 groups 数据".to_string())?;

    let mut groups = Vec::with_capacity(groups_val.len());
    for group in groups_val {
        let gobj = group
            .as_object()
            .ok_or_else(|| "AGY 额度分组格式无效".to_string())?;
        let name = gobj
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("默认额度")
            .to_string();
        let buckets_val = gobj
            .get("buckets")
            .and_then(Value::as_array)
            .ok_or_else(|| format!("AGY 额度分组「{name}」缺少 buckets 数组"))?;

        let mut buckets = Vec::with_capacity(buckets_val.len());
        for bucket in buckets_val {
            let bobj = bucket
                .as_object()
                .ok_or_else(|| "AGY 额度项格式无效".to_string())?;
            let raw_id = bobj
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let raw_name = bobj
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let id = if !raw_id.is_empty() {
                raw_id.to_string()
            } else if !raw_name.is_empty() {
                raw_name.to_string()
            } else {
                return Err("AGY 额度项缺少 id/name 字段".to_string());
            };
            let bname = if !raw_name.is_empty() {
                raw_name.to_string()
            } else {
                id.clone()
            };
            let window = bobj
                .get("window")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("")
                .to_string();
            let remaining_percent =
                if let Some(frac) = bobj.get("remaining_fraction").and_then(Value::as_f64) {
                    if !frac.is_finite() {
                        return Err("AGY 额度剩余比例数值无效".to_string());
                    }
                    round1(frac.clamp(0.0, 1.0) * 100.0)
                } else if let Some(pct) = bobj.get("remaining_percent").and_then(Value::as_f64) {
                    if !pct.is_finite() {
                        return Err("AGY 额度剩余百分比数值无效".to_string());
                    }
                    round1(pct.clamp(0.0, 100.0))
                } else {
                    return Err(format!("AGY 额度项「{bname}」缺少剩余额度字段"));
                };
            let reset_time = bobj
                .get("reset_time")
                .or_else(|| bobj.get("resetTime"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);

            buckets.push(QuotaBucket {
                id,
                name: bname,
                window,
                remaining_percent,
                reset_time,
            });
        }
        groups.push(QuotaGroup { name, buckets });
    }

    Ok(groups)
}

async fn write_json_line(stdin: &mut tokio::process::ChildStdin, value: &Value) -> Result<(), String> {
    let mut line = serde_json::to_string(value).map_err(|e| format!("序列化 JSON-RPC 失败：{e}"))?;
    line.push('\n');
    stdin
        .write_all(line.as_bytes())
        .await
        .map_err(|e| format!("写入 Codex app-server 失败：{e}"))?;
    stdin
        .flush()
        .await
        .map_err(|e| format!("刷新 Codex app-server stdin 失败：{e}"))?;
    Ok(())
}

async fn read_rpc_response(
    reader: &mut BufReader<tokio::process::ChildStdout>,
    expected_id: i64,
) -> Result<Value, String> {
    let mut line = String::new();
    loop {
        line.clear();
        let bytes = reader
            .read_line(&mut line)
            .await
            .map_err(|e| format!("读取 Codex app-server 输出失败：{e}"))?;
        if bytes == 0 {
            return Err(format!("Codex app-server 提前关闭连接（等待响应 id={expected_id}）"));
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(obj) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if obj.get("id").and_then(Value::as_i64) != Some(expected_id) {
            continue;
        }
        if let Some(err) = obj.get("error") {
            let msg = err
                .get("message")
                .and_then(Value::as_str)
                .map(sanitize_cli_output)
                .unwrap_or_else(|| sanitize_cli_output(&err.to_string()));
            return Err(msg);
        }
        return Ok(obj.get("result").cloned().unwrap_or(Value::Null));
    }
}

struct ScopedTempDir(std::path::PathBuf);

impl ScopedTempDir {
    fn create(prefix: &str) -> std::io::Result<Self> {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir)?;
        Ok(Self(dir))
    }

    fn path(&self) -> &std::path::Path {
        &self.0
    }
}

impl Drop for ScopedTempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub async fn query_codex_quota_with_config(
    exe_opt: Option<&str>,
    home_dir: Option<&str>,
    timeout_secs: u64,
) -> CliQuotaStatus {
    let exe = match exe_opt
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| detect_executable("codex"))
    {
        Some(p) => p,
        None => return CliQuotaStatus::unavailable("未检测到 codex CLI，请在设置中指定路径"),
    };

    if let Err(err) = validate_executable_path(&exe) {
        return CliQuotaStatus::unavailable(err.message);
    }

    let work = match ScopedTempDir::create("docuvideo-quota") {
        Ok(d) => d,
        Err(e) => return CliQuotaStatus::unavailable(format!("创建临时工作目录失败：{e}")),
    };

    let mut cmd = TokioCommand::new(&exe);
    cmd.current_dir(work.path())
        .args(["app-server", "--listen", "stdio://"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    if let Some(path_val) = build_augmented_path() {
        cmd.env("PATH", path_val);
    }
    if let Err(err) = apply_codex_env(&mut cmd, home_dir) {
        return CliQuotaStatus::unavailable(err.message);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return CliQuotaStatus::unavailable(format!("启动 codex app-server 失败：{e}")),
    };

    let mut stdin = match child.stdin.take() {
        Some(s) => s,
        None => return CliQuotaStatus::unavailable("无法打开 codex stdin"),
    };
    let stdout = match child.stdout.take() {
        Some(s) => s,
        None => return CliQuotaStatus::unavailable("无法打开 codex stdout"),
    };
    let mut reader = BufReader::new(stdout);

    let rpc_result = tokio::time::timeout(Duration::from_secs(timeout_secs), async {
        write_json_line(
            &mut stdin,
            &json!({
                "id": 1,
                "method": "initialize",
                "params": {
                    "clientInfo": {
                        "name": "docuvideo",
                        "title": "docuVideo",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }
            }),
        )
        .await?;
        let _init = read_rpc_response(&mut reader, 1).await?;

        write_json_line(&mut stdin, &json!({ "method": "initialized" })).await?;

        write_json_line(
            &mut stdin,
            &json!({
                "id": 2,
                "method": "account/read",
                "params": { "refreshToken": false }
            }),
        )
        .await?;
        let account_res = read_rpc_response(&mut reader, 2).await?;

        write_json_line(
            &mut stdin,
            &json!({
                "id": 3,
                "method": "account/rateLimits/read"
            }),
        )
        .await?;
        let limits_res = read_rpc_response(&mut reader, 3).await?;

        Ok::<(Value, Value), String>((account_res, limits_res))
    })
    .await;

    let _ = child.kill().await;
    let _ = child.wait().await;

    let (account_res, limits_res) = match rpc_result {
        Ok(Ok(pair)) => pair,
        Ok(Err(msg)) => {
            let clean = sanitize_cli_output(&msg);
            if is_auth_error_text(&clean) {
                return CliQuotaStatus::unauthenticated(format!("Codex 未登录：{clean}"));
            }
            return CliQuotaStatus::unavailable(clean);
        }
        Err(_) => {
            return CliQuotaStatus::unavailable(format!("Codex 额度查询超时（>{timeout_secs}s）"));
        }
    };

    let identity = account_res.get("account").filter(|v| v.is_object());
    let email = identity
        .and_then(|v| v.get("email"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let plan = identity
        .and_then(|v| v.get("planType"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let groups = match parse_codex_usage(&limits_res) {
        Ok(g) => g,
        Err(msg) => return CliQuotaStatus::unavailable(msg),
    };

    if identity.is_none() && groups.is_empty() {
        return CliQuotaStatus::unauthenticated("Codex 未登录，请先在终端执行 codex login");
    }

    CliQuotaStatus {
        status: "ok".to_string(),
        plan,
        email,
        message: if groups.is_empty() {
            Some("本机 Codex 未返回订阅额度窗口".to_string())
        } else {
            Some("由本机 Codex 官方 app-server 返回；未读取或转发登录令牌".to_string())
        },
        groups,
        fetched_at: now_iso8601(),
    }
}

pub async fn query_gemini_quota_with_config(
    exe_opt: Option<&str>,
    home_dir: Option<&str>,
    timeout_secs: u64,
) -> CliQuotaStatus {
    let exe = match exe_opt
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| detect_executable("agy"))
    {
        Some(p) => p,
        None => return CliQuotaStatus::unavailable("未检测到 agy CLI，请在设置中指定路径"),
    };

    if let Err(err) = validate_executable_path(&exe) {
        return CliQuotaStatus::unavailable(err.message);
    }

    let work = match ScopedTempDir::create("docuvideo-quota") {
        Ok(d) => d,
        Err(e) => return CliQuotaStatus::unavailable(format!("创建临时工作目录失败：{e}")),
    };

    let mut cmd = TokioCommand::new(&exe);
    cmd.current_dir(work.path())
        .args(["usage", "--json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    if let Some(path_val) = build_augmented_path() {
        cmd.env("PATH", path_val);
    }
    if let Err(err) = apply_agy_env(&mut cmd, home_dir) {
        return CliQuotaStatus::unavailable(err.message);
    }

    let output = match tokio::time::timeout(Duration::from_secs(timeout_secs), cmd.output()).await {
        Ok(Ok(out)) => out,
        Ok(Err(e)) => return CliQuotaStatus::unavailable(format!("启动 agy CLI 失败：{e}")),
        Err(_) => {
            return CliQuotaStatus::unavailable(format!("Gemini/AGY 额度查询超时（>{timeout_secs}s）"));
        }
    };

    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let combined = format!("{stdout}\n{stderr}");

    // Note: AGY CLI may exit with status 0 while printing "Error: Please sign in..."
    if is_auth_error_text(&combined) {
        let clean = sanitize_cli_output(&combined);
        return CliQuotaStatus::unauthenticated(if clean.is_empty() {
            "AGY_UNLOGGED: Gemini/AGY 未登录，请在终端执行 agy login".to_string()
        } else {
            format!("AGY_UNLOGGED: {clean}")
        });
    }

    if !output.status.success() {
        let clean = sanitize_cli_output(&combined);
        return CliQuotaStatus::unavailable(if clean.is_empty() {
            "查询 Gemini/AGY 额度失败，请确认 CLI 已登录且网络可用".to_string()
        } else {
            format!("查询 Gemini/AGY 额度失败：{clean}")
        });
    }

    match parse_agy_usage_json(&stdout) {
        Ok(groups) => CliQuotaStatus {
            status: "ok".to_string(),
            plan: None,
            email: None,
            message: Some("由本机 AGY 官方 CLI 实时返回；未读取或转发登录令牌".to_string()),
            groups,
            fetched_at: now_iso8601(),
        },
        Err(msg) => {
            let clean = sanitize_cli_output(&combined);
            CliQuotaStatus::unavailable(if clean.is_empty() {
                msg
            } else {
                format!("{msg}：{clean}")
            })
        }
    }
}

pub async fn fetch_cli_quotas(
    repo: &Repository,
    cache: &std::sync::Mutex<Option<QuotaCacheEntry>>,
    force: bool,
    timeout_secs: u64,
) -> AppResult<CliQuotasResponse> {
    let settings = repo.get_settings().unwrap_or_default();
    let show_codex = settings.show_codex_quota;
    let show_gemini = settings.show_gemini_quota;

    if !force {
        if let Ok(guard) = cache.lock() {
            if let Some(entry) = guard.as_ref() {
                if entry.stored_at.elapsed() < Duration::from_secs(QUOTA_CACHE_TTL_SECS) {
                    let codex_matches =
                        show_codex == (entry.response.codex.status != "disabled");
                    let gemini_matches =
                        show_gemini == (entry.response.gemini.status != "disabled");
                    if codex_matches && gemini_matches {
                        return Ok(entry.response.clone());
                    }
                }
            }
        }
    }

    let codex_rec = repo.get_external_agent_raw("codex").ok();
    let agy_rec = repo.get_external_agent_raw("agy").ok();

    let codex_fut = async {
        if !show_codex {
            CliQuotaStatus::disabled()
        } else {
            let exe = codex_rec.as_ref().and_then(|r| r.executable_path.as_deref());
            let home = codex_rec.as_ref().and_then(|r| r.home_dir.as_deref());
            query_codex_quota_with_config(exe, home, timeout_secs).await
        }
    };

    let gemini_fut = async {
        if !show_gemini {
            CliQuotaStatus::disabled()
        } else {
            let exe = agy_rec.as_ref().and_then(|r| r.executable_path.as_deref());
            let home = agy_rec.as_ref().and_then(|r| r.home_dir.as_deref());
            query_gemini_quota_with_config(exe, home, timeout_secs).await
        }
    };

    let (codex, gemini) = tokio::join!(codex_fut, gemini_fut);
    let response = CliQuotasResponse { codex, gemini };

    if let Ok(mut guard) = cache.lock() {
        *guard = Some(QuotaCacheEntry {
            stored_at: Instant::now(),
            response: response.clone(),
        });
    }

    Ok(response)
}
