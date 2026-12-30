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
    CreateEpisodeInput, CreateProjectInput, CreateTaskInput, CreationHistoryRecord, DeviceInfo,
    EditSummary, EdlDocument, Episode, ExportOptionsInput, ExportPlaceholderResult, ExportRecord,
    Material, MaterialStatus, Project, PublishMetadataInput, QueueEpisodesInput, QueueState,
    RetryCrawlResult, ScriptLine, SegmentSnapshotInput, SegmentStatus, SimilarSearchResult,
    SplitSegmentResult, StyleProfile, TaskKind, TaskRecord, TaskStatus, UpdateCategoryInput,
    UpdateEpisodeInput, UpdateExportMetadataInput, UpdateMaterialMetadataInput,
    UpdateMaterialStatusInput, VoicePreset, WorkbenchSummary, YoutubeCandidate,
};
use crate::secrets::SecretInfo;
use crate::sidecar::{SidecarHealth, SidecarManager, SidecarStatusInfo, TRUSTED_SIDECAR_NAME};
use crate::state::AppState;

/// Tauri event channel for style training progress updates.
pub const EVENT_STYLE_PROGRESS: &str = "style://progress";
/// Tauri event channel for interactive find-similar YouTube search progress updates.
pub const EVENT_SIMILAR_SEARCH_PROGRESS: &str = "similar://progress";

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
pub fn preview_batch_queue(
    state: State<'_, AppState>,
    input: QueueEpisodesInput,
) -> AppResult<Vec<crate::models::BatchEpisodeCheck>> {
    state.repo.preview_batch_queue(&input)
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
    if !tasks.is_empty() {
        state.executor.trigger_dispatch();
    }
    Ok(tasks)
}

#[tauri::command]
pub fn list_batch_items(
    state: State<'_, AppState>,
    project_id: Option<String>,
    category_id: Option<String>,
    batch_id: Option<String>,
) -> AppResult<Vec<crate::models::BatchItem>> {
    state.repo.list_batch_items(
        project_id.as_deref(),
        category_id.as_deref(),
        batch_id.as_deref(),
    )
}

#[tauri::command]
pub fn get_batch_summary(
    state: State<'_, AppState>,
    project_id: Option<String>,
    category_id: Option<String>,
    batch_id: Option<String>,
) -> AppResult<crate::models::BatchSummary> {
    state.repo.get_batch_summary(
        project_id.as_deref(),
        category_id.as_deref(),
        batch_id.as_deref(),
    )
}

#[tauri::command]
pub fn approve_batch_cut_plan(
    state: State<'_, AppState>,
    batch_item_id: Option<String>,
    episode_id: Option<String>,
) -> AppResult<crate::models::BatchItem> {
    let item = state
        .repo
        .approve_batch_cut_plan(batch_item_id.as_deref(), episode_id.as_deref())?;
    state.executor.trigger_dispatch();
    Ok(item)
}

#[tauri::command]
pub fn approve_batch_script(
    state: State<'_, AppState>,
    batch_item_id: Option<String>,
    episode_id: Option<String>,
) -> AppResult<crate::models::BatchItem> {
    let item = state
        .repo
        .approve_batch_script(batch_item_id.as_deref(), episode_id.as_deref())?;
    state.executor.trigger_dispatch();
    Ok(item)
}

#[tauri::command]
pub fn continue_batch_episode(
    state: State<'_, AppState>,
    batch_item_id: Option<String>,
    episode_id: Option<String>,
) -> AppResult<crate::models::BatchItem> {
    let item = state
        .repo
        .continue_batch_episode(batch_item_id.as_deref(), episode_id.as_deref())?;
    state.executor.trigger_dispatch();
    Ok(item)
}

#[tauri::command]
pub fn pause_batch_item(
    state: State<'_, AppState>,
    batch_item_id: String,
) -> AppResult<crate::models::BatchItem> {
    state.repo.pause_batch_item(&batch_item_id)
}

