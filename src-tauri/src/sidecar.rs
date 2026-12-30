use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::Emitter;

use crate::error::{AppError, AppResult};
use crate::time_util::now_iso8601;

/// Tauri event channel for forwarded Python sidecar stdout/stderr logs.
pub const EVENT_SIDECAR_LOG: &str = "sidecar://log";
/// The sole trusted sidecar executable name allowed to be launched via IPC (RV-02 / D02).
pub const TRUSTED_SIDECAR_NAME: &str = "docuvideo-engine";
/// Managed local Ollama server name in `SidecarManager`.
pub const TRUSTED_OLLAMA_NAME: &str = "ollama";
/// Managed local inference bridge name in `SidecarManager`.
pub const TRUSTED_BRIDGE_NAME: &str = "bridge";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SidecarState {
    Stopped,
    Running,
    Exited,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarStatusInfo {
    pub name: String,
    pub binary_path: Option<String>,
    pub state: SidecarState,
    pub pid: Option<u32>,
    pub started_at: Option<String>,
    pub last_exit_code: Option<i32>,
}

/// Health snapshot for an auxiliary managed runtime (`ollama` or `bridge`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeServiceStatus {
    pub name: String,
    pub endpoint: String,
    pub state: SidecarState,
    pub pid: Option<u32>,
    pub reachable: bool,
    pub healthy: bool,
    pub latency_ms: u64,
    #[serde(default)]
    pub models: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarHealth {
    pub endpoint: String,
    pub healthy: bool,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub ffmpeg_ok: bool,
    #[serde(default)]
    pub models_ready: bool,
    #[serde(default)]
    pub vlm_ready: Option<bool>,
    #[serde(default)]
    pub llm_ready: Option<bool>,
    #[serde(default)]
    pub tts_ready: Option<bool>,
    #[serde(default)]
    pub asr_ready: Option<bool>,
    #[serde(default)]
    pub ollama: Option<RuntimeServiceStatus>,
    #[serde(default)]
    pub bridge: Option<RuntimeServiceStatus>,
    #[serde(default)]
    pub cloud_enabled: Option<bool>,
    #[serde(default)]
    pub cloud_configured: Option<bool>,
    #[serde(default)]
    pub cloud_available: Option<bool>,
    pub latency_ms: u64,
    pub payload: serde_json::Value,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SidecarLogEvent {
    pub name: String,
    pub stream: String,
    pub line: String,
    pub timestamp: String,
}

/// Sink for forwarding child process stdout/stderr lines (Tauri event or in-memory test collector).
pub trait LogForwarder: Send + Sync {
    fn forward(&self, event: &SidecarLogEvent);
}

/// Window-based rate limiter for forwarded sidecar logs to prevent IPC/UI storms
/// during verbose FFmpeg/VLM output while preserving summary visibility of suppressed bursts.
pub struct LogRateLimiter {
    window: Duration,
    max_per_window: usize,
    state: Mutex<(std::time::Instant, usize, usize)>,
}

impl LogRateLimiter {
    pub fn new(window: Duration, max_per_window: usize) -> Self {
        Self {
            window,
            max_per_window: max_per_window.max(1),
            state: Mutex::new((std::time::Instant::now(), 0, 0)),
        }
    }

    /// Returns `(allow_emit, suppressed_count_to_report)` for an incoming log event.
    pub fn check(&self) -> (bool, usize) {
        let Ok(mut guard) = self.state.lock() else {
            return (true, 0);
        };
        let (window_start, emitted, suppressed) = &mut *guard;
        let now = std::time::Instant::now();
        if now.duration_since(*window_start) >= self.window {
            let prev_suppressed = *suppressed;
            *window_start = now;
            *emitted = 1;
            *suppressed = 0;
            return (true, prev_suppressed);
        }
        if *emitted < self.max_per_window {
            *emitted += 1;
            (true, 0)
        } else {
            *suppressed += 1;
            (false, 0)
        }
    }
}

pub struct TauriLogForwarder {
    app: tauri::AppHandle,
    limiter: LogRateLimiter,
}

impl TauriLogForwarder {
    pub fn new(app: tauri::AppHandle) -> Self {
        Self {
            app,
            limiter: LogRateLimiter::new(Duration::from_millis(100), 20),
        }
    }
}

impl LogForwarder for TauriLogForwarder {
    fn forward(&self, event: &SidecarLogEvent) {
        let (allow, suppressed) = self.limiter.check();
        if !allow {
            return;
        }
        if suppressed > 0 {
            let summary = SidecarLogEvent {
                name: event.name.clone(),
                stream: event.stream.clone(),
                line: format!("[... {suppressed} burst log lines suppressed ...]"),
                timestamp: event.timestamp.clone(),
            };
            let _ = self.app.emit(EVENT_SIDECAR_LOG, &summary);
        }
        let _ = self.app.emit(EVENT_SIDECAR_LOG, event);
    }
}

#[derive(Clone, Default)]
pub struct RecordingLogForwarder {
    logs: Arc<Mutex<Vec<SidecarLogEvent>>>,
}

impl RecordingLogForwarder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn snapshot(&self) -> Vec<SidecarLogEvent> {
        self.logs.lock().map(|g| g.clone()).unwrap_or_default()
    }
}

impl LogForwarder for RecordingLogForwarder {
    fn forward(&self, event: &SidecarLogEvent) {
        if let Ok(mut guard) = self.logs.lock() {
            guard.push(event.clone());
        }
    }
}

struct ManagedSidecar {
    binary_path: PathBuf,
    child: Option<Child>,
    started_at: String,
    last_exit_code: Option<i32>,
}

/// Supervises the Python sidecar process (spawn, health check, log forwarding, graceful stop on exit).
/// Rust does NOT perform media processing or model inference; it only supervises the sidecar lifecycle.
#[derive(Clone, Default)]
pub struct SidecarManager {
    processes: Arc<Mutex<HashMap<String, ManagedSidecar>>>,
}

impl SidecarManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Searches for a sidecar executable by explicit configured path first, then sibling dir, then `PATH`.
    /// Returns `SIDECAR_NOT_FOUND` cleanly when missing.
    pub fn find_binary(name: &str, configured_path: Option<&str>) -> AppResult<PathBuf> {
        if let Some(raw) = configured_path {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                let path = PathBuf::from(trimmed);
                if path.is_file() {
                    return Ok(path);
                }
                return Err(AppError::sidecar_not_found(format!(
                    "Configured sidecar '{name}' not found at '{}'",
                    path.display()
                )));
            }
        }

        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                let sibling = dir.join(name);
                if sibling.is_file() {
                    return Ok(sibling);
                }
            }
        }

        if let Some(found) = find_in_path(name) {
            return Ok(found);
        }

        Err(AppError::sidecar_not_found(format!(
            "Sidecar executable '{name}' not found in configured path, app directory, or PATH"
        )))
    }

    /// Resolves the sole trusted `docuvideo-engine` executable:
    /// - In debug builds (`cfg!(debug_assertions)`), prefers the repository's live
    ///   `sidecar/.venv/bin/docuvideo-engine` discovered by walking up from `cwd` and `current_exe()`,
    ///   so Tauri's copied `target/debug/binaries/docuvideo-engine` resource never shadows dev code.
    /// - Otherwise (or when no dev venv is found), uses strict priority order:
    ///   1) Validated `configured_path` (absolute, no `..`, basename `docuvideo-engine` or `docuvideo-engine-*`)
    ///   2) Bundled Tauri `resource_dir` onedir layout (`binaries/docuvideo-engine/docuvideo-engine` or `docuvideo-engine`)
    ///   3) Sibling directory next to current executable
    ///   4) Local development paths (`sidecar/.venv/bin/docuvideo-engine`, `sidecar/dist/docuvideo-engine/docuvideo-engine`)
    ///   5) `PATH` lookup for `docuvideo-engine` only
    pub fn find_trusted_binary(
        configured_path: Option<&str>,
        resource_dir: Option<&Path>,
    ) -> AppResult<PathBuf> {
        let cwd = std::env::current_dir().ok();
        let exe = std::env::current_exe().ok();
        Self::find_trusted_binary_with_context(
            configured_path,
            resource_dir,
            cwd.as_deref(),
            exe.as_deref(),
            cfg!(debug_assertions),
        )
    }

    /// Context-injectable version of `find_trusted_binary` used by unit/integration tests.
    /// Order:
    /// 1) Explicit `configured_path` (always validated — never bypassed by dev mode)
    /// 2) When `prefer_dev_venv` is true (debug builds), live `sidecar/.venv/bin/docuvideo-engine`
    ///    walking up from `cwd` and `exe_path` (so Tauri's copied debug resource never shadows dev code)
    /// 3) Bundled Tauri `resource_dir` (release priority)
    /// 4) Sibling next to executable
    /// 5) Dev checkout fallbacks (`sidecar/.venv/bin/docuvideo-engine`, `sidecar/dist/...`)
    /// 6) `PATH` lookup for `docuvideo-engine` only
    pub fn find_trusted_binary_with_context(
        configured_path: Option<&str>,
        resource_dir: Option<&Path>,
        cwd: Option<&Path>,
        exe_path: Option<&Path>,
        prefer_dev_venv: bool,
    ) -> AppResult<PathBuf> {
        if let Some(raw) = configured_path {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                let path = PathBuf::from(trimmed);
                if !path.is_absolute() {
                    return Err(AppError::validation(
                        "Configured sidecar path must be an absolute path",
                    ));
                }
                if path
                    .components()
                    .any(|c| matches!(c, std::path::Component::ParentDir))
                {
                    return Err(AppError::validation(
                        "Configured sidecar path must not contain '..' segments",
                    ));
                }
                let file_name = path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("");
                if !is_trusted_sidecar_filename(file_name) {
                    return Err(AppError::unauthorized(format!(
                        "Refusing to execute untrusted sidecar binary '{file_name}' (expected '{TRUSTED_SIDECAR_NAME}')"
                    )));
                }
                let canonical = std::fs::canonicalize(&path).map_err(|_| {
                    AppError::sidecar_not_found(format!(
                        "Configured sidecar '{TRUSTED_SIDECAR_NAME}' not found at '{}'",
                        path.display()
                    ))
                })?;
                if !canonical.is_file() {
                    return Err(AppError::sidecar_not_found(format!(
                        "Configured sidecar path is not a file: '{}'",
                        canonical.display()
                    )));
                }
                return Ok(canonical);
            }
        }

        // In debug/dev mode, prefer the repo's live venv sidecar over any stale copied bundle.
        if prefer_dev_venv {
            if let Some(venv_bin) = find_dev_venv_binary(cwd, exe_path) {
                return Ok(venv_bin);
            }
        }

        // Bundled resource directory (Tauri onedir layout)
        if let Some(res_dir) = resource_dir {
            for rel in [
                "binaries/docuvideo-engine/docuvideo-engine",
                "docuvideo-engine/docuvideo-engine",
                "docuvideo-engine",
            ] {
                let candidate = res_dir.join(rel);
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        }

        // Sibling next to app executable (or macOS Contents/Resources fallback)
        if let Some(exe) = exe_path {
            if let Some(dir) = exe.parent() {
                for rel in [
                    TRUSTED_SIDECAR_NAME,
                    "docuvideo-engine-aarch64-apple-darwin",
                    "binaries/docuvideo-engine/docuvideo-engine",
                    "../Resources/binaries/docuvideo-engine/docuvideo-engine",
                    "../Resources/docuvideo-engine/docuvideo-engine",
                ] {
                    let candidate = dir.join(rel);
                    if candidate.is_file() {
                        return Ok(candidate);
                    }
                }
            }
        }

        // Development checkout fallbacks (walk ancestors from cwd and exe_path)
        if let Some(venv_bin) = find_dev_venv_binary(cwd, exe_path) {
            return Ok(venv_bin);
        }
        for start in [cwd, exe_path.and_then(|p| p.parent())].into_iter().flatten() {
            for ancestor in start.ancestors().take(8) {
                let candidate = ancestor.join("sidecar/dist/docuvideo-engine/docuvideo-engine");
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        }

        if let Some(found) = find_in_path(TRUSTED_SIDECAR_NAME) {
            return Ok(found);
        }

        Err(AppError::sidecar_not_found(format!(
            "Trusted sidecar '{TRUSTED_SIDECAR_NAME}' not found in settings, app resources, dev venv, or PATH"
        )))
    }

    /// Starts the sole trusted `docuvideo-engine` with strictly controlled `--port` arguments
    /// and internal auth/callback env vars. IPC MUST call this method instead of `start`.
    pub fn start_trusted(
        &self,
        configured_path: Option<&str>,
        resource_dir: Option<&Path>,
        port: u16,
        envs: &[(&str, &str)],
        log_forwarder: Option<Arc<dyn LogForwarder>>,
    ) -> AppResult<SidecarStatusInfo> {
        if port == 0 {
            return Err(AppError::validation("Sidecar port must be between 1 and 65535"));
        }
        // If we already manage a live process, avoid duplicate spawn / port check.
        if let Ok(existing) = self.status(TRUSTED_SIDECAR_NAME) {
            if existing.state == SidecarState::Running {
                return Ok(existing);
            }
        }
        // Detect pre-existing process occupying the target loopback port before spawning.
        if is_loopback_port_occupied(port) {
            if is_loopback_health_responsive(port) {
                return Err(AppError::sidecar_unavailable(format!(
                    "端口 127.0.0.1:{port} 已有正在运行的 docuvideo-engine 进程；请先停止外部进程或更换设置中的服务端口"
                )));
            }
            return Err(AppError::sidecar_unavailable(format!(
                "端口 127.0.0.1:{port} 已被无响应或冲突进程占用（可能是旧版冻结 sidecar 残余进程）。请结束占用 {port} 端口的进程或更换端口后重试"
            )));
        }

        let bin_path = Self::find_trusted_binary(configured_path, resource_dir)?;
        let port_str = port.to_string();
        let args = ["--port", port_str.as_str()];
        let status = self.start_resolved_path(
            TRUSTED_SIDECAR_NAME,
            bin_path.clone(),
            &args,
            envs,
            log_forwarder,
        )?;

        // Catch immediate crashes / exit-on-bind-error so UI gets an actionable error right away.
        std::thread::sleep(Duration::from_millis(120));
        let post = self.status(TRUSTED_SIDECAR_NAME)?;
        if post.state == SidecarState::Exited {
            return Err(AppError::sidecar_unavailable(format!(
                "Sidecar '{}' 启动后立即退出（退出码：{:?}，路径：{}）。请检查端口 {} 是否被占用或查看 Sidecar 日志",
                TRUSTED_SIDECAR_NAME,
                post.last_exit_code,
                bin_path.display(),
                port
            )));
        }

        Ok(status)
    }

    /// Starts the managed `ollama serve` subprocess (non-fatal helper).
    /// Skips spawning if already managed & running, or if `ollama` is already reachable on `ollama_port`.
    pub fn start_ollama(
        &self,
        ollama_bin_override: Option<&Path>,
        ollama_port: u16,
        envs: &[(&str, &str)],
        log_forwarder: Option<Arc<dyn LogForwarder>>,
    ) -> AppResult<SidecarStatusInfo> {
        if let Ok(existing) = self.status(TRUSTED_OLLAMA_NAME) {
            if existing.state == SidecarState::Running {
                return Ok(existing);
            }
        }
        if is_loopback_port_occupied(ollama_port) {
            return Err(AppError::sidecar_unavailable(format!(
                "Ollama 端口 127.0.0.1:{ollama_port} 已被占用，跳过重复启动"
            )));
        }
        let bin_path = match ollama_bin_override {
            Some(p) if p.is_file() => p.to_path_buf(),
            Some(p) => {
                return Err(AppError::sidecar_not_found(format!(
                    "Ollama binary not found at '{}'",
                    p.display()
                )));
            }
            None => find_ollama_binary().ok_or_else(|| {
                AppError::sidecar_not_found(
                    "未在本机找到 ollama 可执行文件（请确认已安装 Ollama；ASR/TTS 仍可正常运行）",
                )
            })?,
        };
        let status = self.start_resolved_path(
            TRUSTED_OLLAMA_NAME,
            bin_path.clone(),
            &["serve"],
            envs,
            log_forwarder,
        )?;
        std::thread::sleep(Duration::from_millis(80));
        let post = self.status(TRUSTED_OLLAMA_NAME)?;
        if post.state == SidecarState::Exited {
            return Err(AppError::sidecar_unavailable(format!(
                "Ollama 启动后立即退出（退出码：{:?}，路径：{}）",
                post.last_exit_code,
                bin_path.display()
            )));
        }
        Ok(status)
    }

    /// Starts the managed `docuvideo-engine bridge --port <bridge_port>` subprocess (non-fatal helper).
    pub fn start_bridge(
        &self,
        configured_engine_path: Option<&str>,
        resource_dir: Option<&Path>,
        bridge_port: u16,
        envs: &[(&str, &str)],
        log_forwarder: Option<Arc<dyn LogForwarder>>,
    ) -> AppResult<SidecarStatusInfo> {
        if bridge_port == 0 {
            return Err(AppError::validation("Bridge port must be between 1 and 65535"));
        }
        if let Ok(existing) = self.status(TRUSTED_BRIDGE_NAME) {
            if existing.state == SidecarState::Running {
                return Ok(existing);
            }
        }
        if is_loopback_port_occupied(bridge_port) {
            return Err(AppError::sidecar_unavailable(format!(
                "推理桥端口 127.0.0.1:{bridge_port} 已被占用，跳过重复启动"
            )));
        }
        let bin_path = Self::find_trusted_binary(configured_engine_path, resource_dir)?;
        let port_str = bridge_port.to_string();
        let args = ["bridge", "--port", port_str.as_str()];
        let status = self.start_resolved_path(
            TRUSTED_BRIDGE_NAME,
            bin_path.clone(),
            &args,
            envs,
            log_forwarder,
        )?;
        std::thread::sleep(Duration::from_millis(80));
        let post = self.status(TRUSTED_BRIDGE_NAME)?;
        if post.state == SidecarState::Exited {
            return Err(AppError::sidecar_unavailable(format!(
                "推理桥 bridge 启动后立即退出（退出码：{:?}，路径：{}）",
                post.last_exit_code,
                bin_path.display()
            )));
        }
        Ok(status)
    }

    /// Starts the full managed runtime stack in order: Ollama -> bridge -> engine.
    /// Failures in Ollama or bridge are logged and NEVER block starting the engine (ASR/TTS remain usable).
    #[allow(clippy::too_many_arguments)]
    pub fn start_runtime_stack(
        &self,
        configured_engine_path: Option<&str>,
        resource_dir: Option<&Path>,
        ollama_bin_override: Option<&Path>,
        ollama_port: u16,
        ollama_envs: &[(&str, &str)],
        bridge_port: u16,
        bridge_envs: &[(&str, &str)],
        engine_port: u16,
        engine_envs: &[(&str, &str)],
        log_forwarder: Option<Arc<dyn LogForwarder>>,
    ) -> AppResult<SidecarStatusInfo> {
        if let Err(err) = self.start_ollama(
            ollama_bin_override,
            ollama_port,
            ollama_envs,
            log_forwarder.clone(),
        ) {
            emit_manager_log(
                &log_forwarder,
                TRUSTED_OLLAMA_NAME,
                format!("Ollama 未启动（不阻塞引擎，ASR/TTS 仍可用）：{}", err.message),
            );
        }

        if let Err(err) = self.start_bridge(
            configured_engine_path,
            resource_dir,
            bridge_port,
            bridge_envs,
            log_forwarder.clone(),
        ) {
            emit_manager_log(
                &log_forwarder,
                TRUSTED_BRIDGE_NAME,
                format!("推理桥未启动（不阻塞引擎，ASR/TTS 仍可用）：{}", err.message),
            );
        }

        self.start_trusted(
            configured_engine_path,
            resource_dir,
            engine_port,
            engine_envs,
            log_forwarder,
        )
    }

    /// Spawns a managed sidecar process with optional args, env vars (e.g. `DOCUVIDEO_CALLBACK_URL`,
    /// `DOCUVIDEO_CALLBACK_TOKEN`), and piped stdout/stderr log forwarding.
    /// NOTE: Internal / unit-test API only. Never forward IPC-supplied `name`/`args` here.
    pub fn start(
        &self,
        name: &str,
        configured_path: Option<&str>,
        args: &[&str],
        envs: &[(&str, &str)],
        log_forwarder: Option<Arc<dyn LogForwarder>>,
    ) -> AppResult<SidecarStatusInfo> {
        let bin_path = Self::find_binary(name, configured_path)?;
        self.start_resolved_path(name, bin_path, args, envs, log_forwarder)
    }

    fn start_resolved_path(
        &self,
        name: &str,
        bin_path: PathBuf,
        args: &[&str],
        envs: &[(&str, &str)],
        log_forwarder: Option<Arc<dyn LogForwarder>>,
    ) -> AppResult<SidecarStatusInfo> {

        let mut guard = self
            .processes
            .lock()
            .map_err(|_| AppError::internal("SidecarManager mutex poisoned"))?;

        if let Some(existing) = guard.get_mut(name) {
            if let Some(child) = existing.child.as_mut() {
                if child.try_wait()?.is_none() {
                    return Ok(SidecarStatusInfo {
                        name: name.to_string(),
                        binary_path: Some(existing.binary_path.display().to_string()),
                        state: SidecarState::Running,
                        pid: Some(child.id()),
                        started_at: Some(existing.started_at.clone()),
                        last_exit_code: None,
                    });
                }
            }
        }

        let mut cmd = Command::new(&bin_path);
        cmd.args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let has_piper_env = envs.iter().any(|(k, _)| *k == "DOCUVIDEO_PIPER_BIN");
        if !has_piper_env && name == TRUSTED_SIDECAR_NAME {
            if let Some(bin_dir) = bin_path.parent() {
                let sibling_piper = bin_dir.join("piper");
                if sibling_piper.is_file() {
                    cmd.env("DOCUVIDEO_PIPER_BIN", sibling_piper);
                }
            }
        }
        for (k, v) in envs {
            cmd.env(k, v);
        }

        let mut child = cmd.spawn().map_err(|e| {
            AppError::io(format!(
                "Failed to spawn sidecar '{name}' at '{}': {e}",
                bin_path.display()
            ))
        })?;

        if let Some(forwarder) = log_forwarder {
            if let Some(stdout) = child.stdout.take() {
                spawn_log_reader(name.to_string(), "stdout", stdout, forwarder.clone());
            }
            if let Some(stderr) = child.stderr.take() {
                spawn_log_reader(name.to_string(), "stderr", stderr, forwarder);
            }
        }

        let pid = child.id();
        let started_at = now_iso8601();
        guard.insert(
            name.to_string(),
            ManagedSidecar {
                binary_path: bin_path.clone(),
                child: Some(child),
                started_at: started_at.clone(),
                last_exit_code: None,
            },
        );

        Ok(SidecarStatusInfo {
            name: name.to_string(),
            binary_path: Some(bin_path.display().to_string()),
            state: SidecarState::Running,
            pid: Some(pid),
            started_at: Some(started_at),
            last_exit_code: None,
        })
    }

    /// Stops a named sidecar process cleanly (kill + wait).
    pub fn stop(&self, name: &str) -> AppResult<SidecarStatusInfo> {
        let mut guard = self
            .processes
            .lock()
            .map_err(|_| AppError::internal("SidecarManager mutex poisoned"))?;

        let Some(entry) = guard.get_mut(name) else {
            return Ok(SidecarStatusInfo {
                name: name.to_string(),
                binary_path: None,
                state: SidecarState::Stopped,
                pid: None,
                started_at: None,
                last_exit_code: None,
            });
        };

        if let Some(mut child) = entry.child.take() {
            let _ = child.kill();
            if let Ok(status) = child.wait() {
                entry.last_exit_code = status.code();
            }
        }

        Ok(SidecarStatusInfo {
            name: name.to_string(),
            binary_path: Some(entry.binary_path.display().to_string()),
            state: SidecarState::Stopped,
            pid: None,
            started_at: Some(entry.started_at.clone()),
            last_exit_code: entry.last_exit_code,
        })
    }

    /// Stops all managed sidecar processes (invoked on desktop app exit).
    pub fn stop_all(&self) {
        if let Ok(mut guard) = self.processes.lock() {
            for entry in guard.values_mut() {
                if let Some(mut child) = entry.child.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }
    }

    /// Queries the live process state of a managed sidecar.
    pub fn status(&self, name: &str) -> AppResult<SidecarStatusInfo> {
        let mut guard = self
            .processes
            .lock()
            .map_err(|_| AppError::internal("SidecarManager mutex poisoned"))?;

        let Some(entry) = guard.get_mut(name) else {
            return Ok(SidecarStatusInfo {
                name: name.to_string(),
                binary_path: None,
                state: SidecarState::Stopped,
                pid: None,
                started_at: None,
                last_exit_code: None,
            });
        };

        if let Some(child) = entry.child.as_mut() {
            match child.try_wait()? {
                None => Ok(SidecarStatusInfo {
                    name: name.to_string(),
                    binary_path: Some(entry.binary_path.display().to_string()),
                    state: SidecarState::Running,
                    pid: Some(child.id()),
                    started_at: Some(entry.started_at.clone()),
                    last_exit_code: None,
                }),
                Some(exit_status) => {
                    entry.last_exit_code = exit_status.code();
                    entry.child = None;
                    Ok(SidecarStatusInfo {
                        name: name.to_string(),
                        binary_path: Some(entry.binary_path.display().to_string()),
                        state: SidecarState::Exited,
                        pid: None,
                        started_at: Some(entry.started_at.clone()),
                        last_exit_code: entry.last_exit_code,
                    })
                }
            }
        } else {
            Ok(SidecarStatusInfo {
                name: name.to_string(),
                binary_path: Some(entry.binary_path.display().to_string()),
                state: SidecarState::Stopped,
                pid: None,
                started_at: Some(entry.started_at.clone()),
                last_exit_code: entry.last_exit_code,
            })
        }
    }

    /// Lightweight process liveness check against the local Python sidecar `GET {base_url}/health`.
    /// Validates loopback URL, disables redirects/proxies, validates JSON contract fields, and
    /// distinguishes engine health from model readiness (RV-04 / D11).
    pub async fn health_check(base_url: &str, timeout_ms: u64) -> AppResult<SidecarHealth> {
        let base = base_url.trim().trim_end_matches('/');
        crate::repo::validate_loopback_http_url(base, "Sidecar base URL")?;

        let url = format!("{base}/health");
        let client = reqwest::Client::builder()
            .timeout(Duration::from_millis(timeout_ms.max(200)))
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| AppError::internal(format!("Failed to build HTTP client: {e}")))?;

        let started = std::time::Instant::now();
        let resp = client.get(&url).send().await.map_err(|e| {
            let hint = if e.is_timeout() {
                "（端口响应超时，可能被旧进程卡死或正在高负载运行）"
            } else if e.is_connect() {
                "（连接被拒绝，服务可能尚未启动或已退出）"
            } else {
                ""
            };
            AppError::sidecar_unavailable(format!(
                "Python sidecar unreachable at {url}{hint}: {e}"
            ))
        })?;
        let latency_ms = started.elapsed().as_millis() as u64;
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();

        if status.is_redirection() {
            return Err(AppError::sidecar_unavailable(format!(
                "Python sidecar health check unexpectedly redirected (HTTP {})",
                status.as_u16()
            )));
        }

        if !status.is_success() {
            return Err(AppError::sidecar_unavailable(format!(
                "Python sidecar health check returned HTTP {}: {}",
                status.as_u16(),
                body.trim()
            )));
        }

        let payload: serde_json::Value = serde_json::from_str(&body).map_err(|e| {
            AppError::sidecar_unavailable(format!(
                "Python sidecar returned invalid health JSON: {e}"
            ))
        })?;

        let health_status = payload
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if health_status != "ok" {
            return Err(AppError::sidecar_unavailable(format!(
                "Python sidecar reported unhealthy status '{health_status}'"
            )));
        }

        let version = payload
            .get("version")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        if version.is_none() {
            return Err(AppError::sidecar_unavailable(
                "Python sidecar health payload missing required 'version' field",
            ));
        }

        let ffmpeg_ok = payload
            .get("ffmpegOk")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let models_obj = payload.get("models").and_then(|v| v.as_object());
        let role_ready = |flat_key: &str, nested_key: &str| -> Option<bool> {
            payload
                .get(flat_key)
                .and_then(|v| v.as_bool())
                .or_else(|| {
                    models_obj
                        .and_then(|m| m.get(nested_key))
                        .and_then(|r| r.get("available"))
                        .and_then(|v| v.as_bool())
                })
        };
        let vlm_ready = role_ready("vlmReady", "vlm");
        let llm_ready = role_ready("llmReady", "llm");
        let tts_ready = role_ready("ttsReady", "tts");
        let asr_ready = role_ready("asrReady", "asr");
        let models_ready = payload
            .get("modelsReady")
            .and_then(|v| v.as_bool())
            .unwrap_or_else(|| {
                models_obj.is_some()
                    && [vlm_ready, llm_ready, asr_ready, tts_ready]
                        .into_iter()
                        .all(|opt| opt == Some(true))
            });

        let message = if !ffmpeg_ok {
            "引擎在线，但未检测到 FFmpeg".to_string()
        } else if !models_ready {
            "引擎与 FFmpeg 就绪（本地模型尚未全部就绪）".to_string()
        } else {
            "Python sidecar 健康，FFmpeg 与模型就绪".to_string()
        };

        let cloud_obj = payload.get("cloud").and_then(|v| v.as_object());
        let cloud_enabled = cloud_obj
            .and_then(|c| c.get("enabled"))
            .and_then(|v| v.as_bool());
        let cloud_configured = cloud_obj
            .and_then(|c| c.get("configured"))
            .and_then(|v| v.as_bool());
        let cloud_available = cloud_obj
            .and_then(|c| c.get("available"))
            .and_then(|v| v.as_bool());

        Ok(SidecarHealth {
            endpoint: url,
            healthy: true,
            version,
            ffmpeg_ok,
            models_ready,
            vlm_ready,
            llm_ready,
            tts_ready,
            asr_ready,
            ollama: None,
            bridge: None,
            cloud_enabled,
            cloud_configured,
            cloud_available,
            latency_ms,
            payload,
            message,
        })
    }

    /// Probes managed Ollama (`GET {ollama_url}/api/tags`) for runtime health UI.
    pub async fn probe_ollama_health(
        &self,
        ollama_url: &str,
        timeout_ms: u64,
    ) -> RuntimeServiceStatus {
        let base = ollama_url.trim().trim_end_matches('/');
        let endpoint = format!("{base}/api/tags");
        let st = self.status(TRUSTED_OLLAMA_NAME).ok();
        let state = st.as_ref().map(|s| s.state).unwrap_or(SidecarState::Stopped);
        let pid = st.as_ref().and_then(|s| s.pid);

        let Ok(client) = reqwest::Client::builder()
            .timeout(Duration::from_millis(timeout_ms.max(200)))
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
        else {
            return RuntimeServiceStatus {
                name: TRUSTED_OLLAMA_NAME.to_string(),
                endpoint,
                state,
                pid,
                reachable: false,
                healthy: false,
                latency_ms: 0,
                models: Vec::new(),
                message: "无法创建 HTTP 客户端".to_string(),
            };
        };

        let started = std::time::Instant::now();
        match client.get(&endpoint).send().await {
            Ok(resp) => {
                let latency_ms = started.elapsed().as_millis() as u64;
                if !resp.status().is_success() {
                    return RuntimeServiceStatus {
                        name: TRUSTED_OLLAMA_NAME.to_string(),
                        endpoint,
                        state,
                        pid,
                        reachable: true,
                        healthy: false,
                        latency_ms,
                        models: Vec::new(),
                        message: format!("Ollama 返回 HTTP {}", resp.status().as_u16()),
                    };
                }
                let body: serde_json::Value = resp.json().await.unwrap_or(serde_json::Value::Null);
                let models: Vec<String> = body
                    .get("models")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|m| m.get("name").and_then(|n| n.as_str()).map(|s| s.to_string()))
                            .collect()
                    })
                    .unwrap_or_default();
                let msg = if models.is_empty() {
                    "Ollama 在线（未导入模型标签）".to_string()
                } else {
                    format!("Ollama 在线（{} 个模型）", models.len())
                };
                RuntimeServiceStatus {
                    name: TRUSTED_OLLAMA_NAME.to_string(),
                    endpoint,
                    state,
                    pid,
                    reachable: true,
                    healthy: true,
                    latency_ms,
                    models,
                    message: msg,
                }
            }
            Err(err) => {
                let msg = if find_ollama_binary().is_none() && state == SidecarState::Stopped {
                    "未检测到本机 ollama 可执行文件".to_string()
                } else if err.is_timeout() {
                    "Ollama 响应超时".to_string()
                } else {
                    format!("Ollama 不可达：{err}")
                };
                RuntimeServiceStatus {
                    name: TRUSTED_OLLAMA_NAME.to_string(),
                    endpoint,
                    state,
                    pid,
                    reachable: false,
                    healthy: false,
                    latency_ms: started.elapsed().as_millis() as u64,
                    models: Vec::new(),
                    message: msg,
                }
            }
        }
    }

    /// Probes managed inference bridge (`GET {bridge_url}/health`) for runtime health UI.
    pub async fn probe_bridge_health(
        &self,
        bridge_url: &str,
        timeout_ms: u64,
    ) -> RuntimeServiceStatus {
        let base = bridge_url
            .trim()
            .trim_end_matches('/')
            .trim_end_matches("/infer")
            .trim_end_matches('/');
        let endpoint = format!("{base}/health");
        let st = self.status(TRUSTED_BRIDGE_NAME).ok();
        let state = st.as_ref().map(|s| s.state).unwrap_or(SidecarState::Stopped);
        let pid = st.as_ref().and_then(|s| s.pid);

        let Ok(client) = reqwest::Client::builder()
            .timeout(Duration::from_millis(timeout_ms.max(200)))
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
        else {
            return RuntimeServiceStatus {
                name: TRUSTED_BRIDGE_NAME.to_string(),
                endpoint,
                state,
                pid,
                reachable: false,
                healthy: false,
                latency_ms: 0,
                models: Vec::new(),
                message: "无法创建 HTTP 客户端".to_string(),
            };
        };

        let started = std::time::Instant::now();
        match client.get(&endpoint).send().await {
            Ok(resp) => {
                let latency_ms = started.elapsed().as_millis() as u64;
                if !resp.status().is_success() {
                    return RuntimeServiceStatus {
                        name: TRUSTED_BRIDGE_NAME.to_string(),
                        endpoint,
                        state,
                        pid,
                        reachable: true,
                        healthy: false,
                        latency_ms,
                        models: Vec::new(),
                        message: format!("推理桥返回 HTTP {}", resp.status().as_u16()),
                    };
                }
                let body: serde_json::Value = resp.json().await.unwrap_or(serde_json::Value::Null);
                let models: Vec<String> = body
                    .get("installedModels")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|m| m.as_str().map(|s| s.to_string()))
                            .collect()
                    })
                    .unwrap_or_default();
                let msg = if models.is_empty() {
                    "推理桥在线（未检测到已导入模型）".to_string()
                } else {
                    format!("推理桥在线（{} 个可用模型）", models.len())
                };
                RuntimeServiceStatus {
                    name: TRUSTED_BRIDGE_NAME.to_string(),
                    endpoint,
                    state,
                    pid,
                    reachable: true,
                    healthy: true,
                    latency_ms,
                    models,
                    message: msg,
                }
            }
            Err(err) => {
                let msg = if err.is_timeout() {
                    "推理桥响应超时".to_string()
                } else {
                    format!("推理桥不可达：{err}")
                };
                RuntimeServiceStatus {
                    name: TRUSTED_BRIDGE_NAME.to_string(),
                    endpoint,
                    state,
                    pid,
                    reachable: false,
                    healthy: false,
                    latency_ms: started.elapsed().as_millis() as u64,
                    models: Vec::new(),
                    message: msg,
                }
            }
        }
    }
}

