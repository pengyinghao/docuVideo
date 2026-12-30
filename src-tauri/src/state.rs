use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::backup::BackupService;
use crate::callback::{CallbackEndpointInfo, CallbackEndpointPublicInfo, InternalCallbackServer};
use crate::error::AppResult;
use crate::executor::TaskExecutor;
use crate::file_picker::FilePicker;
use crate::model_manager::{
    build_bridge_env_vars_with_models, build_ollama_env_vars, build_sidecar_env_vars_with_models,
    resolve_bridge_endpoint, resolve_models_root, ModelManager, StorageSummary,
    DEFAULT_OLLAMA_HOST, DEFAULT_OLLAMA_PORT, DEFAULT_OLLAMA_URL,
};
use crate::repo::Repository;
use crate::secrets::SecretService;
use crate::sidecar::{
    LogForwarder, SidecarLogEvent, SidecarManager, SidecarState, SidecarStatusInfo,
    TRUSTED_SIDECAR_NAME,
};
use crate::tasks::TaskService;
use crate::time_util::now_iso8601;

/// Short TTL for caching filesystem storage summary scans (`tmp/`, `cache/`, `models/`).
pub const STORAGE_SUMMARY_CACHE_TTL: Duration = Duration::from_secs(4);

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
    pub quota_cache: Mutex<Option<crate::quotas::QuotaCacheEntry>>,
    pub storage_summary_cache: Mutex<Option<(Instant, StorageSummary)>>,
    shutting_down: AtomicBool,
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
            quota_cache: Mutex::new(None),
            storage_summary_cache: Mutex::new(None),
            shutting_down: AtomicBool::new(false),
        }
    }

    pub fn invalidate_storage_summary_cache(&self) {
        if let Ok(mut guard) = self.storage_summary_cache.lock() {
            *guard = None;
        }
    }

    pub fn is_shutting_down(&self) -> bool {
        self.shutting_down.load(Ordering::SeqCst)
    }

    pub fn set_file_picker(&self, picker: Arc<dyn FilePicker>) {
        if let Ok(mut guard) = self.file_picker.lock() {
            *guard = Some(picker);
        }
    }

    pub fn get_file_picker(&self) -> Option<Arc<dyn FilePicker>> {
        self.file_picker.lock().ok().and_then(|g| g.clone())
    }

    /// Returns true iff OpenAI-compatible cloud fallback is explicitly enabled, URL + model are set,
    /// and the API key exists in OS keychain. Never returns or logs the secret value.
    pub fn is_cloud_fallback_active(&self) -> bool {
        let Ok(settings) = self.repo.get_settings() else {
            return false;
        };
        if !settings.cloud_api_enabled {
            return false;
        }
        let has_url = settings
            .cloud_api_base_url
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        let has_model = settings
            .cloud_api_model
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        if !has_url || !has_model {
            return false;
        }
        self.secrets
            .get_secret_info(crate::cloud_api::CLOUD_API_SECRET_KEY)
            .map(|i| i.exists)
            .unwrap_or(false)
    }

    /// Refreshes the cached cloud fallback flag on `TaskExecutor` so sidecar payloads stay aligned.
    pub fn refresh_cloud_fallback_flag(&self) -> bool {
        let active = self.is_cloud_fallback_active();
        self.executor.set_cloud_fallback_active(active);
        active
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

        let catalog = self.model_manager.effective_catalog_for_env(&settings);
        let mut bridge_pairs = build_bridge_env_vars_with_models(
            &self.data_dir,
            &settings,
            DEFAULT_OLLAMA_URL,
            cb_info.as_ref(),
            &catalog,
        );
        let mut engine_pairs = build_sidecar_env_vars_with_models(
            &self.data_dir,
            &settings,
            cb_info.as_ref(),
            &catalog,
        );

        // Inject OpenAI-compatible cloud fallback env vars ONLY when explicitly enabled
        // and baseUrl + model + OS Keychain key are all present. Never logged or stored in SQLite.
        if settings.cloud_api_enabled {
            let cloud_key = self
                .secrets
                .get_secret_plaintext_internal(crate::cloud_api::CLOUD_API_SECRET_KEY)
                .ok()
                .flatten();
            let cloud_env =
                crate::cloud_api::build_cloud_env_vars(&settings, cloud_key.as_deref());
            if !cloud_env.is_empty() {
                bridge_pairs.extend(cloud_env.clone());
                engine_pairs.extend(cloud_env);
            }
        }

        let bridge_refs: Vec<(&str, &str)> = bridge_pairs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();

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

    /// Best-effort sidecar auto-start invoked on desktop app startup (off main thread).
    /// Never fails or blocks window initialization; logs failure and leaves status `stopped`.
    pub fn auto_start_sidecar_on_startup(&self) -> SidecarStatusInfo {
        if self.is_shutting_down() {
            return SidecarStatusInfo {
                name: TRUSTED_SIDECAR_NAME.to_string(),
                binary_path: None,
                state: SidecarState::Stopped,
                pid: None,
                started_at: None,
                last_exit_code: None,
            };
        }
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
        self.shutting_down.store(true, Ordering::SeqCst);
        self.sidecar.stop_all();
        if let Ok(mut guard) = self.callback_server.lock() {
            if let Some(srv) = guard.take() {
                srv.shutdown();
            }
        }
    }
}