#[tauri::command]
pub fn cancel_batch_item(
    state: State<'_, AppState>,
    batch_item_id: String,
) -> AppResult<crate::models::BatchItem> {
    state.repo.cancel_batch_item(&batch_item_id)
}

#[tauri::command]
pub fn skip_batch_item(
    state: State<'_, AppState>,
    batch_item_id: String,
) -> AppResult<crate::models::BatchItem> {
    state.repo.skip_batch_item(&batch_item_id)
}

#[tauri::command]
pub fn retry_batch_item(
    state: State<'_, AppState>,
    batch_item_id: String,
) -> AppResult<crate::models::BatchItem> {
    let item = state.repo.retry_batch_item(&batch_item_id)?;
    state.executor.trigger_dispatch();
    Ok(item)
}

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_materials(
    state: State<'_, AppState>,
    project_id: Option<String>,
    status: Option<MaterialStatus>,
    role: Option<crate::models::MaterialRole>,
) -> AppResult<Vec<Material>> {
    state
        .repo
        .list_materials_filtered(project_id.as_deref(), status, role)
}

#[tauri::command]
pub fn add_material_to_pool(
    state: State<'_, AppState>,
    input: AddMaterialInput,
    force: Option<bool>,
) -> AppResult<Material> {
    state
        .repo
        .add_material_to_pool_with_options(input, force.unwrap_or(false))
}

#[tauri::command]
pub fn list_creation_history(
    state: State<'_, AppState>,
    search: Option<String>,
    status: Option<String>,
    project_id: Option<String>,
    limit: Option<u32>,
) -> AppResult<Vec<CreationHistoryRecord>> {
    state.repo.list_creation_history(
        search.as_deref(),
        status.as_deref(),
        project_id.as_deref(),
        limit,
    )
}

#[tauri::command]
pub fn remove_creation_history(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.repo.remove_creation_history(&id)
}

