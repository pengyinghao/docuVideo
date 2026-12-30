//! External CLI agent configuration & verification (Codex / AGY).
//! Design referenced read-only from docuStudio1 (`providers.rs`, `login.rs`, `cli_meta.rs`, `agy_acp.rs`):
//! - Codex uses `CODEX_HOME` + `CODEX_SQLITE_HOME` when a custom state directory is configured.
//! - AGY uses an isolated `HOME` + `GEMINI_HOME` + `XDG_*` + `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`
//!   when a custom state directory is configured, refusing symlinked credential paths.
//! - Official CLIs own authentication; docuVideo never reads, copies, or stores OAuth tokens.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::process::Command as TokioCommand;

use crate::callback::expand_home_path;
use crate::error::{AppError, AppResult};
use crate::repo::Repository;
use crate::time_util::now_iso8601;

pub const SUPPORTED_AGENTS: [&str; 2] = ["codex", "agy"];
const CHECK_TIMEOUT_SECS: u64 = 12;
const MAX_OUTPUT_CHARS: usize = 360;
const MAX_EXTRA_ARGS: usize = 16;

/// Strict allowlist of non-destructive extra CLI flags per agent.
/// Never permits shell syntax, `-c`/`--config` overrides, or command-execution flags.
const CODEX_ALLOWED_FLAGS: &[&str] = &[
    "--full-auto",
    "--quiet",
    "-q",
    "--color",
    "--profile",
    "-p",
    "--sandbox",
    "-s",
    "--ask-for-approval",
    "-a",
    "--search",
];

const AGY_ALLOWED_FLAGS: &[&str] = &[
    "--verbose",
    "--quiet",
    "-q",
    "--no-color",
    "--color",
    "--profile",
    "--mode",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalAgentRecord {
    pub id: String,
    pub enabled: bool,
    pub executable_path: Option<String>,
    pub home_dir: Option<String>,
    pub model: Option<String>,
    pub extra_args: Vec<String>,
    pub detected_version: Option<String>,
    pub login_status: String, // "logged_in" | "logged_out" | "unknown"
    pub login_identity: Option<String>,
    pub last_checked_at: Option<String>,
    pub last_message: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalAgentInfo {
    pub id: String,
    pub enabled: bool,
    pub executable_path: Option<String>,
    pub home_dir: Option<String>,
    pub model: Option<String>,
    pub extra_args: Vec<String>,
    pub detected_version: Option<String>,
    pub login_status: String,
    pub login_identity: Option<String>,
    pub last_checked_at: Option<String>,
    pub last_message: Option<String>,
    pub updated_at: String,
    pub default_executable_path: Option<String>,
    pub default_home_dir: Option<String>,
    pub effective_executable_path: Option<String>,
    pub executable_found: bool,
    pub suggested_login_command: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExternalAgentPatch {
    pub enabled: Option<bool>,
    pub executable_path: Option<String>,
    pub home_dir: Option<String>,
    pub model: Option<String>,
    pub extra_args: Option<Vec<String>>,
}

pub fn validate_agent_id(agent_id: &str) -> AppResult<&'static str> {
    match agent_id.trim().to_ascii_lowercase().as_str() {
        "codex" => Ok("codex"),
        "agy" => Ok("agy"),
        other => Err(AppError::validation(format!(
            "不支持的外部智能体 ID：'{other}'（仅支持 codex / agy）"
        ))),
    }
}

/// Validates a user-provided executable path: must be absolute, no `..`, regular file, executable bit set.
pub fn validate_executable_path(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation("可执行文件路径不能为空"));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::validation("可执行文件路径包含非法控制字符"));
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err(AppError::validation(format!(
            "可执行文件必须是绝对路径：'{trimmed}'"
        )));
    }
    if path
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(AppError::validation("可执行文件路径不允许包含 '..'"));
    }
    let meta = fs::metadata(&path).map_err(|_| {
        AppError::validation(format!("未找到可执行文件：'{trimmed}'"))
    })?;
    if !meta.is_file() {
        return Err(AppError::validation(format!(
            "指定路径不是普通文件：'{trimmed}'"
        )));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return Err(AppError::validation(format!(
                "指定文件没有可执行权限：'{trimmed}'"
            )));
        }
    }
    Ok(trimmed.to_string())
}

