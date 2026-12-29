use tauri::State;

use crate::backup::{BackupRecord, RestoreBackupResult};
use crate::callback::CallbackEndpointInfo;
use crate::db::APP_IDENTIFIER;
use crate::device::detect_device_info;
use crate::edl::build_edl_for_material;
use crate::error::{AppError, AppResult};
use crate::models::{
    AddMaterialInput, AppInfo, AppSettings, BudgetState, Category, CreateCategoryInput,
    CreateEpisodeInput, CreateProjectInput, DeviceInfo, EditSummary, EdlDocument, Episode,
    ExportPlaceholderResult, ExportRecord, Material, MaterialStatus, Project,
    PublishMetadataInput, QueueEpisodesInput, QueueState, RetryCrawlResult, ScriptLine,
    SegmentSnapshotInput, SegmentStatus, SplitSegmentResult, TaskRecord, TaskStatus,
    UpdateCategoryInput, UpdateEpisodeInput, UpdateExportMetadataInput,
    UpdateMaterialMetadataInput, UpdateMaterialStatusInput, VoicePreset, WorkbenchSummary,
};
use crate::secrets::SecretInfo;
use crate::sidecar::{SidecarHealth, SidecarManager, SidecarStatusInfo};
use crate::state::AppState;

const DEFAULT_PYTHON_SIDECAR_NAME: &str = "docuvideo-engine";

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
    Ok(res)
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
pub fn regenerate_script(
    state: State<'_, AppState>,
    script_id: String,
    _instruction: Option<String>,
) -> AppResult<ScriptLine> {
    // Ensure script exists before returning explicit NOT_IMPLEMENTED stub
    let _ = state.repo.get_script(&script_id)?;
    Err(AppError::not_implemented(
        "文案局部重生成由 Python sidecar 的本地 LLM 服务承担，当前 Rust 侧仅保留占位接口。",
    ))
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
    state.tasks.resume(&task_id)
}

#[tauri::command]
pub fn cancel_task(state: State<'_, AppState>, task_id: String) -> AppResult<TaskRecord> {
    state.tasks.cancel(&task_id)
}

#[tauri::command]
pub fn retry_task(state: State<'_, AppState>, task_id: String) -> AppResult<TaskRecord> {
    state.tasks.retry(&task_id)
}

#[tauri::command]
pub fn dispatch_next_task(state: State<'_, AppState>) -> AppResult<Option<TaskRecord>> {
    state.tasks.dispatch_next()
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
pub fn update_export_metadata(
    state: State<'_, AppState>,
    input: UpdateExportMetadataInput,
) -> AppResult<ExportRecord> {
    state.repo.update_export_metadata(input)
}

// ---------------------------------------------------------------------------
// Python Sidecar Supervision & Internal Callback Info
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn get_sidecar_status(
    state: State<'_, AppState>,
    name: Option<String>,
) -> AppResult<SidecarStatusInfo> {
    let target = name.as_deref().unwrap_or(DEFAULT_PYTHON_SIDECAR_NAME);
    state.sidecar.status(target)
}

#[tauri::command]
pub fn start_sidecar(
    state: State<'_, AppState>,
    name: Option<String>,
    args: Option<Vec<String>>,
) -> AppResult<SidecarStatusInfo> {
    let target = name.as_deref().unwrap_or(DEFAULT_PYTHON_SIDECAR_NAME);
    let settings = state.repo.get_settings()?;
    let arg_refs: Vec<&str> = args
        .as_ref()
        .map(|list| list.iter().map(|s| s.as_str()).collect())
        .unwrap_or_default();

    let cb_info = state.get_callback_info();
    let mut env_pairs: Vec<(String, String)> = Vec::new();
    if let Some(info) = cb_info {
        env_pairs.push(("DOCUVIDEO_CALLBACK_URL".to_string(), info.base_url));
        env_pairs.push(("DOCUVIDEO_CALLBACK_TOKEN".to_string(), info.token));
    }
    env_pairs.push((
        "DOCUVIDEO_SERVICE_PORT".to_string(),
        settings.local_service_port.to_string(),
    ));
    let env_refs: Vec<(&str, &str)> = env_pairs
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();

    state.sidecar.start(
        target,
        settings.sidecar_binary_path.as_deref(),
        &arg_refs,
        &env_refs,
        state.log_forwarder.clone(),
    )
}

#[tauri::command]
pub fn stop_sidecar(
    state: State<'_, AppState>,
    name: Option<String>,
) -> AppResult<SidecarStatusInfo> {
    let target = name.as_deref().unwrap_or(DEFAULT_PYTHON_SIDECAR_NAME);
    state.sidecar.stop(target)
}

#[tauri::command]
pub async fn check_sidecar_health(state: State<'_, AppState>) -> AppResult<SidecarHealth> {
    let settings = state.repo.get_settings()?;
    SidecarManager::health_check(&settings.local_inference_url, 3000).await
}

#[tauri::command]
pub fn get_callback_endpoint(
    state: State<'_, AppState>,
) -> AppResult<Option<CallbackEndpointInfo>> {
    Ok(state.get_callback_info())
}
