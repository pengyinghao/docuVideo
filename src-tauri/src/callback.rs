use std::collections::HashMap;
use std::fmt;
use std::net::SocketAddr;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use uuid::Uuid;

use crate::backup::canonicalize_best_effort;
use crate::edl::build_edl_for_material;
use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::{
    ExportResultCallback, MaterialResultCallback, RightsStatus, TaskCompleteCallback,
    TaskFailCallback, TaskProgressCallback,
};
use crate::repo::Repository;
use crate::tasks::TaskService;

pub const INTERNAL_TOKEN_HEADER: &str = "x-internal-token";

/// Connection info passed ONLY to the native Python sidecar via environment variables
/// (`DOCUVIDEO_CALLBACK_URL`, `DOCUVIDEO_CALLBACK_TOKEN`). Token is redacted in Debug logs.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallbackEndpointInfo {
    pub base_url: String,
    pub port: u16,
    pub token: String,
}

impl fmt::Debug for CallbackEndpointInfo {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CallbackEndpointInfo")
            .field("base_url", &self.base_url)
            .field("port", &self.port)
            .field("token", &"<redacted>")
            .finish()
    }
}

/// Safe public callback endpoint info exposed via IPC (strictly NO token).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallbackEndpointPublicInfo {
    pub base_url: String,
    pub port: u16,
}

impl From<&CallbackEndpointInfo> for CallbackEndpointPublicInfo {
    fn from(info: &CallbackEndpointInfo) -> Self {
        Self {
            base_url: info.base_url.clone(),
            port: info.port,
        }
    }
}

/// Optional stdio NDJSON envelope sharing the exact same dispatcher as HTTP callbacks.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StdioCallbackMessage {
    TaskProgress {
        #[serde(rename = "taskId")]
        task_id: String,
        #[serde(flatten)]
        payload: TaskProgressCallback,
    },
    TaskComplete {
        #[serde(rename = "taskId")]
        task_id: String,
        #[serde(flatten)]
        payload: TaskCompleteCallback,
    },
    TaskFail {
        #[serde(rename = "taskId")]
        task_id: String,
        #[serde(flatten)]
        payload: TaskFailCallback,
    },
    MaterialResult {
        #[serde(rename = "materialId")]
        material_id: String,
        #[serde(flatten)]
        payload: MaterialResultCallback,
    },
    ExportResult {
        #[serde(rename = "exportId")]
        export_id: String,
        #[serde(flatten)]
        payload: ExportResultCallback,
    },
}

/// Single-writer dispatcher that handles all Python sidecar read/write callbacks into SQLite.
/// Enforces constant-time token verification, allowed root path sandboxing, and rights checks.
#[derive(Clone)]
pub struct CallbackDispatcher {
    repo: Repository,
    tasks: TaskService,
    token: String,
    allowed_roots: Vec<PathBuf>,
}

impl CallbackDispatcher {
    pub fn new(repo: Repository, tasks: TaskService, token: String) -> Self {
        let data_dir = repo.db().data_dir().to_path_buf();
        Self {
            repo,
            tasks,
            token,
            allowed_roots: vec![data_dir],
        }
    }

