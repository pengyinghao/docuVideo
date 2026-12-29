pub mod backup;
pub mod callback;
pub mod commands;
pub mod db;
pub mod device;
pub mod edl;
pub mod error;
pub mod migrations;
pub mod models;
pub mod repo;
pub mod secrets;
pub mod seed;
pub mod sidecar;
pub mod state;
pub mod state_machine;
pub mod tasks;
pub mod time_util;

use std::sync::Arc;

use tauri::Manager;

use crate::backup::BackupService;
use crate::callback::InternalCallbackServer;
use crate::db::{
    default_app_data_dir, legacy_app_data_dir, resolve_and_migrate_app_data_dir, Database,
};
use crate::repo::Repository;
use crate::secrets::{default_secret_backend, SecretService};
use crate::seed::seed_demo_data;
use crate::sidecar::{SidecarManager, TauriLogForwarder};
use crate::state::AppState;
use crate::tasks::{TaskService, TauriProgressEmitter};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let raw_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| default_app_data_dir());
            let legacy_dir = legacy_app_data_dir();
            let data_dir = resolve_and_migrate_app_data_dir(&raw_data_dir, &legacy_dir);
            let db = Database::open_in_dir(&data_dir)
                .map_err(|e| std::io::Error::other(e.to_string()))?;
            seed_demo_data(&db).map_err(|e| std::io::Error::other(e.to_string()))?;

            let backups = BackupService::new(db.clone(), &data_dir);
            let secrets = SecretService::new(db.clone(), default_secret_backend());
            let repo = Repository::new(db);
            let emitter = Arc::new(TauriProgressEmitter::new(app.handle().clone()));
            let tasks = TaskService::new(repo.clone(), emitter);
            // Recover interrupted running tasks & reconcile orphaned budget reservations on startup.
            let _ = tasks.recover_on_startup();
            let sidecar = SidecarManager::new();
            let log_forwarder = Arc::new(TauriLogForwarder::new(app.handle().clone()));

            let app_state = AppState::new(
                data_dir,
                repo.clone(),
                tasks.clone(),
                backups,
                secrets,
                sidecar,
                Some(log_forwarder),
            );

            // Start loopback-only internal HTTP callback server so Python sidecar can push progress/results
            // while Rust remains the sole SQLite writer.
            let cb_server = tauri::async_runtime::block_on(InternalCallbackServer::start(
                repo, tasks,
            ))
            .map_err(|e| std::io::Error::other(e.to_string()))?;
            app_state.set_callback_server(cb_server);

            app.manage(app_state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_app_info,
            commands::detect_device,
            commands::list_projects,
            commands::create_project,
            commands::toggle_project_favorite,
            commands::list_categories,
            commands::create_category,
            commands::update_category,
            commands::delete_category,
            commands::list_episodes,
            commands::get_episode,
            commands::create_episode,
            commands::update_episode,
            commands::delete_episode,
            commands::queue_episodes,
            commands::list_materials,
            commands::add_material_to_pool,
            commands::update_material_status,
            commands::update_material_metadata,
            commands::retry_crawl,
            commands::list_workbench_segments,
            commands::set_segment_status,
            commands::delete_segment,
            commands::restore_segment,
            commands::trim_segment,
            commands::split_segment,
            commands::reorder_segments,
            commands::adopt_all_deletion_suggestions,
            commands::restore_all_segments,
            commands::restore_workbench_snapshot,
            commands::get_edit_summary,
            commands::build_edl,
            commands::list_scripts,
            commands::update_script,
            commands::upsert_script_for_segment,
            commands::regenerate_script,
            commands::list_voice_presets,
            commands::get_settings,
            commands::update_settings,
            commands::list_tasks,
            commands::pause_task,
            commands::resume_task,
            commands::cancel_task,
            commands::retry_task,
            commands::dispatch_next_task,
            commands::get_queue_state,
            commands::get_budget_state,
            commands::create_backup,
            commands::list_backups,
            commands::restore_backup,
            commands::delete_backup,
            commands::set_secret,
            commands::get_secret,
            commands::delete_secret,
            commands::list_secret_keys,
            commands::list_exports,
            commands::export_package_placeholder,
            commands::update_export_metadata,
            commands::get_sidecar_status,
            commands::start_sidecar,
            commands::stop_sidecar,
            commands::check_sidecar_health,
            commands::get_callback_endpoint,
        ])
        .build(tauri::generate_context!())
        .expect("error while building docuVideo Tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app_handle.try_state::<AppState>() {
                    state.shutdown();
                }
            }
        });
}
