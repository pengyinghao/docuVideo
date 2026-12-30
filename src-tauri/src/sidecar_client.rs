use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult, ErrorCode};
use crate::model_manager::{ModelCompareResult, ModelsListResponse, OnlineModelsResponse};
use crate::models::CandidatePreviewResult;
use crate::repo::validate_loopback_http_url;
use crate::sidecar::{SidecarHealth, SidecarManager};

pub const SIDECAR_TOKEN_HEADER: &str = "X-Internal-Token";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarErrorBody {
    pub code: String,
    pub message: String,
    #[serde(default)]
    pub detail: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarTaskSnapshot {
    pub task_id: String,
    #[serde(default)]
    pub kind: Option<String>,
    pub status: String,
    #[serde(default)]
    pub stage: String,
    #[serde(default)]
    pub progress: i32,
    #[serde(default)]
    pub seq: u64,
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    pub result: Option<serde_json::Value>,
    #[serde(default)]
    pub error: Option<SidecarErrorBody>,
    #[serde(default)]
    pub cancel_requested: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarTaskEvent {
    pub task_id: String,
    pub seq: u64,
    pub status: String,
    #[serde(default)]
    pub stage: String,
    #[serde(default)]
    pub progress: i32,
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    pub result: Option<serde_json::Value>,
    #[serde(default)]
    pub error: Option<SidecarErrorBody>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarVoiceInfo {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub available: bool,
    #[serde(default)]
    pub rights_verified: bool,
    #[serde(default)]
    pub license_status: Option<String>,
    #[serde(default)]
    pub source_model: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub model_hint: Option<String>,
}

/// Loopback-only HTTP client for talking to the Python `docuvideo-engine` sidecar.
#[derive(Clone)]
pub struct SidecarClient {
    base_url: String,
    token: String,
    http: reqwest::Client,
    preview_http: reqwest::Client,
    stream_http: reqwest::Client,
}

impl SidecarClient {
    pub fn new(base_url: &str, token: impl Into<String>) -> AppResult<Self> {
        let base = base_url.trim().trim_end_matches('/').to_string();
        validate_loopback_http_url(&base, "Sidecar base URL")?;

        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| AppError::internal(format!("Failed to build sidecar HTTP client: {e}")))?;

        let preview_http = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| AppError::internal(format!("Failed to build sidecar preview HTTP client: {e}")))?;

        let stream_http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| AppError::internal(format!("Failed to build sidecar stream client: {e}")))?;

        Ok(Self {
            base_url: base,
            token: token.into(),
            http,
            preview_http,
            stream_http,
        })
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub async fn health(&self, timeout_ms: u64) -> AppResult<SidecarHealth> {
        SidecarManager::health_check(&self.base_url, timeout_ms).await
    }

    pub async fn list_voices(&self) -> AppResult<Vec<SidecarVoiceInfo>> {
        let url = format!("{}/voices", self.base_url);
        let resp = self
            .http
            .get(&url)
            .header(SIDECAR_TOKEN_HEADER, &self.token)
            .send()
            .await
            .map_err(|e| AppError::sidecar_unavailable(format!("Failed to query /voices: {e}")))?;

        if !resp.status().is_success() {
            return Err(parse_http_error(resp).await);
        }

        let body: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| AppError::sidecar_unavailable(format!("Invalid /voices JSON: {e}")))?;
        let voices = body
            .get("voices")
            .cloned()
            .unwrap_or_else(|| serde_json::Value::Array(Vec::new()));
        serde_json::from_value(voices)
            .map_err(|e| AppError::sidecar_unavailable(format!("Invalid voices payload: {e}")))
    }

    pub async fn list_models(&self) -> AppResult<ModelsListResponse> {
        let url = format!("{}/models", self.base_url);
        let resp = self
            .http
            .get(&url)
            .header(SIDECAR_TOKEN_HEADER, &self.token)
            .send()
            .await
            .map_err(|e| AppError::sidecar_unavailable(format!("Failed to query /models: {e}")))?;

        if !resp.status().is_success() {
            return Err(parse_http_error(resp).await);
        }

        resp.json::<ModelsListResponse>()
            .await
            .map_err(|e| AppError::sidecar_unavailable(format!("Invalid /models JSON: {e}")))
    }

    pub async fn discover_online_models(
        &self,
        role: Option<&str>,
        query: Option<&str>,
        memory_gb: Option<u32>,
    ) -> AppResult<OnlineModelsResponse> {
        let mut params: Vec<String> = Vec::new();
        if let Some(r) = role.map(str::trim).filter(|s| !s.is_empty()) {
            params.push(format!("role={}", url_encode_segment(r)));
        }
        if let Some(q) = query.map(str::trim).filter(|s| !s.is_empty()) {
            params.push(format!("q={}", url_encode_segment(q)));
        }
        if let Some(mem) = memory_gb {
            params.push(format!("memoryGb={mem}"));
        }
        let url = if params.is_empty() {
            format!("{}/models/online", self.base_url)
        } else {
            format!("{}/models/online?{}", self.base_url, params.join("&"))
        };
        let resp = self
            .preview_http
            .get(&url)
            .header(SIDECAR_TOKEN_HEADER, &self.token)
            .send()
            .await
            .map_err(|e| {
                AppError::sidecar_unavailable(format!("联网模型发现接口 /models/online 不可达：{e}"))
            })?;
        if !resp.status().is_success() {
            return Err(parse_http_error(resp).await);
        }
        resp.json::<OnlineModelsResponse>()
            .await
            .map_err(|e| AppError::sidecar_unavailable(format!("无效的 /models/online 响应：{e}")))
    }

    pub async fn compare_local_models(
        &self,
        payload: serde_json::Value,
    ) -> AppResult<ModelCompareResult> {
        let url = format!("{}/models/compare", self.base_url);
        let resp = self
            .stream_http
            .post(&url)
            .header(SIDECAR_TOKEN_HEADER, &self.token)
            .header("Content-Type", "application/json")
            .timeout(Duration::from_secs(180))
            .json(&payload)
            .send()
            .await
            .map_err(|e| {
                if e.is_timeout() {
                    AppError::new(ErrorCode::ProcessTimeout, format!("双模型对比试跑超时：{e}"))
                } else {
                    AppError::sidecar_unavailable(format!("无法连接对比接口 /models/compare：{e}"))
                }
            })?;
        if !resp.status().is_success() {
            return Err(parse_http_error(resp).await);
        }
        resp.json::<ModelCompareResult>()
            .await
            .map_err(|e| AppError::sidecar_unavailable(format!("无效的 /models/compare 响应：{e}")))
    }

    pub async fn resolve_preview(
        &self,
        video_id: Option<&str>,
        url: Option<&str>,
        max_height: Option<u32>,
    ) -> AppResult<CandidatePreviewResult> {
        let vid = video_id.map(str::trim).filter(|s| !s.is_empty());
        let src = url.map(str::trim).filter(|s| !s.is_empty());
        if vid.is_none() && src.is_none() {
            return Err(AppError::new(
                ErrorCode::BadRequest,
                "需要提供视频 ID 或视频链接才能解析播放地址",
            ));
        }
        let endpoint = format!("{}/preview", self.base_url);
        let mut body = serde_json::Map::new();
        // Prefer the canonical 11-char videoId when available so playlist/extra query params in
        // sourceUrl (e.g. `&list=...`) never cause the sidecar's single-video URL validator to reject.
        let valid_vid = vid.filter(|v| {
            v.len() == 11
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        });
        if let Some(v) = valid_vid {
            body.insert("videoId".to_string(), serde_json::json!(v));
        } else {
            if let Some(v) = vid {
                body.insert("videoId".to_string(), serde_json::json!(v));
            }
            if let Some(u) = src {
                body.insert("url".to_string(), serde_json::json!(u));
            }
        }
        if let Some(h) = max_height {
            body.insert("maxHeight".to_string(), serde_json::json!(h));
        }
        let resp = self
            .preview_http
            .post(&endpoint)
            .header(SIDECAR_TOKEN_HEADER, &self.token)
            .header("Content-Type", "application/json")
            .json(&serde_json::Value::Object(body))
            .send()
            .await
            .map_err(|e| {
                if e.is_timeout() {
                    AppError::new(
                        ErrorCode::ProcessTimeout,
                        format!("解析视频播放流超时：{e}"),
                    )
                } else {
                    AppError::sidecar_unavailable(format!("无法连接视频预览接口 /preview：{e}"))
                }
            })?;

        if !resp.status().is_success() {
            return Err(parse_http_error(resp).await);
        }

        let parsed = resp
            .json::<CandidatePreviewResult>()
            .await
            .map_err(|e| AppError::sidecar_unavailable(format!("无效的 /preview 响应：{e}")))?;
        let trimmed_stream = parsed.stream_url.trim();
        if !trimmed_stream.starts_with("https://") {
            return Err(AppError::new(
                ErrorCode::IngestFailed,
                "预览服务返回了无效的视频流地址（仅允许 HTTPS）",
            ));
        }
        let validated_proxy = match parsed.proxy_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw_proxy) => Some(validate_preview_proxy_url(raw_proxy)?),
            None => None,
        };
        Ok(CandidatePreviewResult {
            stream_url: trimmed_stream.to_string(),
            proxy_url: validated_proxy,
            ..parsed
        })
    }

    pub async fn submit_task(
        &self,
        task_id: &str,
        kind: &str,
        payload: serde_json::Value,
    ) -> AppResult<SidecarTaskSnapshot> {
        let url = format!("{}/tasks", self.base_url);
        let body = serde_json::json!({
            "taskId": task_id,
            "kind": kind,
            "payload": payload,
        });
        let resp = self
            .http
            .post(&url)
            .header(SIDECAR_TOKEN_HEADER, &self.token)
            .header("Content-Type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| {
                AppError::sidecar_unavailable(format!("Failed to submit sidecar task '{kind}': {e}"))
            })?;

        if !resp.status().is_success() {
            return Err(parse_http_error(resp).await);
        }
        resp.json::<SidecarTaskSnapshot>()
            .await
            .map_err(|e| AppError::sidecar_unavailable(format!("Invalid task snapshot JSON: {e}")))
    }

    pub async fn get_task(&self, task_id: &str) -> AppResult<SidecarTaskSnapshot> {
        let url = format!("{}/tasks/{}", self.base_url, url_encode_segment(task_id));
        let resp = self
            .http
            .get(&url)
            .header(SIDECAR_TOKEN_HEADER, &self.token)
            .send()
            .await
            .map_err(|e| {
                AppError::sidecar_unavailable(format!("Failed to fetch sidecar task '{task_id}': {e}"))
            })?;
        if !resp.status().is_success() {
            return Err(parse_http_error(resp).await);
        }
        resp.json::<SidecarTaskSnapshot>()
            .await
            .map_err(|e| AppError::sidecar_unavailable(format!("Invalid task snapshot JSON: {e}")))
    }

    pub async fn cancel_task(&self, task_id: &str) -> AppResult<SidecarTaskSnapshot> {
        let url = format!(
            "{}/tasks/{}/cancel",
            self.base_url,
            url_encode_segment(task_id)
        );
        let resp = self
            .http
            .post(&url)
            .header(SIDECAR_TOKEN_HEADER, &self.token)
            .header("Content-Type", "application/json")
            .body("{}")
            .send()
            .await
            .map_err(|e| {
                AppError::sidecar_unavailable(format!(
                    "Failed to cancel sidecar task '{task_id}': {e}"
                ))
            })?;
        if !resp.status().is_success() {
            return Err(parse_http_error(resp).await);
        }
        resp.json::<SidecarTaskSnapshot>()
            .await
            .map_err(|e| AppError::sidecar_unavailable(format!("Invalid cancel snapshot JSON: {e}")))
    }

    /// Streams NDJSON events from `GET /tasks/{id}/events?afterSeq=N` until a terminal event
    /// (`completed`, `failed`, `cancelled`) or EOF, invoking `on_event` for each parsed line.
    pub async fn stream_events<F>(
        &self,
        task_id: &str,
        after_seq: u64,
        mut on_event: F,
    ) -> AppResult<Option<SidecarTaskEvent>>
    where
        F: FnMut(&SidecarTaskEvent),
    {
        let url = format!(
            "{}/tasks/{}/events?afterSeq={}",
            self.base_url,
            url_encode_segment(task_id),
            after_seq
        );
        let mut resp = self
            .stream_http
            .get(&url)
            .header(SIDECAR_TOKEN_HEADER, &self.token)
            .send()
            .await
            .map_err(|e| {
                AppError::sidecar_unavailable(format!(
                    "Failed to stream sidecar events for '{task_id}': {e}"
                ))
            })?;

        if !resp.status().is_success() {
            return Err(parse_http_error(resp).await);
        }

        let mut buffer: Vec<u8> = Vec::with_capacity(4096);
        let mut last_event: Option<SidecarTaskEvent> = None;

        while let Some(chunk) = resp.chunk().await.map_err(|e| {
            AppError::sidecar_unavailable(format!("Error reading sidecar NDJSON stream: {e}"))
        })? {
            buffer.extend_from_slice(&chunk);
            while let Some(pos) = buffer.iter().position(|&b| b == b'\n') {
                let line_bytes: Vec<u8> = buffer.drain(..=pos).collect();
                let line = String::from_utf8_lossy(&line_bytes);
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(evt) = serde_json::from_str::<SidecarTaskEvent>(trimmed) {
                    on_event(&evt);
                    let terminal = is_terminal_status(&evt.status);
                    last_event = Some(evt);
                    if terminal {
                        return Ok(last_event);
                    }
                }
            }
        }

        // Flush any trailing line without newline
        let tail = String::from_utf8_lossy(&buffer);
        let trimmed = tail.trim();
        if !trimmed.is_empty() {
            if let Ok(evt) = serde_json::from_str::<SidecarTaskEvent>(trimmed) {
                on_event(&evt);
                last_event = Some(evt);
            }
        }

        Ok(last_event)
    }
}

