pub mod backup;
pub mod callback;
pub mod cloud_api;
pub mod commands;
pub mod creation_history;
pub mod db;
pub mod device;
pub mod edl;
pub mod error;
pub mod executor;
pub mod external_agents;
pub mod file_picker;
pub mod maintenance;
pub mod migrations;
pub mod model_manager;
pub mod models;
pub mod quotas;
pub mod repo;
pub mod secrets;
pub mod seed;
pub mod sidecar;
pub mod sidecar_client;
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
use crate::executor::TaskExecutor;
use crate::model_manager::{ModelManager, TauriModelProgressEmitter};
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
            let setup_started = std::time::Instant::now();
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
            let model_emitter = Arc::new(TauriModelProgressEmitter::new(app.handle().clone()));
            let resource_dir = app.path().resource_dir().ok();
            let model_manager = ModelManager::new(
                data_dir.clone(),
                resource_dir.clone(),
                repo.clone(),
                sidecar.clone(),
                Some(log_forwarder.clone()),
                model_emitter,
            );
            let executor = TaskExecutor::new(
                repo.clone(),
                tasks.clone(),
                data_dir.clone(),
                String::new(),
            );
            // Idempotently merge duplicate legacy `imports/references/` entries into project materials
            // so the first frontend load never displays duplicate "历史参考" placeholder cards.
            match executor.reconcile_legacy_style_references(None) {
                Ok(report) => {
                    if report.rewritten_profiles_count > 0
                        || report.created_materials_count > 0
                        || !report.deleted_duplicate_files.is_empty()
                    {
                        tracing::info!(
                            rewritten_profiles = report.rewritten_profiles_count,
                            deduped_refs = report.deduplicated_refs_count,
                            created_materials = report.created_materials_count,
                            deleted_dups = report.deleted_duplicate_files.len(),
                            "Reconciled legacy style reference files"
                        );
                    }
                }
                Err(err) => {
                    tracing::warn!("legacy style reference reconcile failed (non-fatal): {err}");
                }
            }
            // Idempotently enforce role isolation (`reference` vs `source`) and clean legacy workbench rows.
            match repo.normalize_material_roles_idempotent() {
                Ok(count) => {
                    if count > 0 {
                        tracing::info!(
                            normalized_rows = count,
                            "Normalized material roles and reset reference workbench states"
                        );
                    }
                }
                Err(err) => {
                    tracing::warn!("material role normalization failed (non-fatal): {err}");
                }
            }
            // Idempotently ensure style profiles have no lingering drafts and at most one published profile per project.
            match repo.normalize_style_profiles_idempotent() {
                Ok(count) => {
                    if count > 0 {
                        tracing::info!(
                            normalized_profiles = count,
                            "Auto-published latest style profile and archived older drafts"
                        );
                    }
                }
                Err(err) => {
                    tracing::warn!("style profile normalization failed (non-fatal): {err}");
                }
            }

            let app_state = AppState::new(
                data_dir.clone(),
                resource_dir,
                repo.clone(),
                tasks.clone(),
                executor.clone(),
                backups,
                secrets,
                sidecar,
                model_manager,
                Some(log_forwarder),
            );
            let _ = app_state.refresh_cloud_fallback_flag();
            if let Err(err) = app.asset_protocol_scope().allow_directory(&data_dir, true) {
                tracing::warn!("failed to allow app data dir in asset protocol scope: {err}");
            }

            // Start loopback-only internal HTTP callback server so Python sidecar can push progress/results
            // while Rust remains the sole SQLite writer.
            let cb_server = tauri::async_runtime::block_on(InternalCallbackServer::start(
                repo, tasks,
            ))
            .map_err(|e| std::io::Error::other(e.to_string()))?;
            app_state.set_callback_server(cb_server);

            app.manage(app_state);
            // Enforce min window size, light theme, and matching mint background on the native window layer
            // so WKWebView never flashes black edges during live resize and cannot shrink below 1280x800.
            if let Some(main_window) = app.get_webview_window("main") {
                if let Err(err) =
                    main_window.set_min_size(Some(tauri::LogicalSize::new(1280.0, 800.0)))
                {
                    tracing::warn!("failed to set main window min size: {err}");
                }
                if let Err(err) =
                    main_window.set_background_color(Some(tauri::window::Color(239, 247, 243, 255)))
                {
                    tracing::warn!("failed to set main window background color: {err}");
                }
                if let Err(err) = main_window.set_theme(Some(tauri::Theme::Light)) {
                    tracing::warn!("failed to set main window theme: {err}");
                }
            }

            // Boot the managed runtime stack (ollama -> bridge -> docuvideo-engine) off the main
            // setup thread so initial window creation and first paint are never blocked by port
            // probes, model directory scans, or subprocess launch sleeps (~500ms-1.5s+).
            let startup_handle = app.handle().clone();
            std::thread::spawn(move || {
                if let Some(state) = startup_handle.try_state::<AppState>() {
                    let _ = state.auto_start_sidecar_on_startup();
                }
            });

            // Run asynchronous history retention & cache LRU maintenance after first paint
            // so startup latency is unaffected while keeping SQLite and cache dirs bounded.
            let maintenance_handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(2));
                if let Some(state) = maintenance_handle.try_state::<AppState>() {
                    let retention_days = state
                        .repo
                        .get_settings()
                        .map(|s| s.data_retention_days)
                        .unwrap_or(crate::maintenance::DEFAULT_DATA_RETENTION_DAYS);
                    if let Err(err) = crate::maintenance::run_maintenance(
                        state.repo.db(),
                        &state.data_dir,
                        retention_days,
                    ) {
                        tracing::warn!("startup maintenance failed: {err}");
                    }
                    state.invalidate_storage_summary_cache();
                }
            });

            // Poll sidecar health asynchronously, then reconcile running tasks, sync voices, and drain queue.
            commands::spawn_post_start_reconcile(executor);
            tracing::info!(
                startup_setup_ms = setup_started.elapsed().as_millis() as u64,
                "Tauri setup completed"
            );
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
            commands::preview_batch_queue,
            commands::queue_episodes,
            commands::list_batch_items,
            commands::get_batch_summary,
            commands::approve_batch_cut_plan,
            commands::approve_batch_script,
            commands::continue_batch_episode,
            commands::pause_batch_item,
            commands::cancel_batch_item,
            commands::skip_batch_item,
            commands::retry_batch_item,
            commands::list_materials,
            commands::add_material_to_pool,
            commands::import_local_material,
            commands::list_creation_history,
            commands::remove_creation_history,
            commands::set_hide_created_videos,
            commands::update_material_status,
            commands::update_material_metadata,
            commands::get_material_related_counts,
            commands::delete_material,
            commands::retry_crawl,
            commands::search_youtube_candidates,
            commands::parse_youtube_url,
            commands::search_similar_youtube,
            commands::cancel_similar_youtube_search,
            commands::resolve_candidate_preview,
            commands::open_external_url,
            commands::pick_files,
            commands::pick_file,
            commands::run_style_training,
            commands::list_style_profiles,
            commands::get_latest_style_profile,
            commands::save_style_profile_scores,
            commands::publish_style_profile,
            commands::archive_style_profile,
            commands::rollback_style_profile,
            commands::list_workbench_segments,
            commands::ensure_segment_thumbnails,
            commands::get_media_peaks,
            commands::set_segment_status,
            commands::delete_segment,
            commands::restore_segment,
            commands::update_segment_speed,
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
            commands::generate_script_candidates,
            commands::list_voice_presets,
            commands::sync_voice_presets,
            commands::preview_voice,
            commands::get_settings,
            commands::update_settings,
            commands::list_tasks,
            commands::pause_task,
            commands::resume_task,
            commands::cancel_task,
            commands::retry_task,
            commands::delete_task,
            commands::clear_task_history,
            commands::dispatch_next_task,
            commands::get_queue_state,
            commands::get_budget_state,
            commands::get_budget_summary,
            commands::get_creator_profile,
            commands::update_creator_profile,
            commands::get_creation_stats,
            commands::get_export_quality_report,
            commands::run_export_subtitle_check,
            commands::save_cloud_api_config,
            commands::test_cloud_api_connection,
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
            commands::start_export_task,
            commands::update_export_metadata,
            commands::trigger_material_crawl,
            commands::trigger_workbench_analyze,
            commands::generate_segment_voice,
            commands::reconcile_tasks,
            commands::get_sidecar_status,
            commands::start_sidecar,
            commands::stop_sidecar,
            commands::check_sidecar_health,
            commands::get_callback_endpoint,
            commands::get_models_dir,
            commands::set_models_dir,
            commands::list_models,
            commands::discover_online_models,
            commands::pull_ollama_model,
            commands::compare_local_models,
            commands::get_model_status,
            commands::download_model,
            commands::cancel_model_download,
            commands::delete_model,
            commands::verify_model,
            commands::set_active_model,
            commands::open_models_dir,
            commands::get_storage_summary,
            commands::clear_temp_cache,
            commands::cleanup_history_and_cache,
            commands::list_external_agents,
            commands::update_external_agent_config,
            commands::check_external_agent,
            commands::get_cli_quotas,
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
