use std::sync::Arc;
use std::time::Duration;

use docuvideo_lib::backup::BackupService;
use docuvideo_lib::callback::{
    CallbackDispatcher, InternalCallbackServer, INTERNAL_TOKEN_HEADER,
};
use docuvideo_lib::db::{resolve_and_migrate_app_data_dir, Database};
use docuvideo_lib::device::detect_device_info;
use docuvideo_lib::edl::{build_edl_for_material, validate_and_build_edl};
use docuvideo_lib::error::ErrorCode;
use docuvideo_lib::models::{
    AddMaterialInput, CreateCategoryInput, CreateEpisodeInput, CreateProjectInput, CreateTaskInput,
    EpisodeStatus, MaterialStatus, PublishMetadataInput, PublishStatus, QueueEpisodesInput,
    RightsStatus, SegmentStatus, TaskBudgetState, TaskCompleteCallback, TaskFailCallback,
    TaskKind, TaskStatus, UpdateCategoryInput, UpdateEpisodeInput, UpdateExportMetadataInput,
    UpdateMaterialMetadataInput, UpdateMaterialStatusInput,
};
use docuvideo_lib::repo::Repository;
use docuvideo_lib::secrets::{InMemorySecretBackend, SecretService};
use docuvideo_lib::seed::seed_demo_data;
use docuvideo_lib::sidecar::{RecordingLogForwarder, SidecarManager, SidecarState};
use docuvideo_lib::tasks::{RecordingEmitter, TaskService};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn setup_seeded_repo() -> (TempDir, Repository) {
    let dir = TempDir::new().expect("create temp dir");
    let db = Database::open_in_dir(dir.path()).expect("open sqlite db");
    let seeded = seed_demo_data(&db).expect("seed demo data");
    assert!(seeded, "first seed call should populate demo rows");
    (dir, Repository::new(db))
}

#[test]
fn test_migrations_wal_foreign_keys_and_seed_idempotency() {
    let dir = TempDir::new().expect("temp dir");
    let db = Database::open_in_dir(dir.path()).expect("open db");

    assert_eq!(db.journal_mode().unwrap().to_lowercase(), "wal");
    assert!(db.foreign_keys_enabled().unwrap());
    assert_eq!(db.schema_version().unwrap(), 5);

    assert!(seed_demo_data(&db).unwrap());
    assert!(!seed_demo_data(&db).unwrap(), "second seed must be a no-op");

    let repo = Repository::new(db.clone());
    assert_eq!(repo.list_projects().unwrap().len(), 3);
    assert_eq!(repo.list_categories(Some("proj-batie")).unwrap().len(), 2);
    assert_eq!(repo.list_episodes(None, None).unwrap().len(), 7);
    assert_eq!(repo.list_episodes(Some("cat-truck"), Some("proj-batie")).unwrap().len(), 4);
    assert_eq!(repo.list_materials(Some("proj-batie"), None).unwrap().len(), 4);
    assert_eq!(repo.list_voice_presets().unwrap().len(), 4);

    // Mutate a script and re-seed: user edit must NOT be overwritten
    let updated = repo.update_script("ws-1", "改写后的原创解说文案").unwrap();
    assert!(!seed_demo_data(&db).unwrap());
    assert_eq!(repo.get_script("ws-1").unwrap().text, updated.text);

    // Toggle favorite persists
    let proj = repo.toggle_project_favorite("proj-aodebiao").unwrap();
    assert!(proj.is_favorite);
    assert_eq!(proj.group_name, "favorite");
    let proj_back = repo.toggle_project_favorite("proj-aodebiao").unwrap();
    assert!(!proj_back.is_favorite);
    assert_eq!(proj_back.group_name, "recent");
}

#[test]
fn test_legacy_v1_seed_upgrades_to_64s_demo() {
    let dir = TempDir::new().expect("temp dir");
    let db = Database::open_in_dir(dir.path()).expect("open db");
    {
        let conn = db.lock().unwrap();
        let now = "2026-12-29T00:00:00Z";
        conn.execute(
            "INSERT INTO projects (id, name, group_name, avatar, is_favorite, budget_used, budget_limit, created_at, updated_at)
             VALUES ('proj-batie', '巴铁维修号', 'favorite', '/images/truck-banner.png', 1, 1.24, 1.5, ?1, ?1)",
            [now],
        ).unwrap();
        conn.execute(
            "INSERT INTO materials (id, project_id, source_url, title, duration_sec, thumbnail, status, progress, rights_status, metadata_json, created_at, updated_at)
             VALUES ('mat-batie-27', 'proj-batie', '', '巴铁硬核维修 第27集', 1200.0, '/images/ep-26.png', 'ready', 100, 'cc', '{}', ?1, ?1)",
            [now],
        ).unwrap();
        conn.execute(
            "INSERT INTO workbench_segments (id, project_id, material_id, idx, timeline_order, track, title, start_sec, end_sec, src_in_sec, src_out_sec, thumbnail, audio_src, scene_summary, reason_type, reason, confidence, estimated_saved_sec, ai_suggested_delete, is_kept, status, created_at, updated_at)
             VALUES ('seg-27-1', 'proj-batie', 'mat-batie-27', 1, 1, 'video', '旧段1', 0.0, 120.0, 0.0, 120.0, '', '', '', 'keep', '', 95, 0.0, 0, 1, 'keep', ?1, ?1)",
            [now],
        ).unwrap();
        conn.execute(
            "INSERT INTO settings (key, value_json, updated_at) VALUES ('seed_v1_applied', 'true', ?1)",
            [now],
        ).unwrap();
    }

    assert!(seed_demo_data(&db).unwrap());
    assert!(!seed_demo_data(&db).unwrap());
    let repo = Repository::new(db);
    let summary = repo.get_workbench_summary("mat-batie-27").unwrap();
    assert_eq!(summary.segments.len(), 8);
    assert!((summary.original_duration_sec - 64.0).abs() < 1e-6);
    assert!((summary.kept_duration_sec - 42.0).abs() < 1e-6);
    assert_eq!(summary.segments[0].id, "ch-1");
    assert_eq!(summary.segments[0].audio_src, "/demo/narration/ch-1.m4a");
}