pub fn validate_preview_proxy_url(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    let rest = trimmed.strip_prefix("http://127.0.0.1:").ok_or_else(|| {
        AppError::new(
            ErrorCode::IngestFailed,
            "预览服务返回了非法的代理流地址（仅允许 http://127.0.0.1:<port>/preview/stream/<hex>）",
        )
    })?;
    let (port_str, path) = rest.split_once('/').ok_or_else(|| {
        AppError::new(ErrorCode::IngestFailed, "预览代理流地址缺少路径")
    })?;
    let port: u16 = port_str.parse().map_err(|_| {
        AppError::new(ErrorCode::IngestFailed, "预览代理流地址端口无效")
    })?;
    if port == 0 {
        return Err(AppError::new(ErrorCode::IngestFailed, "预览代理流地址端口无效"));
    }
    let token = path.strip_prefix("preview/stream/").ok_or_else(|| {
        AppError::new(ErrorCode::IngestFailed, "预览代理流地址路径不合法")
    })?;
    if token.is_empty()
        || token.len() > 128
        || !token.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(AppError::new(ErrorCode::IngestFailed, "预览代理流地址令牌格式不合法"));
    }
    Ok(trimmed.to_string())
}

pub fn is_terminal_status(status: &str) -> bool {
    matches!(status, "completed" | "failed" | "cancelled")
}