#[tauri::command]
pub fn set_hide_created_videos(
    state: State<'_, AppState>,
    enabled: bool,
) -> AppResult<AppSettings> {
    state.repo.set_hide_created_videos(enabled)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn import_local_material(
    state: State<'_, AppState>,
    project_id: String,
    file_path: String,
    material_id: Option<String>,
    category_id: Option<String>,
    title: Option<String>,
    rights_status: Option<crate::models::RightsStatus>,
    evidence_ref: Option<String>,
) -> AppResult<Material> {
    state
        .executor
        .import_local_material(
            &project_id,
            &file_path,
            material_id.as_deref(),
            category_id.as_deref(),
            title.as_deref(),
            rights_status,
            evidence_ref.as_deref(),
        )
        .await
}

#[tauri::command]
pub fn update_material_status(
    state: State<'_, AppState>,
    input: UpdateMaterialStatusInput,
) -> AppResult<Material> {
    let mat = state.repo.update_material_status(input)?;
    if mat.status == MaterialStatus::Discarded {
        let sanitized = crate::executor::sanitize_path_component(&mat.id);
        let _ = crate::maintenance::remove_material_thumb_cache_dir(&state.data_dir, &sanitized);
        state.invalidate_storage_summary_cache();
    }
    Ok(mat)
}

#[tauri::command]
pub fn update_material_metadata(
    state: State<'_, AppState>,
    input: UpdateMaterialMetadataInput,
) -> AppResult<Material> {
    state.repo.update_material_metadata(input)
}

#[tauri::command]
pub fn get_material_related_counts(
    state: State<'_, AppState>,
    material_id: String,
) -> AppResult<crate::models::MaterialRelatedCounts> {
    state.repo.get_material_related_counts(&material_id)
}

#[tauri::command]
pub async fn delete_material(
    state: State<'_, AppState>,
    material_id: String,
    delete_files: Option<bool>,
    force: Option<bool>,
) -> AppResult<crate::models::DeleteMaterialResult> {
    let res = state
        .executor
        .delete_material(
            &material_id,
            delete_files.unwrap_or(true),
            force.unwrap_or(false),
        )
        .await?;
    state.invalidate_storage_summary_cache();
    Ok(res)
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
    hide_created: Option<bool>,
) -> AppResult<Vec<YoutubeCandidate>> {
    state
        .executor
        .search_youtube_candidates_with_filter(&query, limit, project_id.as_deref(), hide_created)
        .await
}

#[tauri::command]
pub async fn parse_youtube_url(
    state: State<'_, AppState>,
    url: String,
) -> AppResult<YoutubeCandidate> {
    state.executor.parse_youtube_url(&url).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn search_similar_youtube(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    reference_paths: Option<Vec<String>>,
    seed_paths: Option<Vec<String>>,
    material_ids: Option<Vec<String>>,
    reference_path: Option<String>,
    material_id: Option<String>,
    project_id: Option<String>,
    include_project_seeds: Option<bool>,
    limit: Option<u32>,
    queries: Option<Vec<String>>,
    use_model: Option<bool>,
    allow_fallback: Option<bool>,
    hide_created: Option<bool>,
    search_id: Option<String>,
) -> AppResult<SimilarSearchResult> {
    let app_clone = app.clone();
    state
        .executor
        .search_similar_youtube(
            reference_paths.as_deref(),
            seed_paths.as_deref(),
            material_ids.as_deref(),
            reference_path.as_deref(),
            material_id.as_deref(),
            project_id.as_deref(),
            include_project_seeds,
            limit,
            queries.as_deref(),
            use_model,
            allow_fallback,
            hide_created,
            search_id.as_deref(),
            move |evt| {
                let _ = app_clone.emit(EVENT_SIMILAR_SEARCH_PROGRESS, &evt);
            },
        )
        .await
}

#[tauri::command]
pub async fn cancel_similar_youtube_search(
    state: State<'_, AppState>,
    task_id: String,
) -> AppResult<()> {
    state
        .executor
        .cancel_similar_youtube_search(&task_id)
        .await
}

#[tauri::command]
pub async fn resolve_candidate_preview(
    state: State<'_, AppState>,
    video_id: Option<String>,
    source_url: Option<String>,
    max_height: Option<u32>,
) -> AppResult<crate::models::CandidatePreviewResult> {
    state
        .executor
        .resolve_candidate_preview(video_id.as_deref(), source_url.as_deref(), max_height)
        .await
}

#[tauri::command]
pub fn open_external_url(url: String) -> AppResult<()> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err(crate::error::AppError::validation("仅允许在浏览器打开 http/https 链接"));
    }
    open::that_detached(trimmed)
        .map_err(|e| crate::error::AppError::io(format!("无法打开外部浏览器：{e}")))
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
    state.repo.get_latest_published_style_profile(&project_id)
}

#[tauri::command]
pub fn save_style_profile_scores(
    state: State<'_, AppState>,
    profile_id: String,
    scores: crate::models::StyleManualScores,
    reviewer: Option<String>,
    notes: Option<String>,
) -> AppResult<StyleProfile> {
    state
        .repo
        .save_style_profile_scores(&profile_id, scores, reviewer.as_deref(), notes.as_deref())
}

#[tauri::command]
pub fn publish_style_profile(
    state: State<'_, AppState>,
    profile_id: String,
) -> AppResult<StyleProfile> {
    state.repo.publish_style_profile(&profile_id)
}

#[tauri::command]
pub fn archive_style_profile(
    state: State<'_, AppState>,
    profile_id: String,
) -> AppResult<StyleProfile> {
    state.repo.archive_style_profile(&profile_id)
}

#[tauri::command]
pub fn rollback_style_profile(
    state: State<'_, AppState>,
    profile_id: String,
) -> AppResult<StyleProfile> {
    state.repo.rollback_style_profile(&profile_id)
}

