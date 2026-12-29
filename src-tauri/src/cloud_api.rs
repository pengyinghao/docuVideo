use std::time::{Duration, Instant};

use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::repo::Repository;
use crate::secrets::SecretService;
use crate::time_util::now_iso8601;

pub const CLOUD_API_SECRET_KEY: &str = "cloud_api_key";
const CLOUD_API_TIMEOUT_SECS: u64 = 8;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudApiTestResult {
    pub ok: bool,
    pub endpoint: String,
    pub status_code: Option<u16>,
    pub latency_ms: u64,
    pub model_count: Option<usize>,
    pub message: String,
    pub checked_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCloudApiConfigResult {
    pub settings: crate::models::AppSettings,
    pub sidecar_restarted: bool,
    pub cloud_env_active: bool,
    pub message: String,
}

/// Builds cloud fallback environment variables for managed `bridge` and `engine` subprocesses.
/// Strictly returns an empty vector when cloud fallback is disabled, missing URL/model, or missing key.
/// Never logs or persists the API key value.
pub fn build_cloud_env_vars(
    settings: &crate::models::AppSettings,
    api_key: Option<&str>,
) -> Vec<(String, String)> {
    if !settings.cloud_api_enabled {
        return Vec::new();
    }
    let Some(base_url) = settings
        .cloud_api_base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Vec::new();
    };
    let Some(model) = settings
        .cloud_api_model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Vec::new();
    };
    let Some(key) = api_key.map(str::trim).filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    if validate_cloud_api_url(base_url).is_err() || validate_cloud_api_model(model).is_err() {
        return Vec::new();
    }
    vec![
        ("DOCUVIDEO_CLOUD_ENABLED".to_string(), "true".to_string()),
        (
            "DOCUVIDEO_CLOUD_BASE_URL".to_string(),
            base_url.trim_end_matches('/').to_string(),
        ),
        ("DOCUVIDEO_CLOUD_MODEL".to_string(), model.to_string()),
        ("DOCUVIDEO_CLOUD_API_KEY".to_string(), key.to_string()),
    ]
}

/// Validates a user-configured OpenAI-compatible Cloud API base URL.
/// Allows `http://` and `https://` (including loopback addresses for local compatible gateways).
/// Rejects embedded credentials, whitespace, control characters, and non-HTTP schemes.
pub fn validate_cloud_api_url(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(AppError::validation("云端 API Base URL 不能为空"));
    }
    if trimmed.len() > 512 {
        return Err(AppError::validation("云端 API Base URL 长度不能超过 512 字符"));
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(AppError::validation("云端 API Base URL 不能包含空白或控制字符"));
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| AppError::validation(format!("云端 API Base URL 格式无效：{e}")))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => {
            return Err(AppError::validation(format!(
                "云端 API Base URL 仅支持 http/https 协议（当前：{other}）"
            )));
        }
    }
    if parsed.host_str().is_none() {
        return Err(AppError::validation("云端 API Base URL 缺少主机名"));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::validation("云端 API Base URL 不允许内嵌账号或密码"));
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(AppError::validation("云端 API Base URL 不应包含查询参数或 # 锚点"));
    }
    Ok(trimmed.to_string())
}

/// Validates an optional cloud model identifier.
pub fn validate_cloud_api_model(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation("云端模型名称不能为空"));
    }
    if trimmed.len() > 128 {
        return Err(AppError::validation("云端模型名称长度不能超过 128 字符"));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':' | '/'))
    {
        return Err(AppError::validation(
            "云端模型名称仅支持字母、数字及 . _ - : /",
        ));
    }
    Ok(trimmed.to_string())
}

/// Removes any occurrence of the plaintext API key or Bearer token patterns from user-facing messages.
pub fn sanitize_secret_text(text: &str, api_key: Option<&str>) -> String {
    let mut out = text.to_string();
    if let Some(key) = api_key {
        let trimmed = key.trim();
        if trimmed.len() >= 4 {
            out = out.replace(trimmed, "***");
        }
    }
    // Redact common bearer / sk- style tokens if echoed by an upstream server.
    let mut result = String::with_capacity(out.len());
    for word in out.split_whitespace() {
        if !result.is_empty() {
            result.push(' ');
        }
        let lower = word.to_ascii_lowercase();
        if lower.starts_with("sk-") && word.len() > 8 {
            result.push_str("sk-***");
        } else if lower.starts_with("bearer=") {
            result.push_str("bearer=***");
        } else {
            result.push_str(word);
        }
    }
    if result.chars().count() > 280 {
        result.chars().take(280).collect::<String>() + "…"
    } else {
        result
    }
}

/// Validates and persists cloud API config (Base URL, model, enabled toggle).
/// When `enabled == true`, requires Base URL, model, and OS Keychain `cloud_api_key` to be present.
pub fn save_cloud_api_config(
    repo: &Repository,
    secrets: &SecretService,
    base_url: Option<String>,
    model: Option<String>,
    enabled: bool,
) -> AppResult<crate::models::AppSettings> {
    let clean_url = match base_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(validate_cloud_api_url(raw)?),
        None => None,
    };
    let clean_model = match model.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(validate_cloud_api_model(raw)?),
        None => None,
    };

    if enabled {
        if clean_url.is_none() {
            return Err(AppError::validation("启用云端 API 前请先填写有效的 Base URL"));
        }
        if clean_model.is_none() {
            return Err(AppError::validation("启用云端 API 前请先填写模型名称"));
        }
        let key_info = secrets.get_secret_info(CLOUD_API_SECRET_KEY)?;
        if !key_info.exists {
            return Err(AppError::validation(
                "启用云端 API 前请先将 cloud_api_key 写入系统钥匙串",
            ));
        }
    }

    let mut settings = repo.get_settings()?;
    settings.cloud_api_base_url = clean_url;
    settings.cloud_api_model = clean_model;
    settings.cloud_api_enabled = enabled;
    repo.update_settings(settings)
}