    pub fn with_allowed_roots(mut self, roots: Vec<PathBuf>) -> Self {
        self.allowed_roots = roots;
        self
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    fn effective_allowed_roots(&self) -> Vec<PathBuf> {
        let mut roots = self.allowed_roots.clone();
        if let Ok(settings) = self.repo.get_settings() {
            for raw in [settings.output_dir, settings.cache_dir] {
                if let Some(p) = expand_home_path(&raw) {
                    roots.push(p);
                }
            }
        }
        roots
    }

    fn validate_callback_path(&self, raw: &str, label: &str) -> AppResult<()> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(AppError::validation(format!("{label} cannot be empty")));
        }
        let path = Path::new(trimmed);
        if !path.is_absolute() {
            return Err(AppError::validation(format!(
                "{label} must be an absolute path"
            )));
        }
        for comp in path.components() {
            if matches!(comp, Component::ParentDir) {
                return Err(AppError::validation(format!(
                    "{label} must not contain '..' traversal segments"
                )));
            }
        }
        let canonical = canonicalize_best_effort(path)?;
        let roots = self.effective_allowed_roots();
        let allowed = roots.iter().any(|root| {
            canonicalize_best_effort(root)
                .map(|cr| canonical.starts_with(&cr))
                .unwrap_or(false)
        });
        if !allowed {
            return Err(AppError::unauthorized(format!(
                "{label} '{}' escapes controlled application directories",
                canonical.display()
            )));
        }
        Ok(())
    }

    fn apply_material_result_checked(
        &self,
        material_id: &str,
        cb: MaterialResultCallback,
    ) -> AppResult<serde_json::Value> {
        if let Some(ref fp) = cb.file_path {
            self.validate_callback_path(fp, "material filePath")?;
        }
        let mat = self.repo.apply_material_result(material_id, cb)?;
        Ok(serde_json::to_value(mat)?)
    }

    fn apply_export_result_checked(
        &self,
        export_id: &str,
        cb: ExportResultCallback,
    ) -> AppResult<serde_json::Value> {
        let existing = self.repo.get_export(export_id)?;
        if cb.status.trim() == "completed" {
            let settings = self.repo.get_settings()?;
            if settings.rights_gate_enabled {
                let mat_id = existing.material_id.as_deref().ok_or_else(|| {
                    AppError::rights_blocked(format!(
                        "Export '{export_id}' blocked: associated material was deleted"
                    ))
                })?;
                let mat = self.repo.get_material(mat_id)?;
                if matches!(
                    mat.rights_status,
                    RightsStatus::Unknown | RightsStatus::Restricted
                ) {
                    return Err(AppError::rights_blocked(format!(
                        "Export '{export_id}' blocked: material rights status is '{}'",
                        mat.rights_status.as_str()
                    )));
                }
            }
        }
        if let Some(ref pkg) = cb.package_path {
            self.validate_callback_path(pkg, "export packagePath")?;
        }
        let exp = self.repo.apply_export_result(export_id, cb)?;
        Ok(serde_json::to_value(exp)?)
    }

    /// Dispatches a single NDJSON line from Python sidecar stdout/stdio into SQLite.
    pub fn dispatch_stdio_line(&self, line: &str) -> AppResult<serde_json::Value> {
        let msg: StdioCallbackMessage = serde_json::from_str(line)?;
        match msg {
            StdioCallbackMessage::TaskProgress { task_id, payload } => {
                let task = self.tasks.apply_progress_callback(&task_id, payload)?;
                Ok(serde_json::to_value(task)?)
            }
            StdioCallbackMessage::TaskComplete { task_id, payload } => {
                let task = self.tasks.apply_complete_callback(&task_id, payload)?;
                Ok(serde_json::to_value(task)?)
            }
            StdioCallbackMessage::TaskFail { task_id, payload } => {
                let task = self.tasks.apply_fail_callback(&task_id, payload)?;
                Ok(serde_json::to_value(task)?)
            }
            StdioCallbackMessage::MaterialResult {
                material_id,
                payload,
            } => self.apply_material_result_checked(&material_id, payload),
            StdioCallbackMessage::ExportResult { export_id, payload } => {
                self.apply_export_result_checked(&export_id, payload)
            }
        }
    }

    /// Routes an internal loopback HTTP request.
    pub fn dispatch_http(
        &self,
        method: &str,
        path: &str,
        provided_token: Option<&str>,
        body: &str,
    ) -> (u16, serde_json::Value) {
        if method == "GET" && path == "/internal/v1/health" {
            return (
                200,
                serde_json::json!({ "ok": true, "service": "docuvideo-rust-data-core" }),
            );
        }

        let token_ok = provided_token
            .map(|t| constant_time_eq(t.as_bytes(), self.token.as_bytes()))
            .unwrap_or(false);
        if !token_ok {
            let err = AppError::unauthorized("Missing or invalid X-Internal-Token header");
            return (401, serde_json::to_value(err).unwrap_or_default());
        }

        let clean_path = path.split('?').next().unwrap_or(path);
        let segments: Vec<&str> = clean_path.trim_matches('/').split('/').collect();

        let result: AppResult<serde_json::Value> = match (method, segments.as_slice()) {
            ("GET", ["internal", "v1", "materials", material_id, "edl"]) => {
                build_edl_for_material(&self.repo, material_id).and_then(|v| Ok(serde_json::to_value(v)?))
            }
            ("GET", ["internal", "v1", "materials", material_id, "scripts"]) => {
                self.repo
                    .list_scripts(material_id)
                    .and_then(|v| Ok(serde_json::to_value(v)?))
            }
            ("POST", ["internal", "v1", "tasks", task_id, "progress"]) => {
                serde_json::from_str::<TaskProgressCallback>(body)
                    .map_err(AppError::from)
                    .and_then(|cb| self.tasks.apply_progress_callback(task_id, cb))
                    .and_then(|v| Ok(serde_json::to_value(v)?))
            }
            ("POST", ["internal", "v1", "tasks", task_id, "complete"]) => {
                serde_json::from_str::<TaskCompleteCallback>(body)
                    .map_err(AppError::from)
                    .and_then(|cb| self.tasks.apply_complete_callback(task_id, cb))
                    .and_then(|v| Ok(serde_json::to_value(v)?))
            }
            ("POST", ["internal", "v1", "tasks", task_id, "fail"]) => {
                serde_json::from_str::<TaskFailCallback>(body)
                    .map_err(AppError::from)
                    .and_then(|cb| self.tasks.apply_fail_callback(task_id, cb))
                    .and_then(|v| Ok(serde_json::to_value(v)?))
            }
            ("POST", ["internal", "v1", "materials", material_id, "result"]) => {
                serde_json::from_str::<MaterialResultCallback>(body)
                    .map_err(AppError::from)
                    .and_then(|cb| self.apply_material_result_checked(material_id, cb))
            }
            ("POST", ["internal", "v1", "exports", export_id, "result"]) => {
                serde_json::from_str::<ExportResultCallback>(body)
                    .map_err(AppError::from)
                    .and_then(|cb| self.apply_export_result_checked(export_id, cb))
            }
            _ => Err(AppError::not_found("internal_route", &format!("{method} {clean_path}"))),
        };

        match result {
            Ok(val) => (200, val),
            Err(err) => {
                let status = error_code_to_http_status(err.code);
                (status, serde_json::to_value(err).unwrap_or_default())
            }
        }
    }
}

