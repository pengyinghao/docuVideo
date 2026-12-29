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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarHealth {
    pub endpoint: String,
    pub healthy: bool,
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

pub struct TauriLogForwarder {
    app: tauri::AppHandle,
}

impl TauriLogForwarder {
    pub fn new(app: tauri::AppHandle) -> Self {
        Self { app }
    }
}

impl LogForwarder for TauriLogForwarder {
    fn forward(&self, event: &SidecarLogEvent) {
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

    /// Spawns a managed sidecar process with optional args, env vars (e.g. `DOCUVIDEO_CALLBACK_URL`,
    /// `DOCUVIDEO_CALLBACK_TOKEN`), and piped stdout/stderr log forwarding.
    pub fn start(
        &self,
        name: &str,
        configured_path: Option<&str>,
        args: &[&str],
        envs: &[(&str, &str)],
        log_forwarder: Option<Arc<dyn LogForwarder>>,
    ) -> AppResult<SidecarStatusInfo> {
        let bin_path = Self::find_binary(name, configured_path)?;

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
    /// Only checks sidecar health (never invokes VLM/LLM/TTS endpoints from Rust).
    pub async fn health_check(base_url: &str, timeout_ms: u64) -> AppResult<SidecarHealth> {
        let base = base_url.trim().trim_end_matches('/');
        if base.is_empty() {
            return Err(AppError::validation("Sidecar base URL cannot be empty"));
        }
        let url = format!("{base}/health");
        let client = reqwest::Client::builder()
            .timeout(Duration::from_millis(timeout_ms.max(200)))
            .no_proxy()
            .build()
            .map_err(|e| AppError::internal(format!("Failed to build HTTP client: {e}")))?;

        let started = std::time::Instant::now();
        let resp = client.get(&url).send().await.map_err(|e| {
            AppError::sidecar_unavailable(format!("Python sidecar unreachable at {url}: {e}"))
        })?;
        let latency_ms = started.elapsed().as_millis() as u64;
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();

        if !status.is_success() {
            return Err(AppError::sidecar_unavailable(format!(
                "Python sidecar health check returned HTTP {}: {}",
                status.as_u16(),
                body.trim()
            )));
        }

        let payload: serde_json::Value =
            serde_json::from_str(&body).unwrap_or_else(|_| serde_json::json!({ "raw": body }));
        Ok(SidecarHealth {
            endpoint: url,
            healthy: true,
            latency_ms,
            payload,
            message: "Python sidecar healthy".to_string(),
        })
    }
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
            forwarder.forward(&SidecarLogEvent {
                name: name.clone(),
                stream: stream.to_string(),
                line,
                timestamp: now_iso8601(),
            });
        }
    });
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
