use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use crate::backup::BackupService;
use crate::callback::{CallbackEndpointInfo, InternalCallbackServer};
use crate::repo::Repository;
use crate::secrets::SecretService;
use crate::sidecar::{LogForwarder, SidecarManager};
use crate::tasks::TaskService;

/// Shared desktop application state managed by Tauri.
pub struct AppState {
    pub data_dir: PathBuf,
    pub repo: Repository,
    pub tasks: TaskService,
    pub backups: BackupService,
    pub secrets: SecretService,
    pub sidecar: SidecarManager,
    pub log_forwarder: Option<Arc<dyn LogForwarder>>,
    pub callback_info: Mutex<Option<CallbackEndpointInfo>>,
    pub callback_server: Mutex<Option<InternalCallbackServer>>,
}

impl AppState {
    pub fn new(
        data_dir: PathBuf,
        repo: Repository,
        tasks: TaskService,
        backups: BackupService,
        secrets: SecretService,
        sidecar: SidecarManager,
        log_forwarder: Option<Arc<dyn LogForwarder>>,
    ) -> Self {
        Self {
            data_dir,
            repo,
            tasks,
            backups,
            secrets,
            sidecar,
            log_forwarder,
            callback_info: Mutex::new(None),
            callback_server: Mutex::new(None),
        }
    }

    pub fn set_callback_server(&self, server: InternalCallbackServer) {
        let info = server.info.clone();
        if let Ok(mut guard) = self.callback_info.lock() {
            *guard = Some(info);
        }
        if let Ok(mut guard) = self.callback_server.lock() {
            *guard = Some(server);
        }
    }

    pub fn get_callback_info(&self) -> Option<CallbackEndpointInfo> {
        self.callback_info.lock().ok().and_then(|g| g.clone())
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