fn is_trusted_sidecar_filename(name: &str) -> bool {
    name == TRUSTED_SIDECAR_NAME || name.starts_with("docuvideo-engine-")
}

fn emit_manager_log(
    log_forwarder: &Option<Arc<dyn LogForwarder>>,
    name: &str,
    line: String,
) {
    tracing::warn!("[{name}] {line}");
    if let Some(ref forwarder) = log_forwarder {
        forwarder.forward(&SidecarLogEvent {
            name: name.to_string(),
            stream: "stderr".to_string(),
            line,
            timestamp: now_iso8601(),
        });
    }
}

/// Locates the `ollama` binary on `PATH` or standard macOS install locations.
pub fn find_ollama_binary() -> Option<PathBuf> {
    if let Some(found) = find_in_path("ollama") {
        return Some(found);
    }
    for candidate in [
        "/opt/homebrew/bin/ollama",
        "/usr/local/bin/ollama",
        "/Applications/Ollama.app/Contents/Resources/ollama",
    ] {
        let path = PathBuf::from(candidate);
        if path.is_file() {
            return Some(path);
        }
    }
    None
}

/// Walks up ancestor directories from `cwd` and `exe_path` to find the repository's
/// `sidecar/.venv/bin/docuvideo-engine` executable.
pub fn find_dev_venv_binary(cwd: Option<&Path>, exe_path: Option<&Path>) -> Option<PathBuf> {
    let mut starts: Vec<&Path> = Vec::with_capacity(2);
    if let Some(c) = cwd {
        starts.push(c);
    }
    if let Some(parent) = exe_path.and_then(|p| p.parent()) {
        starts.push(parent);
    }
    for start in starts {
        for ancestor in start.ancestors().take(8) {
            let candidate = ancestor.join("sidecar/.venv/bin/docuvideo-engine");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Returns true if something is currently accepting TCP connections on `127.0.0.1:{port}`.
pub fn is_loopback_port_occupied(port: u16) -> bool {
    use std::net::{SocketAddr, TcpStream};
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok()
}

/// Performs a quick synchronous HTTP/1.0 probe against `GET /health` to distinguish a healthy
/// external docuvideo-engine from a hung/conflicting process holding the port.
fn is_loopback_health_responsive(port: u16) -> bool {
    use std::io::{Read, Write};
    use std::net::{SocketAddr, TcpStream};
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(250)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(250)));
    let req = format!(
        "GET /health HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 512];
    let Ok(n) = stream.read(&mut buf) else {
        return false;
    };
    let resp = String::from_utf8_lossy(&buf[..n]);
    resp.contains("200") && resp.contains("docuvideo-engine")
}

fn spawn_log_reader<R: std::io::Read + Send + 'static>(
    name: String,
    stream: &'static str,
    reader: R,
    forwarder: Arc<dyn LogForwarder>,
) {
    std::thread::spawn(move || {
        let buf = BufReader::new(reader);
        for line in buf.lines().map_while(Result::ok) {
            let safe_line = redact_sensitive_line(&line);
            forwarder.forward(&SidecarLogEvent {
                name: name.clone(),
                stream: stream.to_string(),
                line: safe_line,
                timestamp: now_iso8601(),
            });
        }
    });
}

fn redact_sensitive_line(line: &str) -> String {
    if line.contains("X-Internal-Token")
        || line.contains("DOCUVIDEO_CALLBACK_TOKEN")
        || line.contains("DOCUVIDEO_TOKEN")
    {
        return "[redacted sensitive header/token log]".to_string();
    }
    line.to_string()
}

fn find_in_path(binary: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(binary);
        if is_file(&candidate) {
            return Some(candidate);
        }
    }
    None
}

fn is_file(path: &Path) -> bool {
    path.is_file()
}