#[test]
fn test_project_and_material_crud_and_state_machine() {
    let (_dir, repo) = setup_seeded_repo();

    let project = repo
        .create_project(CreateProjectInput {
            name: "测试纪录片号".to_string(),
            group_name: None,
            avatar: None,
            is_favorite: Some(true),
            budget_limit: Some(2.0),
        })
        .unwrap();
    assert_eq!(project.name, "测试纪录片号");
    assert!(project.is_favorite);

    let mat = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: project.id.clone(),
            category_id: None,
            episode_id: None,
            source_url: "https://www.youtube.com/watch?v=test_video".to_string(),
            title: "测试长视频 20 分钟".to_string(),
            duration_sec: Some(1200.0),
            thumbnail: None,
            status: Some(MaterialStatus::Candidate),
            rights_status: Some(RightsStatus::Cc),
            file_path: None,
            metadata: None,
        })
        .unwrap();
    assert_eq!(mat.status, MaterialStatus::Candidate);

    // Illegal jump candidate -> ready must fail with INVALID_TRANSITION
    let bad = repo
        .update_material_status(UpdateMaterialStatusInput {
            material_id: mat.id.clone(),
            status: MaterialStatus::Ready,
            progress: None,
            error_message: None,
        })
        .unwrap_err();
    assert_eq!(bad.code, ErrorCode::InvalidTransition);

    // Valid lifecycle: candidate -> queued -> crawling -> ready -> used
    for st in [
        MaterialStatus::Queued,
        MaterialStatus::Crawling,
        MaterialStatus::Ready,
        MaterialStatus::Used,
    ] {
        let m = repo
            .update_material_status(UpdateMaterialStatusInput {
                material_id: mat.id.clone(),
                status: st,
                progress: None,
                error_message: None,
            })
            .unwrap();
        assert_eq!(m.status, st);
    }

    // Active reference protection: used -> discarded MUST be rejected (docs/06)
    let bad_discard = repo
        .update_material_status(UpdateMaterialStatusInput {
            material_id: mat.id.clone(),
            status: MaterialStatus::Discarded,
            progress: None,
            error_message: None,
        })
        .unwrap_err();
    assert_eq!(bad_discard.code, ErrorCode::InvalidTransition);

    // Release reference (used -> ready) then discard (ready -> discarded)
    repo.update_material_status(UpdateMaterialStatusInput {
        material_id: mat.id.clone(),
        status: MaterialStatus::Ready,
        progress: None,
        error_message: None,
    })
    .unwrap();
    let discarded = repo
        .update_material_status(UpdateMaterialStatusInput {
            material_id: mat.id.clone(),
            status: MaterialStatus::Discarded,
            progress: None,
            error_message: None,
        })
        .unwrap();
    assert_eq!(discarded.status, MaterialStatus::Discarded);

    // Terminal state: discarded -> queued rejected
    let err = repo
        .update_material_status(UpdateMaterialStatusInput {
            material_id: mat.id.clone(),
            status: MaterialStatus::Queued,
            progress: None,
            error_message: None,
        })
        .unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidTransition);

    // retry_crawl on failed seeded material mat-batie-30
    let retry_res = repo.retry_crawl("mat-batie-30").unwrap();
    assert_eq!(retry_res.material.status, MaterialStatus::Queued);
    assert_eq!(retry_res.task.kind, TaskKind::Crawl);
    assert_eq!(retry_res.task.status, TaskStatus::Queued);
}

#[test]
fn test_workbench_adopt_suggestions_and_restore_duration_rollup() {
    let (_dir, repo) = setup_seeded_repo();

    let initial = repo.get_workbench_summary("mat-batie-27").unwrap();
    assert_eq!(initial.segments.len(), 8);
    assert!((initial.original_duration_sec - 64.0).abs() < 1e-6);
    assert!((initial.kept_duration_sec - 42.0).abs() < 1e-6);
    assert!((initial.deleted_duration_sec - 22.0).abs() < 1e-6);
    assert_eq!(initial.ai_suggested_delete_count, 4);
    assert!((initial.ai_suggested_saved_sec - 28.0).abs() < 1e-6);
    assert_eq!(initial.segments[0].thumbnail, "/demo/frames/ch-1.jpg");
    assert_eq!(initial.segments[0].audio_src, "/demo/narration/ch-1.m4a");

    let init_edit = repo.get_edit_summary("mat-batie-27").unwrap();
    assert_eq!(init_edit.kept_segment_count, 5);
    assert_eq!(init_edit.deleted_segment_count, 3);
    assert!((init_edit.compression_ratio - (22.0 / 64.0)).abs() < 1e-3);

    let adopted = repo.adopt_all_deletion_suggestions("mat-batie-27").unwrap();
    assert!((adopted.original_duration_sec - 64.0).abs() < 1e-6);
    assert!((adopted.kept_duration_sec - 36.0).abs() < 1e-6);
    assert!((adopted.deleted_duration_sec - 28.0).abs() < 1e-6);

    let edit_summary = repo.get_edit_summary("mat-batie-27").unwrap();
    assert_eq!(edit_summary.total_segment_count, 8);
    assert_eq!(edit_summary.kept_segment_count, 4);
    assert_eq!(edit_summary.deleted_segment_count, 4);
    assert!((edit_summary.edited_duration_sec - 36.0).abs() < 1e-6);
    assert!((edit_summary.compression_ratio - (28.0 / 64.0)).abs() < 1e-3);

    let restored = repo.restore_all_segments("mat-batie-27").unwrap();
    assert!((restored.kept_duration_sec - 64.0).abs() < 1e-6);
    assert!((restored.deleted_duration_sec - 0.0).abs() < 1e-6);
}