/// Tests an OpenAI-compatible endpoint via `GET {base_url}/models` with Bearer auth.
/// Uses a strict timeout and `redirect::Policy::none()` so unexpected redirects cannot leak secrets.
pub async fn test_cloud_api_connection_with_key(
    base_url: &str,
    model: Option<&str>,
    api_key: Option<&str>,
    timeout_secs: u64,
) -> AppResult<CloudApiTestResult> {
    let clean_url = validate_cloud_api_url(base_url)?;
    let clean_model = match model.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(validate_cloud_api_model(raw)?),
        None => None,
    };
    let endpoint = format!("{clean_url}/models");
    let checked_at = now_iso8601();

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs.clamp(1, 15)))
        .redirect(Policy::none())
        .build()
        .map_err(|e| AppError::internal(format!("创建 HTTP 客户端失败：{e}")))?;

    let mut req = client.get(&endpoint).header("Accept", "application/json");
    if let Some(key) = api_key.map(str::trim).filter(|s| !s.is_empty()) {
        req = req.bearer_auth(key);
    }

    let started = Instant::now();
    let resp = match req.send().await {
        Ok(r) => r,
        Err(err) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            let raw_msg = if err.is_timeout() {
                format!("连接超时（>{}s），请检查网络或 Base URL", timeout_secs.clamp(1, 15))
            } else if err.is_connect() {
                "无法连接到目标地址，请确认服务已启动或网络可达".to_string()
            } else {
                format!("请求失败：{err}")
            };
            return Ok(CloudApiTestResult {
                ok: false,
                endpoint,
                status_code: None,
                latency_ms,
                model_count: None,
                message: sanitize_secret_text(&raw_msg, api_key),
                checked_at,
            });
        }
    };

    let latency_ms = started.elapsed().as_millis() as u64;
    let status = resp.status();
    let status_code = status.as_u16();

    if status.is_redirection() {
        return Ok(CloudApiTestResult {
            ok: false,
            endpoint,
            status_code: Some(status_code),
            latency_ms,
            model_count: None,
            message: format!("拒绝重定向响应（HTTP {status_code}），请填写最终接口地址"),
            checked_at,
        });
    }

    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let excerpt = sanitize_secret_text(body.trim(), api_key);
        let msg = if status_code == 401 || status_code == 403 {
            format!("鉴权失败（HTTP {status_code}），请检查系统钥匙串中的 API Key")
        } else if excerpt.is_empty() {
            format!("接口返回错误状态 HTTP {status_code}")
        } else {
            format!("接口返回错误 HTTP {status_code}：{excerpt}")
        };
        return Ok(CloudApiTestResult {
            ok: false,
            endpoint,
            status_code: Some(status_code),
            latency_ms,
            model_count: None,
            message: msg,
            checked_at,
        });
    }

    let parsed: Option<serde_json::Value> = serde_json::from_str(&body).ok();
    let model_count = parsed
        .as_ref()
        .and_then(|v| v.get("data").and_then(|d| d.as_array()).or_else(|| v.as_array()))
        .map(|arr| arr.len());

    let model_found_note = match (&clean_model, &parsed) {
        (Some(target), Some(val)) => {
            let exists = val
                .get("data")
                .and_then(|d| d.as_array())
                .map(|arr| {
                    arr.iter().any(|item| {
                        item.get("id").and_then(|s| s.as_str()) == Some(target.as_str())
                    })
                })
                .unwrap_or(false);
            if exists {
                format!("，且已包含模型「{target}」")
            } else if model_count.unwrap_or(0) > 0 {
                format!("（未在列表匹配到「{target}」，请确认模型名）")
            } else {
                String::new()
            }
        }
        _ => String::new(),
    };

    let count_label = model_count
        .map(|c| format!("返回 {c} 个模型"))
        .unwrap_or_else(|| "响应成功".to_string());

    Ok(CloudApiTestResult {
        ok: true,
        endpoint,
        status_code: Some(status_code),
        latency_ms,
        model_count,
        message: format!("连接成功（{latency_ms} ms，{count_label}{model_found_note}）"),
        checked_at,
    })
}

pub async fn test_cloud_api_connection(
    repo: &Repository,
    secrets: &SecretService,
    override_base_url: Option<String>,
    override_model: Option<String>,
) -> AppResult<CloudApiTestResult> {
    let settings = repo.get_settings()?;
    let base_url = override_base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(settings.cloud_api_base_url.as_deref())
        .ok_or_else(|| AppError::validation("请先填写云端 API Base URL"))?;
    let model = override_model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(settings.cloud_api_model.as_deref());
    let api_key = secrets.get_secret_plaintext_internal(CLOUD_API_SECRET_KEY)?;
    test_cloud_api_connection_with_key(base_url, model, api_key.as_deref(), CLOUD_API_TIMEOUT_SECS)
        .await
}