pub fn map_sidecar_error_code(code: &str) -> ErrorCode {
    match code {
        "UNAUTHORIZED" => ErrorCode::Unauthorized,
        "NOT_FOUND" => ErrorCode::NotFound,
        "INVALID_TRANSITION" => ErrorCode::InvalidTransition,
        "NOT_IMPLEMENTED" => ErrorCode::NotImplemented,
        "BAD_REQUEST" => ErrorCode::BadRequest,
        "PATH_FORBIDDEN" => ErrorCode::PathForbidden,
        "MODEL_MISSING" | "MODEL_NOT_FOUND" => ErrorCode::ModelMissing,
        "MEMORY_INSUFFICIENT" => ErrorCode::MemoryInsufficient,
        "INFERENCE_UNAVAILABLE" => ErrorCode::InferenceUnavailable,
        "RIGHTS_BLOCKED" => ErrorCode::RightsBlocked,
        "VOICE_UNVERIFIED" => ErrorCode::VoiceUnverified,
        "QUALITY_BLOCKED" => ErrorCode::QualityBlocked,
        "BUDGET_BLOCKED" => ErrorCode::BudgetBlocked,
        "DUPLICATE_ASSET" => ErrorCode::DuplicateAsset,
        "YTDLP_NOT_FOUND" => ErrorCode::YtdlpNotFound,
        "INVALID_MEDIA" => ErrorCode::InvalidMedia,
        "PROCESS_FAILED" => ErrorCode::ProcessFailed,
        "PROCESS_TIMEOUT" => ErrorCode::ProcessTimeout,
        "INGEST_NETWORK" => ErrorCode::IngestNetwork,
        "INGEST_RATE_LIMITED" => ErrorCode::IngestRateLimited,
        "INGEST_UNAVAILABLE" => ErrorCode::IngestUnavailable,
        "INGEST_FAILED" => ErrorCode::IngestFailed,
        "SIDECAR_NOT_FOUND" => ErrorCode::SidecarNotFound,
        "IO_ERROR" | "DISK_FULL" => ErrorCode::IoError,
        _ => ErrorCode::SidecarUnavailable,
    }
}

async fn parse_http_error(resp: reqwest::Response) -> AppError {
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if let Ok(err_body) = serde_json::from_str::<SidecarErrorBody>(&text) {
        let mut app_err = AppError::new(map_sidecar_error_code(&err_body.code), err_body.message);
        if let Some(detail) = err_body.detail {
            app_err = app_err.with_details(detail);
        }
        return app_err;
    }
    let code = match status.as_u16() {
        401 => ErrorCode::Unauthorized,
        404 => ErrorCode::NotFound,
        409 => ErrorCode::Conflict,
        501 => ErrorCode::NotImplemented,
        _ => ErrorCode::SidecarUnavailable,
    };
    AppError::new(
        code,
        format!("Sidecar HTTP {}: {}", status.as_u16(), text.trim()),
    )
}

fn url_encode_segment(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}