/// Validates a state directory (`home_dir`). Absolute or `~/`, no `..`, not a protected OS dir.
/// Optionally creates it if missing and validates AGY symlink safety.
pub fn validate_home_dir(
    agent_id: &str,
    raw: &str,
    create_if_missing: bool,
) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation("状态目录不能为空"));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::validation("状态目录包含非法控制字符"));
    }
    let expanded = if trimmed.starts_with("~/") {
        expand_home_path(trimmed)
            .ok_or_else(|| AppError::validation("无法展开状态目录中的 '~/'"))?
    } else {
        PathBuf::from(trimmed)
    };
    if !expanded.is_absolute() {
        return Err(AppError::validation(format!(
            "状态目录必须是绝对路径：'{trimmed}'"
        )));
    }
    if expanded
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(AppError::validation("状态目录不允许包含 '..'"));
    }

    let path_str = expanded.to_string_lossy();
    let blocked = [
        "/System",
        "/etc",
        "/private/etc",
        "/usr",
        "/bin",
        "/sbin",
        "/dev",
        "/var/root",
        "/private/var/root",
    ];
    if blocked
        .iter()
        .any(|p| path_str == *p || path_str.starts_with(&format!("{p}/")))
    {
        return Err(AppError::validation(format!(
            "状态目录不能指向受保护系统路径：'{path_str}'"
        )));
    }

    if !expanded.exists() {
        if create_if_missing {
            fs::create_dir_all(&expanded).map_err(|e| {
                AppError::io(format!("创建状态目录 '{}' 失败：{e}", expanded.display()))
            })?;
        } else {
            return Err(AppError::validation(format!(
                "状态目录不存在：'{}'",
                expanded.display()
            )));
        }
    }

    let canonical = fs::canonicalize(&expanded)
        .map_err(|e| AppError::io(format!("解析状态目录失败：{e}")))?;
    if !canonical.is_dir() {
        return Err(AppError::validation("状态路径必须是目录"));
    }

    if agent_id == "agy" {
        check_agy_home_safety(&canonical)?;
    }

    Ok(canonical.display().to_string())
}

/// Refuses symlinked credential or config subdirectories inside an isolated AGY home
/// (aligned with docuStudio1 `providers::agy_env`).
pub fn check_agy_home_safety(home: &Path) -> AppResult<()> {
    for relative in [
        ".gemini",
        ".gemini/antigravity-cli",
        ".config",
        ".local",
        ".local/share",
        ".cache",
    ] {
        let p = home.join(relative);
        if let Ok(meta) = fs::symlink_metadata(&p) {
            if !meta.is_dir() || meta.file_type().is_symlink() {
                return Err(AppError::validation(
                    "AGY 状态目录包含符号链接或非目录路径，拒绝使用",
                ));
            }
        }
    }
    for relative in [
        ".gemini/antigravity-cli/antigravity-oauth-token",
        ".gemini/antigravity-cli/jetski-standalone-oauth-token",
        ".gemini/jetski-standalone-oauth-token",
    ] {
        let p = home.join(relative);
        if fs::symlink_metadata(&p).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err(AppError::validation("AGY 凭据路径为符号链接，拒绝使用"));
        }
    }
    Ok(())
}

/// Validates optional model override string.
pub fn validate_agent_model(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation("模型名称不能为空"));
    }
    if trimmed.len() > 128 {
        return Err(AppError::validation("模型名称长度不能超过 128 字符"));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':' | '/'))
    {
        return Err(AppError::validation("模型名称仅支持字母、数字及 . _ - : /"));
    }
    Ok(trimmed.to_string())
}