#[test]
fn test_dynamic_edl_trim_split_reorder_delete_and_build_edl() {
    let (_dir, repo) = setup_seeded_repo();
    let initial_snapshot: Vec<docuvideo_lib::models::SegmentSnapshotInput> = repo
        .list_workbench_segments("mat-batie-27")
        .unwrap()
        .into_iter()
        .map(|s| docuvideo_lib::models::SegmentSnapshotInput {
            id: s.id,
            title: s.title,
            src_in_sec: s.src_in_sec,
            src_out_sec: s.src_out_sec,
            start_sec: s.start_sec,
            end_sec: s.end_sec,
            timeline_order: s.timeline_order,
            track: s.track,
            thumbnail: s.thumbnail,
            audio_src: s.audio_src,
            scene_summary: s.scene_summary,
            reason_type: s.reason_type,
            reason: s.reason,
            confidence: s.confidence,
            estimated_saved_sec: s.estimated_saved_sec,
            ai_suggested_delete: s.ai_suggested_delete,
            status: s.status,
        })
        .collect();

    // 1. Trim segment ch-1 from [0, 8] to [1, 7] (shaves 2s -> kept 40s)
    let trimmed = repo.trim_segment("ch-1", 1.0, 7.0).unwrap();
    assert!((trimmed.kept_duration_sec - 40.0).abs() < 1e-6);
    let seg1 = repo.get_workbench_segment("ch-1").unwrap();
    assert!((seg1.src_in_sec - 1.0).abs() < 1e-6);
    assert!((seg1.src_out_sec - 7.0).abs() < 1e-6);
    assert!((seg1.duration_sec - 6.0).abs() < 1e-6);

    // Invalid trims must be rejected
    assert_eq!(
        repo.trim_segment("ch-1", 7.0, 6.0).unwrap_err().code,
        ErrorCode::ValidationError
    );
    assert_eq!(
        repo.trim_segment("ch-1", -1.0, 5.0).unwrap_err().code,
        ErrorCode::ValidationError
    );
    assert_eq!(
        repo.trim_segment("ch-8", 56.0, 70.0).unwrap_err().code,
        ErrorCode::ValidationError
    );
    // Overlapping ch-2 [8, 16] must be rejected
    assert_eq!(
        repo.trim_segment("ch-1", 1.0, 10.0).unwrap_err().code,
        ErrorCode::ValidationError
    );

    // 2. Split ch-3 [16, 26] at 21.0 -> [16, 21] and [21, 26]
    let split = repo.split_segment("ch-3", 21.0).unwrap();
    assert_eq!(split.summary.segments.len(), 9);
    assert!((split.left.src_in_sec - 16.0).abs() < 1e-6);
    assert!((split.left.src_out_sec - 21.0).abs() < 1e-6);
    assert!((split.right.src_in_sec - 21.0).abs() < 1e-6);
    assert!((split.right.src_out_sec - 26.0).abs() < 1e-6);
    assert_eq!(split.left.timeline_order, 3);
    assert_eq!(split.right.timeline_order, 4);
    assert_eq!(repo.get_workbench_segment("ch-4").unwrap().timeline_order, 5);
    // Upsert script for newly split right half works
    let new_script = repo
        .upsert_script_for_segment(&split.right.id, "分割后右半段新解说词")
        .unwrap();
    assert_eq!(new_script.segment_id, split.right.id);
    // Invalid split outside bounds must fail
    assert_eq!(
        repo.split_segment("ch-1", 1.0).unwrap_err().code,
        ErrorCode::ValidationError
    );

    // 3. Delete ch-6 (already had ch-2, ch-4, ch-7 deleted -> now 5 kept, 4 deleted)
    repo.delete_segment("ch-6").unwrap();
    assert!(!repo.get_workbench_segment("ch-6").unwrap().is_kept);
    assert_eq!(
        repo.get_workbench_segment("ch-6").unwrap().status,
        SegmentStatus::Delete
    );

    // 4. Reorder: move ch-8 to the very front
    let current = repo.list_workbench_segments("mat-batie-27").unwrap();
    let mut new_order: Vec<String> = current.iter().map(|s| s.id.clone()).collect();
    let last = new_order.pop().unwrap();
    assert_eq!(last, "ch-8");
    new_order.insert(0, last);

    // Incomplete reorder rejected
    assert_eq!(
        repo.reorder_segments(&new_order[..3]).unwrap_err().code,
        ErrorCode::ValidationError
    );
    let reordered = repo.reorder_segments(&new_order).unwrap();
    assert_eq!(reordered.segments[0].id, "ch-8");
    assert_eq!(reordered.segments[0].timeline_order, 1);

    // 5. Build EDL JSON and verify ordering, source intervals, and contiguous timeline mapping
    let edl = build_edl_for_material(&repo, "mat-batie-27").unwrap();
    // Kept clips: ch-8(8) + ch-1(6) + ch-3(5) + split_right(5) + ch-5(10) = 34s
    assert_eq!(edl.clips.len(), 5);
    assert_eq!(edl.clips[0].segment_id, "ch-8");
    assert!((edl.clips[0].src_in_sec - 56.0).abs() < 1e-6);
    assert!((edl.clips[0].src_out_sec - 64.0).abs() < 1e-6);
    assert!((edl.clips[0].timeline_in_sec - 0.0).abs() < 1e-6);
    assert!((edl.clips[0].timeline_out_sec - 8.0).abs() < 1e-6);

    assert_eq!(edl.clips[1].segment_id, "ch-1");
    assert!((edl.clips[1].timeline_in_sec - 8.0).abs() < 1e-6);
    assert!((edl.clips[1].timeline_out_sec - 14.0).abs() < 1e-6);
    assert!((edl.edited_duration_sec - 34.0).abs() < 1e-6);
    assert!((edl.clips.last().unwrap().timeline_out_sec - 34.0).abs() < 1e-6);

    // Restore deleted segment and verify
    repo.restore_segment("ch-2").unwrap();
    assert!(repo.get_workbench_segment("ch-2").unwrap().is_kept);

    // Restore initial snapshot (undo) and verify ch-1..ch-8 & scripts remain intact
    let snapped = repo
        .restore_workbench_snapshot("mat-batie-27", &initial_snapshot)
        .unwrap();
    assert_eq!(snapped.segments.len(), 8);
    assert!((snapped.kept_duration_sec - 42.0).abs() < 1e-6);
    assert_eq!(snapped.segments[0].id, "ch-1");
    assert_eq!(repo.list_scripts("mat-batie-27").unwrap().len(), 8);

    // Direct EDL validator rejects overlapping kept clips
    let material = repo.get_material("mat-batie-27").unwrap();
    let mut bad_segs = repo.list_workbench_segments("mat-batie-27").unwrap();
    bad_segs[0].src_in_sec = 0.0;
    bad_segs[0].src_out_sec = 20.0;
    bad_segs[1].src_in_sec = 10.0;
    bad_segs[1].src_out_sec = 25.0;
    bad_segs[0].is_kept = true;
    bad_segs[0].status = SegmentStatus::Keep;
    bad_segs[1].is_kept = true;
    bad_segs[1].status = SegmentStatus::Keep;
    assert_eq!(
        validate_and_build_edl(&material, &bad_segs).unwrap_err().code,
        ErrorCode::ValidationError
    );
}

#[test]
fn test_scripts_char_count_de_ai_flags_and_settings_persistence() {
    let (_dir, repo) = setup_seeded_repo();

    let scripts = repo.list_scripts("mat-batie-27").unwrap();
    assert_eq!(scripts.len(), 8);
    assert!(scripts[0].de_ai_flags.contains(&"首先".to_string()));
    assert!(scripts[2].de_ai_flags.contains(&"不仅如此".to_string()));

    let updated = repo
        .update_script("ws-1", "这辆重卡 断轴停在半坡上，总而言之得赶紧修！")
        .unwrap();
    // 21 non-whitespace Unicode chars (excluding the space)
    assert_eq!(updated.char_count, 21);
    assert_eq!(updated.de_ai_flags, vec!["总而言之".to_string()]);

    let clean = repo
        .update_script("ws-1", "重卡断轴停在陡坡上，师傅直接抄起喷枪开工。")
        .unwrap();
    assert!(clean.de_ai_flags.is_empty());

    // Settings persistence & validation
    let mut settings = repo.get_settings().unwrap();
    assert!(!settings.cloud_api_enabled, "cloud API must be off by default");
    assert_eq!(settings.models.len(), 4);

    settings.local_service_port = 11500;
    settings.local_inference_url = "http://127.0.0.1:11500".to_string();
    let saved = repo.update_settings(settings.clone()).unwrap();
    assert_eq!(saved.local_service_port, 11500);
    assert_eq!(repo.get_settings().unwrap().local_service_port, 11500);

    settings.local_service_port = 0;
    assert_eq!(
        repo.update_settings(settings).unwrap_err().code,
        ErrorCode::ValidationError
    );
}