/// Running handle for the loopback-only HTTP callback server.
pub struct InternalCallbackServer {
    pub info: CallbackEndpointInfo,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

impl InternalCallbackServer {
    /// Binds on `127.0.0.1:0` (ephemeral loopback port) and serves internal callbacks until dropped.
    pub async fn start(repo: Repository, tasks: TaskService) -> AppResult<Self> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let addr: SocketAddr = listener.local_addr()?;
        let token = Uuid::new_v4().simple().to_string();
        let info = CallbackEndpointInfo {
            base_url: format!("http://127.0.0.1:{}", addr.port()),
            port: addr.port(),
            token: token.clone(),
        };

        let dispatcher = CallbackDispatcher::new(repo, tasks, token);
        let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut shutdown_rx => break,
                    accept_res = listener.accept() => {
                        match accept_res {
                            Ok((stream, _)) => {
                                let disp = dispatcher.clone();
                                tokio::spawn(async move {
                                    let _ = handle_connection(stream, disp).await;
                                });
                            }
                            Err(_) => break,
                        }
                    }
                }
            }
        });

        Ok(Self {
            info,
            shutdown_tx: Some(shutdown_tx),
        })
    }

    pub fn shutdown(mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

impl Drop for InternalCallbackServer {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

async fn handle_connection(
    mut stream: TcpStream,
    dispatcher: CallbackDispatcher,
) -> std::io::Result<()> {
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];

    // Read headers
    let header_end = loop {
        let n = stream.read(&mut tmp).await?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = find_subsequence(&buf, b"\r\n\r\n") {
            break pos;
        }
        if buf.len() > 64 * 1024 {
            write_http_json(
                &mut stream,
                413,
                &serde_json::json!({ "code": "VALIDATION_ERROR", "message": "Headers too large" }),
            )
            .await?;
            return Ok(());
        }
    };

    let header_str = String::from_utf8_lossy(&buf[..header_end]);
    let mut lines = header_str.lines();
    let request_line = lines.next().unwrap_or("");
    let mut req_parts = request_line.split_whitespace();
    let method = req_parts.next().unwrap_or("GET").to_string();
    let path = req_parts.next().unwrap_or("/").to_string();

    let mut headers: HashMap<String, String> = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let content_length: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);

    let body_start = header_end + 4;
    while buf.len() < body_start + content_length {
        let n = stream.read(&mut tmp).await?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&tmp[..n]);
        if buf.len() > 4 * 1024 * 1024 {
            write_http_json(
                &mut stream,
                413,
                &serde_json::json!({ "code": "VALIDATION_ERROR", "message": "Body too large" }),
            )
            .await?;
            return Ok(());
        }
    }

    let body_bytes = &buf[body_start..buf.len().min(body_start + content_length)];
    let body_str = String::from_utf8_lossy(body_bytes);
    let token = headers.get(INTERNAL_TOKEN_HEADER).map(|s| s.as_str());

    let (status, json_body) = dispatcher.dispatch_http(&method, &path, token, &body_str);
    write_http_json(&mut stream, status, &json_body).await
}

async fn write_http_json(
    stream: &mut TcpStream,
    status: u16,
    body: &serde_json::Value,
) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        409 => "Conflict",
        413 => "Payload Too Large",
        _ => "Internal Server Error",
    };
    let payload = serde_json::to_string(body).unwrap_or_else(|_| "{}".to_string());
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
        payload.len()
    );
    stream.write_all(response.as_bytes()).await?;
    stream.flush().await
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn expand_home_path(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        std::env::var("HOME")
            .ok()
            .map(|h| PathBuf::from(h).join(rest))
    } else {
        Some(PathBuf::from(trimmed))
    }
}

fn error_code_to_http_status(code: ErrorCode) -> u16 {
    match code {
        ErrorCode::Unauthorized => 401,
        ErrorCode::NotFound => 404,
        ErrorCode::InvalidTransition
        | ErrorCode::Conflict
        | ErrorCode::BudgetBlocked
        | ErrorCode::DuplicateAsset => 409,
        ErrorCode::ValidationError
        | ErrorCode::RightsBlocked
        | ErrorCode::VoiceUnverified
        | ErrorCode::QualityBlocked
        | ErrorCode::NoRealSeedVideo => 400,
        _ => 500,
    }
}
