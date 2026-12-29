use tauri::{Emitter, State};

use crate::backup::{BackupRecord, RestoreBackupResult};
use crate::callback::CallbackEndpointPublicInfo;
use crate::db::APP_IDENTIFIER;
use crate::device::detect_device_info;
use crate::edl::build_edl_for_material;
use crate::error::AppResult;
use crate::executor::{ExportTaskStartResult, ReconcileReport};
use crate::file_picker::{pick_files_with_tauri, FilePickKind};
use crate::model_manager::{
    resolve_bridge_endpoint, ModelActionResult, ModelStatusSummary, ModelsDirInfo,
    ModelsListResponse, DEFAULT_OLLAMA_URL,
};
use crate::models::{
    AddMaterialInput, AppInfo, AppSettings, BudgetState, Category, CreateCategoryInput,
    CreateEpisodeInput, CreateProjectInput, CreateTaskInput, DeviceInfo, EditSummary, EdlDocument,
    Episode, ExportOptionsInput, ExportPlaceholderResult, ExportRecord, Material, MaterialStatus,
    Project, PublishMetadataInput, QueueEpisodesInput, QueueState, RetryCrawlResult, ScriptLine,
    SegmentSnapshotInput, SegmentStatus, SplitSegmentResult, StyleProfile, TaskKind, TaskRecord,
    TaskStatus, UpdateCategoryInput, UpdateEpisodeInput, UpdateExportMetadataInput,
    UpdateMaterialMetadataInput, UpdateMaterialStatusInput, VoicePreset, WorkbenchSummary,
    YoutubeCandidate,
};
use crate::secrets::SecretInfo;
use crate::sidecar::{SidecarHealth, SidecarManager, SidecarStatusInfo, TRUSTED_SIDECAR_NAME};
use crate::state::AppState;

/// Tauri event channel for style training progress updates.
pub const EVENT_STYLE_PROGRESS: &str = "style://progress";

// ---------------------------------------------------------------------------
// App & Device
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn get_app_info(state: State<'_, AppState>) -> AppResult<AppInfo> {
    let db = state.repo.db();
    Ok(AppInfo {
        product_name: "docuVideo".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        identifier: APP_IDENTIFIER.to_string(),
        data_dir: state.data_dir.display().to_string(),
        db_path: db.path().display().to_string(),
        schema_version: db.schema_version()?,
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
    })
}

#[tauri::command]
pub fn detect_device(state: State<'_, AppState>) -> AppResult<DeviceInfo> {
    let settings = state.repo.get_settings().unwrap_or_default();
    Ok(detect_device_info(settings.ffmpeg_binary_path))
}

// ---------------------------------------------------------------------------
// Projects & Categories
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_projects(state: State<'_, AppState>) -> AppResult<Vec<Project>> {
    state.repo.list_projects()
}

#[tauri::command]
pub fn create_project(
    state: State<'_, AppState>,
    input: CreateProjectInput,
) -> AppResult<Project> {
    state.repo.create_project(input)
}