#[test]
fn test_tasks_lifecycle_retry_and_export_rights_gate() {
    let (_dir, repo) = setup_seeded_repo();
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter.clone());

    let t = tasks
        .enqueue(CreateTaskInput {
            project_id: "proj-batie".to_string(),
            material_id: Some("mat-batie-27".to_string()),
            kind: TaskKind::Render,
            stage: Some("渲染导出".to_string()),
            model_used: Some("python-ffmpeg".to_string()),
            idempotency_key: Some("render-ep27-v1".to_string()),
            payload: None,
            priority: None,
            estimated_cost: None,
        })
        .unwrap();
    assert_eq!(t.status, TaskStatus::Queued);

    // queued -> paused is invalid
    assert_eq!(
        tasks.pause(&t.id).unwrap_err().code,
        ErrorCode::InvalidTransition
    );

    // Transition queued -> running -> paused -> running -> cancelled
    repo.transition_task_status(&t.id, TaskStatus::Running, Some(20), None, None)
        .unwrap();
    assert_eq!(tasks.pause(&t.id).unwrap().status, TaskStatus::Paused);
    assert_eq!(tasks.resume(&t.id).unwrap().status, TaskStatus::Running);
    assert_eq!(tasks.cancel(&t.id).unwrap().status, TaskStatus::Cancelled);

    // Retry creates a NEW task attempt=2 and preserves old cancelled task
    let retried = tasks.retry(&t.id).unwrap();
    assert_ne!(retried.id, t.id);
    assert_eq!(retried.attempt, 2);
    assert_eq!(retried.status, TaskStatus::Queued);
    assert_eq!(repo.get_task(&t.id).unwrap().status, TaskStatus::Cancelled);

    let events = emitter.snapshot();
    assert!(events.len() >= 5);
    assert!(events.windows(2).all(|w| w[1].seq == w[0].seq + 1));

    // Export placeholder: allowed for CC material, blocked for unknown/restricted
    let exp = repo
        .create_export_placeholder("proj-batie", "mat-batie-27", None)
        .unwrap();
    assert_eq!(exp.planned_files.len(), 3);
    assert!(exp.planned_files[0].ends_with("/video.mp4"));
    assert!(exp.planned_files[1].ends_with("/zh-Hans.srt"));
    assert!(exp.planned_files[2].ends_with("/meta.json"));

    let blocked = repo
        .create_export_placeholder("proj-batie", "mat-batie-29", None)
        .unwrap_err();
    assert_eq!(blocked.code, ErrorCode::RightsBlocked);
}