/// Validates extra CLI arguments strictly against per-agent allowlist (no shell injection).
pub fn validate_extra_args(agent_id: &str, args: &[String]) -> AppResult<Vec<String>> {
    if args.len() > MAX_EXTRA_ARGS {
        return Err(AppError::validation(format!(
            "额外参数数量不能超过 {MAX_EXTRA_ARGS} 项"
        )));
    }
    let allowlist = match agent_id {
        "codex" => CODEX_ALLOWED_FLAGS,
        "agy" => AGY_ALLOWED_FLAGS,
        _ => &[],
    };

    let mut out = Vec::with_capacity(args.len());
    let mut expect_value = false;
    for raw in args {
        let arg = raw.trim();
        if arg.is_empty() {
            continue;
        }
        if arg.len() > 128 {
            return Err(AppError::validation("单项额外参数长度不能超过 128 字符"));
        }
        if arg.chars().any(|c| {
            c.is_control()
                || matches!(
                    c,
                    ';' | '|' | '&' | '$' | '`' | '>' | '<' | '(' | ')' | '{' | '}' | '\n' | '\r'
                )
        }) {
            return Err(AppError::validation(format!(
                "额外参数包含非法字符：'{arg}'"
            )));
        }

        if expect_value {
            if !arg
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
            {
                return Err(AppError::validation(format!(
                    "参数值格式不合法：'{arg}'"
                )));
            }
            out.push(arg.to_string());
            expect_value = false;
            continue;
        }

        let (flag, inline_val) = match arg.split_once('=') {
            Some((f, v)) => (f, Some(v)),
            None => (arg, None),
        };
        if !allowlist.contains(&flag) {
            return Err(AppError::validation(format!(
                "不允许的额外参数 '{flag}'（白名单：{}）",
                allowlist.join(", ")
            )));
        }
        if let Some(v) = inline_val {
            if v.is_empty()
                || !v
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
            {
                return Err(AppError::validation(format!(
                    "参数值格式不合法：'{arg}'"
                )));
            }
            out.push(arg.to_string());
        } else {
            out.push(flag.to_string());
            if matches!(
                flag,
                "--color" | "--profile" | "-p" | "--sandbox" | "-s" | "--ask-for-approval" | "-a" | "--mode"
            ) {
                expect_value = true;
            }
        }
    }

    if expect_value {
        return Err(AppError::validation("额外参数末尾缺少参数值"));
    }

    Ok(out)
}

/// Non-blocking detection of installed CLI path in common macOS locations and `PATH`.
pub fn detect_executable(agent_id: &str) -> Option<String> {
    let bin_name = match agent_id {
        "codex" => "codex",
        "agy" => "agy",
        _ => return None,
    };

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        candidates.push(home.join("Library/pnpm/bin").join(bin_name));
        candidates.push(home.join(".local/bin").join(bin_name));
        candidates.push(home.join(".npm-global/bin").join(bin_name));
        candidates.push(home.join(".bun/bin").join(bin_name));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin").join(bin_name));
    candidates.push(PathBuf::from("/usr/local/bin").join(bin_name));

    if let Some(path_env) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_env) {
            let p = dir.join(bin_name);
            if !candidates.contains(&p) {
                candidates.push(p);
            }
        }
    }

    for p in candidates {
        if is_executable_file(&p) {
            return Some(p.display().to_string());
        }
    }
    None
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

pub fn default_home_dir_for(agent_id: &str) -> Option<String> {
    let home = std::env::var_os("HOME").map(PathBuf::from)?;
    match agent_id {
        "codex" => Some(home.join(".codex").display().to_string()),
        "agy" => None, // Leave empty = inherit user's existing AGY login environment
        _ => None,
    }
}

fn shell_quote_display(raw: &str) -> String {
    let escaped = raw.replace('\'', "'\\''");
    format!("'{escaped}'")
}

pub fn suggested_login_command(
    agent_id: &str,
    exe_path: Option<&str>,
    home_dir: Option<&str>,
) -> String {
    let bin = exe_path
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(agent_id);
    let bin_cmd = if bin.contains(' ') {
        shell_quote_display(bin)
    } else {
        bin.to_string()
    };
    match agent_id {
        "codex" => match home_dir.map(str::trim).filter(|s| !s.is_empty()) {
            Some(dir) => format!("CODEX_HOME={} {bin_cmd} login", shell_quote_display(dir)),
            None => format!("{bin_cmd} login"),
        },
        "agy" => match home_dir.map(str::trim).filter(|s| !s.is_empty()) {
            Some(dir) => {
                let gem = format!("{}/.gemini", dir.trim_end_matches('/'));
                format!(
                    "HOME={} GEMINI_HOME={} AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 {bin_cmd} login",
                    shell_quote_display(dir),
                    shell_quote_display(&gem)
                )
            }
            None => format!("{bin_cmd} login"),
        },
        _ => format!("{bin_cmd} login"),
    }
}

pub fn enrich_agent_info(record: ExternalAgentRecord) -> ExternalAgentInfo {
    let default_exe = detect_executable(&record.id);
    let default_home = default_home_dir_for(&record.id);
    let effective_exe = record
        .executable_path
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| default_exe.clone());
    let executable_found = effective_exe
        .as_deref()
        .map(|p| is_executable_file(Path::new(p)))
        .unwrap_or(false);
    let suggested = suggested_login_command(
        &record.id,
        record.executable_path.as_deref(),
        record.home_dir.as_deref(),
    );

    ExternalAgentInfo {
        id: record.id,
        enabled: record.enabled,
        executable_path: record.executable_path,
        home_dir: record.home_dir,
        model: record.model,
        extra_args: record.extra_args,
        detected_version: record.detected_version,
        login_status: record.login_status,
        login_identity: record.login_identity,
        last_checked_at: record.last_checked_at,
        last_message: record.last_message,
        updated_at: record.updated_at,
        default_executable_path: default_exe,
        default_home_dir: default_home,
        effective_executable_path: effective_exe,
        executable_found,
        suggested_login_command: suggested,
    }
}