#[tauri::command]
pub fn toggle_project_favorite(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<Project> {
    state.repo.toggle_project_favorite(&project_id)
}

#[tauri::command]
pub fn list_categories(
    state: State<'_, AppState>,
    project_id: Option<String>,
) -> AppResult<Vec<Category>> {
    state.repo.list_categories(project_id.as_deref())
}

#[tauri::command]
pub fn create_category(
    state: State<'_, AppState>,
    input: CreateCategoryInput,
) -> AppResult<Category> {
    state.repo.create_category(input)
}

#[tauri::command]
pub fn update_category(
    state: State<'_, AppState>,
    input: UpdateCategoryInput,
) -> AppResult<Category> {
    state.repo.update_category(input)
}

#[tauri::command]
pub fn delete_category(state: State<'_, AppState>, category_id: String) -> AppResult<()> {
    state.repo.delete_category(&category_id)
}

// ---------------------------------------------------------------------------
// Episodes & Batch Production Queue
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_episodes(
    state: State<'_, AppState>,
    category_id: Option<String>,
    project_id: Option<String>,
) -> AppResult<Vec<Episode>> {
    state
        .repo
        .list_episodes(category_id.as_deref(), project_id.as_deref())
}

#[tauri::command]
pub fn get_episode(state: State<'_, AppState>, episode_id: String) -> AppResult<Episode> {
    state.repo.get_episode(&episode_id)
}

#[tauri::command]
pub fn create_episode(
    state: State<'_, AppState>,
    input: CreateEpisodeInput,
) -> AppResult<Episode> {
    state.repo.create_episode(input)
}

#[tauri::command]
pub fn update_episode(
    state: State<'_, AppState>,
    input: UpdateEpisodeInput,
) -> AppResult<Episode> {
    state.repo.update_episode(input)
}

#[tauri::command]
pub fn delete_episode(state: State<'_, AppState>, episode_id: String) -> AppResult<()> {
    state.repo.delete_episode(&episode_id)
}

#[tauri::command]
pub fn queue_episodes(
    state: State<'_, AppState>,
    input: QueueEpisodesInput,
) -> AppResult<Vec<TaskRecord>> {
    let tasks = state.repo.queue_episodes(input)?;
    for task in &tasks {
        let _ = state.tasks.emit_event(
            &task.id,
            &task.stage,
            task.status,
            task.progress,
            Some("已加入批量队列（待调度执行）".to_string()),
        );
    }
    state.executor.trigger_dispatch();
    Ok(tasks)
}

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_materials(
    state: State<'_, AppState>,
    project_id: Option<String>,
    status: Option<MaterialStatus>,
) -> AppResult<Vec<Material>> {
    state.repo.list_materials(project_id.as_deref(), status)
}

#[tauri::command]
pub fn add_material_to_pool(
    state: State<'_, AppState>,
    input: AddMaterialInput,
) -> AppResult<Material> {
    state.repo.add_material_to_pool(input)
}

#[tauri::command]
pub fn update_material_status(
    state: State<'_, AppState>,
    input: UpdateMaterialStatusInput,
) -> AppResult<Material> {
    state.repo.update_material_status(input)
}

#[tauri::command]
pub fn update_material_metadata(
    state: State<'_, AppState>,
    input: UpdateMaterialMetadataInput,
) -> AppResult<Material> {
    state.repo.update_material_metadata(input)
}

#[tauri::command]
pub fn retry_crawl(
    state: State<'_, AppState>,
    material_id: String,
) -> AppResult<RetryCrawlResult> {
    let res = state.repo.retry_crawl(&material_id)?;
    let _ = state.tasks.emit_event(
        &res.task.id,
        &res.task.stage,
        res.task.status,
        res.task.progress,
        Some("已重新加入抓取队列（待 Python sidecar 执行）".to_string()),
    );
    state.executor.trigger_dispatch();
    Ok(res)
}

// ---------------------------------------------------------------------------
// IN-03: YouTube Keyword Discovery & URL Parsing (interactive, no download)
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn search_youtube_candidates(
    state: State<'_, AppState>,
    query: String,
    limit: Option<u32>,
    project_id: Option<String>,
) -> AppResult<Vec<YoutubeCandidate>> {
    state
        .executor
        .search_youtube_candidates(&query, limit, project_id.as_deref())
        .await
}

#[tauri::command]
pub async fn parse_youtube_url(
    state: State<'_, AppState>,
    url: String,
) -> AppResult<YoutubeCandidate> {
    state.executor.parse_youtube_url(&url).await
}

// ---------------------------------------------------------------------------
// Native File Picker (rfd) — shared by reference video, BGM, and cover selection
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn pick_files(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    kind: String,
    multiple: Option<bool>,
) -> AppResult<Vec<String>> {
    let parsed_kind = FilePickKind::parse(&kind)?;
    let picker = state.get_file_picker();
    pick_files_with_tauri(&app, picker, parsed_kind, multiple.unwrap_or(false)).await
}

#[tauri::command]
pub async fn pick_file(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    kind: String,
) -> AppResult<Option<String>> {
    let parsed_kind = FilePickKind::parse(&kind)?;
    let picker = state.get_file_picker();
    let files = pick_files_with_tauri(&app, picker, parsed_kind, false).await?;
    Ok(files.into_iter().next())
}

// ---------------------------------------------------------------------------
// NEW-03: Reference Video Style Training
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn run_style_training(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    video_paths: Vec<String>,
    sample_text: Option<String>,
    use_model: Option<bool>,
    allow_fallback: Option<bool>,
) -> AppResult<StyleProfile> {
    let app_clone = app.clone();
    state
        .executor
        .run_style_training(
            &project_id,
            &video_paths,
            sample_text.as_deref(),
            use_model,
            allow_fallback,
            move |evt| {
                let _ = app_clone.emit(EVENT_STYLE_PROGRESS, &evt);
            },
        )
        .await
}

#[tauri::command]
pub fn list_style_profiles(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<Vec<StyleProfile>> {
    state.repo.list_style_profiles(&project_id)
}

#[tauri::command]
pub fn get_latest_style_profile(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<Option<StyleProfile>> {
    state.repo.get_latest_style_profile(&project_id)
}

#[tauri::command]
pub fn trigger_material_crawl(
    state: State<'_, AppState>,
    material_id: String,
) -> AppResult<TaskRecord> {
    let mat = state.repo.get_material(&material_id)?;
    if mat.status == MaterialStatus::Candidate {
        let _ = state.repo.update_material_status(UpdateMaterialStatusInput {
            material_id: material_id.clone(),
            status: MaterialStatus::Queued,
            progress: Some(0),
            error_message: None,
        })?;
    }
    let task = state.tasks.enqueue(CreateTaskInput {
        project_id: mat.project_id,
        material_id: Some(mat.id),
        kind: TaskKind::Crawl,
        stage: Some("抓取画面".to_string()),
        model_used: Some("yt-dlp 仅视频流".to_string()),
        idempotency_key: Some(format!("crawl:{}:{}", material_id, uuid::Uuid::new_v4().simple())),
        payload: Some(serde_json::json!({
            "sourceUrl": mat.source_url,
            "videoOnly": true,
        })),
        priority: Some(50),
        estimated_cost: None,
    })?;
    state.executor.trigger_dispatch();
    Ok(task)
}

#[tauri::command]
pub async fn trigger_workbench_analyze(
    state: State<'_, AppState>,
    material_id: String,
) -> AppResult<TaskRecord> {
    let mat = state.repo.get_material(&material_id)?;
    let client = state.executor.sidecar_client()?;
    state
        .model_manager
        .ensure_roles_ready(&client, &["vlm"], "画面分析")
        .await?;
    let settings = state.repo.get_settings()?;
    let model_hint = settings
        .models
        .iter()
        .find(|m| m.role.eq_ignore_ascii_case("VLM"))
        .map(|m| m.name.clone());
    let task = state.tasks.enqueue(CreateTaskInput {
        project_id: mat.project_id,
        material_id: Some(mat.id),
        kind: TaskKind::Analyze,
        stage: Some("画面分析".to_string()),
        model_used: model_hint,
        idempotency_key: Some(format!("analyze:{}:{}", material_id, uuid::Uuid::new_v4().simple())),
        payload: Some(serde_json::json!({
            "materialId": material_id,
            "episodeLabel": mat.title,
        })),
        priority: Some(55),
        estimated_cost: None,
    })?;
    state.executor.trigger_dispatch();
    Ok(task)
}

#[tauri::command]
pub async fn generate_segment_voice(
    state: State<'_, AppState>,
    segment_id: String,
    text: String,
    voice_id: Option<String>,
    regenerate: Option<bool>,
) -> AppResult<TaskRecord> {
    let settings = state.repo.get_settings()?;
    let target_voice = voice_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&settings.default_voice_preset_id);
    // Explicitly block unverified voices before even enqueueing (RV-03).
    let preset = state.executor.ensure_voice_allowed(target_voice)?;
    let client = state.executor.sidecar_client()?;
    state
        .model_manager
        .ensure_roles_ready(&client, &["tts"], "配音合成")
        .await?;
    let seg = state.repo.get_workbench_segment(&segment_id)?;
    let task = state.tasks.enqueue(CreateTaskInput {
        project_id: seg.project_id,
        material_id: Some(seg.material_id),
        kind: TaskKind::Voice,
        stage: Some("配音合成".to_string()),
        model_used: Some(preset.source_model),
        idempotency_key: Some(format!("voice:{}:{}", segment_id, uuid::Uuid::new_v4().simple())),
        payload: Some(serde_json::json!({
            "segmentId": segment_id,
            "text": text,
            "voiceId": preset.id,
            "regenerate": regenerate.unwrap_or(false),
        })),
        priority: Some(65),
        estimated_cost: None,
    })?;
    state.executor.trigger_dispatch();
    Ok(task)
}

// ---------------------------------------------------------------------------
// Workbench Segments & Dynamic EDL Editing
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_workbench_segments(
    state: State<'_, AppState>,
    material_id: String,
) -> AppResult<WorkbenchSummary> {
    state.repo.get_workbench_summary(&material_id)
}

#[tauri::command]
pub fn set_segment_status(
    state: State<'_, AppState>,
    segment_id: String,
    status: SegmentStatus,
) -> AppResult<WorkbenchSummary> {
    state.repo.set_segment_status(&segment_id, status)
}

#[tauri::command]
pub fn delete_segment(
    state: State<'_, AppState>,
    segment_id: String,
) -> AppResult<WorkbenchSummary> {
    state.repo.delete_segment(&segment_id)
}

#[tauri::command]
pub fn restore_segment(
    state: State<'_, AppState>,
    segment_id: String,
) -> AppResult<WorkbenchSummary> {
    state.repo.restore_segment(&segment_id)
}

#[tauri::command]
pub fn trim_segment(
    state: State<'_, AppState>,
    segment_id: String,
    src_in_sec: f64,
    src_out_sec: f64,
) -> AppResult<WorkbenchSummary> {
    state.repo.trim_segment(&segment_id, src_in_sec, src_out_sec)
}

#[tauri::command]
pub fn split_segment(
    state: State<'_, AppState>,
    segment_id: String,
    at_sec: f64,
) -> AppResult<SplitSegmentResult> {
    state.repo.split_segment(&segment_id, at_sec)
}

#[tauri::command]
pub fn reorder_segments(
    state: State<'_, AppState>,
    ordered_ids: Vec<String>,
) -> AppResult<WorkbenchSummary> {
    state.repo.reorder_segments(&ordered_ids)
}

#[tauri::command]
pub fn adopt_all_deletion_suggestions(
    state: State<'_, AppState>,
    material_id: String,
) -> AppResult<WorkbenchSummary> {
    state.repo.adopt_all_deletion_suggestions(&material_id)
}

#[tauri::command]
pub fn restore_all_segments(
    state: State<'_, AppState>,
    material_id: String,
) -> AppResult<WorkbenchSummary> {
    state.repo.restore_all_segments(&material_id)
}

#[tauri::command]
pub fn restore_workbench_snapshot(
    state: State<'_, AppState>,
    material_id: String,
    segments: Vec<SegmentSnapshotInput>,
) -> AppResult<WorkbenchSummary> {
    state.repo.restore_workbench_snapshot(&material_id, &segments)
}

#[tauri::command]
pub fn get_edit_summary(
    state: State<'_, AppState>,
    material_id: String,
) -> AppResult<EditSummary> {
    state.repo.get_edit_summary(&material_id)
}

#[tauri::command]
pub fn build_edl(state: State<'_, AppState>, material_id: String) -> AppResult<EdlDocument> {
    build_edl_for_material(&state.repo, &material_id)
}

// ---------------------------------------------------------------------------
// Scripts & Voice Presets
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_scripts(
    state: State<'_, AppState>,
    material_id: String,
) -> AppResult<Vec<ScriptLine>> {
    state.repo.list_scripts(&material_id)
}

#[tauri::command]
pub fn update_script(
    state: State<'_, AppState>,
    script_id: String,
    text: String,
) -> AppResult<ScriptLine> {
    state.repo.update_script(&script_id, &text)
}

#[tauri::command]
pub fn upsert_script_for_segment(
    state: State<'_, AppState>,
    segment_id: String,
    text: String,
) -> AppResult<ScriptLine> {
    state.repo.upsert_script_for_segment(&segment_id, &text)
}

#[tauri::command]
pub async fn regenerate_script(
    state: State<'_, AppState>,
    script_id: String,
    instruction: Option<String>,
) -> AppResult<ScriptLine> {
    let client = state.executor.sidecar_client()?;
    state
        .model_manager
        .ensure_roles_ready(&client, &["llm"], "文案生成")
        .await?;
    state
        .executor
        .regenerate_script_now(&script_id, instruction)
        .await
}

#[tauri::command]
pub fn list_voice_presets(state: State<'_, AppState>) -> AppResult<Vec<VoicePreset>> {
    state.repo.list_voice_presets()
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> AppResult<AppSettings> {
    state.repo.get_settings()
}

#[tauri::command]
pub fn update_settings(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> AppResult<AppSettings> {
    state.repo.update_settings(settings)
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_tasks(
    state: State<'_, AppState>,
    project_id: Option<String>,
    status: Option<TaskStatus>,
) -> AppResult<Vec<TaskRecord>> {
    state.repo.list_tasks(project_id.as_deref(), status)
}

#[tauri::command]
pub fn pause_task(state: State<'_, AppState>, task_id: String) -> AppResult<TaskRecord> {
    state.tasks.pause(&task_id)
}

#[tauri::command]
pub fn resume_task(state: State<'_, AppState>, task_id: String) -> AppResult<TaskRecord> {
    let task = state.tasks.resume(&task_id)?;
    state.executor.trigger_dispatch();
    Ok(task)
}

#[tauri::command]
pub async fn cancel_task(state: State<'_, AppState>, task_id: String) -> AppResult<TaskRecord> {
    state.executor.cancel_task(&task_id).await
}

#[tauri::command]
pub fn retry_task(state: State<'_, AppState>, task_id: String) -> AppResult<TaskRecord> {
    let task = state.tasks.retry(&task_id)?;
    state.executor.trigger_dispatch();
    Ok(task)
}

#[tauri::command]
pub fn dispatch_next_task(state: State<'_, AppState>) -> AppResult<Option<TaskRecord>> {
    let next = state.tasks.dispatch_next()?;
    if next.is_some() {
        state.executor.trigger_dispatch();
    }
    Ok(next)
}

#[tauri::command]
pub async fn reconcile_tasks(state: State<'_, AppState>) -> AppResult<ReconcileReport> {
    state.executor.reconcile_running_tasks().await
}

#[tauri::command]
pub fn get_queue_state(state: State<'_, AppState>) -> AppResult<QueueState> {
    state.tasks.get_queue_state()
}

#[tauri::command]
pub fn get_budget_state(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<BudgetState> {
    state.tasks.get_budget_state(&project_id)
}

// ---------------------------------------------------------------------------
// Backups & Restore (RS-04)
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn create_backup(
    state: State<'_, AppState>,
    note: Option<String>,
    dest_dir: Option<String>,
) -> AppResult<BackupRecord> {
    state.backups.create_backup(note, dest_dir.as_deref())
}

#[tauri::command]
pub fn list_backups(state: State<'_, AppState>) -> AppResult<Vec<BackupRecord>> {
    state.backups.list_backups()
}

#[tauri::command]
pub fn restore_backup(
    state: State<'_, AppState>,
    backup_id: String,
) -> AppResult<RestoreBackupResult> {
    state.backups.restore_backup(&backup_id)
}

#[tauri::command]
pub fn delete_backup(state: State<'_, AppState>, backup_id: String) -> AppResult<()> {
    state.backups.delete_backup(&backup_id)
}

// ---------------------------------------------------------------------------
// Secrets / OS Keychain (RS-06) — NEVER returns plaintext secrets to UI
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn set_secret(
    state: State<'_, AppState>,
    key: String,
    value: String,
) -> AppResult<SecretInfo> {
    state.secrets.set_secret(&key, &value)
}

#[tauri::command]
pub fn get_secret(state: State<'_, AppState>, key: String) -> AppResult<SecretInfo> {
    state.secrets.get_secret_info(&key)
}

#[tauri::command]
pub fn delete_secret(state: State<'_, AppState>, key: String) -> AppResult<()> {
    state.secrets.delete_secret(&key)
}

#[tauri::command]
pub fn list_secret_keys(state: State<'_, AppState>) -> AppResult<Vec<SecretInfo>> {
    state.secrets.list_secret_keys()
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_exports(
    state: State<'_, AppState>,
    project_id: Option<String>,
) -> AppResult<Vec<ExportRecord>> {
    state.repo.list_exports(project_id.as_deref())
}

#[tauri::command]
pub fn export_package_placeholder(
    state: State<'_, AppState>,
    project_id: String,
    material_id: String,
    output_dir: Option<String>,
    publish_meta: Option<PublishMetadataInput>,
) -> AppResult<ExportPlaceholderResult> {
    state.repo.create_export_placeholder_with_meta(
        &project_id,
        &material_id,
        output_dir.as_deref(),
        publish_meta,
    )
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn start_export_task(
    state: State<'_, AppState>,
    project_id: String,
    material_id: String,
    output_dir: Option<String>,
    publish_meta: Option<PublishMetadataInput>,
    quality: Option<serde_json::Value>,
    render: Option<serde_json::Value>,
    cues: Option<serde_json::Value>,
    export_options: Option<ExportOptionsInput>,
) -> AppResult<ExportTaskStartResult> {
    let client = state.executor.sidecar_client()?;
    state
        .model_manager
        .ensure_roles_ready(&client, &["vlm", "llm", "asr", "tts"], "成片导出")
        .await?;
    state
        .executor
        .start_export_task(
            &project_id,
            &material_id,
            output_dir.as_deref(),
            publish_meta,
            quality,
            render,
            cues,
            export_options,
        )
        .await
}

#[tauri::command]
pub fn update_export_metadata(
    state: State<'_, AppState>,
    input: UpdateExportMetadataInput,
) -> AppResult<ExportRecord> {
    state.repo.update_export_metadata(input)
}

// ---------------------------------------------------------------------------
// Python Sidecar Supervision & Safe Public Callback Info
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn get_sidecar_status(state: State<'_, AppState>) -> AppResult<SidecarStatusInfo> {
    state.sidecar.status(TRUSTED_SIDECAR_NAME)
}

/// Spawns a background loop waiting for sidecar health before reconciling tasks,
/// syncing voices, and draining the queued task scheduler.
pub fn spawn_post_start_reconcile(exec: crate::executor::TaskExecutor) {
    tauri::async_runtime::spawn(async move {
        for _ in 0..20 {
            tokio::time::sleep(std::time::Duration::from_millis(400)).await;
            if let Ok(client) = exec.sidecar_client() {
                if client.health(1000).await.is_ok() {
                    let _ = exec.reconcile_running_tasks().await;
                    let _ = exec.sync_voices_from_sidecar().await;
                    let _ = exec.run_dispatch_cycle().await;
                    break;
                }
            }
        }
    });
}

/// Starts ONLY the trusted `docuvideo-engine` sidecar with controlled `--port` configuration.
/// Arbitrary IPC-supplied binary names/args are rejected by design (RV-02 / D02).
#[tauri::command]
pub fn start_sidecar(state: State<'_, AppState>) -> AppResult<SidecarStatusInfo> {
    let status = state.try_start_sidecar()?;
    spawn_post_start_reconcile(state.executor.clone());
    Ok(status)
}

#[tauri::command]
pub fn stop_sidecar(state: State<'_, AppState>) -> AppResult<SidecarStatusInfo> {
    state.sidecar.stop_all();
    state.sidecar.status(TRUSTED_SIDECAR_NAME)
}

/// Checks health of the managed runtime stack: engine (`127.0.0.1:{local_service_port}`),
/// plus Ollama (`/api/tags`) and inference bridge (`/health`).
#[tauri::command]
pub async fn check_sidecar_health(state: State<'_, AppState>) -> AppResult<SidecarHealth> {
    let settings = state.repo.get_settings()?;
    let engine_url = format!("http://127.0.0.1:{}", settings.local_service_port);
    let (bridge_url, _) = resolve_bridge_endpoint(&settings);
    let (engine_res, ollama_status, bridge_status) = tokio::join!(
        SidecarManager::health_check(&engine_url, 3000),
        state.sidecar.probe_ollama_health(DEFAULT_OLLAMA_URL, 1500),
        state.sidecar.probe_bridge_health(&bridge_url, 1500),
    );
    let mut health = engine_res?;
    health.ollama = Some(ollama_status);
    health.bridge = Some(bridge_status);
    Ok(health)
}

/// Returns only the loopback URL and port (strictly omits the internal callback token per RV-02 / D03).
#[tauri::command]
pub fn get_callback_endpoint(
    state: State<'_, AppState>,
) -> AppResult<Option<CallbackEndpointPublicInfo>> {
    Ok(state.get_public_callback_info())
}

// ---------------------------------------------------------------------------
// Unified Model Directory & Model Lifecycle Management
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn get_models_dir(state: State<'_, AppState>) -> AppResult<ModelsDirInfo> {
    state.model_manager.get_models_dir_info()
}

#[tauri::command]
pub fn set_models_dir(state: State<'_, AppState>, path: String) -> AppResult<ModelsDirInfo> {
    let cb_info = state.get_callback_info();
    state
        .model_manager
        .set_models_dir(&path, cb_info.as_ref())
}

#[tauri::command]
pub async fn list_models(state: State<'_, AppState>) -> AppResult<ModelsListResponse> {
    let client = state.executor.sidecar_client()?;
    state.model_manager.list_models(&client).await
}

#[tauri::command]
pub async fn get_model_status(state: State<'_, AppState>) -> AppResult<ModelStatusSummary> {
    let client = state.executor.sidecar_client()?;
    state.model_manager.get_model_status(&client).await
}

#[tauri::command]
pub async fn download_model(
    state: State<'_, AppState>,
    model_id: String,
) -> AppResult<ModelActionResult> {
    let client = state.executor.sidecar_client()?;
    let cb_info = state.get_callback_info();
    state
        .model_manager
        .start_model_operation(&client, &model_id, "download", true, cb_info.as_ref())
        .await
}

#[tauri::command]
pub async fn cancel_model_download(
    state: State<'_, AppState>,
    model_id: String,
) -> AppResult<ModelActionResult> {
    let client = state.executor.sidecar_client()?;
    state
        .model_manager
        .cancel_model_operation(&client, &model_id)
        .await
}

#[tauri::command]
pub async fn delete_model(
    state: State<'_, AppState>,
    model_id: String,
) -> AppResult<ModelActionResult> {
    let client = state.executor.sidecar_client()?;
    let cb_info = state.get_callback_info();
    state
        .model_manager
        .start_model_operation(&client, &model_id, "delete", true, cb_info.as_ref())
        .await
}

#[tauri::command]
pub async fn verify_model(
    state: State<'_, AppState>,
    model_id: String,
) -> AppResult<ModelActionResult> {
    let client = state.executor.sidecar_client()?;
    let cb_info = state.get_callback_info();
    state
        .model_manager
        .start_model_operation(&client, &model_id, "verify", true, cb_info.as_ref())
        .await
}

#[tauri::command]
pub fn open_models_dir(state: State<'_, AppState>) -> AppResult<String> {
    state.model_manager.open_models_dir()
}