#[tokio::test]
async fn test_python_internal_callback_server_http_and_stdio() {
    let (_dir, repo) = setup_seeded_repo();
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter.clone());

    let task = tasks
        .enqueue(CreateTaskInput {
            project_id: "proj-batie".to_string(),
            material_id: Some("mat-batie-28".to_string()),
            kind: TaskKind::Crawl,
            stage: Some("视频抓取".to_string()),
            model_used: Some("python-yt-dlp".to_string()),
            idempotency_key: None,
            payload: None,
            priority: None,
            estimated_cost: None,
        })
        .unwrap();

    let export_rec = repo
        .create_export_placeholder("proj-batie", "mat-batie-27", None)
        .unwrap()
        .export;

    let server = InternalCallbackServer::start(repo.clone(), tasks.clone())
        .await
        .expect("start loopback callback server");
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(3))
        .build()
        .unwrap();

    // 1. Health endpoint open on loopback
    let health = client
        .get(format!("{}/internal/v1/health", server.info.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(health.status(), 200);

    // 2. Unauthorized without token
    let unauth = client
        .get(format!(
            "{}/internal/v1/materials/mat-batie-27/edl",
            server.info.base_url
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth.status(), 401);

    // 3. Python reads EDL JSON from Rust
    let edl_resp = client
        .get(format!(
            "{}/internal/v1/materials/mat-batie-27/edl",
            server.info.base_url
        ))
        .header(INTERNAL_TOKEN_HEADER, &server.info.token)
        .send()
        .await
        .unwrap();
    assert_eq!(edl_resp.status(), 200);
    let edl_json: serde_json::Value = edl_resp.json().await.unwrap();
    assert_eq!(edl_json["materialId"], "mat-batie-27");
    assert_eq!(edl_json["clips"].as_array().unwrap().len(), 5);

    // 4. Python pushes incremental progress callback -> SQLite updated + task://progress emitted
    let prog_resp = client
        .post(format!(
            "{}/internal/v1/tasks/{}/progress",
            server.info.base_url, task.id
        ))
        .header(INTERNAL_TOKEN_HEADER, &server.info.token)
        .json(&serde_json::json!({
            "status": "running",
            "stage": "下载纯视频流",
            "progress": 55,
            "modelUsed": "python-yt-dlp",
            "message": "已下载 55%"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(prog_resp.status(), 200);
    let after_prog = repo.get_task(&task.id).unwrap();
    assert_eq!(after_prog.status, TaskStatus::Running);
    assert_eq!(after_prog.progress, 55);
    assert_eq!(after_prog.stage, "下载纯视频流");

    // 5. Python reports material media result (path, probed duration, fingerprint, status=ready)
    let mat_resp = client
        .post(format!(
            "{}/internal/v1/materials/mat-batie-28/result",
            server.info.base_url
        ))
        .header(INTERNAL_TOKEN_HEADER, &server.info.token)
        .json(&serde_json::json!({
            "status": "ready",
            "filePath": "/Users/demo/Movies/mat-batie-28.mp4",
            "durationSec": 1456.25,
            "fingerprint": "sha256:abcdef123456",
            "metadata": { "width": 1920, "height": 1080, "fps": 30.0 }
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(mat_resp.status(), 200);
    let updated_mat = repo.get_material("mat-batie-28").unwrap();
    assert_eq!(updated_mat.status, MaterialStatus::Ready);
    assert_eq!(
        updated_mat.file_path.as_deref(),
        Some("/Users/demo/Movies/mat-batie-28.mp4")
    );
    assert!((updated_mat.duration_sec - 1456.25).abs() < 1e-6);
    assert_eq!(updated_mat.metadata["width"], 1920);

    // 6. Python completes task
    let done_resp = client
        .post(format!(
            "{}/internal/v1/tasks/{}/complete",
            server.info.base_url, task.id
        ))
        .header(INTERNAL_TOKEN_HEADER, &server.info.token)
        .json(&serde_json::json!({
            "stage": "抓取完成",
            "message": "纯视频流校验通过",
            "resultPayload": { "fileSizeMb": 412 }
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(done_resp.status(), 200);
    let done_task = repo.get_task(&task.id).unwrap();
    assert_eq!(done_task.status, TaskStatus::Completed);
    assert_eq!(done_task.progress, 100);
    assert_eq!(done_task.payload["fileSizeMb"], 412);

    // 7. Python writes rendered export package result
    let exp_resp = client
        .post(format!(
            "{}/internal/v1/exports/{}/result",
            server.info.base_url, export_rec.id
        ))
        .header(INTERNAL_TOKEN_HEADER, &server.info.token)
        .json(&serde_json::json!({
            "status": "completed",
            "packagePath": "/Users/demo/Movies/docuVideo/exports/batie-ep27-r01",
            "metadata": {
                "videoPath": "/Users/demo/Movies/docuVideo/exports/batie-ep27-r01/video.mp4",
                "srtPath": "/Users/demo/Movies/docuVideo/exports/batie-ep27-r01/zh-Hans.srt",
                "metaPath": "/Users/demo/Movies/docuVideo/exports/batie-ep27-r01/meta.json"
            }
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(exp_resp.status(), 200);
    let updated_exp = repo.get_export(&export_rec.id).unwrap();
    assert_eq!(updated_exp.status, "completed");
    assert_eq!(
        updated_exp.metadata["videoPath"],
        "/Users/demo/Movies/docuVideo/exports/batie-ep27-r01/video.mp4"
    );

    // 8. Verify stdio NDJSON callback path (task fail)
    let t2 = tasks
        .enqueue(CreateTaskInput {
            project_id: "proj-batie".to_string(),
            material_id: None,
            kind: TaskKind::Voice,
            stage: Some("配音合成".to_string()),
            model_used: Some("CosyVoice2-0.5B".to_string()),
            idempotency_key: None,
            payload: None,
            priority: None,
            estimated_cost: None,
        })
        .unwrap();
    repo.transition_task_status(&t2.id, TaskStatus::Running, Some(10), None, None)
        .unwrap();
    let dispatcher = CallbackDispatcher::new(repo.clone(), tasks.clone(), "tok".to_string());
    let fail_line = serde_json::json!({
        "type": "task_fail",
        "taskId": t2.id,
        "errorCode": "MODEL_MISSING",
        "errorMessage": "CosyVoice2 weights missing in cache"
    })
    .to_string();
    dispatcher.dispatch_stdio_line(&fail_line).unwrap();
    let failed_t2 = repo.get_task(&t2.id).unwrap();
    assert_eq!(failed_t2.status, TaskStatus::Failed);
    assert_eq!(failed_t2.error_code.as_deref(), Some("MODEL_MISSING"));

    server.shutdown();
}

#[tokio::test]
async fn test_sidecar_supervisor_log_forwarding_and_health_check() {
    let mgr = SidecarManager::new();

    // Missing binary returns SIDECAR_NOT_FOUND cleanly
    let err = SidecarManager::find_binary("nonexistent-python-sidecar-xyz", None).unwrap_err();
    assert_eq!(err.code, ErrorCode::SidecarNotFound);

    // Spawn a short-lived process and verify log forwarding
    let forwarder = Arc::new(RecordingLogForwarder::new());
    let info = mgr
        .start(
            "echo-test",
            Some("/bin/echo"),
            &["hello-from-sidecar"],
            &[],
            Some(forwarder.clone()),
        )
        .unwrap();
    assert_eq!(info.state, SidecarState::Running);
    tokio::time::sleep(Duration::from_millis(120)).await;
    let logs = forwarder.snapshot();
    assert!(
        logs.iter().any(|l| l.line.contains("hello-from-sidecar")),
        "expected forwarded stdout log line, got: {logs:?}"
    );
    let stopped = mgr.stop("echo-test").unwrap();
    assert_eq!(stopped.state, SidecarState::Stopped);

    // Sidecar liveness health check against a mock local TCP server
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        if let Ok((mut stream, _)) = listener.accept().await {
            let mut buf = [0u8; 512];
            let _ = stream.read(&mut buf).await;
            let body = r#"{"status":"ok","engine":"python-mlx"}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes()).await;
        }
    });

    let health = SidecarManager::health_check(&format!("http://127.0.0.1:{port}"), 2000)
        .await
        .unwrap();
    assert!(health.healthy);
    assert_eq!(health.payload["engine"], "python-mlx");

    // Device diagnostics sanity check
    let dev = detect_device_info(None);
    assert!(!dev.os.is_empty());
    assert!(dev.total_memory_gb > 0.0);
    assert_eq!(dev.recommended_concurrency, 1);
}

#[test]
fn test_categories_episodes_crud_isolation_and_delete_protection() {
    let (_dir, repo) = setup_seeded_repo();

    // Create category under proj-batie
    let cat = repo
        .create_category(CreateCategoryInput {
            project_id: "proj-batie".to_string(),
            name: "测试机械合集".to_string(),
            subtitle: Some("重卡检修 · 实拍".to_string()),
            cover: None,
            style_version: Some("v1.2".to_string()),
        })
        .unwrap();
    assert_eq!(cat.project_id, "proj-batie");
    assert_eq!(cat.episode_count, 0);

    // Update category
    let updated_cat = repo
        .update_category(UpdateCategoryInput {
            category_id: cat.id.clone(),
            name: Some("测试重卡合集".to_string()),
            subtitle: Some("更新后副标题".to_string()),
            cover: None,
            style_version: Some("v2.0".to_string()),
        })
        .unwrap();
    assert_eq!(updated_cat.name, "测试重卡合集");
    assert_eq!(updated_cat.style_version, "v2.0");

    // Cross-project isolation: cannot create episode in proj-aodebiao under proj-batie's category
    let cross_err = repo
        .create_episode(CreateEpisodeInput {
            project_id: "proj-aodebiao".to_string(),
            category_id: cat.id.clone(),
            episode_number: None,
            number_label: None,
            title: "非法跨项目集数".to_string(),
            description: None,
            status: None,
            duration: None,
            thumbnail: None,
            material_id: None,
            cover_path: None,
            publish_title: None,
            publish_tags: None,
            ai_disclosure: None,
            ai_disclosure_text: None,
            publish_status: None,
        })
        .unwrap_err();
    assert_eq!(cross_err.code, ErrorCode::ValidationError);

    // Create valid episode & verify category count rolls up
    let ep = repo
        .create_episode(CreateEpisodeInput {
            project_id: "proj-batie".to_string(),
            category_id: cat.id.clone(),
            episode_number: Some(1),
            number_label: Some("第1集".to_string()),
            title: "第1集 离合器维修".to_string(),
            description: Some("全流程拆检".to_string()),
            status: Some(EpisodeStatus::Pending),
            duration: Some("10:30".to_string()),
            thumbnail: None,
            material_id: Some("mat-batie-27".to_string()),
            cover_path: Some("/images/ep-28.png".to_string()),
            publish_title: Some("离合器拆检全记录".to_string()),
            publish_tags: Some(vec!["重卡".to_string(), "维修".to_string()]),
            ai_disclosure: Some(true),
            ai_disclosure_text: Some("AI 辅助配音声明".to_string()),
            publish_status: Some(PublishStatus::Draft),
        })
        .unwrap();
    assert_eq!(repo.get_category(&cat.id).unwrap().episode_count, 1);

    // Delete protection: category still has 1 episode -> CONFLICT
    let del_err = repo.delete_category(&cat.id).unwrap_err();
    assert_eq!(del_err.code, ErrorCode::Conflict);

    // Update episode status + publish metadata + cover
    let ep_upd = repo
        .update_episode(UpdateEpisodeInput {
            episode_id: ep.id.clone(),
            category_id: None,
            episode_number: None,
            number_label: None,
            title: Some("第1集 离合器总成精修".to_string()),
            description: None,
            status: Some(EpisodeStatus::Published),
            duration: None,
            published_at: Some("12-29 22:00".to_string()),
            thumbnail: None,
            material_id: None,
            cover_path: Some("/tmp/cover-ep1.png".to_string()),
            publish_title: Some("重卡离合器大修实录".to_string()),
            publish_tags: Some(vec!["巴铁维修".to_string(), "离合器".to_string()]),
            ai_disclosure: Some(true),
            ai_disclosure_text: Some("本片使用本地预设 TTS 配音".to_string()),
            publish_status: Some(PublishStatus::Published),
        })
        .unwrap();
    assert_eq!(ep_upd.title, "第1集 离合器总成精修");
    assert_eq!(ep_upd.cover_path, "/tmp/cover-ep1.png");
    assert_eq!(ep_upd.publish_status, PublishStatus::Published);
    assert_eq!(repo.get_category(&cat.id).unwrap().published_count, 1);

    // Move episode to cat-africa & verify counts
    repo.update_episode(UpdateEpisodeInput {
        episode_id: ep.id.clone(),
        category_id: Some("cat-africa".to_string()),
        episode_number: None,
        number_label: None,
        title: None,
        description: None,
        status: None,
        duration: None,
        published_at: None,
        thumbnail: None,
        material_id: None,
        cover_path: None,
        publish_title: None,
        publish_tags: None,
        ai_disclosure: None,
        ai_disclosure_text: None,
        publish_status: None,
    })
    .unwrap();
    assert_eq!(repo.get_category(&cat.id).unwrap().episode_count, 0);

    // Material linking prevents deleting empty-episode category if material points to it
    let linked_mat = repo
        .update_material_metadata(UpdateMaterialMetadataInput {
            material_id: "mat-batie-29".to_string(),
            category_id: Some(cat.id.clone()),
            clear_category: None,
            episode_id: Some(ep.id.clone()),
            clear_episode: None,
            title: None,
            thumbnail: None,
            rights_status: None,
            metadata: Some(serde_json::json!({ "tags": ["测试标签"] })),
        })
        .unwrap();
    assert_eq!(linked_mat.category_id.as_deref(), Some(cat.id.as_str()));
    assert_eq!(linked_mat.metadata["collection"], "测试重卡合集");
    assert_eq!(
        repo.delete_category(&cat.id).unwrap_err().code,
        ErrorCode::Conflict
    );

    // Cross-project material assignment must fail
    let bad_link = repo
        .update_material_metadata(UpdateMaterialMetadataInput {
            material_id: "mat-batie-29".to_string(),
            category_id: Some("cat-docu".to_string()),
            clear_category: None,
            episode_id: None,
            clear_episode: None,
            title: None,
            thumbnail: None,
            rights_status: None,
            metadata: None,
        })
        .unwrap_err();
    assert_eq!(bad_link.code, ErrorCode::ValidationError);

    // Clear link & delete empty category succeeds
    repo.update_material_metadata(UpdateMaterialMetadataInput {
        material_id: "mat-batie-29".to_string(),
        category_id: None,
        clear_category: Some(true),
        episode_id: None,
        clear_episode: Some(true),
        title: None,
        thumbnail: None,
        rights_status: None,
        metadata: None,
    })
    .unwrap();
    repo.delete_category(&cat.id).unwrap();
    assert_eq!(
        repo.get_category(&cat.id).unwrap_err().code,
        ErrorCode::NotFound
    );

    // Delete episode succeeds and cleans up stats
    repo.delete_episode(&ep.id).unwrap();
    assert_eq!(
        repo.get_episode(&ep.id).unwrap_err().code,
        ErrorCode::NotFound
    );
}

#[test]
fn test_batch_queue_episodes_and_export_publish_metadata() {
    let (_dir, repo) = setup_seeded_repo();
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter);

    // Batch queue selected episodes in cat-truck
    let queued = repo
        .queue_episodes(QueueEpisodesInput {
            project_id: Some("proj-batie".to_string()),
            category_id: None,
            episode_ids: Some(vec!["ep-27".to_string(), "ep-28".to_string()]),
            kind: Some(TaskKind::Analyze),
            stage: None,
            model_used: None,
        })
        .unwrap();
    assert_eq!(queued.len(), 2);
    assert!(queued.iter().all(|t| t.status == TaskStatus::Queued));
    assert!(queued.iter().all(|t| t.payload["batch"] == true));

    // Verify queued batch task integrates with pause/resume/cancel/retry lifecycle
    let first_id = queued[0].id.clone();
    repo.transition_task_status(&first_id, TaskStatus::Running, Some(15), None, None)
        .unwrap();
    assert_eq!(tasks.pause(&first_id).unwrap().status, TaskStatus::Paused);
    assert_eq!(tasks.cancel(&first_id).unwrap().status, TaskStatus::Cancelled);
    let retried = tasks.retry(&first_id).unwrap();
    assert_eq!(retried.attempt, 2);
    assert_eq!(retried.status, TaskStatus::Queued);

    // Export with publish metadata & cover, then update it
    let exp_res = repo
        .create_export_placeholder_with_meta(
            "proj-batie",
            "mat-batie-27",
            None,
            Some(PublishMetadataInput {
                title: Some("巴铁维修 第27集 断轴抢修".to_string()),
                tags: Some(vec!["巴铁维修".to_string(), "第27集".to_string()]),
                cover_path: Some("/demo/frames/ch-1.jpg".to_string()),
                ai_disclosure: Some(true),
                ai_disclosure_text: Some("本片解说由 AI 辅助生成".to_string()),
                publish_status: Some(PublishStatus::Ready),
            }),
        )
        .unwrap();
    assert_eq!(exp_res.export.title, "巴铁维修 第27集 断轴抢修");
    assert_eq!(exp_res.export.tags.len(), 2);
    assert!(exp_res.export.ai_disclosure);
    assert_eq!(exp_res.export.publish_status, PublishStatus::Ready);

    let updated_exp = repo
        .update_export_metadata(UpdateExportMetadataInput {
            export_id: exp_res.export.id.clone(),
            title: Some("巴铁维修 第27集（定稿版）".to_string()),
            tags: Some(vec!["巴铁维修".to_string(), "硬核机械".to_string()]),
            cover_path: Some("/Users/demo/cover-v2.png".to_string()),
            ai_disclosure: Some(true),
            ai_disclosure_text: Some("含 AI 预设声线配音".to_string()),
            publish_status: Some(PublishStatus::Exported),
        })
        .unwrap();
    assert_eq!(updated_exp.title, "巴铁维修 第27集（定稿版）");
    assert_eq!(updated_exp.cover_path, "/Users/demo/cover-v2.png");
    assert_eq!(updated_exp.publish_status, PublishStatus::Exported);
    assert_eq!(updated_exp.metadata["publishStatus"], "exported");
}

#[test]
fn test_rs04_wal_checkpoint_backup_and_restore_including_corruption_rejection() {
    let (dir, repo) = setup_seeded_repo();
    let backups = BackupService::new(repo.db().clone(), dir.path());

    // Write a mutation right before backup so WAL holds uncheckpointed frames.
    repo.update_script("ws-1", "备份前的原创解说词（WAL 未手动刷盘）")
        .unwrap();
    let wal_path = dir.path().join("docuvideo.db-wal");
    assert!(wal_path.exists(), "WAL file should exist after writes");

    let bkp = backups
        .create_backup(Some("测试 WAL 检查点备份".to_string()), None)
        .unwrap();
    assert_eq!(bkp.integrity_status, "ok");
    assert_eq!(bkp.schema_version, 5);
    assert!(bkp.size_bytes > 0);
    assert!(std::path::Path::new(&bkp.file_path).is_file());

    // Mutate live DB after backup
    repo.update_script("ws-1", "备份后被修改的新文案").unwrap();
    repo.create_project(CreateProjectInput {
        name: "备份后新增项目".to_string(),
        group_name: None,
        avatar: None,
        is_favorite: None,
        budget_limit: None,
    })
    .unwrap();
    assert_eq!(repo.list_projects().unwrap().len(), 4);

    // Reject path traversal IDs and unsafe custom destinations
    assert_eq!(
        backups.restore_backup("../escape").unwrap_err().code,
        ErrorCode::ValidationError
    );
    assert_eq!(
        backups
            .create_backup(None, Some("relative/dir"))
            .unwrap_err()
            .code,
        ErrorCode::ValidationError
    );
    assert_eq!(
        backups
            .create_backup(None, Some("/etc/docuvideo-nope"))
            .unwrap_err()
            .code,
        ErrorCode::ValidationError
    );

    // Create a corrupt backup entry inside backups/ and verify restore refuses WITHOUT touching live DB.
    let corrupt_id = "bkp-corrupt-test";
    let corrupt_db = backups.backups_dir().join(format!("{corrupt_id}.db"));
    let corrupt_meta = backups.backups_dir().join(format!("{corrupt_id}.json"));
    std::fs::write(&corrupt_db, b"NOT_A_VALID_SQLITE_DATABASE_CORRUPTED").unwrap();
    std::fs::write(
        &corrupt_meta,
        serde_json::to_string_pretty(&serde_json::json!({
            "id": corrupt_id,
            "fileName": format!("{corrupt_id}.db"),
            "filePath": corrupt_db.display().to_string(),
            "schemaVersion": 5,
            "sizeBytes": 37,
            "integrityStatus": "ok",
            "note": "corrupt",
            "createdAt": "2026-12-29T12:00:00Z"
        }))
        .unwrap(),
    )
    .unwrap();
    let corrupt_err = backups.restore_backup(corrupt_id).unwrap_err();
    assert_eq!(corrupt_err.code, ErrorCode::ValidationError);
    // Live DB must be completely untouched after rejected corrupt restore!
    assert_eq!(repo.list_projects().unwrap().len(), 4);
    assert_eq!(
        repo.get_script("ws-1").unwrap().text,
        "备份后被修改的新文案"
    );

    // Restore valid backup -> data reverts to backup point, rollback snapshot created.
    let restored = backups.restore_backup(&bkp.id).unwrap();
    assert_eq!(restored.schema_version, 5);
    assert_eq!(repo.list_projects().unwrap().len(), 3);
    assert_eq!(
        repo.get_script("ws-1").unwrap().text,
        "备份前的原创解说词（WAL 未手动刷盘）"
    );
    let list = backups.list_backups().unwrap();
    assert!(list.iter().any(|r| r.id == restored.rollback_backup.id));
    assert!(list.iter().any(|r| r.id == bkp.id));

    // Delete backup removes both DB and manifest
    backups.delete_backup(corrupt_id).unwrap();
    assert!(!corrupt_db.exists());
    assert!(!corrupt_meta.exists());
}

#[test]
fn test_rs06_secret_store_masks_values_and_never_persists_plaintext_in_sqlite() {
    let (_dir, repo) = setup_seeded_repo();
    let backend = Arc::new(InMemorySecretBackend::new());
    let secrets = SecretService::new(repo.db().clone(), backend);

    let plaintext = "sk-docuvideo-super-secret-9876";
    let info = secrets.set_secret("cloud_api_key", plaintext).unwrap();
    assert!(info.exists);
    assert_eq!(info.masked_value.as_deref(), Some("sk-****9876"));

    // Public read returns masked metadata only, NEVER plaintext
    let fetched = secrets.get_secret_info("cloud_api_key").unwrap();
    assert!(fetched.exists);
    assert_eq!(fetched.masked_value.as_deref(), Some("sk-****9876"));
    let serialized = serde_json::to_string(&fetched).unwrap();
    assert!(!serialized.contains(plaintext));

    // SQLite metadata table must NOT contain plaintext secret
    let db_masked: String = {
        let conn = repo.db().lock().unwrap();
        conn.query_row(
            "SELECT masked_preview FROM secret_refs WHERE key = 'cloud_api_key'",
            [],
            |r| r.get(0),
        )
        .unwrap()
    };
    assert!(!db_masked.contains(plaintext));

    let keys = secrets.list_secret_keys().unwrap();
    assert_eq!(keys.len(), 1);
    assert_eq!(keys[0].key, "cloud_api_key");

    // Rust-internal helper still resolves plaintext for outbound/sidecar usage
    assert_eq!(
        secrets
            .get_secret_plaintext_internal("cloud_api_key")
            .unwrap()
            .as_deref(),
        Some(plaintext)
    );

    // Validation rejects empty secret & unsafe key names
    assert_eq!(
        secrets.set_secret("bad key!", "abc").unwrap_err().code,
        ErrorCode::ValidationError
    );
    assert_eq!(
        secrets.set_secret("cloud_api_key", "   ").unwrap_err().code,
        ErrorCode::ValidationError
    );

    // Delete removes both backend value and SQLite reference
    secrets.delete_secret("cloud_api_key").unwrap();
    assert!(!secrets.get_secret_info("cloud_api_key").unwrap().exists);
    assert!(secrets.list_secret_keys().unwrap().is_empty());
}

#[test]
fn test_rs07_single_slot_queue_priority_recovery_and_budget_idempotency() {
    let (_dir, repo) = setup_seeded_repo();
    // Clear demo tasks so queue cap / single-slot priority checks are deterministic.
    {
        let conn = repo.db().lock().unwrap();
        conn.execute("DELETE FROM tasks", []).unwrap();
    }
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter.clone()).with_limits(1, 3);

    // Create a clean project with explicit budget limit $1.50
    let proj = repo
        .create_project(CreateProjectInput {
            name: "队列与预算测试项目".to_string(),
            group_name: None,
            avatar: None,
            is_favorite: None,
            budget_limit: Some(1.5),
        })
        .unwrap();

    // Enqueue 3 tasks: low priority batch ($0.60), high priority interactive ($0.50), normal ($0.30)
    let t_low = tasks
        .enqueue(CreateTaskInput {
            project_id: proj.id.clone(),
            material_id: None,
            kind: TaskKind::Analyze,
            stage: Some("批量画面分析".to_string()),
            model_used: None,
            idempotency_key: Some("q-low".to_string()),
            payload: None,
            priority: Some(20),
            estimated_cost: Some(0.6),
        })
        .unwrap();
    let t_high = tasks
        .enqueue(CreateTaskInput {
            project_id: proj.id.clone(),
            material_id: None,
            kind: TaskKind::Script,
            stage: Some("交互文案生成".to_string()),
            model_used: None,
            idempotency_key: Some("q-high".to_string()),
            payload: None,
            priority: Some(100),
            estimated_cost: Some(0.5),
        })
        .unwrap();
    let t_mid = tasks
        .enqueue(CreateTaskInput {
            project_id: proj.id.clone(),
            material_id: None,
            kind: TaskKind::Voice,
            stage: Some("配音合成".to_string()),
            model_used: None,
            idempotency_key: Some("q-mid".to_string()),
            payload: None,
            priority: Some(50),
            estimated_cost: Some(0.3),
        })
        .unwrap();

    // Queue limit (3) enforced
    let q_full = tasks
        .enqueue(CreateTaskInput {
            project_id: proj.id.clone(),
            material_id: None,
            kind: TaskKind::Export,
            stage: None,
            model_used: None,
            idempotency_key: None,
            payload: None,
            priority: None,
            estimated_cost: None,
        })
        .unwrap_err();
    assert_eq!(q_full.code, ErrorCode::Conflict);

    // Budget reserved = 0.6 + 0.5 + 0.3 = 1.40, available = 0.10
    let bs = tasks.get_budget_state(&proj.id).unwrap();
    assert!((bs.budget_reserved - 1.4).abs() < 1e-6);
    assert!((bs.budget_available - 0.1).abs() < 1e-6);
    assert_eq!(bs.active_reserved_task_count, 3);

    // Multi-threaded concurrent dispatch: strictly ONE task may acquire the single slot, and it must be t_high!
    let mut handles = Vec::new();
    for _ in 0..4 {
        let svc = tasks.clone();
        handles.push(std::thread::spawn(move || svc.dispatch_next().unwrap()));
    }
    let winners: Vec<_> = handles
        .into_iter()
        .filter_map(|h| h.join().unwrap())
        .collect();
    assert_eq!(winners.len(), 1, "only 1 task must run at a time");
    assert_eq!(winners[0].id, t_high.id);
    assert_eq!(tasks.get_queue_state().unwrap().running_count, 1);
    assert!(tasks.dispatch_next().unwrap().is_none());

    // Over-budget enqueue rejected with BUDGET_BLOCKED (free a slot first so we hit budget gate, not queue cap)
    let over_err = tasks
        .enqueue(CreateTaskInput {
            project_id: proj.id.clone(),
            material_id: None,
            kind: TaskKind::Render,
            stage: None,
            model_used: None,
            idempotency_key: None,
            payload: None,
            priority: None,
            estimated_cost: Some(0.5),
        })
        .unwrap_err();
    assert_eq!(over_err.code, ErrorCode::BudgetBlocked);

    // Restart recovery while t_high is running: marked interrupted & returned to queued, reservation preserved!
    let recovery = tasks.recover_on_startup().unwrap();
    assert_eq!(recovery.recovered_task_ids, vec![t_high.id.clone()]);
    let after_recover = repo.get_task(&t_high.id).unwrap();
    assert_eq!(after_recover.status, TaskStatus::Queued);
    assert!(after_recover.interrupted);
    assert_eq!(after_recover.budget_state, TaskBudgetState::Reserved);
    assert_eq!(after_recover.error_code.as_deref(), Some("INTERRUPTED"));
    assert_eq!(tasks.get_queue_state().unwrap().running_count, 0);

    // Re-dispatch picks t_high again; complete with actual_cost=0.40 (settles 0.40, frees 0.10 unused reserve)
    let redispatched = tasks.dispatch_next().unwrap().unwrap();
    assert_eq!(redispatched.id, t_high.id);
    tasks
        .apply_complete_callback(
            &t_high.id,
            TaskCompleteCallback {
                stage: Some("完成".to_string()),
                model_used: None,
                message: None,
                result_payload: None,
                actual_cost: Some(0.4),
            },
        )
        .unwrap();
    // Settling again is strictly idempotent!
    assert!(!repo.settle_task_budget(&t_high.id, Some(0.4)).unwrap());
    let bs2 = tasks.get_budget_state(&proj.id).unwrap();
    assert!((bs2.budget_used - 0.4).abs() < 1e-6);
    assert!((bs2.budget_reserved - 0.9).abs() < 1e-6);

    // Dispatch next picks t_mid (priority 50 before t_low priority 20), then fail with incurred=0.10
    let second = tasks.dispatch_next().unwrap().unwrap();
    assert_eq!(second.id, t_mid.id);
    tasks
        .apply_fail_callback(
            &t_mid.id,
            TaskFailCallback {
                error_code: "MODEL_MISSING".to_string(),
                error_message: "missing".to_string(),
                stage: None,
                actual_cost: Some(0.1),
            },
        )
        .unwrap();
    // Releasing again is strictly idempotent!
    assert!(!repo.release_task_budget(&t_mid.id, Some(0.1)).unwrap());
    let bs3 = tasks.get_budget_state(&proj.id).unwrap();
    assert!((bs3.budget_used - 0.5).abs() < 1e-6);
    assert!((bs3.budget_reserved - 0.6).abs() < 1e-6);

    // Pause / resume / cancel on t_low releases its $0.60 reservation cleanly
    let third = tasks.dispatch_next().unwrap().unwrap();
    assert_eq!(third.id, t_low.id);
    let paused = tasks.pause(&t_low.id).unwrap();
    assert_eq!(paused.status, TaskStatus::Paused);
    assert!(paused.checkpoint.get("pausedAt").is_some());
    assert_eq!(tasks.resume(&t_low.id).unwrap().status, TaskStatus::Running);
    tasks.cancel(&t_low.id).unwrap();
    let bs4 = tasks.get_budget_state(&proj.id).unwrap();
    assert!((bs4.budget_used - 0.5).abs() < 1e-6);
    assert!((bs4.budget_reserved - 0.0).abs() < 1e-6);
    assert!((bs4.budget_available - 1.0).abs() < 1e-6);
}

#[test]
fn test_legacy_bundle_data_dir_migration_preserves_original() {
    let root = TempDir::new().unwrap();
    let legacy_dir = root.path().join("com.docuvideo.app");
    let new_dir = root.path().join("com.docuvideo.desktop");

    let legacy_db = Database::open_in_dir(&legacy_dir).unwrap();
    seed_demo_data(&legacy_db).unwrap();
    let legacy_repo = Repository::new(legacy_db);
    legacy_repo
        .update_script("ws-1", "旧目录中的用户脚本")
        .unwrap();
    std::fs::create_dir_all(legacy_dir.join("backups")).unwrap();
    std::fs::write(legacy_dir.join("backups/note.txt"), b"keep-me").unwrap();

    let resolved = resolve_and_migrate_app_data_dir(&new_dir, &legacy_dir);
    assert_eq!(resolved, new_dir);
    assert!(new_dir.join("docuvideo.db").is_file());
    assert!(new_dir.join("backups/note.txt").is_file());
    assert!(new_dir.join(".migrated_from_legacy").is_file());
    // Original legacy dir must remain intact as rollback safety net!
    assert!(legacy_dir.join("docuvideo.db").is_file());

    let migrated_db = Database::open_in_dir(&new_dir).unwrap();
    let migrated_repo = Repository::new(migrated_db);
    assert_eq!(
        migrated_repo.get_script("ws-1").unwrap().text,
        "旧目录中的用户脚本"
    );
}