/// Applies `CODEX_HOME` and `CODEX_SQLITE_HOME` when an explicit Codex state dir is configured.
pub fn apply_codex_env(cmd: &mut TokioCommand, home_dir: Option<&str>) -> AppResult<()> {
    if let Some(raw) = home_dir.map(str::trim).filter(|s| !s.is_empty()) {
        let canonical = validate_home_dir("codex", raw, true)?;
        cmd.env("CODEX_HOME", &canonical)
            .env("CODEX_SQLITE_HOME", &canonical);
    }
    Ok(())
}

/// Applies isolated `HOME` + `GEMINI_HOME` + `XDG_*` + `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`
/// when an explicit AGY state dir is configured (aligned with docuStudio1 `providers::agy_env`).
/// When `home_dir` is None/empty, leaves current user login env untouched.
pub fn apply_agy_env(cmd: &mut TokioCommand, home_dir: Option<&str>) -> AppResult<()> {
    if let Some(raw) = home_dir.map(str::trim).filter(|s| !s.is_empty()) {
        let canonical = validate_home_dir("agy", raw, true)?;
        let home = PathBuf::from(&canonical);
        cmd.env("HOME", &home)
            .env("GEMINI_HOME", home.join(".gemini"))
            .env("XDG_CONFIG_HOME", home.join(".config"))
            .env("XDG_DATA_HOME", home.join(".local/share"))
            .env("XDG_CACHE_HOME", home.join(".cache"))
            .env("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "1");
    }
    Ok(())
}

/// Strips ANSI escape sequences (CSI/OSC) so CLI output is readable in UI.
pub fn strip_ansi(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == 0x1b {
            i += 1;
            if i < bytes.len() {
                match bytes[i] {
                    b'[' => {
                        i += 1;
                        while i < bytes.len() && !(0x40..=0x7e).contains(&bytes[i]) {
                            i += 1;
                        }
                        if i < bytes.len() {
                            i += 1;
                        }
                    }
                    b']' => {
                        i += 1;
                        while i < bytes.len() {
                            if bytes[i] == 0x07 {
                                i += 1;
                                break;
                            }
                            if bytes[i] == 0x1b && i + 1 < bytes.len() && bytes[i + 1] == b'\\' {
                                i += 2;
                                break;
                            }
                            i += 1;
                        }
                    }
                    _ => i += 1,
                }
            }
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Redacts token-like substrings and truncates output to `MAX_OUTPUT_CHARS`.
pub fn sanitize_cli_output(raw: &str) -> String {
    let stripped = strip_ansi(raw);
    let mut redacted_lines = Vec::new();
    for line in stripped.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let words: Vec<String> = trimmed
            .split_whitespace()
            .map(|w| {
                let low = w.to_ascii_lowercase();
                if (low.starts_with("sk-") && w.len() > 8)
                    || (low.starts_with("ya29.") && w.len() > 10)
                    || (low.starts_with("eyj") && w.len() > 24)
                    || (low.contains("token=") && w.len() > 12)
                {
                    "***".to_string()
                } else {
                    w.to_string()
                }
            })
            .collect();
        redacted_lines.push(words.join(" "));
    }
    let joined = redacted_lines.join(" | ");
    if joined.chars().count() > MAX_OUTPUT_CHARS {
        joined.chars().take(MAX_OUTPUT_CHARS).collect::<String>() + "…"
    } else {
        joined
    }
}

pub fn extract_email(text: &str) -> Option<String> {
    for token in text.split(|c: char| {
        c.is_whitespace() || matches!(c, '<' | '>' | '"' | '\'' | ',' | ';' | '(' | ')' | '[' | ']')
    }) {
        if let Some((local, domain)) = token.split_once('@') {
            if !local.is_empty()
                && domain.contains('.')
                && !domain.starts_with('.')
                && !domain.ends_with('.')
                && local
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-'))
                && domain
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
            {
                return Some(token.to_string());
            }
        }
    }
    None
}

pub fn parse_version_text(stdout: &str, stderr: &str) -> Option<String> {
    let combined = format!("{}\n{}", strip_ansi(stdout), strip_ansi(stderr));
    for line in combined.lines() {
        let t = line.trim();
        if !t.is_empty() {
            return Some(sanitize_cli_output(t));
        }
    }
    None
}

pub fn parse_codex_login_status(
    exit_ok: bool,
    stdout: &str,
    stderr: &str,
) -> (String, Option<String>, String) {
    let combined = format!("{}\n{}", strip_ansi(stdout), strip_ansi(stderr));
    let clean = sanitize_cli_output(&combined);
    let lower = combined.to_ascii_lowercase();
    let email = extract_email(&combined);

    if lower.contains("not logged in")
        || lower.contains("not signed in")
        || lower.contains("logged out")
    {
        return (
            "logged_out".to_string(),
            None,
            if clean.is_empty() {
                "未登录 Codex，请复制登录命令在终端执行".to_string()
            } else {
                clean
            },
        );
    }

    if exit_ok && (lower.contains("logged in") || lower.contains("signed in")) {
        let identity = email.or_else(|| {
            if lower.contains("chatgpt") {
                Some("ChatGPT".to_string())
            } else if lower.contains("api key") {
                Some("API Key".to_string())
            } else {
                None
            }
        });
        return ("logged_in".to_string(), identity, clean);
    }

    if !exit_ok {
        return (
            "logged_out".to_string(),
            None,
            if clean.is_empty() {
                "Codex 登录状态检查返回非零退出码".to_string()
            } else {
                clean
            },
        );
    }

    (
        "unknown".to_string(),
        email,
        if clean.is_empty() {
            "无法解析 Codex 登录状态".to_string()
        } else {
            clean
        },
    )
}

pub fn parse_agy_login_status(
    exit_ok: bool,
    stdout: &str,
    stderr: &str,
) -> (String, Option<String>, String) {
    let combined = format!("{}\n{}", strip_ansi(stdout), strip_ansi(stderr));
    let clean = sanitize_cli_output(&combined);
    let lower = combined.to_ascii_lowercase();
    let email = extract_email(&combined);

    if lower.contains("not signed in")
        || lower.contains("not logged in")
        || lower.contains("logged out")
    {
        return (
            "logged_out".to_string(),
            None,
            if clean.is_empty() {
                "未登录 AGY，请复制登录命令在终端执行".to_string()
            } else {
                clean
            },
        );
    }

    if exit_ok && (email.is_some() || lower.contains("signed in") || lower.contains("logged in")) {
        return ("logged_in".to_string(), email, clean);
    }

    if !exit_ok {
        return (
            "logged_out".to_string(),
            None,
            if clean.is_empty() {
                "AGY 登录状态检查返回非零退出码".to_string()
            } else {
                clean
            },
        );
    }

    (
        "unknown".to_string(),
        email,
        if clean.is_empty() {
            "无法解析 AGY 登录状态".to_string()
        } else {
            clean
        },
    )
}

pub(crate) fn build_augmented_path() -> Option<String> {
    let mut parts: Vec<PathBuf> = Vec::new();
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        parts.push(home.join("Library/pnpm/bin"));
        parts.push(home.join(".local/bin"));
        parts.push(home.join(".npm-global/bin"));
        parts.push(home.join(".bun/bin"));
    }
    parts.push(PathBuf::from("/opt/homebrew/bin"));
    parts.push(PathBuf::from("/usr/local/bin"));
    if let Some(existing) = std::env::var_os("PATH") {
        for p in std::env::split_paths(&existing) {
            if !parts.contains(&p) {
                parts.push(p);
            }
        }
    }
    std::env::join_paths(parts)
        .ok()
        .map(|os| os.to_string_lossy().into_owned())
}

async fn run_cli_capture(
    exe: &str,
    args: &[&str],
    agent_id: &str,
    home_dir: Option<&str>,
    timeout_secs: u64,
) -> AppResult<(bool, String, String)> {
    let mut cmd = TokioCommand::new(exe);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    if let Some(path_val) = build_augmented_path() {
        cmd.env("PATH", path_val);
    }
    match agent_id {
        "codex" => apply_codex_env(&mut cmd, home_dir)?,
        "agy" => apply_agy_env(&mut cmd, home_dir)?,
        _ => {}
    }

    let output = tokio::time::timeout(Duration::from_secs(timeout_secs), cmd.output())
        .await
        .map_err(|_| {
            AppError::new(
                crate::error::ErrorCode::ProcessTimeout,
                format!("{agent_id} CLI 执行超时（>{timeout_secs}s）"),
            )
        })?
        .map_err(|e| AppError::io(format!("启动 {agent_id} CLI 失败：{e}")))?;

    Ok((
        output.status.success(),
        String::from_utf8_lossy(&output.stdout).into_owned(),
        String::from_utf8_lossy(&output.stderr).into_owned(),
    ))
}

pub fn list_external_agents(repo: &Repository) -> AppResult<Vec<ExternalAgentInfo>> {
    let records = repo.list_external_agents_raw()?;
    Ok(records.into_iter().map(enrich_agent_info).collect())
}

pub fn update_external_agent_config(
    repo: &Repository,
    agent_id: &str,
    patch: ExternalAgentPatch,
) -> AppResult<ExternalAgentInfo> {
    let id = validate_agent_id(agent_id)?;
    let mut record = repo.get_external_agent_raw(id)?;

    if let Some(enabled) = patch.enabled {
        record.enabled = enabled;
    }
    if let Some(raw_exe) = patch.executable_path {
        let trimmed = raw_exe.trim();
        record.executable_path = if trimmed.is_empty() {
            None
        } else {
            Some(validate_executable_path(trimmed)?)
        };
    }
    if let Some(raw_home) = patch.home_dir {
        let trimmed = raw_home.trim();
        record.home_dir = if trimmed.is_empty() {
            None
        } else {
            Some(validate_home_dir(id, trimmed, true)?)
        };
    }
    if let Some(raw_model) = patch.model {
        let trimmed = raw_model.trim();
        record.model = if trimmed.is_empty() {
            None
        } else {
            Some(validate_agent_model(trimmed)?)
        };
    }
    if let Some(raw_args) = patch.extra_args {
        record.extra_args = validate_extra_args(id, &raw_args)?;
    }

    let saved = repo.update_external_agent_raw(&record)?;
    Ok(enrich_agent_info(saved))
}

pub async fn check_external_agent(
    repo: &Repository,
    agent_id: &str,
) -> AppResult<ExternalAgentInfo> {
    check_external_agent_with_timeout(repo, agent_id, CHECK_TIMEOUT_SECS).await
}

pub async fn check_external_agent_with_timeout(
    repo: &Repository,
    agent_id: &str,
    timeout_secs: u64,
) -> AppResult<ExternalAgentInfo> {
    let id = validate_agent_id(agent_id)?;
    let record = repo.get_external_agent_raw(id)?;
    let checked_at = now_iso8601();

    let exe_opt = record
        .executable_path
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| detect_executable(id));

    let Some(exe) = exe_opt else {
        let saved = repo.save_external_agent_check_result(
            id,
            None,
            "unknown",
            None,
            &checked_at,
            Some(&format!("未检测到 {id} 可执行文件，请安装或手动指定绝对路径")),
        )?;
        return Ok(enrich_agent_info(saved));
    };

    if let Err(err) = validate_executable_path(&exe) {
        let saved = repo.save_external_agent_check_result(
            id,
            None,
            "unknown",
            None,
            &checked_at,
            Some(&err.message),
        )?;
        return Ok(enrich_agent_info(saved));
    }

    let version_res =
        run_cli_capture(&exe, &["--version"], id, record.home_dir.as_deref(), timeout_secs).await;
    let detected_version = match version_res {
        Ok((_ok, out, err)) => parse_version_text(&out, &err),
        Err(err) => {
            let saved = repo.save_external_agent_check_result(
                id,
                None,
                "unknown",
                None,
                &checked_at,
                Some(&err.message),
            )?;
            return Ok(enrich_agent_info(saved));
        }
    };

    let status_args: &[&str] = match id {
        "codex" => &["login", "status"],
        "agy" => &["login", "--status"],
        _ => &["--version"],
    };

    let status_res =
        run_cli_capture(&exe, status_args, id, record.home_dir.as_deref(), timeout_secs).await;
    let (login_status, login_identity, last_message) = match status_res {
        Ok((ok, out, err)) => match id {
            "codex" => parse_codex_login_status(ok, &out, &err),
            "agy" => parse_agy_login_status(ok, &out, &err),
            _ => ("unknown".to_string(), None, sanitize_cli_output(&out)),
        },
        Err(err) => ("unknown".to_string(), None, err.message),
    };

    let saved = repo.save_external_agent_check_result(
        id,
        detected_version.as_deref(),
        &login_status,
        login_identity.as_deref(),
        &checked_at,
        Some(&last_message),
    )?;
    Ok(enrich_agent_info(saved))
}