#[tauri::command]
pub fn trigger_material_crawl(
    state: State<'_, AppState>,
    material_id: String,
) -> AppResult<TaskRecord> {
    let settings = state.repo.get_settings()?;
    let mat = state.repo.get_material(&material_id)?;
    if settings.rights_gate_enabled && mat.rights_status == crate::models::RightsStatus::Restricted {
        return Err(crate::error::AppError::rights_blocked(format!(
            "抓取被权利门禁拦截：素材「{}」当前权利状态为 restricted",
            mat.title
        )));
    }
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
            "quality": crate::models::normalize_yt_quality(&settings.yt_quality),
            "manualFallback": settings.yt_manual_fallback,
            "maxConcurrency": settings.max_heavy_concurrency,
            "rightsGateEnabled": settings.rights_gate_enabled,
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
    crate::repo::Repository::ensure_source_role(&mat)?;
    if crate::executor::is_demo_material(&mat) {
        return Err(crate::error::AppError::validation(
            crate::executor::DEMO_MATERIAL_ERROR_MSG,
        ));
    }
    let client = state.executor.sidecar_client()?;
    let cloud_active = state.refresh_cloud_fallback_flag();
    if !cloud_active {
        state
            .model_manager
            .ensure_roles_ready(&client, &["vlm"], "画面分析")
            .await?;
    }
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
#[allow(clippy::too_many_arguments)]
pub async fn generate_segment_voice(
    state: State<'_, AppState>,
    segment_id: String,
    text: String,
    voice_id: Option<String>,
    regenerate: Option<bool>,
    speed: Option<f64>,
    pitch: Option<f64>,
    pause_ms: Option<i32>,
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
    state.repo.ensure_material_is_source(&seg.material_id)?;
    let style_profile = state
        .repo
        .get_latest_published_style_profile(&seg.project_id)
        .ok()
        .flatten();
    let style_ctx = crate::executor::build_style_context(style_profile.as_ref(), "", None);
    let eff_speed = speed
        .or(style_ctx.voice_speed_default)
        .unwrap_or(settings.default_voice_speed)
        .clamp(0.25, 4.0);
    let eff_pitch = pitch.unwrap_or(0.0).clamp(-24.0, 24.0);
    let eff_pause_ms = pause_ms
        .or(style_ctx.voice_pause_ms_default)
        .unwrap_or_else(|| (settings.default_pause_level.clamp(0, 100)) * 8)
        .clamp(0, 5000);
    let style_version = style_profile.as_ref().map(|p| p.version);
    let mut payload = serde_json::json!({
        "segmentId": segment_id,
        "text": text,
        "voiceId": preset.id,
        "regenerate": regenerate.unwrap_or(false),
        "speed": eff_speed,
        "pitch": eff_pitch,
        "pauseMs": eff_pause_ms,
    });
    if let Some(ver) = style_version {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("styleVersion".to_string(), serde_json::json!(ver));
        }
    }
    let task = state.tasks.enqueue(CreateTaskInput {
        project_id: seg.project_id,
        material_id: Some(seg.material_id),
        kind: TaskKind::Voice,
        stage: Some("配音合成".to_string()),
        model_used: Some(preset.source_model),
        idempotency_key: Some(format!("voice:{}:{}", segment_id, uuid::Uuid::new_v4().simple())),
        payload: Some(payload),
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
pub async fn ensure_segment_thumbnails(
    state: State<'_, AppState>,
    material_id: String,
) -> AppResult<WorkbenchSummary> {
    state.executor.ensure_segment_thumbnails(&material_id).await
}

#[tauri::command]
pub async fn get_media_peaks(
    state: State<'_, AppState>,
    material_id: String,
    buckets: Option<usize>,
    audio_path: Option<String>,
) -> AppResult<crate::models::MediaPeaksResult> {
    state
        .executor
        .get_media_peaks(&material_id, buckets, audio_path.as_deref())
        .await
}

#[tauri::command]
pub fn update_segment_speed(
    state: State<'_, AppState>,
    segment_id: String,
    speed: f64,
) -> AppResult<WorkbenchSummary> {
    state.repo.update_segment_speed(&segment_id, speed)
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
pub fn build_edl(
    state: State<'_, AppState>,
    material_id: String,
    full_fidelity: Option<bool>,
) -> AppResult<EdlDocument> {
    match full_fidelity {
        Some(ff) => {
            crate::edl::build_edl_for_material_with_fidelity(&state.repo, &material_id, ff)
        }
        None => build_edl_for_material(&state.repo, &material_id),
    }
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
    let line = state.repo.get_script(&script_id)?;
    let seg = state.repo.get_workbench_segment(&line.segment_id)?;
    state.repo.ensure_material_is_source(&seg.material_id)?;
    let client = state.executor.sidecar_client()?;
    let cloud_active = state.refresh_cloud_fallback_flag();
    if !cloud_active {
        state
            .model_manager
            .ensure_roles_ready(&client, &["llm"], "文案生成")
            .await?;
    }
    state
        .executor
        .regenerate_script_now(&script_id, instruction)
        .await
}

#[tauri::command]
pub async fn generate_script_candidates(
    state: State<'_, AppState>,
    segment_id: String,
    instruction: Option<String>,
    draft: Option<String>,
) -> AppResult<crate::models::ScriptCandidatesResult> {
    let seg = state.repo.get_workbench_segment(&segment_id)?;
    state.repo.ensure_material_is_source(&seg.material_id)?;
    let client = state.executor.sidecar_client()?;
    let cloud_active = state.refresh_cloud_fallback_flag();
    if !cloud_active {
        state
            .model_manager
            .ensure_roles_ready(&client, &["llm"], "AI 辅助润色")
            .await?;
    }
    state
        .executor
        .generate_script_candidates_now(&segment_id, instruction, draft)
        .await
}

#[tauri::command]
pub fn list_voice_presets(state: State<'_, AppState>) -> AppResult<Vec<VoicePreset>> {
    state.repo.list_voice_presets()
}

#[tauri::command]
pub async fn sync_voice_presets(state: State<'_, AppState>) -> AppResult<Vec<VoicePreset>> {
    match state.executor.sync_voices_from_sidecar().await {
        Ok(list) => Ok(list),
        Err(_) => state.repo.list_voice_presets(),
    }
}

#[tauri::command]
pub async fn preview_voice(
    state: State<'_, AppState>,
    voice_id: String,
    text: Option<String>,
) -> AppResult<crate::models::VoicePreviewResult> {
    state
        .executor
        .preview_voice(&voice_id, text.as_deref())
        .await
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
pub fn delete_task(
    state: State<'_, AppState>,
    task_id: String,
) -> AppResult<crate::models::DeleteTaskResult> {
    state.repo.delete_task(&task_id)
}

#[tauri::command]
pub fn clear_task_history(
    state: State<'_, AppState>,
    project_id: Option<String>,
    status: Option<String>,
    before_days: Option<u32>,
) -> AppResult<crate::models::ClearTaskHistoryResult> {
    state
        .repo
        .clear_task_history(project_id.as_deref(), status.as_deref(), before_days)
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

#[tauri::command]
pub fn get_budget_summary(
    state: State<'_, AppState>,
) -> AppResult<crate::models::BudgetSummary> {
    state.repo.get_budget_summary()
}

#[tauri::command]
pub fn get_creator_profile(
    state: State<'_, AppState>,
) -> AppResult<crate::models::CreatorProfile> {
    state.repo.get_creator_profile()
}

#[tauri::command]
pub fn update_creator_profile(
    state: State<'_, AppState>,
    input: crate::models::UpdateCreatorProfileInput,
) -> AppResult<crate::models::CreatorProfile> {
    state.repo.update_creator_profile(input)
}

#[tauri::command]
pub fn get_creation_stats(
    state: State<'_, AppState>,
    project_id: Option<String>,
) -> AppResult<crate::models::CreationStatsSummary> {
    state.repo.get_creation_stats(project_id.as_deref())
}

#[tauri::command]
pub fn get_export_quality_report(
    state: State<'_, AppState>,
    material_id: String,
) -> AppResult<crate::models::ExportQualityReport> {
    state.repo.get_export_quality_report(&material_id)
}

#[tauri::command]
pub async fn run_export_subtitle_check(
    state: State<'_, AppState>,
    project_id: String,
    material_id: String,
) -> AppResult<TaskRecord> {
    state
        .executor
        .run_export_subtitle_check(&project_id, &material_id)
        .await
}

#[tauri::command]
pub fn save_cloud_api_config(
    state: State<'_, AppState>,
    base_url: Option<String>,
    model: Option<String>,
    enabled: bool,
) -> AppResult<crate::cloud_api::SaveCloudApiConfigResult> {
    let settings = crate::cloud_api::save_cloud_api_config(
        &state.repo,
        &state.secrets,
        base_url,
        model,
        enabled,
    )?;
    let cloud_env_active = state.refresh_cloud_fallback_flag();

    // If the sidecar runtime stack is currently running, restart bridge/engine so fresh
    // `DOCUVIDEO_CLOUD_*` env vars take effect immediately (no secret ever logged).
    let was_running = state
        .sidecar
        .status(TRUSTED_SIDECAR_NAME)
        .map(|s| s.state == crate::sidecar::SidecarState::Running)
        .unwrap_or(false);
    let mut sidecar_restarted = false;
    let message = if was_running {
        state.sidecar.stop_all();
        match state.try_start_sidecar() {
            Ok(_) => {
                sidecar_restarted = true;
                spawn_post_start_reconcile(state.executor.clone());
                if cloud_env_active {
                    "云端配置已保存，已重启 bridge/engine 并注入云端回退环境变量（密钥仅存钥匙串/内存）"
                        .to_string()
                } else {
                    "云端配置已保存，已重启 bridge/engine（当前为纯本地模式，未注入云端密钥）"
                        .to_string()
                }
            }
            Err(err) => format!(
                "云端配置已保存，但自动重启 sidecar 失败（{}），请手动重启服务使配置生效",
                err.message
            ),
        }
    } else if cloud_env_active {
        "云端配置已保存，下次启动 sidecar 时将自动注入云端回退环境变量（密钥仅存钥匙串/内存）"
            .to_string()
    } else {
        "云端配置已保存（当前默认关闭，纯本地模式）".to_string()
    };

    Ok(crate::cloud_api::SaveCloudApiConfigResult {
        settings,
        sidecar_restarted,
        cloud_env_active,
        message,
    })
}

#[tauri::command]
pub async fn test_cloud_api_connection(
    state: State<'_, AppState>,
    base_url: Option<String>,
    model: Option<String>,
) -> AppResult<crate::cloud_api::CloudApiTestResult> {
    crate::cloud_api::test_cloud_api_connection(&state.repo, &state.secrets, base_url, model).await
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
    let res = state.secrets.set_secret(&key, &value)?;
    if key == crate::cloud_api::CLOUD_API_SECRET_KEY {
        let _ = state.refresh_cloud_fallback_flag();
    }
    Ok(res)
}

#[tauri::command]
pub fn get_secret(state: State<'_, AppState>, key: String) -> AppResult<SecretInfo> {
    state.secrets.get_secret_info(&key)
}

#[tauri::command]
pub fn delete_secret(state: State<'_, AppState>, key: String) -> AppResult<()> {
    state.secrets.delete_secret(&key)?;
    if key == crate::cloud_api::CLOUD_API_SECRET_KEY {
        let _ = state.refresh_cloud_fallback_flag();
    }
    Ok(())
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
    let _ = state.repo.ensure_material_is_source(&material_id)?;
    let client = state.executor.sidecar_client()?;
    let cloud_active = state.refresh_cloud_fallback_flag();
    let required_roles: Vec<&str> = if cloud_active {
        vec!["asr", "tts"]
    } else {
        vec!["vlm", "llm", "asr", "tts"]
    };
    state
        .model_manager
        .ensure_roles_ready(&client, &required_roles, "成片导出")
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
                    let _ = exec.backfill_missing_material_thumbnails().await;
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
    let cloud_key_exists = state
        .secrets
        .get_secret_info(crate::cloud_api::CLOUD_API_SECRET_KEY)
        .map(|i| i.exists)
        .unwrap_or(false);
    let cloud_configured = settings
        .cloud_api_base_url
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
        && settings
            .cloud_api_model
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
        && cloud_key_exists;
    health.ollama = Some(ollama_status);
    health.bridge = Some(bridge_status);
    // Align with Python `/health` `cloud.{enabled,configured,available}` when provided (no outbound probe).
    health.cloud_enabled = health.cloud_enabled.or(Some(settings.cloud_api_enabled));
    health.cloud_configured = health.cloud_configured.or(Some(cloud_configured));
    health.cloud_available = health
        .cloud_available
        .or(Some(settings.cloud_api_enabled && cloud_configured));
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
pub async fn discover_online_models(
    state: State<'_, AppState>,
    role: Option<String>,
    query: Option<String>,
    memory_gb: Option<u32>,
) -> AppResult<crate::model_manager::OnlineModelsResponse> {
    let client = state.executor.sidecar_client()?;
    let cb_info = state.get_callback_info();
    let effective_mem = memory_gb.or_else(|| {
        let info = crate::device::detect_device_info(None);
        u32::try_from(info.total_memory_gb.round() as i64).ok()
    });
    state
        .model_manager
        .discover_online_models(
            &client,
            role.as_deref(),
            query.as_deref(),
            effective_mem,
            true,
            cb_info.as_ref(),
        )
        .await
}

#[tauri::command]
pub async fn pull_ollama_model(
    state: State<'_, AppState>,
    tag: String,
) -> AppResult<ModelActionResult> {
    let client = state.executor.sidecar_client()?;
    let cb_info = state.get_callback_info();
    state
        .model_manager
        .pull_ollama_model(&client, &tag, true, cb_info.as_ref())
        .await
}

#[tauri::command]
pub async fn compare_local_models(
    state: State<'_, AppState>,
    role: String,
    model_a: String,
    model_b: String,
    sample_path: Option<String>,
    sample_text: Option<String>,
) -> AppResult<crate::model_manager::ModelCompareResult> {
    let client = state.executor.sidecar_client()?;
    let cb_info = state.get_callback_info();
    state
        .model_manager
        .compare_local_models(
            &client,
            &role,
            &model_a,
            &model_b,
            sample_path.as_deref(),
            sample_text.as_deref(),
            true,
            cb_info.as_ref(),
        )
        .await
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
pub async fn set_active_model(
    state: State<'_, AppState>,
    role: String,
    model_id: String,
) -> AppResult<crate::model_manager::SetActiveModelResult> {
    let client = state.executor.sidecar_client()?;
    let (norm_role, active_id, settings) = state
        .model_manager
        .validate_and_persist_active_model(&client, &role, &model_id)
        .await?;

    let was_running = state
        .sidecar
        .status(TRUSTED_SIDECAR_NAME)
        .map(|s| s.state == crate::sidecar::SidecarState::Running)
        .unwrap_or(false);
    let mut sidecar_restarted = false;
    let role_upper = norm_role.to_ascii_uppercase();
    let message = if was_running {
        state.sidecar.stop_all();
        match state.try_start_sidecar() {
            Ok(_) => {
                sidecar_restarted = true;
                spawn_post_start_reconcile(state.executor.clone());
                format!("已将 {role_upper} 默认模型切换为「{active_id}」，并已重启本地推理服务生效")
            }
            Err(err) => format!(
                "已将 {role_upper} 默认模型保存为「{active_id}」，但自动重启 sidecar 失败（{}），请手动重启生效",
                err.message
            ),
        }
    } else {
        format!("已将 {role_upper} 默认模型切换为「{active_id}」，下次启动本地推理服务时生效")
    };

    Ok(crate::model_manager::SetActiveModelResult {
        role: norm_role,
        model_id: active_id,
        settings,
        sidecar_restarted,
        message,
    })
}

#[tauri::command]
pub fn open_models_dir(state: State<'_, AppState>) -> AppResult<String> {
    state.model_manager.open_models_dir()
}

// ---------------------------------------------------------------------------
// Storage Summary & Safe Temp Cache Cleanup
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn get_storage_summary(
    state: State<'_, AppState>,
) -> AppResult<crate::model_manager::StorageSummary> {
    if let Ok(guard) = state.storage_summary_cache.lock() {
        if let Some((stored_at, cached)) = guard.as_ref() {
            if stored_at.elapsed() < crate::state::STORAGE_SUMMARY_CACHE_TTL {
                return Ok(cached.clone());
            }
        }
    }
    let settings = state.repo.get_settings()?;
    let cached_models = state.model_manager.cached_models_snapshot();
    let sidecar_models = if !cached_models.is_empty() {
        Some(cached_models)
    } else {
        None
    };
    let data_dir = state.data_dir.clone();
    let summary = tokio::task::spawn_blocking(move || {
        crate::model_manager::compute_storage_summary(
            &data_dir,
            &settings,
            sidecar_models.as_deref(),
        )
    })
    .await
    .map_err(|e| crate::error::AppError::internal(format!("存储统计任务异常：{e}")))?;

    if let Ok(mut guard) = state.storage_summary_cache.lock() {
        *guard = Some((std::time::Instant::now(), summary.clone()));
    }
    Ok(summary)
}

#[tauri::command]
pub async fn clear_temp_cache(
    state: State<'_, AppState>,
) -> AppResult<crate::model_manager::ClearTempCacheResult> {
    state.invalidate_storage_summary_cache();
    let settings = state.repo.get_settings()?;
    let cached_models = state.model_manager.cached_models_snapshot();
    let sidecar_models = if !cached_models.is_empty() {
        Some(cached_models)
    } else {
        None
    };
    let data_dir = state.data_dir.clone();
    let result = tokio::task::spawn_blocking(move || {
        crate::model_manager::clear_temp_cache_dirs(
            &data_dir,
            &settings,
            sidecar_models.as_deref(),
        )
    })
    .await
    .map_err(|e| crate::error::AppError::internal(format!("清理缓存任务异常：{e}")))??;

    if let Ok(mut guard) = state.storage_summary_cache.lock() {
        *guard = Some((std::time::Instant::now(), result.storage.clone()));
    }
    Ok(result)
}

#[tauri::command]
pub async fn cleanup_history_and_cache(
    state: State<'_, AppState>,
) -> AppResult<crate::maintenance::MaintenanceReport> {
    state.invalidate_storage_summary_cache();
    let settings = state.repo.get_settings()?;
    let db = state.repo.db().clone();
    let data_dir = state.data_dir.clone();
    let retention_days = settings.data_retention_days;
    tokio::task::spawn_blocking(move || {
        crate::maintenance::run_maintenance(&db, &data_dir, retention_days)
    })
    .await
    .map_err(|e| crate::error::AppError::internal(format!("历史与缓存维护任务异常：{e}")))?
}

// ---------------------------------------------------------------------------
// External CLI Agents (Codex / AGY)
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_external_agents(
    state: State<'_, AppState>,
) -> AppResult<Vec<crate::external_agents::ExternalAgentInfo>> {
    crate::external_agents::list_external_agents(&state.repo)
}

#[tauri::command]
pub fn update_external_agent_config(
    state: State<'_, AppState>,
    agent_id: String,
    patch: crate::external_agents::ExternalAgentPatch,
) -> AppResult<crate::external_agents::ExternalAgentInfo> {
    crate::external_agents::update_external_agent_config(&state.repo, &agent_id, patch)
}

#[tauri::command]
pub async fn check_external_agent(
    state: State<'_, AppState>,
    agent_id: String,
) -> AppResult<crate::external_agents::ExternalAgentInfo> {
    crate::external_agents::check_external_agent(&state.repo, &agent_id).await
}

#[tauri::command]
pub async fn get_cli_quotas(
    state: State<'_, AppState>,
    force: Option<bool>,
) -> AppResult<crate::quotas::CliQuotasResponse> {
    crate::quotas::fetch_cli_quotas(
        &state.repo,
        &state.quota_cache,
        force.unwrap_or(false),
        crate::quotas::QUOTA_TIMEOUT_SECS,
    )
    .await
}
