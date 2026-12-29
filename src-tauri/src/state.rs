use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use crate::backup::BackupService;
use crate::callback::{CallbackEndpointInfo, CallbackEndpointPublicInfo, InternalCallbackServer};
use crate::error::AppResult;
use crate::executor::TaskExecutor;
use crate::file_picker::FilePicker;
use crate::model_manager::{
    build_bridge_env_vars, build_ollama_env_vars, build_sidecar_env_vars, resolve_bridge_endpoint,
    resolve_models_root, ModelManager, DEFAULT_OLLAMA_HOST, DEFAULT_OLLAMA_PORT, DEFAULT_OLLAMA_URL,
};
use crate::repo::Repository;
use crate::secrets::SecretService;
use crate::sidecar::{
    LogForwarder, SidecarLogEvent, SidecarManager, SidecarState, SidecarStatusInfo,
    TRUSTED_SIDECAR_NAME,
};
use crate::tasks::TaskService;
use crate::time_util::now_iso8601;

/// Shared desktop application state managed by Tauri.
pub struct AppState {
    pub data_dir: PathBuf,
    pub resource_dir: Option<PathBuf>,
    pub repo: Repository,
    pub tasks: TaskService,
    pub executor: TaskExecutor,
    pub backups: BackupService,
    pub secrets: SecretService,
    pub sidecar: SidecarManager,
    pub model_manager: ModelManager,
    pub log_forwarder: Option<Arc<dyn LogForwarder>>,
    pub callback_info: Mutex<Option<CallbackEndpointInfo>>,
    pub callback_server: Mutex<Option<InternalCallbackServer>>,
    pub file_picker: Mutex<Option<Arc<dyn FilePicker>>>,
}

impl AppState {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        data_dir: PathBuf,
        resource_dir: Option<PathBuf>,
        repo: Repository,
        tasks: TaskService,
        executor: TaskExecutor,
        backups: BackupService,
        secrets: SecretService,
        sidecar: SidecarManager,
        model_manager: ModelManager,
        log_forwarder: Option<Arc<dyn LogForwarder>>,
    ) -> Self {
        Self {
            data_dir,
            resource_dir,
            repo,
            tasks,
            executor,
            backups,
            secrets,
            sidecar,
            model_manager,
            log_forwarder,
            callback_info: Mutex::new(None),
            callback_server: Mutex::new(None),
            file_picker: Mutex::new(None),
        }
    }

    pub fn set_file_picker(&self, picker: Arc<dyn FilePicker>) {
        if let Ok(mut guard) = self.file_picker.lock() {
            *guard = Some(picker);
        }
    }

    pub fn get_file_picker(&self) -> Option<Arc<dyn FilePicker>> {
        self.file_picker.lock().ok().and_then(|g| g.clone())
    }

    pub fn set_callback_server(&self, server: InternalCallbackServer) {
        let info = server.info.clone();
        self.executor.set_token(info.token.clone());
        if let Ok(mut guard) = self.callback_info.lock() {
            *guard = Some(info);
        }
        if let Ok(mut guard) = self.callback_server.lock() {
            *guard = Some(server);
        }
    }

    /// Internal native-only accessor (includes token for spawning the trusted sidecar).
    pub fn get_callback_info(&self) -> Option<CallbackEndpointInfo> {
        self.callback_info.lock().ok().and_then(|g| g.clone())
    }

    /// IPC-safe accessor that strips the internal callback token.
    pub fn get_public_callback_info(&self) -> Option<CallbackEndpointPublicInfo> {
        self.callback_info
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(CallbackEndpointPublicInfo::from))
    }

    /// Starts the managed runtime stack (`ollama` -> `bridge` -> `docuvideo-engine`) with unified
    /// model directory and callback env vars. Failures in Ollama or bridge are logged and do NOT
    /// block the engine.
    pub fn try_start_sidecar(&self) -> AppResult<SidecarStatusInfo> {
        let settings = self.repo.get_settings()?;
        let cb_info = self.get_callback_info();
        let models_root = resolve_models_root(&self.data_dir, &settings);
        let (bridge_base, bridge_port) = resolve_bridge_endpoint(&settings);
        let _ = bridge_base;

        let ollama_pairs = build_ollama_env_vars(&self.data_dir, &models_root, DEFAULT_OLLAMA_HOST);
        let ollama_refs: Vec<(&str, &str)> = ollama_pairs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();

        let bridge_pairs = build_bridge_env_vars(
            &self.data_dir,
            &settings,
            DEFAULT_OLLAMA_URL,
            cb_info.as_ref(),
        );
        let bridge_refs: Vec<(&str, &str)> = bridge_pairs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();

        let engine_pairs = build_sidecar_env_vars(&self.data_dir, &settings, cb_info.as_ref());
        let engine_refs: Vec<(&str, &str)> = engine_pairs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();

        self.sidecar.start_runtime_stack(
            settings.sidecar_binary_path.as_deref(),
            self.resource_dir.as_deref(),
            None,
            DEFAULT_OLLAMA_PORT,
            &ollama_refs,
            bridge_port,
            &bridge_refs,
            settings.local_service_port,
            &engine_refs,
            self.log_forwarder.clone(),
        )
    }

    /// Best-effort sidecar auto-start invoked on desktop app startup.
    /// Never fails or blocks window initialization; logs failure and leaves status `stopped`.
    pub fn auto_start_sidecar_on_startup(&self) -> SidecarStatusInfo {
        match self.try_start_sidecar() {
            Ok(status) => status,
            Err(err) => {
                let msg = format!(
                    "Auto-start sidecar skipped ({:?}): {}",
                    err.code, err.message
                );
                tracing::warn!("{msg}");
                if let Some(ref forwarder) = self.log_forwarder {
                    forwarder.forward(&SidecarLogEvent {
                        name: TRUSTED_SIDECAR_NAME.to_string(),
                        stream: "stderr".to_string(),
                        line: msg,
                        timestamp: now_iso8601(),
                    });
                }
                self.sidecar
                    .status(TRUSTED_SIDECAR_NAME)
                    .unwrap_or(SidecarStatusInfo {
                        name: TRUSTED_SIDECAR_NAME.to_string(),
                        binary_path: None,
                        state: SidecarState::Stopped,
                        pid: None,
                        started_at: None,
                        last_exit_code: None,
                    })
            }
        }
    }

    pub fn shutdown(&self) {
        self.sidecar.stop_all();
        if let Ok(mut guard) = self.callback_server.lock() {
            if let Some(srv) = guard.take() {
                srv.shutdown();
            }
        }
    }
}
