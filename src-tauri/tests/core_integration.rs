use std::sync::Arc;
use std::time::Duration;

use docuvideo_lib::backup::{validate_custom_dest_dir, BackupService};
use docuvideo_lib::callback::{
    CallbackDispatcher, CallbackEndpointPublicInfo, InternalCallbackServer, INTERNAL_TOKEN_HEADER,
};
use docuvideo_lib::db::{resolve_and_migrate_app_data_dir, Database};
use docuvideo_lib::device::detect_device_info;
use docuvideo_lib::edl::{
    build_edl_for_material, build_sidecar_edl_payload, validate_and_build_edl,
};
use docuvideo_lib::error::ErrorCode;
use docuvideo_lib::executor::TaskExecutor;
use docuvideo_lib::models::{
    AddMaterialInput, BatchItemStatus, BatchStage, CreateCategoryInput, CreateEpisodeInput,
    CreateProjectInput, CreateTaskInput, EpisodeStatus, ExportOptionsInput, MaterialStatus,
    PublishMetadataInput, PublishStatus, QueueEpisodesInput, RightsStatus, SegmentStatus,
    StyleProfileStatus, TaskBudgetState, TaskCompleteCallback, TaskFailCallback,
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
    // Legacy workbench/EDL/export integration tests use `mat-batie-27` as a pre-populated
    // editable fixture; role-isolation tests call `seed_demo_data` directly without this helper.
    {
        let conn = db.lock().expect("lock db");
        conn.execute(
            "UPDATE materials SET role = 'source' WHERE id = 'mat-batie-27'",
            [],
        )
        .expect("promote mat-batie-27 fixture to source");
    }
    (dir, Repository::new(db))
}

/// Replaces seeded demo material `mat-batie-27` (`/demo/demo-source.mp4`) with a real temp file
/// in tests that exercise stub-sidecar analyze/export pipelines rather than demo blocking.
fn make_mat_batie_real_for_test(repo: &Repository, dir: &std::path::Path) {
    let fake_video = dir.join("fixture-batie-27.mp4");
    std::fs::write(&fake_video, b"fake-mp4-fixture-bytes").expect("write fixture video");
    let conn = repo.db().lock().expect("lock db");
    conn.execute(
        "UPDATE materials
         SET file_path = ?1,
             role = 'source',
             metadata_json = json_remove(metadata_json, '$.isDemo')
         WHERE id = 'mat-batie-27'",
        rusqlite::params![fake_video.display().to_string()],
    )
    .expect("update mat-batie-27 fixture");
}

#[test]
fn test_migrations_wal_foreign_keys_and_seed_idempotency() {
    let dir = TempDir::new().expect("temp dir");
    let db = Database::open_in_dir(dir.path()).expect("open db");

    assert_eq!(db.journal_mode().unwrap().to_lowercase(), "wal");
    assert!(db.foreign_keys_enabled().unwrap());
    assert_eq!(db.schema_version().unwrap(), 16);

    assert!(seed_demo_data(&db).unwrap());
    assert!(!seed_demo_data(&db).unwrap(), "second seed must be a no-op");

    let repo = Repository::new(db.clone());
    assert_eq!(repo.list_projects().unwrap().len(), 3);
    assert_eq!(repo.list_categories(Some("proj-batie")).unwrap().len(), 2);
    assert_eq!(repo.list_episodes(None, None).unwrap().len(), 7);
    assert_eq!(repo.list_episodes(Some("cat-truck"), Some("proj-batie")).unwrap().len(), 4);
    assert_eq!(repo.list_materials(Some("proj-batie"), None).unwrap().len(), 4);
    assert_eq!(repo.list_voice_presets().unwrap().len(), 4);
    assert_eq!(
        repo.get_material("mat-batie-27").unwrap().role,
        docuvideo_lib::models::MaterialRole::Reference
    );
    assert_eq!(
        repo.get_material("mat-batie-28").unwrap().role,
        docuvideo_lib::models::MaterialRole::Source
    );

    // Promote demo fixture to source so we can verify re-seed doesn't overwrite user script edits
    {
        let conn = db.lock().unwrap();
        conn.execute("UPDATE materials SET role = 'source' WHERE id = 'mat-batie-27'", [])
            .unwrap();
    }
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
            role: None,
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
            speed: s.speed,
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

    // Honest pause semantics: queued -> paused -> queued is valid; running -> paused is rejected
    let paused = tasks.pause(&t.id).unwrap();
    assert_eq!(paused.status, TaskStatus::Paused);
    assert_eq!(tasks.resume(&t.id).unwrap().status, TaskStatus::Queued);

    // Transition queued -> running; running -> paused must fail cleanly
    repo.transition_task_status(&t.id, TaskStatus::Running, Some(20), None, None)
        .unwrap();
    let running_pause_err = tasks.pause(&t.id).unwrap_err();
    assert_eq!(running_pause_err.code, ErrorCode::InvalidTransition);
    assert!(running_pause_err.message.contains("取消"));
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
    let (dir, repo) = setup_seeded_repo();
    let media_file = dir.path().join("projects/proj-batie/media/mat-batie-28.mkv");
    std::fs::create_dir_all(media_file.parent().unwrap()).unwrap();
    std::fs::write(&media_file, b"fake-video-bytes").unwrap();
    let export_pkg_dir = dir.path().join("exports/batie-ep27-r01");
    std::fs::create_dir_all(&export_pkg_dir).unwrap();
    std::fs::write(export_pkg_dir.join("video.mp4"), b"fake-mp4").unwrap();
    std::fs::write(export_pkg_dir.join("zh-Hans.srt"), b"").unwrap();
    std::fs::write(export_pkg_dir.join("meta.json"), b"{}").unwrap();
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
    let media_path_str = media_file.canonicalize().unwrap().display().to_string();
    let mat_resp = client
        .post(format!(
            "{}/internal/v1/materials/mat-batie-28/result",
            server.info.base_url
        ))
        .header(INTERNAL_TOKEN_HEADER, &server.info.token)
        .json(&serde_json::json!({
            "taskId": task.id,
            "status": "ready",
            "filePath": media_path_str,
            "durationSec": 1456.25,
            "rawFingerprint": "sha256:raw123456",
            "publishedFingerprint": "sha256:pubabcdef123456",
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
        Some(media_path_str.as_str())
    );
    assert_eq!(
        updated_mat.fingerprint.as_deref(),
        Some("sha256:pubabcdef123456")
    );
    assert_eq!(
        updated_mat.raw_fingerprint.as_deref(),
        Some("sha256:raw123456")
    );
    assert_eq!(
        updated_mat.published_fingerprint.as_deref(),
        Some("sha256:pubabcdef123456")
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

    // 7. Python writes rendered export package result (validated inside allowed root & existing video.mp4)
    let export_pkg_str = export_pkg_dir.canonicalize().unwrap().display().to_string();
    let bad_status_resp = client
        .post(format!(
            "{}/internal/v1/exports/{}/result",
            server.info.base_url, export_rec.id
        ))
        .header(INTERNAL_TOKEN_HEADER, &server.info.token)
        .json(&serde_json::json!({
            "status": "arbitrary_fake_status",
            "packagePath": export_pkg_str
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_status_resp.status(), 400);

    let escape_resp = client
        .post(format!(
            "{}/internal/v1/exports/{}/result",
            server.info.base_url, export_rec.id
        ))
        .header(INTERNAL_TOKEN_HEADER, &server.info.token)
        .json(&serde_json::json!({
            "status": "completed",
            "packagePath": "/etc/passwd"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(escape_resp.status(), 401);

    let exp_resp = client
        .post(format!(
            "{}/internal/v1/exports/{}/result",
            server.info.base_url, export_rec.id
        ))
        .header(INTERNAL_TOKEN_HEADER, &server.info.token)
        .json(&serde_json::json!({
            "status": "completed",
            "packagePath": export_pkg_str,
            "metadata": {
                "videoPath": format!("{export_pkg_str}/video.mp4"),
                "srtPath": format!("{export_pkg_str}/zh-Hans.srt"),
                "metaPath": format!("{export_pkg_str}/meta.json")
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
        format!("{export_pkg_str}/video.mp4")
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
            let body = r#"{"status":"ok","version":"0.1.0","ffmpegOk":true,"modelsReady":false,"vlmReady":false,"llmReady":false,"ttsReady":false,"asrReady":false}"#;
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
    assert!(health.ffmpeg_ok);
    assert!(!health.models_ready);
    assert_eq!(health.version.as_deref(), Some("0.1.0"));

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

    // Batch queue selected episodes in cat-truck: ep-28's material is still crawling (not ready),
    // so strict queueing MUST reject and report structured `blocked` details.
    let blocked_err = repo
        .queue_episodes(QueueEpisodesInput {
            project_id: Some("proj-batie".to_string()),
            category_id: None,
            episode_ids: Some(vec!["ep-27".to_string(), "ep-28".to_string()]),
            kind: Some(TaskKind::Analyze),
            stage: None,
            model_used: None,
            estimated_cost: None,
            skip_blocked: None,
        })
        .unwrap_err();
    assert_eq!(blocked_err.code, ErrorCode::ValidationError);
    let blocked_list = blocked_err.details.unwrap()["blocked"].as_array().cloned().unwrap();
    assert_eq!(blocked_list.len(), 1);
    assert_eq!(blocked_list[0]["episodeId"], "ep-28");
    assert_eq!(blocked_list[0]["blockCode"], "MISSING_MATERIAL");

    // preview_batch_queue reports exact readiness per episode
    let checks = repo
        .preview_batch_queue(&QueueEpisodesInput {
            project_id: Some("proj-batie".to_string()),
            category_id: None,
            episode_ids: Some(vec!["ep-27".to_string(), "ep-28".to_string()]),
            kind: Some(TaskKind::Analyze),
            stage: None,
            model_used: None,
            estimated_cost: Some(0.25),
            skip_blocked: None,
        })
        .unwrap();
    assert_eq!(checks.len(), 2);
    assert!(checks[0].ready);
    assert!(!checks[1].ready);
    assert_eq!(checks[0].estimated_cost, 0.25);

    // With skip_blocked=true, only ready ep-27 is queued, with no obsolete hardcoded model string.
    let queued = repo
        .queue_episodes(QueueEpisodesInput {
            project_id: Some("proj-batie".to_string()),
            category_id: None,
            episode_ids: Some(vec!["ep-27".to_string(), "ep-28".to_string()]),
            kind: Some(TaskKind::Analyze),
            stage: None,
            model_used: None,
            estimated_cost: Some(0.0),
            skip_blocked: Some(true),
        })
        .unwrap();
    assert_eq!(queued.len(), 1);
    assert_eq!(queued[0].status, TaskStatus::Queued);
    assert_eq!(queued[0].payload["batch"], true);
    assert_eq!(queued[0].payload["episodeId"], "ep-27");
    assert_eq!(queued[0].payload["materialId"], "mat-batie-27");
    assert_eq!(queued[0].payload["requiresApproval"], true);
    assert_eq!(queued[0].payload["failedOnlyRetry"], true);
    assert_ne!(
        queued[0].model_used.as_deref().unwrap_or(""),
        "Qwen2.5-VL-7B-Instruct · MLX 4-bit"
    );

    // Verify queued batch task integrates with honest pause/resume/cancel/retry lifecycle
    let first_id = queued[0].id.clone();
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
    assert_eq!(bkp.schema_version, 16);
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
    assert_eq!(restored.schema_version, 16);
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
                seq: Some(1),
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
                seq: Some(1),
                actual_cost: Some(0.1),
            },
        )
        .unwrap();
    // Releasing again is strictly idempotent!
    assert!(!repo.release_task_budget(&t_mid.id, Some(0.1)).unwrap());
    let bs3 = tasks.get_budget_state(&proj.id).unwrap();
    assert!((bs3.budget_used - 0.5).abs() < 1e-6);
    assert!((bs3.budget_reserved - 0.6).abs() < 1e-6);

    // Honest pause semantics: queued tasks pause/resume cleanly, while running tasks must cancel instead.
    let paused = tasks.pause(&t_low.id).unwrap();
    assert_eq!(paused.status, TaskStatus::Paused);
    assert!(paused.checkpoint.get("pausedAt").is_some());
    assert_eq!(tasks.resume(&t_low.id).unwrap().status, TaskStatus::Queued);
    let third = tasks.dispatch_next().unwrap().unwrap();
    assert_eq!(third.id, t_low.id);
    assert_eq!(
        tasks.pause(&t_low.id).unwrap_err().code,
        ErrorCode::InvalidTransition
    );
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
    {
        let conn = legacy_db.lock().unwrap();
        conn.execute("UPDATE materials SET role = 'source' WHERE id = 'mat-batie-27'", [])
            .unwrap();
    }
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

#[tokio::test]
async fn test_rv01_executor_submit_stream_artifacts_and_autonext_with_stub_sidecar() {
    use std::sync::Mutex;

    let (dir, repo) = setup_seeded_repo();
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter.clone());

    // Ensure single slot is free (fresh seed no longer inserts fake demo tasks).
    let _ = tasks.cancel("task-27");
    let _ = tasks.cancel("task-28");

    let mat_file = dir.path().join("projects/proj-batie/media/source.mp4");
    std::fs::create_dir_all(mat_file.parent().unwrap()).unwrap();
    std::fs::write(&mat_file, b"stub-source").unwrap();
    repo.apply_material_result(
        "mat-batie-27",
        docuvideo_lib::models::MaterialResultCallback {
            task_id: None,
            status: Some(MaterialStatus::Ready),
            file_path: Some(mat_file.canonicalize().unwrap().display().to_string()),
            duration_sec: Some(64.0),
            fingerprint: None,
            raw_fingerprint: None,
            published_fingerprint: None,
            source_id: None,
            validator: None,
            error_message: None,
            metadata: None,
        },
    )
    .unwrap();

    // Enqueue two tasks: first analyze (returns 2 segments), second script (updates ws-1)
    let t1 = tasks
        .enqueue(CreateTaskInput {
            project_id: "proj-batie".to_string(),
            material_id: Some("mat-batie-27".to_string()),
            kind: TaskKind::Analyze,
            stage: Some("画面分析".to_string()),
            model_used: Some("stub-vlm".to_string()),
            idempotency_key: None,
            payload: None,
            priority: Some(80),
            estimated_cost: None,
        })
        .unwrap();
    let t2 = tasks
        .enqueue(CreateTaskInput {
            project_id: "proj-batie".to_string(),
            material_id: Some("mat-batie-27".to_string()),
            kind: TaskKind::Script,
            stage: Some("文案".to_string()),
            model_used: Some("stub-llm".to_string()),
            idempotency_key: None,
            payload: Some(serde_json::json!({
                "segmentId": "seg-a",
                "segment": { "id": "seg-a", "title": "片段A", "sceneSummary": "测试" },
                "draft": "旧文案"
            })),
            priority: Some(50),
            estimated_cost: None,
        })
        .unwrap();

    // Start stub loopback HTTP sidecar
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let submitted_kinds: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let submitted_clone = submitted_kinds.clone();

    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let submitted_inner = submitted_clone.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 16384];
                let n = stream.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                let mut parts = first_line.split_whitespace();
                let method = parts.next().unwrap_or("");
                let path = parts.next().unwrap_or("");
                let body = req.split("\r\n\r\n").nth(1).unwrap_or("");

                if method == "GET" && path == "/health" {
                    let payload = r#"{"status":"ok","version":"0.1.0","ffmpegOk":true,"modelsReady":true,"vlmReady":true,"llmReady":true}"#;
                    let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}", payload.len());
                    let _ = stream.write_all(resp.as_bytes()).await;
                } else if method == "POST" && path == "/tasks" {
                    let parsed: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
                    let kind = parsed["kind"].as_str().unwrap_or("").to_string();
                    let tid = parsed["taskId"].as_str().unwrap_or("x").to_string();
                    submitted_inner.lock().unwrap().push(kind.clone());
                    let payload = serde_json::json!({
                        "taskId": tid,
                        "kind": kind,
                        "status": "queued",
                        "stage": kind,
                        "progress": 0,
                        "seq": 1
                    })
                    .to_string();
                    let resp = format!("HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}", payload.len());
                    let _ = stream.write_all(resp.as_bytes()).await;
                } else if method == "GET" && path.contains("/events") {
                    let tid = path.split('/').nth(2).unwrap_or("x");
                    let ev1 = serde_json::json!({
                        "taskId": tid, "seq": 2, "status": "running", "stage": "exec", "progress": 50, "message": "halfway"
                    });
                    let ev2 = if submitted_inner.lock().unwrap().last().map(|s| s.as_str()) == Some("pipeline.segment") {
                        serde_json::json!({
                            "taskId": tid, "seq": 3, "status": "completed", "stage": "done", "progress": 100,
                            "result": {
                                "segments": [
                                    {"id": "seg-a", "title": "片段A", "srcIn": 0.0, "srcOut": 10.0, "sceneSummary": "开场", "reasonType": "keep", "confidence": 0.92},
                                    {"id": "seg-b", "title": "片段B", "srcIn": 10.0, "srcOut": 20.0, "sceneSummary": "空镜", "reasonType": "filler", "confidence": 0.85}
                                ]
                            }
                        })
                    } else {
                        serde_json::json!({
                            "taskId": tid, "seq": 3, "status": "completed", "stage": "done", "progress": 100,
                            "result": { "candidates": ["真实 sidecar 生成的新解说文案"] }
                        })
                    };
                    let ndjson = format!("{ev1}\n{ev2}\n");
                    let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{ndjson}", ndjson.len());
                    let _ = stream.write_all(resp.as_bytes()).await;
                } else {
                    let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").await;
                }
            });
        }
    });

    make_mat_batie_real_for_test(&repo, dir.path());
    let exec = TaskExecutor::new(repo.clone(), tasks.clone(), dir.path().to_path_buf(), "test-token".to_string())
        .with_base_url(format!("http://127.0.0.1:{port}"));
    let executed = exec.run_dispatch_cycle().await.unwrap();
    assert_eq!(executed, 2, "expected both queued tasks to run sequentially");

    assert_eq!(repo.get_task(&t1.id).unwrap().status, TaskStatus::Completed);
    assert_eq!(repo.get_task(&t2.id).unwrap().status, TaskStatus::Completed);
    assert_eq!(repo.get_task(&t1.id).unwrap().sidecar_cursor_seq, 3);

    // Per docs: analysis segments must start as `keep` (human confirms deletions).
    let segs = repo.list_workbench_segments("mat-batie-27").unwrap();
    assert_eq!(segs.len(), 2);
    assert!(segs.iter().all(|s| s.status == SegmentStatus::Keep));
    assert!(segs[1].ai_suggested_delete);

    // Script task wrote new candidate back to SQLite
    let scripts = repo.list_scripts("mat-batie-27").unwrap();
    assert_eq!(scripts[0].text, "真实 sidecar 生成的新解说文案");

    // Duplicate callback seq must be deduplicated idempotently
    assert!(!repo.record_callback_event_if_new(&t1.id, Some(3), "complete").unwrap());
    assert!(repo.record_callback_event_if_new(&t1.id, Some(4), "progress").unwrap());
}

#[test]
fn test_rv02_rv03_rv04_security_edl_voice_dedup_and_backup_paths() {
    let (_dir, repo) = setup_seeded_repo();

    // RV-02: Untrusted sidecar executable MUST be rejected
    let err = SidecarManager::find_trusted_binary(Some("/bin/sh"), None).unwrap_err();
    assert_eq!(err.code, ErrorCode::Unauthorized);
    let trav = SidecarManager::find_trusted_binary(Some("/tmp/../docuvideo-engine"), None).unwrap_err();
    assert_eq!(trav.code, ErrorCode::ValidationError);

    // RV-02: Public callback endpoint struct MUST NOT serialize token
    let pub_info = CallbackEndpointPublicInfo {
        base_url: "http://127.0.0.1:9999".to_string(),
        port: 9999,
    };
    let pub_json = serde_json::to_value(&pub_info).unwrap();
    assert!(pub_json.get("token").is_none());

    // RV-03: Reordered EDL ([4,8) order=1 -> [0,4) order=2) emits explicit order
    let segs = repo.list_workbench_segments("mat-batie-27").unwrap();
    let mut reordered_ids: Vec<String> = segs.iter().map(|s| s.id.clone()).collect();
    reordered_ids.swap(0, 2); // move ch-3 ([16,26)) ahead of ch-1 ([0,8))
    repo.reorder_segments(&reordered_ids).unwrap();
    let edl = build_edl_for_material(&repo, "mat-batie-27").unwrap();
    assert_eq!(edl.clips[0].segment_id, "ch-3");
    assert_eq!(edl.clips[0].order, 1);
    assert_eq!(edl.clips[1].segment_id, "ch-1");
    assert_eq!(edl.clips[1].order, 2);
    let sidecar_edl = build_sidecar_edl_payload(&edl, false);
    assert_eq!(sidecar_edl["segments"][0]["id"], "ch-3");
    assert_eq!(sidecar_edl["segments"][0]["order"], 1);
    assert_eq!(sidecar_edl["segments"][1]["id"], "ch-1");
    assert_eq!(sidecar_edl["segments"][1]["order"], 2);

    // RV-03: Unverified voice preset MUST be blocked with VOICE_UNVERIFIED
    let exec = TaskExecutor::new(
        repo.clone(),
        TaskService::new(repo.clone(), Arc::new(RecordingEmitter::new())),
        _dir.path().to_path_buf(),
        "tok".to_string(),
    );
    let v_err = exec.ensure_voice_allowed("voice-docu-male").unwrap_err();
    assert_eq!(v_err.code, ErrorCode::VoiceUnverified);

    // RV-03: Canonical voice params strip non-canonical keys
    let params = TaskExecutor::build_canonical_voice_params(Some(1.1), Some(0.0), Some(50), None, None);
    assert_eq!(params["speed"], 1.1);
    assert_eq!(params["pauseMs"], 400);
    assert!(params.get("pauseLevel").is_none());
    assert!(params.get("emotionLevel").is_none());

    // RV-03: Duplicate published fingerprint in same project rejected with DUPLICATE_ASSET
    repo.apply_material_result(
        "mat-batie-28",
        docuvideo_lib::models::MaterialResultCallback {
            task_id: None,
            status: Some(MaterialStatus::Ready),
            file_path: None,
            duration_sec: None,
            fingerprint: None,
            raw_fingerprint: Some("sha256:raw-dup".to_string()),
            published_fingerprint: Some("sha256:pub-dup".to_string()),
            source_id: Some("vidA".to_string()),
            validator: None,
            error_message: None,
            metadata: None,
        },
    )
    .unwrap();
    let dup_err = repo
        .apply_material_result(
            "mat-batie-29",
            docuvideo_lib::models::MaterialResultCallback {
                task_id: None,
                status: Some(MaterialStatus::Ready),
                file_path: None,
                duration_sec: None,
                fingerprint: None,
                raw_fingerprint: None,
                published_fingerprint: Some("sha256:pub-dup".to_string()),
                source_id: None,
                validator: None,
                error_message: None,
                metadata: None,
            },
        )
        .unwrap_err();
    assert_eq!(dup_err.code, ErrorCode::DuplicateAsset);

    // RV-04: Backup dest_dir rejects protected system directory symlink escape
    let sym_dir = TempDir::new().unwrap();
    let link = sym_dir.path().join("escape_etc");
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("/etc", &link).unwrap();
        let sym_err = validate_custom_dest_dir(&link.display().to_string()).unwrap_err();
        assert_eq!(sym_err.code, ErrorCode::ValidationError);
    }
}

#[tokio::test]
async fn test_rv04_health_check_rejects_non_loopback_and_redirects() {
    // Non-loopback URL rejected
    let err = SidecarManager::health_check("http://example.com:8765", 1000)
        .await
        .unwrap_err();
    assert_eq!(err.code, ErrorCode::ValidationError);

    // Redirect rejected
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        if let Ok((mut stream, _)) = listener.accept().await {
            let mut buf = [0u8; 512];
            let _ = stream.read(&mut buf).await;
            let resp = "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/other\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            let _ = stream.write_all(resp.as_bytes()).await;
        }
    });
    let redir_err = SidecarManager::health_check(&format!("http://127.0.0.1:{port}"), 1500)
        .await
        .unwrap_err();
    assert_eq!(redir_err.code, ErrorCode::SidecarUnavailable);
}

#[test]
fn test_models_dir_creation_validation_and_sidecar_env_vars() {
    use docuvideo_lib::callback::CallbackEndpointInfo;
    use docuvideo_lib::model_manager::{
        build_sidecar_env_vars, ensure_model_dirs, resolve_models_root,
        validate_and_prepare_models_dir, DEFAULT_LLM_MODEL_TAG, DEFAULT_VLM_MODEL_TAG,
        MODEL_SUBDIRS,
    };

    let tmp = TempDir::new().unwrap();
    let data_dir = tmp.path().join("app_data");
    let custom_models = tmp.path().join("custom_models");
    let (_db_tmp, repo) = setup_seeded_repo();
    let mut settings = repo.get_settings().unwrap();
    settings.models_root = None;

    let default_root = resolve_models_root(&data_dir, &settings);
    assert_eq!(default_root, data_dir.join("models"));
    ensure_model_dirs(&default_root).unwrap();
    for sub in MODEL_SUBDIRS {
        assert!(default_root.join(sub).is_dir(), "missing subdir {sub}");
    }

    let cb = CallbackEndpointInfo {
        base_url: "http://127.0.0.1:9999".to_string(),
        port: 9999,
        token: "secret-tok".to_string(),
    };
    let envs: std::collections::HashMap<String, String> =
        build_sidecar_env_vars(&data_dir, &settings, Some(&cb))
            .into_iter()
            .collect();

    assert_eq!(
        envs.get("DOCUVIDEO_MODELS_DIR").unwrap(),
        &default_root.display().to_string()
    );
    assert_eq!(
        envs.get("OLLAMA_MODELS").unwrap(),
        &default_root.join("ollama").display().to_string()
    );
    assert_eq!(
        envs.get("DOCUVIDEO_PIPER_MODEL").unwrap(),
        &default_root
            .join("tts/piper-huayan/zh_CN-huayan-medium.onnx")
            .display()
            .to_string()
    );
    assert_eq!(
        envs.get("DOCUVIDEO_WHISPER_PATH").unwrap(),
        &default_root
            .join("asr/faster-whisper-small")
            .display()
            .to_string()
    );
    assert_eq!(envs.get("DOCUVIDEO_VLM_MODEL").unwrap(), DEFAULT_VLM_MODEL_TAG);
    assert_eq!(envs.get("DOCUVIDEO_LLM_MODEL").unwrap(), DEFAULT_LLM_MODEL_TAG);
    let allowed = envs.get("DOCUVIDEO_ALLOWED_ROOTS").unwrap();
    assert!(allowed.contains(&data_dir.display().to_string()));
    assert!(allowed.contains(&default_root.display().to_string()));
    assert_eq!(envs.get("DOCUVIDEO_TOKEN").unwrap(), "secret-tok");

    // Explicit overrides for whisper and piper take precedence.
    let override_whisper = tmp.path().join("ext_whisper");
    let override_piper = tmp.path().join("ext_piper.onnx");
    settings.whisper_model_path = Some(override_whisper.display().to_string());
    settings.piper_model_path = Some(override_piper.display().to_string());
    settings.models_root = Some(custom_models.display().to_string());
    let custom_envs: std::collections::HashMap<String, String> =
        build_sidecar_env_vars(&data_dir, &settings, None)
            .into_iter()
            .collect();
    assert_eq!(
        custom_envs.get("DOCUVIDEO_MODELS_DIR").unwrap(),
        &custom_models.display().to_string()
    );
    assert_eq!(
        custom_envs.get("DOCUVIDEO_WHISPER_PATH").unwrap(),
        &override_whisper.display().to_string()
    );
    assert_eq!(
        custom_envs.get("DOCUVIDEO_PIPER_MODEL").unwrap(),
        &override_piper.display().to_string()
    );

    // Path validation rejects relative, traversal, and system paths.
    assert!(validate_and_prepare_models_dir("relative/models").is_err());
    assert!(validate_and_prepare_models_dir("/tmp/../etc/models").is_err());
    assert!(validate_and_prepare_models_dir("/System/Library/models").is_err());
    let ok_dir = validate_and_prepare_models_dir(&custom_models.display().to_string()).unwrap();
    assert!(ok_dir.join("vlm").is_dir());
    assert!(ok_dir.join("ollama").is_dir());
}

#[tokio::test]
async fn test_models_list_fallback_and_model_missing_gate() {
    use docuvideo_lib::model_manager::{
        check_required_models_for_roles, summarize_models, ModelManager,
        RecordingModelProgressEmitter,
    };
    use docuvideo_lib::sidecar_client::SidecarClient;
    use std::sync::Arc;

    let (tmp, repo) = setup_seeded_repo();
    let emitter = Arc::new(RecordingModelProgressEmitter::new());
    let mgr = ModelManager::new(
        tmp.path().to_path_buf(),
        None,
        repo.clone(),
        SidecarManager::new(),
        None,
        emitter,
    );

    // Switch models dir via set_models_dir and verify SQLite persistence.
    let new_dir = tmp.path().join("unified_models");
    let info = mgr
        .set_models_dir(&new_dir.display().to_string(), None)
        .unwrap();
    assert_eq!(info.models_root, new_dir.display().to_string());
    assert!(!info.is_default);
    assert_eq!(info.subdirs.len(), 5);
    assert_eq!(
        repo.get_settings().unwrap().models_root.as_deref(),
        Some(new_dir.display().to_string().as_str())
    );

    // Unreachable sidecar port -> graceful local scan fallback (reads manifest when present).
    let dead_client = SidecarClient::new("http://127.0.0.1:1", "tok").unwrap();
    let list = mgr.list_models(&dead_client).await.unwrap();
    assert!(!list.sidecar_available);
    assert!(list.models.len() >= 5);
    assert!(list.models.iter().any(|m| m.id == "qwen3-vl-2b" && m.required));
    assert!(list.models.iter().any(|m| m.id == "kokoro-zh" && !m.required));
    assert!(list.message.as_deref().unwrap_or("").contains("未就绪"));

    let summary = summarize_models(&list);
    assert!(!summary.all_required_ready);
    assert_eq!(summary.required_total, 4);
    assert_eq!(summary.required_installed, 0);

    // Missing VLM model triggers structured MODEL_MISSING error with model name & guidance.
    let err = check_required_models_for_roles(&list, &["vlm"], "画面分析").unwrap_err();
    assert_eq!(err.code, ErrorCode::ModelMissing);
    assert!(err.message.contains("Qwen3-VL 2B"));
    assert!(err.message.contains("设置"));
}

#[tokio::test]
async fn test_models_download_progress_events_and_cancel_with_stub_sidecar() {
    use docuvideo_lib::model_manager::{ModelManager, RecordingModelProgressEmitter};
    use docuvideo_lib::sidecar_client::SidecarClient;
    use std::sync::{Arc, Mutex};

    let cancelled_ids: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let cancelled_clone = cancelled_ids.clone();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let base_url = format!("http://127.0.0.1:{port}");

    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let cancelled_inner = cancelled_clone.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 4096];
                let n = stream.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let first_line = req.lines().next().unwrap_or("");
                let mut parts = first_line.split_whitespace();
                let method = parts.next().unwrap_or("");
                let path = parts.next().unwrap_or("");

                if method == "GET" && path == "/models" {
                    let body = serde_json::json!({
                        "modelsRoot": "/tmp/mock-models",
                        "diskFreeBytes": 50_000_000_000u64,
                        "totalInstalledBytes": 1_830_000_000u64,
                        "models": [
                            {
                                "id": "qwen3-1.7b",
                                "role": "llm",
                                "name": "Qwen3 1.7B",
                                "description": "LLM",
                                "required": true,
                                "license": "Apache-2.0",
                                "source": "Qwen/Qwen3-1.7B-GGUF",
                                "version": "Q8_0",
                                "totalBytes": 1_830_000_000u64,
                                "installed": true,
                                "status": "installed",
                                "installedBytes": 1_830_000_000u64,
                                "files": [],
                                "ollamaModel": "docuvideo-qwen3:1.7b"
                            },
                            {
                                "id": "faster-whisper-small",
                                "role": "asr",
                                "name": "Faster-Whisper Small",
                                "description": "ASR",
                                "required": true,
                                "license": "MIT",
                                "source": "Systran/faster-whisper-small",
                                "version": "small",
                                "totalBytes": 484_000_000u64,
                                "installed": false,
                                "status": "missing",
                                "installedBytes": 0u64,
                                "files": []
                            }
                        ]
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                } else if method == "POST" && path == "/tasks" {
                    let body = serde_json::json!({
                        "taskId": "mdl-task-1",
                        "kind": "models.download",
                        "status": "queued",
                        "stage": "download",
                        "progress": 0,
                        "seq": 1,
                        "message": "queued"
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                } else if method == "GET" && path.starts_with("/tasks/mdl-task-1/events") {
                    let evt1 = serde_json::json!({
                        "taskId": "mdl-task-1",
                        "seq": 2,
                        "status": "running",
                        "stage": "downloading",
                        "progress": 42,
                        "message": "Downloading 42%"
                    });
                    let evt2 = serde_json::json!({
                        "taskId": "mdl-task-1",
                        "seq": 3,
                        "status": "completed",
                        "stage": "verify",
                        "progress": 100,
                        "message": "Verified"
                    });
                    let ndjson = format!("{evt1}\n{evt2}\n");
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{ndjson}",
                        ndjson.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                } else if method == "POST" && path == "/tasks/mdl-task-cancel/cancel" {
                    cancelled_inner
                        .lock()
                        .unwrap()
                        .push("mdl-task-cancel".to_string());
                    let body = serde_json::json!({
                        "taskId": "mdl-task-cancel",
                        "status": "cancelled",
                        "stage": "cancel",
                        "progress": 10,
                        "seq": 2,
                        "cancelRequested": true
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                } else if method == "POST" && path == "/tasks/cancel-test" {
                    // unused
                } else {
                    let resp = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                    let _ = stream.write_all(resp.as_bytes()).await;
                }
            });
        }
    });

    let (tmp, repo) = setup_seeded_repo();
    let emitter = Arc::new(RecordingModelProgressEmitter::new());
    let mgr = ModelManager::new(
        tmp.path().to_path_buf(),
        None,
        repo,
        SidecarManager::new(),
        None,
        emitter.clone(),
    );
    let client = SidecarClient::new(&base_url, "dev-token").unwrap();

    // Real sidecar /models response is merged cleanly.
    let list = mgr.list_models(&client).await.unwrap();
    assert!(list.sidecar_available);
    assert_eq!(list.models.len(), 2);
    assert_eq!(list.models[0].id, "qwen3-1.7b");
    assert!(list.models[0].installed);
    assert!(!list.models[1].installed);

    // Download streams NDJSON events and emits model://progress events.
    let action = mgr
        .start_model_operation(&client, "faster-whisper-small", "download", false, None)
        .await
        .unwrap();
    assert_eq!(action.task_id, "mdl-task-1");

    // Wait briefly for background NDJSON consumer.
    tokio::time::sleep(std::time::Duration::from_millis(120)).await;
    let events = emitter.snapshot();
    assert!(events.len() >= 3, "expected >=3 events, got {events:?}");
    assert!(events.iter().any(|e| e.progress == 42 && e.status == "downloading"));
    assert!(events.iter().any(|e| e.progress == 100 && e.status == "installed"));

    // Verify model://progress mapping for cancel event.
    let cancel_evt = docuvideo_lib::model_manager::map_task_event_to_model_progress(
        "qwen3-vl-2b",
        "download",
        &docuvideo_lib::sidecar_client::SidecarTaskEvent {
            task_id: "mdl-task-cancel".to_string(),
            seq: 2,
            status: "cancelled".to_string(),
            stage: "cancel".to_string(),
            progress: 10,
            message: Some("Cancelled".to_string()),
            result: None,
            error: None,
        },
    );
    assert_eq!(cancel_evt.status, "cancelled");
    assert_eq!(cancel_evt.model_id, "qwen3-vl-2b");
}

#[test]
fn test_auto_start_sidecar_missing_stays_stopped_and_logs_warning() {
    use docuvideo_lib::backup::BackupService;
    use docuvideo_lib::db::Database;
    use docuvideo_lib::executor::TaskExecutor;
    use docuvideo_lib::model_manager::{ModelManager, RecordingModelProgressEmitter};
    use docuvideo_lib::secrets::{InMemorySecretBackend, SecretService};
    use docuvideo_lib::sidecar::{RecordingLogForwarder, SidecarState, TRUSTED_SIDECAR_NAME};
    use docuvideo_lib::state::AppState;
    use docuvideo_lib::tasks::{RecordingEmitter, TaskService};
    use std::sync::Arc;

    let (tmp, repo) = setup_seeded_repo();
    let missing_bin = tmp.path().join("missing/docuvideo-engine");
    let free_port = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let mut settings = repo.get_settings().unwrap();
    settings.sidecar_binary_path = Some(missing_bin.display().to_string());
    settings.local_service_port = free_port;
    repo.update_settings(settings).unwrap();

    let db = Database::open_in_dir(tmp.path()).unwrap();
    let tasks = TaskService::new(repo.clone(), Arc::new(RecordingEmitter::new()));
    let executor = TaskExecutor::new(repo.clone(), tasks.clone(), tmp.path().to_path_buf(), String::new());
    let backups = BackupService::new(db.clone(), tmp.path());
    let secrets = SecretService::new(db, Arc::new(InMemorySecretBackend::default()));
    let sidecar = SidecarManager::new();
    let log_forwarder = Arc::new(RecordingLogForwarder::new());
    let model_manager = ModelManager::new(
        tmp.path().to_path_buf(),
        None,
        repo.clone(),
        sidecar.clone(),
        Some(log_forwarder.clone()),
        Arc::new(RecordingModelProgressEmitter::new()),
    );

    let app_state = AppState::new(
        tmp.path().to_path_buf(),
        None,
        repo,
        tasks,
        executor,
        backups,
        secrets,
        sidecar,
        model_manager,
        Some(log_forwarder.clone()),
    );

    let status = app_state.auto_start_sidecar_on_startup();
    assert_eq!(status.name, TRUSTED_SIDECAR_NAME);
    assert_eq!(status.state, SidecarState::Stopped);
    assert!(status.pid.is_none());
    assert_eq!(
        app_state.sidecar.status(TRUSTED_SIDECAR_NAME).unwrap().state,
        SidecarState::Stopped
    );
    let logs = log_forwarder.snapshot();
    assert!(
        logs.iter().any(|e| e.stream == "stderr" && e.line.contains("SidecarNotFound")),
        "expected SidecarNotFound warning log, got {logs:?}"
    );
}

#[cfg(unix)]
#[test]
fn test_auto_start_sidecar_no_duplicate_and_bundled_resource_lookup() {
    use docuvideo_lib::backup::BackupService;
    use docuvideo_lib::db::Database;
    use docuvideo_lib::executor::TaskExecutor;
    use docuvideo_lib::model_manager::{ModelManager, RecordingModelProgressEmitter};
    use docuvideo_lib::secrets::{InMemorySecretBackend, SecretService};
    use docuvideo_lib::sidecar::{RecordingLogForwarder, SidecarState, TRUSTED_SIDECAR_NAME};
    use docuvideo_lib::state::AppState;
    use docuvideo_lib::tasks::{RecordingEmitter, TaskService};
    use std::os::unix::fs::PermissionsExt;
    use std::sync::Arc;

    let (tmp, repo) = setup_seeded_repo();
    // Create bundled resource layout `binaries/docuvideo-engine/docuvideo-engine`.
    let res_dir = tmp.path().join("Resources");
    let bundled_dir = res_dir.join("binaries").join(TRUSTED_SIDECAR_NAME);
    std::fs::create_dir_all(bundled_dir.join("_internal")).unwrap();
    let bin_path = bundled_dir.join(TRUSTED_SIDECAR_NAME);
    std::fs::write(&bin_path, "#!/bin/sh\nsleep 30\n").unwrap();
    let mut perms = std::fs::metadata(&bin_path).unwrap().permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&bin_path, perms).unwrap();

    // Verify release-mode resource lookup locates the bundled resource path cleanly.
    let found = SidecarManager::find_trusted_binary_with_context(
        None,
        Some(&res_dir),
        None,
        None,
        false,
    )
    .unwrap();
    assert_eq!(found, bin_path);

    let free_port = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let mut settings = repo.get_settings().unwrap();
    settings.sidecar_binary_path = Some(bin_path.display().to_string());
    settings.local_service_port = free_port;
    repo.update_settings(settings).unwrap();

    let db = Database::open_in_dir(tmp.path()).unwrap();
    let tasks = TaskService::new(repo.clone(), Arc::new(RecordingEmitter::new()));
    let executor = TaskExecutor::new(repo.clone(), tasks.clone(), tmp.path().to_path_buf(), String::new());
    let backups = BackupService::new(db.clone(), tmp.path());
    let secrets = SecretService::new(db, Arc::new(InMemorySecretBackend::default()));
    let sidecar = SidecarManager::new();
    let log_forwarder = Arc::new(RecordingLogForwarder::new());
    let model_manager = ModelManager::new(
        tmp.path().to_path_buf(),
        Some(res_dir.clone()),
        repo.clone(),
        sidecar.clone(),
        Some(log_forwarder.clone()),
        Arc::new(RecordingModelProgressEmitter::new()),
    );

    let app_state = AppState::new(
        tmp.path().to_path_buf(),
        Some(res_dir),
        repo,
        tasks,
        executor,
        backups,
        secrets,
        sidecar,
        model_manager,
        Some(log_forwarder),
    );

    let first = app_state.try_start_sidecar().unwrap();
    assert_eq!(first.state, SidecarState::Running);
    let pid1 = first.pid.expect("expected live pid");

    // Calling again MUST reuse the running process rather than spawning a duplicate.
    let second = app_state.try_start_sidecar().unwrap();
    assert_eq!(second.state, SidecarState::Running);
    assert_eq!(second.pid, Some(pid1));

    app_state.shutdown();
    assert_eq!(
        app_state.sidecar.status(TRUSTED_SIDECAR_NAME).unwrap().state,
        SidecarState::Stopped
    );
}

#[test]
fn test_dev_venv_lookup_priority_and_release_fallback() {
    use docuvideo_lib::sidecar::SidecarManager;

    let tmp = TempDir::new().unwrap();
    let repo_root = tmp.path().join("repo");
    let venv_bin = repo_root.join("sidecar/.venv/bin/docuvideo-engine");
    let res_dir = tmp.path().join("resources");
    let res_bin = res_dir.join("binaries/docuvideo-engine/docuvideo-engine");
    let target_debug_dir = repo_root.join("src-tauri/target/debug");
    let stale_sibling_bin = target_debug_dir.join("binaries/docuvideo-engine/docuvideo-engine");
    let exe_path = target_debug_dir.join("docuvideo");

    for p in [&venv_bin, &res_bin, &stale_sibling_bin, &exe_path] {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, b"#!/bin/sh\n").unwrap();
    }

    // Debug mode: prefers live repo sidecar/.venv/bin/docuvideo-engine even when resource_dir and stale sibling exist.
    let debug_resolved = SidecarManager::find_trusted_binary_with_context(
        None,
        Some(&res_dir),
        Some(&repo_root.join("src-tauri")),
        Some(&exe_path),
        true,
    )
    .unwrap();
    assert_eq!(debug_resolved, venv_bin);

    // Release mode: keeps resource_dir priority over dev venv.
    let release_resolved = SidecarManager::find_trusted_binary_with_context(
        None,
        Some(&res_dir),
        Some(&repo_root.join("src-tauri")),
        Some(&exe_path),
        false,
    )
    .unwrap();
    assert_eq!(release_resolved, res_bin);

    // Debug mode with NO venv: falls back to resource_dir.
    std::fs::remove_file(&venv_bin).unwrap();
    let no_venv_resolved = SidecarManager::find_trusted_binary_with_context(
        None,
        Some(&res_dir),
        Some(&repo_root.join("src-tauri")),
        Some(&exe_path),
        true,
    )
    .unwrap();
    assert_eq!(no_venv_resolved, res_bin);
}

#[test]
fn test_managed_runtime_env_vars_and_stack_orchestration() {
    use docuvideo_lib::model_manager::{
        build_bridge_env_vars, build_ollama_env_vars, build_sidecar_env_vars, DEFAULT_OLLAMA_HOST,
        DEFAULT_OLLAMA_URL,
    };
    use docuvideo_lib::models::AppSettings;
    use docuvideo_lib::sidecar::{
        RecordingLogForwarder, SidecarManager, SidecarState, TRUSTED_BRIDGE_NAME,
        TRUSTED_OLLAMA_NAME, TRUSTED_SIDECAR_NAME,
    };
    use std::os::unix::fs::PermissionsExt;

    let tmp = TempDir::new().unwrap();
    let data_dir = tmp.path().join("app_data");
    let models_root = tmp.path().join("models");
    let settings = AppSettings {
        local_service_port: 19765,
        local_inference_url: "http://127.0.0.1:19766".to_string(),
        models_root: Some(models_root.display().to_string()),
        ..AppSettings::default()
    };

    let ollama_envs = build_ollama_env_vars(&data_dir, &models_root, DEFAULT_OLLAMA_HOST);
    let ollama_map: std::collections::HashMap<_, _> = ollama_envs.iter().cloned().collect();
    assert_eq!(ollama_map.get("OLLAMA_HOST").map(String::as_str), Some(DEFAULT_OLLAMA_HOST));
    assert_eq!(
        ollama_map.get("OLLAMA_MODELS").map(String::as_str),
        Some(models_root.join("ollama").to_string_lossy().as_ref())
    );
    assert_eq!(
        ollama_map.get("HOME").map(String::as_str),
        Some(models_root.join("ollama-home").to_string_lossy().as_ref())
    );
    assert_eq!(
        ollama_map.get("TMPDIR").map(String::as_str),
        Some(data_dir.join("tmp").to_string_lossy().as_ref())
    );
    assert_eq!(
        ollama_map.get("OLLAMA_MAX_LOADED_MODELS").map(String::as_str),
        Some("2")
    );
    assert_eq!(
        ollama_map.get("OLLAMA_NUM_PARALLEL").map(String::as_str),
        Some("2")
    );

    let bridge_envs = build_bridge_env_vars(&data_dir, &settings, DEFAULT_OLLAMA_URL, None);
    let bridge_map: std::collections::HashMap<_, _> = bridge_envs.iter().cloned().collect();
    assert_eq!(
        bridge_map.get("DOCUVIDEO_OLLAMA_URL").map(String::as_str),
        Some(DEFAULT_OLLAMA_URL)
    );
    assert_eq!(
        bridge_map.get("DOCUVIDEO_MODELS_DIR").map(String::as_str),
        Some(models_root.to_string_lossy().as_ref())
    );

    let engine_envs = build_sidecar_env_vars(&data_dir, &settings, None);
    let engine_map: std::collections::HashMap<_, _> = engine_envs.iter().cloned().collect();
    assert_eq!(
        engine_map.get("DOCUVIDEO_INFERENCE_URL").map(String::as_str),
        Some("http://127.0.0.1:19766/infer")
    );
    assert_eq!(
        engine_map.get("DOCUVIDEO_OLLAMA_URL").map(String::as_str),
        Some(DEFAULT_OLLAMA_URL)
    );

    // Create fake executables recording launch order into a log file
    let order_file = tmp.path().join("launch_order.txt");
    let fake_ollama = tmp.path().join("ollama");
    let fake_engine = tmp.path().join("docuvideo-engine");
    std::fs::write(
        &fake_ollama,
        format!(
            "#!/bin/sh\necho ollama >> '{}'\nsleep 30\n",
            order_file.display()
        ),
    )
    .unwrap();
    std::fs::write(
        &fake_engine,
        format!(
            "#!/bin/sh\necho \"engine:$1\" >> '{}'\nsleep 30\n",
            order_file.display()
        ),
    )
    .unwrap();
    for p in [&fake_ollama, &fake_engine] {
        let mut perms = std::fs::metadata(p).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(p, perms).unwrap();
    }

    let pick_free_port = || -> u16 {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let o_port = pick_free_port();
    let b_port = pick_free_port();
    let e_port = pick_free_port();

    let manager = SidecarManager::new();
    let logs = Arc::new(RecordingLogForwarder::new());
    let ollama_refs: Vec<(&str, &str)> = ollama_envs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let bridge_refs: Vec<(&str, &str)> = bridge_envs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let engine_refs: Vec<(&str, &str)> = engine_envs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();

    let st = manager
        .start_runtime_stack(
            Some(fake_engine.to_str().unwrap()),
            None,
            Some(&fake_ollama),
            o_port,
            &ollama_refs,
            b_port,
            &bridge_refs,
            e_port,
            &engine_refs,
            Some(logs.clone()),
        )
        .unwrap();
    assert_eq!(st.state, SidecarState::Running);
    assert_eq!(manager.status(TRUSTED_OLLAMA_NAME).unwrap().state, SidecarState::Running);
    assert_eq!(manager.status(TRUSTED_BRIDGE_NAME).unwrap().state, SidecarState::Running);
    assert_eq!(manager.status(TRUSTED_SIDECAR_NAME).unwrap().state, SidecarState::Running);

    // Wait briefly for the spawned shell scripts to flush their launch markers
    for _ in 0..20 {
        if order_file.exists() {
            if let Ok(content) = std::fs::read_to_string(&order_file) {
                if content.lines().count() >= 3 {
                    break;
                }
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    let order_lines: Vec<String> = std::fs::read_to_string(&order_file)
        .unwrap()
        .lines()
        .map(|s| s.to_string())
        .collect();
    assert_eq!(order_lines.len(), 3, "expected 3 launch markers, got {order_lines:?}");
    assert!(order_lines.contains(&"ollama".to_string()));
    assert!(order_lines.contains(&"engine:bridge".to_string()));
    assert!(order_lines.contains(&"engine:--port".to_string()));
    assert_eq!(order_lines[0], "ollama", "ollama should launch first, got {order_lines:?}");

    manager.stop_all();
    assert_eq!(manager.status(TRUSTED_OLLAMA_NAME).unwrap().state, SidecarState::Stopped);
    assert_eq!(manager.status(TRUSTED_BRIDGE_NAME).unwrap().state, SidecarState::Stopped);
    assert_eq!(manager.status(TRUSTED_SIDECAR_NAME).unwrap().state, SidecarState::Stopped);

    // Missing ollama MUST NOT block bridge/engine startup
    let missing_ollama = tmp.path().join("no-such-ollama");
    let st2 = manager
        .start_runtime_stack(
            Some(fake_engine.to_str().unwrap()),
            None,
            Some(&missing_ollama),
            pick_free_port(),
            &ollama_refs,
            pick_free_port(),
            &bridge_refs,
            pick_free_port(),
            &engine_refs,
            Some(logs.clone()),
        )
        .unwrap();
    assert_eq!(st2.state, SidecarState::Running);
    assert!(logs
        .snapshot()
        .iter()
        .any(|e| e.name == TRUSTED_OLLAMA_NAME && e.line.contains("不阻塞引擎")));
    manager.stop_all();

    // Unresponsive occupied port returns clear actionable error instead of generic unreachable
    let occupied = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let busy_port = occupied.local_addr().unwrap().port();
    let err = manager
        .start_trusted(Some(fake_engine.to_str().unwrap()), None, busy_port, &engine_refs, None)
        .unwrap_err();
    assert_eq!(err.code, ErrorCode::SidecarUnavailable);
    assert!(err.message.contains("已被无响应或冲突进程占用"));
}

#[tokio::test]
async fn test_in03_ed03_and_style_training_with_stub_sidecar() {
    use docuvideo_lib::file_picker::{
        validate_and_import_media_file, FakeFilePicker, FilePickKind, FilePicker,
        MAX_VIDEO_IMPORT_BYTES,
    };
    use docuvideo_lib::models::ExportOptionsInput;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    // 1) FakeFilePicker & validation helper
    let tmp = TempDir::new().unwrap();
    let sample_video = tmp.path().join("ref-sample.mp4");
    let sample_bgm = tmp.path().join("bgm-track.wav");
    let bad_file = tmp.path().join("notes.txt");
    std::fs::write(&sample_video, b"fake-video-bytes").unwrap();
    std::fs::write(&sample_bgm, b"fake-wav-bytes").unwrap();
    std::fs::write(&bad_file, b"not-media").unwrap();

    let picker = FakeFilePicker::new(vec![
        sample_video.display().to_string(),
        sample_bgm.display().to_string(),
    ]);
    assert_eq!(picker.pick_files(FilePickKind::Video, false).unwrap().len(), 1);
    assert_eq!(picker.pick_files(FilePickKind::Video, true).unwrap().len(), 2);

    let bad_err = validate_and_import_media_file(
        bad_file.to_str().unwrap(),
        &tmp.path().join("imports/references"),
        FilePickKind::Video,
        MAX_VIDEO_IMPORT_BYTES,
    )
    .unwrap_err();
    assert_eq!(bad_err.code, ErrorCode::ValidationError);

    // 2) Setup DB + executor + stub loopback sidecar capturing submitted payloads
    let db = Database::open_in_dir(tmp.path()).unwrap();
    seed_demo_data(&db).unwrap();
    let repo = Repository::new(db);
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter);

    let source_mat = tmp.path().join("mat-source.mp4");
    std::fs::write(&source_mat, b"stub-source-video").unwrap();
    {
        let conn = repo.db().lock().unwrap();
        conn.execute(
            "UPDATE materials SET file_path = ?1, rights_status = 'cc' WHERE id = 'mat-batie-27'",
            rusqlite::params![source_mat.display().to_string()],
        )
        .unwrap();
    }

    let captured_tasks: Arc<std::sync::Mutex<Vec<(String, serde_json::Value)>>> =
        Arc::new(std::sync::Mutex::new(Vec::new()));
    let captured_clone = captured_tasks.clone();
    let token = "test-internal-token".to_string();
    let expected_token = token.clone();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base_url = format!("http://127.0.0.1:{}", addr.port());

    let stub_handle = tokio::spawn(async move {
        let mut last_kind: std::collections::HashMap<String, (String, serde_json::Value)> =
            std::collections::HashMap::new();
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let mut buf = vec![0u8; 65536];
            let Ok(n) = socket.read(&mut buf).await else {
                continue;
            };
            if n == 0 {
                continue;
            }
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let first_line = req.lines().next().unwrap_or("");
            let body_str = req.split("\r\n\r\n").nth(1).unwrap_or("");

            if first_line.starts_with("GET /health ") {
                let body = r#"{"status":"ok","service":"docuvideo-engine","version":"0.1.0","ffmpegOk":true,"modelsReady":true}"#;
                let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                let _ = socket.write_all(resp.as_bytes()).await;
                continue;
            }

            if !req.contains(&format!("x-internal-token: {expected_token}"))
                && !req.contains(&format!("X-Internal-Token: {expected_token}"))
            {
                let body = r#"{"code":"UNAUTHORIZED","message":"bad token"}"#;
                let resp = format!("HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                let _ = socket.write_all(resp.as_bytes()).await;
                continue;
            }

            if first_line.starts_with("POST /tasks ") {
                let json: serde_json::Value = serde_json::from_str(body_str).unwrap_or_default();
                let tid = json.get("taskId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let kind = json.get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let payload = json.get("payload").cloned().unwrap_or(serde_json::Value::Null);
                captured_clone.lock().unwrap().push((kind.clone(), payload.clone()));
                last_kind.insert(tid.clone(), (kind.clone(), payload));
                let body = serde_json::json!({"taskId": tid, "kind": kind, "status": "queued", "seq": 1}).to_string();
                let resp = format!("HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                let _ = socket.write_all(resp.as_bytes()).await;
                continue;
            }

            if first_line.starts_with("GET /tasks/") && first_line.contains("/events") {
                let path = first_line.split_whitespace().nth(1).unwrap_or("");
                let tid = path
                    .trim_start_matches("/tasks/")
                    .split('/')
                    .next()
                    .unwrap_or("");
                let (kind, payload) = last_kind.get(tid).cloned().unwrap_or_default();
                let ndjson = match kind.as_str() {
                    "ingest.search" => {
                        let q = payload.get("query").and_then(|v| v.as_str()).unwrap_or("");
                        if q == "rate-limit" {
                            serde_json::json!({
                                "taskId": tid, "seq": 2, "status": "failed", "stage": "ingest.search", "progress": 100,
                                "error": {"code": "INGEST_RATE_LIMITED", "message": "HTTP 429"}
                            }).to_string() + "\n"
                        } else {
                            serde_json::json!({
                                "taskId": tid, "seq": 2, "status": "completed", "stage": "ingest.search", "progress": 100,
                                "result": {"candidates": [{
                                    "id": "abc12345678",
                                    "title": format!("Result for {q}"),
                                    "durationSec": 325.0,
                                    "thumbnail": "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg",
                                    "uploader": "TruckDocs",
                                    "webpageUrl": "https://www.youtube.com/watch?v=abc12345678",
                                    "rightsStatus": "unknown"
                                }]}
                            }).to_string() + "\n"
                        }
                    }
                    "ingest.parse" => {
                        serde_json::json!({
                            "taskId": tid, "seq": 2, "status": "completed", "stage": "ingest.parse", "progress": 100,
                            "result": {
                                "id": "xyz98765432",
                                "title": "Parsed Video",
                                "duration": 612.0,
                                "thumbnail": "https://i.ytimg.com/vi/xyz98765432/hqdefault.jpg",
                                "uploader": "Workshop",
                                "license": "CC BY",
                                "width": 1920,
                                "height": 1080,
                                "sourceUrl": payload.get("url").and_then(|v| v.as_str()).unwrap_or("")
                            }
                        }).to_string() + "\n"
                    }
                    "pipeline.style" => {
                        serde_json::json!({
                            "taskId": tid, "seq": 2, "status": "running", "stage": "pipeline.style", "progress": 50, "message": "分析切点"
                        }).to_string() + "\n" + &serde_json::json!({
                            "taskId": tid, "seq": 3, "status": "completed", "stage": "pipeline.style", "progress": 100,
                            "result": {"styleProfile": {
                                "engine": "ffmpeg-heuristic",
                                "scores": {"pacing": 75.0, "shotPacing": 75.0, "speechPacing": null, "audioStyle": 68.0},
                                "features": {"durationSec": 12.5, "cutCount": 4, "shotCount": 5, "avgShotDurationSec": 2.5},
                                "confidence": 0.55,
                                "fallbackCodes": ["MODEL_MISSING"],
                                "notes": ["离线启发式分析"]
                            }}
                        }).to_string() + "\n"
                    }
                    "export" => {
                        serde_json::json!({
                            "taskId": tid, "seq": 2, "status": "completed", "stage": "export", "progress": 100,
                            "result": {"packagePath": tmp_path_placeholder(), "metadata": {"bgm": {"volume": 0.25}}}
                        }).to_string() + "\n"
                    }
                    _ => serde_json::json!({"taskId": tid, "seq": 2, "status": "completed", "stage": kind, "progress": 100}).to_string() + "\n",
                };
                let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{ndjson}", ndjson.len());
                let _ = socket.write_all(resp.as_bytes()).await;
            }
        }
    });

    fn tmp_path_placeholder() -> &'static str {
        "/tmp"
    }

    let exec = TaskExecutor::new(repo.clone(), tasks, tmp.path().to_path_buf(), token)
        .with_base_url(base_url);

    // IN-03 search success + error mapping
    let cands = exec
        .search_youtube_candidates("truck repair", Some(5), Some("proj-batie"))
        .await
        .unwrap();
    assert_eq!(cands.len(), 1);
    assert_eq!(cands[0].id, "abc12345678");
    assert_eq!(cands[0].rights_status, "unknown");

    let rate_err = exec
        .search_youtube_candidates("rate-limit", Some(5), None)
        .await
        .unwrap_err();
    assert_eq!(rate_err.code, ErrorCode::IngestRateLimited);

    // IN-03 parse
    let parsed = exec
        .parse_youtube_url("https://www.youtube.com/watch?v=xyz98765432")
        .await
        .unwrap();
    assert_eq!(parsed.id, "xyz98765432");
    assert_eq!(parsed.duration_sec, Some(612.0));
    assert_eq!(parsed.rights_status, "cc");

    let verified_quality = || {
        serde_json::json!({
            "approved": true,
            "subtitleSync": {
                "maxErrorMs": 80.0,
                "crossSegment": false,
                "overlap": false,
            }
        })
    };

    // ED-03 BGM unapproved -> RIGHTS_BLOCKED
    make_mat_batie_real_for_test(&repo, tmp.path());
    let blocked_err = exec
        .start_export_task(
            "proj-batie",
            "mat-batie-27",
            Some(tmp.path().to_str().unwrap()),
            None,
            Some(verified_quality()),
            None,
            None,
            Some(ExportOptionsInput {
                plan_confirmed: Some(true),
                speed: Some(1.25),
                vertical: Some(true),
                bgm_path: Some(sample_bgm.display().to_string()),
                bgm_volume: Some(0.25),
                bgm_fade_sec: Some(1.5),
                bgm_approved: Some(false),
                ..Default::default()
            }),
        )
        .await
        .unwrap_err();
    assert_eq!(blocked_err.code, ErrorCode::RightsBlocked);

    // ED-03 BGM approved -> copies into imports/bgm/ and forwards speed/vertical/bgm/rights
    let exp_ok = exec
        .start_export_task(
            "proj-batie",
            "mat-batie-27",
            Some(tmp.path().to_str().unwrap()),
            None,
            Some(verified_quality()),
            None,
            None,
            Some(ExportOptionsInput {
                plan_confirmed: Some(true),
                speed: Some(1.25),
                vertical: Some(true),
                bgm_path: Some(sample_bgm.display().to_string()),
                bgm_volume: Some(0.25),
                bgm_fade_sec: Some(1.5),
                bgm_approved: Some(true),
                timing: Some("output".to_string()),
                ..Default::default()
            }),
        )
        .await
        .unwrap();
    assert_eq!(exp_ok.export.speed, 1.25);
    assert!(exp_ok.export.vertical);
    assert!(exp_ok.export.bgm_approved);
    let copied_bgm = exp_ok.export.bgm_path.unwrap();
    assert!(copied_bgm.contains("imports/bgm"));
    assert!(std::path::Path::new(&copied_bgm).is_file());

    // Build sidecar request for that export task and verify payload keys
    let sidecar_req = exec.build_sidecar_request(&exp_ok.task).unwrap();
    assert_eq!(sidecar_req.kind, "export");
    assert_eq!(sidecar_req.payload["render"]["speed"], 1.25);
    assert_eq!(sidecar_req.payload["render"]["vertical"], true);
    assert_eq!(sidecar_req.payload["render"]["timing"], "output");
    assert_eq!(sidecar_req.payload["render"]["bgmPath"], copied_bgm);
    assert_eq!(sidecar_req.payload["rights"]["bgmApproved"], true);

    // ED-03 without BGM -> omits `bgmPath` key completely
    let exp_no_bgm = exec
        .start_export_task(
            "proj-batie",
            "mat-batie-27",
            Some(tmp.path().to_str().unwrap()),
            None,
            Some(verified_quality()),
            None,
            None,
            Some(ExportOptionsInput {
                plan_confirmed: Some(true),
                speed: Some(0.8),
                vertical: Some(false),
                ..Default::default()
            }),
        )
        .await
        .unwrap();
    let req_no_bgm = exec.build_sidecar_request(&exp_no_bgm.task).unwrap();
    assert!(req_no_bgm.payload["render"].get("bgmPath").is_none());

    // NEW-03 style training v1 then v2 -> copies video into imports/references/ & updates projects.style_version
    let mut progress_events = Vec::new();
    let prof1 = exec
        .run_style_training(
            "proj-batie",
            &[sample_video.display().to_string()],
            Some("第一句。第二句！"),
            Some(true),
            Some(true),
            |evt| progress_events.push(evt),
        )
        .await
        .unwrap();
    assert_eq!(prof1.version, 1);
    assert_eq!(prof1.status, docuvideo_lib::models::StyleProfileStatus::Published);
    assert!(prof1.published_at.is_some());
    assert_eq!(prof1.engine, "ffmpeg-heuristic");
    assert!(prof1.source_videos[0].contains("imports/references"));
    assert!(progress_events.iter().any(|e| e.progress == 50));
    // Auto-published profiles immediately update projects.style_version
    assert_eq!(repo.get_project("proj-batie").unwrap().style_version, 1);

    let prof2 = exec
        .run_style_training(
            "proj-batie",
            &[sample_video.display().to_string()],
            None,
            Some(false),
            Some(true),
            |_| {},
        )
        .await
        .unwrap();
    assert_eq!(prof2.version, 2);
    assert_eq!(prof2.status, docuvideo_lib::models::StyleProfileStatus::Published);
    assert_eq!(
        repo.get_style_profile(&prof1.id).unwrap().status,
        docuvideo_lib::models::StyleProfileStatus::Archived
    );
    assert_eq!(repo.get_project("proj-batie").unwrap().style_version, 2);

    let list = repo.list_style_profiles("proj-batie").unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].version, 2);
    assert_eq!(
        repo.get_latest_style_profile("proj-batie").unwrap().unwrap().version,
        2
    );

    stub_handle.abort();
}

#[test]
fn unseeded_db_sync_voice_preset_metadata_upserts_all_four() {
    let dir = TempDir::new().unwrap();
    let db = Database::open_in_dir(dir.path()).unwrap();
    let repo = Repository::new(db);

    assert!(repo.list_voice_presets().unwrap().is_empty());

    let entries = [
        ("voice-docu-male", true, true, "preset", Some("Piper zh_CN-huayan-medium"), Some("ignored desc")),
        ("voice-warm-female", true, true, "verified", Some("kokoro:zf_001"), Some("温暖女声")),
        ("voice-casual-host", true, true, "verified", Some("kokoro:zm_009"), Some("轻松男声")),
        ("voice-news-anchor", true, true, "verified", Some("kokoro:zm_010"), Some("新闻播报")),
    ];
    for (id, avail, verified, lic, model, desc) in entries {
        repo.sync_voice_preset_metadata(id, avail, verified, lic, model, desc)
            .unwrap();
    }

    let list = repo.list_voice_presets().unwrap();
    assert_eq!(list.len(), 4);
    for v in &list {
        assert!(v.available, "voice {} should be available", v.id);
        assert!(v.rights_verified, "voice {} should be rights_verified", v.id);
    }
    let docu = list.iter().find(|v| v.id == "voice-docu-male").unwrap();
    assert_ne!(docu.description, "ignored desc");
    let anchor = list.iter().find(|v| v.id == "voice-news-anchor").unwrap();
    assert_eq!(anchor.source_model, "kokoro:zm_010");
    assert_eq!(anchor.description, "新闻播报");

    // Re-sync preserves voice-docu-male description while updating status
    repo.sync_voice_preset_metadata(
        "voice-docu-male",
        false,
        false,
        "unverified",
        None,
        Some("should still be ignored"),
    )
    .unwrap();
    let docu_after = repo.get_voice_preset("voice-docu-male").unwrap();
    assert!(!docu_after.available);
    assert!(!docu_after.rights_verified);
    assert_eq!(docu_after.license_status, "unverified");
    assert_ne!(docu_after.description, "should still be ignored");
}

#[test]
fn test_real_category_aggregation_and_no_seeded_fake_tasks() {
    let (_dir, repo) = setup_seeded_repo();
    assert!(
        repo.list_tasks(None, None).unwrap().is_empty(),
        "fresh seed must not contain fake running/queued tasks"
    );

    let cats = repo.list_categories(Some("proj-batie")).unwrap();
    let truck = cats.iter().find(|c| c.id == "cat-truck").unwrap();
    assert_eq!(truck.episode_count, 4);
    assert_eq!(truck.exported_count, 2); // ep-26 exported + ep-25 published
    assert_eq!(truck.published_count, 1); // ep-25 published
    assert!(truck.material_count >= 3);
    assert_eq!(truck.latest_episode, "第28集");

    // Newly seeded episodes must not carry fabricated view/completion labels
    let eps = repo.list_episodes(Some("cat-truck"), Some("proj-batie")).unwrap();
    assert!(eps.iter().all(|e| e.metric_label == "--" || e.metric_label == "未统计"));
    assert!(eps.iter().all(|e| e.sparkline.is_empty() || e.id == "ep-27"));
}

#[test]
fn test_creator_profile_v9_and_real_weekly_stats() {
    let (_dir, repo) = setup_seeded_repo();
    let initial = repo.get_creator_profile().unwrap();
    assert_eq!(initial.id, "local");
    assert!(initial.joined_days >= 1);

    let err = repo
        .update_creator_profile(docuvideo_lib::models::UpdateCreatorProfileInput {
            nickname: Some("   ".to_string()),
            ..Default::default()
        })
        .unwrap_err();
    assert_eq!(err.code, ErrorCode::ValidationError);

    let err_page = repo
        .update_creator_profile(docuvideo_lib::models::UpdateCreatorProfileInput {
            default_landing_page: Some("invalid-page".to_string()),
            ..Default::default()
        })
        .unwrap_err();
    assert_eq!(err_page.code, ErrorCode::ValidationError);

    let updated = repo
        .update_creator_profile(docuvideo_lib::models::UpdateCreatorProfileInput {
            nickname: Some("阿明工作室".to_string()),
            role_title: Some("机械纪实剪辑".to_string()),
            bio: Some("专注真实记录".to_string()),
            location: Some("成都".to_string()),
            default_landing_page: Some("workbench".to_string()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(updated.nickname, "阿明工作室");
    assert_eq!(updated.default_landing_page, "workbench");
    assert_eq!(repo.get_creator_profile().unwrap().nickname, "阿明工作室");

    // Insert 1 real task today and confirm weekly stats reflects it on the latest day bucket
    let _task = repo
        .create_task(docuvideo_lib::models::CreateTaskInput {
            project_id: "proj-batie".to_string(),
            material_id: Some("mat-batie-27".to_string()),
            kind: TaskKind::Analyze,
            stage: Some("画面分析".to_string()),
            model_used: None,
            idempotency_key: Some("stats-test-1".to_string()),
            payload: None,
            priority: None,
            estimated_cost: None,
        })
        .unwrap();
    let stats = repo.get_creation_stats(Some("proj-batie")).unwrap();
    assert_eq!(stats.weekly.len(), 7);
    assert_eq!(stats.total_tasks, 1);
    assert_eq!(stats.weekly.last().unwrap().tasks_count, 1);
}

#[test]
fn test_export_quality_report_reports_unverified_until_real_results_exist() {
    let (_dir, repo) = setup_seeded_repo();
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter);

    let before = repo.get_export_quality_report("mat-batie-27").unwrap();
    assert!(before.originality_checked);
    assert!(before.naturalness_score.is_none());
    assert!(!before.subtitle_sync_checked);
    assert!(before.subtitle_sync_max_error_ms.is_none());

    // Record real completed voice & subtitle task results
    let vt = tasks
        .enqueue(docuvideo_lib::models::CreateTaskInput {
            project_id: "proj-batie".to_string(),
            material_id: Some("mat-batie-27".to_string()),
            kind: TaskKind::Voice,
            stage: Some("配音合成".to_string()),
            model_used: Some("kokoro:zm_010".to_string()),
            idempotency_key: None,
            payload: None,
            priority: None,
            estimated_cost: None,
        })
        .unwrap();
    tasks.dispatch_next().unwrap();
    tasks
        .apply_complete_callback(
            &vt.id,
            docuvideo_lib::models::TaskCompleteCallback {
                stage: Some("配音合成".to_string()),
                model_used: Some("kokoro:zm_010".to_string()),
                message: None,
                seq: Some(1),
                result_payload: Some(serde_json::json!({
                    "result": { "quality": { "score": 88.5, "status": "review" } }
                })),
                actual_cost: None,
            },
        )
        .unwrap();

    let st = tasks
        .enqueue(docuvideo_lib::models::CreateTaskInput {
            project_id: "proj-batie".to_string(),
            material_id: Some("mat-batie-27".to_string()),
            kind: TaskKind::Subtitle,
            stage: Some("字幕对齐".to_string()),
            model_used: None,
            idempotency_key: None,
            payload: None,
            priority: None,
            estimated_cost: None,
        })
        .unwrap();
    tasks.dispatch_next().unwrap();
    tasks
        .apply_complete_callback(
            &st.id,
            docuvideo_lib::models::TaskCompleteCallback {
                stage: Some("字幕对齐".to_string()),
                model_used: None,
                message: None,
                seq: Some(1),
                result_payload: Some(serde_json::json!({
                    "result": {
                        "syncReview": { "maxErrorMs": 140.0, "crossSegment": false, "overlap": false },
                        "forcedAlignment": { "anchoredCueCount": 7, "fallbackCueCount": 1 }
                    }
                })),
                actual_cost: None,
            },
        )
        .unwrap();

    let after = repo.get_export_quality_report("mat-batie-27").unwrap();
    assert_eq!(after.naturalness_score, Some(88.5));
    assert_eq!(after.naturalness_status.as_deref(), Some("review"));
    assert!(after.subtitle_sync_checked);
    assert_eq!(after.subtitle_sync_max_error_ms, Some(140.0));
    assert_eq!(after.subtitle_anchored_count, Some(7));
    assert_eq!(after.subtitle_fallback_count, Some(1));
}

#[tokio::test]
async fn test_stub_cloud_fallback_script_candidates_import_local_and_four_voices() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let (dir, repo) = setup_seeded_repo();
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let base_url = format!("http://127.0.0.1:{port}");
    let captured_script_payloads: Arc<std::sync::Mutex<Vec<serde_json::Value>>> =
        Arc::new(std::sync::Mutex::new(Vec::new()));
    let captured_clone = captured_script_payloads.clone();

    let stub_handle = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let captured_inner = captured_clone.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 65536];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let raw = String::from_utf8_lossy(&buf[..n]);
                let first_line = raw.lines().next().unwrap_or("");
                let path = first_line.split_whitespace().nth(1).unwrap_or("/");
                let body = raw.split("\r\n\r\n").nth(1).unwrap_or("");

                if path == "/health" {
                    let resp = serde_json::json!({
                        "status": "ok",
                        "version": "0.1.0",
                        "ffmpegOk": true,
                        "modelsReady": false,
                        "llmReady": false,
                        "cloud": { "enabled": true, "configured": true, "available": true }
                    })
                    .to_string();
                    let http = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", resp.len(), resp);
                    let _ = socket.write_all(http.as_bytes()).await;
                } else if path == "/voices" {
                    let resp = serde_json::json!({
                        "voices": [
                            { "id": "voice-docu-male", "name": "纪录片旁白", "available": true, "licenseStatus": "unverified", "sourceModel": "piper:zh_CN-huayan-medium", "description": "sidecar desc" },
                            { "id": "voice-warm-female", "name": "温暖女声", "available": true, "licenseStatus": "verified", "sourceModel": "kokoro:zf_001", "description": "温和解说" },
                            { "id": "voice-casual-host", "name": "口语主持", "available": true, "licenseStatus": "verified", "sourceModel": "kokoro:zm_009", "description": "口语主持" },
                            { "id": "voice-news-anchor", "name": "新闻播报", "available": true, "licenseStatus": "verified", "sourceModel": "kokoro:zm_010", "description": "新闻播报" }
                        ]
                    })
                    .to_string();
                    let http = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", resp.len(), resp);
                    let _ = socket.write_all(http.as_bytes()).await;
                } else if path == "/tasks" {
                    let req: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
                    let kind = req["kind"].as_str().unwrap_or("");
                    let tid = req["taskId"].as_str().unwrap_or("t-stub");
                    if kind == "pipeline.script" {
                        captured_inner.lock().unwrap().push(req["payload"].clone());
                    }
                    let resp = serde_json::json!({ "taskId": tid, "status": "queued", "seq": 0 }).to_string();
                    let http = format!("HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", resp.len(), resp);
                    let _ = socket.write_all(http.as_bytes()).await;
                } else if path.starts_with("/tasks/polish-") && path.contains("/events") {
                    let evt = serde_json::json!({
                        "taskId": "polish-1",
                        "seq": 1,
                        "status": "completed",
                        "stage": "script",
                        "progress": 100,
                        "result": {
                            "stub": false,
                            "modelVersion": "gpt-4o-mini",
                            "inferenceSource": "cloud",
                            "usage": { "promptTokens": 120, "completionTokens": 45, "totalTokens": 165 },
                            "candidates": [
                                { "text": "重卡停在坡边，师傅拿起撬棍检查断轴。", "deAi": { "hits": [], "needsReview": false }, "timing": { "estimatedSec": 4.2, "fits": true } }
                            ]
                        }
                    });
                    let line = format!("{evt}\n");
                    let http = format!("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", line.len(), line);
                    let _ = socket.write_all(http.as_bytes()).await;
                } else if path.starts_with("/tasks/import-") && path.contains("/events") {
                    let evt = serde_json::json!({
                        "taskId": "import-1",
                        "seq": 1,
                        "status": "completed",
                        "stage": "ingest.importLocal",
                        "progress": 100,
                        "result": {
                            "materialStatus": "ready",
                            "filePath": "/tmp/imported-ok.mp4",
                            "fingerprint": "sha256-unique-abc",
                            "publishedFingerprint": "sha256-unique-abc",
                            "durationSec": 42.5,
                            "metadata": { "videoCodec": "h264" }
                        }
                    });
                    let line = format!("{evt}\n");
                    let http = format!("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", line.len(), line);
                    let _ = socket.write_all(http.as_bytes()).await;
                }
            });
        }
    });

    // 1. Health check parses cloud.{enabled,configured,available}
    let health = SidecarManager::health_check(&base_url, 2000).await.unwrap();
    assert_eq!(health.cloud_enabled, Some(true));
    assert_eq!(health.cloud_configured, Some(true));
    assert_eq!(health.cloud_available, Some(true));

    // 2. Sync all 4 voices including voice-news-anchor (kokoro:zm_010)
    let exec = TaskExecutor::new(repo.clone(), tasks, dir.path().to_path_buf(), "tok".to_string())
        .with_base_url(&base_url);
    exec.set_cloud_fallback_active(true);

    let voices = exec.sync_voices_from_sidecar().await.unwrap();
    assert_eq!(voices.len(), 4);
    for v in &voices {
        assert!(v.available, "voice {} must be available", v.id);
        assert!(v.rights_verified, "voice {} must be allowed after sync", v.id);
    }
    let anchor = voices.iter().find(|v| v.id == "voice-news-anchor").unwrap();
    assert_eq!(anchor.source_model, "kokoro:zm_010");
    let docu = voices.iter().find(|v| v.id == "voice-docu-male").unwrap();
    assert!(docu.description.contains("Huayan") || !docu.description.eq("sidecar desc"));

    // 3. Script candidates sends useModel:true + allowCloudFallback:true when cloud enabled even if llmReady:false
    let cand_res = exec
        .generate_script_candidates_now("ch-1", Some("口语化".to_string()), None)
        .await
        .unwrap();
    assert_eq!(cand_res.inference_source.as_deref(), Some("cloud"));
    assert_eq!(
        cand_res.cloud_usage.as_ref().and_then(|u| u.get("totalTokens")).and_then(|v| v.as_i64()),
        Some(165)
    );
    assert_eq!(cand_res.candidates.len(), 1);
    let sent = captured_script_payloads.lock().unwrap().first().unwrap().clone();
    assert_eq!(sent["useModel"], serde_json::json!(true));
    assert_eq!(sent["allowCloudFallback"], serde_json::json!(true));

    // 4. build_sidecar_request also sets useModel:true + allowCloudFallback:true for Analyze when cloud enabled
    make_mat_batie_real_for_test(&repo, dir.path());
    let analyze_task = repo
        .create_task(docuvideo_lib::models::CreateTaskInput {
            project_id: "proj-batie".to_string(),
            material_id: Some("mat-batie-27".to_string()),
            kind: TaskKind::Analyze,
            stage: Some("画面分析".to_string()),
            model_used: None,
            idempotency_key: None,
            payload: None,
            priority: None,
            estimated_cost: None,
        })
        .unwrap();
    let analyze_req = exec.build_sidecar_request(&analyze_task).unwrap();
    assert_eq!(analyze_req.payload["useModel"], serde_json::json!(true));
    assert_eq!(analyze_req.payload["allowCloudFallback"], serde_json::json!(true));

    // 5. import_local_material copies file, calls ingest.importLocal, persists ready material & fingerprint
    let src_vid = dir.path().join("manual-clip.mp4");
    std::fs::write(&src_vid, b"fake-mp4-bytes").unwrap();
    let imported = exec
        .import_local_material(
            "proj-batie",
            &src_vid.display().to_string(),
            None,
            Some("cat-truck"),
            Some("手动导入测试视频"),
            None,
            None,
        )
        .await
        .unwrap();
    assert_eq!(imported.status, MaterialStatus::Ready);
    assert_eq!(imported.published_fingerprint.as_deref(), Some("sha256-unique-abc"));
    assert_eq!(imported.duration_sec, 42.5);
    // Uploading a local seed/material (ready) must NOT enter creation_history.
    let history = repo
        .list_creation_history(None, None, Some("proj-batie"), Some(50))
        .unwrap();
    assert!(
        !history.iter().any(|h| h.canonical_url.contains(&imported.id)),
        "ready local seed must not enter creation_history"
    );

    stub_handle.abort();
}

#[test]
fn test_segment_speed_edl_split_snapshot_and_validation() {
    let (_dir, repo) = setup_seeded_repo();
    let segs = repo.list_workbench_segments("mat-batie-27").unwrap();
    let first_id = segs[0].id.clone();

    // Validation rejects out-of-range / non-finite speeds
    assert_eq!(
        repo.update_segment_speed(&first_id, 0.25).unwrap_err().code,
        ErrorCode::ValidationError
    );
    assert_eq!(
        repo.update_segment_speed(&first_id, 2.5).unwrap_err().code,
        ErrorCode::ValidationError
    );
    assert_eq!(
        repo.update_segment_speed(&first_id, f64::NAN).unwrap_err().code,
        ErrorCode::ValidationError
    );

    // Update speed to 2.0 -> output duration halves
    let orig_dur = segs[0].src_out_sec - segs[0].src_in_sec;
    let updated_summary = repo.update_segment_speed(&first_id, 2.0).unwrap();
    let updated_first = updated_summary
        .segments
        .iter()
        .find(|s| s.id == first_id)
        .unwrap();
    assert!((updated_first.speed - 2.0).abs() < 1e-6);

    let edl = build_edl_for_material(&repo, "mat-batie-27").unwrap();
    let first_clip = edl.clips.iter().find(|c| c.segment_id == first_id).unwrap();
    assert!((first_clip.speed - 2.0).abs() < 1e-6);
    assert!((first_clip.duration_sec - orig_dur / 2.0).abs() < 0.01);

    // Sidecar payload emits custom speed only when != 1.0 (preserves global speed fallback)
    let sidecar_edl = build_sidecar_edl_payload(&edl, false);
    let sidecar_segs = sidecar_edl["segments"].as_array().unwrap();
    let sc_first = sidecar_segs
        .iter()
        .find(|s| s["id"] == first_id)
        .unwrap();
    assert_eq!(sc_first["speed"], serde_json::json!(2.0));
    let default_seg = sidecar_segs.iter().find(|s| s["id"] != first_id).unwrap();
    assert!(default_seg.get("speed").is_none());

    // Split propagates speed to both halves
    let mid = (segs[0].src_in_sec + segs[0].src_out_sec) / 2.0;
    let split = repo.split_segment(&first_id, mid).unwrap();
    assert!((split.left.speed - 2.0).abs() < 1e-6);
    assert!((split.right.speed - 2.0).abs() < 1e-6);

    // Restore snapshot preserves speed field
    let snap: Vec<docuvideo_lib::models::SegmentSnapshotInput> = split
        .summary
        .segments
        .iter()
        .map(|s| docuvideo_lib::models::SegmentSnapshotInput {
            id: s.id.clone(),
            title: s.title.clone(),
            src_in_sec: s.src_in_sec,
            src_out_sec: s.src_out_sec,
            start_sec: s.start_sec,
            end_sec: s.end_sec,
            timeline_order: s.timeline_order,
            track: s.track.clone(),
            speed: if s.id == split.left.id { 0.5 } else { s.speed },
            thumbnail: s.thumbnail.clone(),
            audio_src: s.audio_src.clone(),
            scene_summary: s.scene_summary.clone(),
            reason_type: s.reason_type,
            reason: s.reason.clone(),
            confidence: s.confidence,
            estimated_saved_sec: s.estimated_saved_sec,
            ai_suggested_delete: s.ai_suggested_delete,
            status: s.status,
        })
        .collect();
    let restored = repo.restore_workbench_snapshot("mat-batie-27", &snap).unwrap();
    let restored_left = restored
        .segments
        .iter()
        .find(|s| s.id == split.left.id)
        .unwrap();
    assert!((restored_left.speed - 0.5).abs() < 1e-6);
}

#[test]
fn test_style_profile_applied_to_script_and_voice_requests() {
    let (dir, repo) = setup_seeded_repo();
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter);
    let exec = TaskExecutor::new(repo.clone(), tasks, dir.path().to_path_buf(), "tok".to_string());

    // Save a fast-paced style profile for proj-batie (auto-publishes immediately without manual review!)
    let profile = repo
        .save_style_profile(
            "proj-batie",
            serde_json::json!({ "pacing": 82.0, "shotPacing": 80.0, "speechPacing": 84.0, "audioStyle": 70.0 }),
            serde_json::json!({
                "speechCharsPerSec": 4.2,
                "avgShotDurationSec": 2.3,
                "videos": [
                    { "durationSec": 45.0 },
                    { "durationSec": 52.0 },
                    { "durationSec": 60.0 }
                ]
            }),
            0.78,
            "ffmpeg-heuristic+faster-whisper",
            vec!["短句节奏紧凑".to_string(), "减少无效铺垫".to_string()],
            vec![],
            vec![
                "/tmp/ref1.mp4".to_string(),
                "/tmp/ref2.mp4".to_string(),
                "/tmp/ref3.mp4".to_string(),
            ],
        )
        .unwrap();
    assert_eq!(profile.version, 1);
    assert_eq!(profile.status, StyleProfileStatus::Published);
    assert!(profile.published_at.is_some());
    assert_eq!(repo.get_project("proj-batie").unwrap().style_version, 1);

    let segs = repo.list_workbench_segments("mat-batie-27").unwrap();
    let script_task = repo
        .create_task(CreateTaskInput {
            project_id: "proj-batie".to_string(),
            material_id: Some("mat-batie-27".to_string()),
            kind: TaskKind::Script,
            stage: Some("文案生成".to_string()),
            model_used: None,
            idempotency_key: None,
            payload: Some(serde_json::json!({
                "segment": {
                    "id": segs[0].id,
                    "title": segs[0].title,
                    "status": "keep",
                    "srcIn": segs[0].src_in_sec,
                    "srcOut": segs[0].src_out_sec,
                    "availableSec": 6.0
                },
                "instruction": "保持纪实风格"
            })),
            priority: None,
            estimated_cost: None,
        })
        .unwrap();

    // Auto-published profile applies immediately to script/voice generation without manual scoring.
    let script_req = exec.build_sidecar_request(&script_task).unwrap();
    assert_eq!(script_req.kind, "pipeline.script");
    assert!((script_req.payload["charsPerSec"].as_f64().unwrap() - 4.2).abs() < 1e-6);
    assert!((script_req.payload["pauseSec"].as_f64().unwrap() - 0.15).abs() < 1e-6);
    let notes = script_req.payload["authorizedNotes"].as_str().unwrap();
    assert!(notes.contains("保持纪实风格"));
    assert!(notes.contains("风格要求："));
    assert!(notes.contains("档案 v1"));
    assert_eq!(script_req.payload["styleProfile"]["version"], serde_json::json!(1));

    // Voice task without explicit speed/pauseMs adopts style-derived defaults
    let voice_task = repo
        .create_task(CreateTaskInput {
            project_id: "proj-batie".to_string(),
            material_id: Some("mat-batie-27".to_string()),
            kind: TaskKind::Voice,
            stage: Some("配音合成".to_string()),
            model_used: None,
            idempotency_key: None,
            payload: Some(serde_json::json!({
                "segmentId": segs[0].id,
                "text": "测试风格语速缺省"
            })),
            priority: None,
            estimated_cost: None,
        })
        .unwrap();
    // Ensure default voice preset is allowed in test repo
    repo.sync_voice_preset_status("voice-docu-male", true, true, "verified")
        .unwrap();
    let voice_req = exec.build_sidecar_request(&voice_task).unwrap();
    assert_eq!(voice_req.payload["params"]["speed"], serde_json::json!(1.2));
    assert_eq!(voice_req.payload["params"]["pauseMs"], serde_json::json!(150));
}

#[tokio::test]
async fn test_ensure_segment_thumbnails_extracts_caches_and_tolerates_failure() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let (dir, repo) = setup_seeded_repo();
    let real_video = dir.path().join("real-input.mp4");
    std::fs::write(&real_video, b"fake-mp4-data").unwrap();

    let mat = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: "proj-batie".to_string(),
            category_id: Some("cat-truck".to_string()),
            episode_id: None,
            source_url: "local://real-input.mp4".to_string(),
            title: "真实缩略图测试".to_string(),
            duration_sec: Some(20.0),
            thumbnail: None,
            status: Some(MaterialStatus::Ready),
            role: Some(docuvideo_lib::models::MaterialRole::Source),
            rights_status: Some(RightsStatus::Authorized),
            file_path: Some(real_video.display().to_string()),
            metadata: None,
        })
        .unwrap();

    repo.apply_analysis_segments(
        &mat.id,
        &[
            serde_json::json!({ "id": "rseg-1", "title": "段1", "srcIn": 0.0, "srcOut": 10.0 }),
            serde_json::json!({ "id": "rseg-2", "title": "段2", "srcIn": 10.0, "srcOut": 20.0 }),
        ],
    )
    .unwrap();

    let call_count = Arc::new(AtomicUsize::new(0));
    let call_count_clone = call_count.clone();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let base_url = format!("http://127.0.0.1:{port}");
    let last_output_dir: Arc<std::sync::Mutex<String>> = Arc::new(std::sync::Mutex::new(String::new()));
    let last_dir_clone = last_output_dir.clone();

    let stub_handle = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let cc = call_count_clone.clone();
            let lod = last_dir_clone.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 65536];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let raw = String::from_utf8_lossy(&buf[..n]);
                let first_line = raw.lines().next().unwrap_or("");
                let path = first_line.split_whitespace().nth(1).unwrap_or("/");
                let body = raw.split("\r\n\r\n").nth(1).unwrap_or("");

                if path == "/tasks" {
                    cc.fetch_add(1, Ordering::SeqCst);
                    let req: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
                    let tid = req["taskId"].as_str().unwrap_or("thumbs-1").to_string();
                    let out_dir = req["payload"]["outputDir"].as_str().unwrap_or("").to_string();
                    *lod.lock().unwrap() = out_dir;
                    let resp = serde_json::json!({ "taskId": tid, "status": "queued", "seq": 0 }).to_string();
                    let http = format!("HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", resp.len(), resp);
                    let _ = socket.write_all(http.as_bytes()).await;
                } else if path.contains("/events") {
                    let out_dir = lod.lock().unwrap().clone();
                    let _ = std::fs::create_dir_all(&out_dir);
                    let f0 = format!("{out_dir}/frame-0000.jpg");
                    let f1 = format!("{out_dir}/frame-0001.jpg");
                    let _ = std::fs::write(&f0, b"jpg0");
                    let _ = std::fs::write(&f1, b"jpg1");
                    let evt = serde_json::json!({
                        "taskId": "thumbs-1",
                        "seq": 1,
                        "status": "completed",
                        "stage": "thumbnails",
                        "progress": 100,
                        "result": [
                            { "time": 5.0, "path": f0 },
                            { "time": 15.0, "path": f1 }
                        ]
                    })
                    .to_string();
                    let http = format!("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}\n", evt.len() + 1, evt);
                    let _ = socket.write_all(http.as_bytes()).await;
                }
            });
        }
    });

    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter);
    let exec = TaskExecutor::new(repo.clone(), tasks, dir.path().to_path_buf(), "tok".to_string())
        .with_base_url(&base_url);

    // First call invokes sidecar media.thumbnails and writes absolute cached paths to DB
    let summary = exec.ensure_segment_thumbnails(&mat.id).await.unwrap();
    assert_eq!(call_count.load(Ordering::SeqCst), 1);
    assert!(summary.segments[0].thumbnail.ends_with("seg-rseg-1.jpg"));
    assert!(std::path::Path::new(&summary.segments[0].thumbnail).is_file());
    assert!(summary.segments[1].thumbnail.ends_with("seg-rseg-2.jpg"));
    assert!(std::path::Path::new(&summary.segments[1].thumbnail).is_file());

    // Second call hits cache and does NOT call sidecar again
    let _cached = exec.ensure_segment_thumbnails(&mat.id).await.unwrap();
    assert_eq!(call_count.load(Ordering::SeqCst), 1);

    stub_handle.abort();

    // Unavailable sidecar is non-blocking when thumbnail is missing
    repo.update_segment_thumbnail("rseg-1", "").unwrap();
    let _ = std::fs::remove_file(&summary.segments[0].thumbnail);
    let non_blocking = exec.ensure_segment_thumbnails(&mat.id).await.unwrap();
    assert_eq!(non_blocking.segments.len(), 2);
}

#[tokio::test]
async fn export_advanced_options_loudness_ducking_encoder_passthrough_and_validation() {
    use docuvideo_lib::models::ExportOptionsInput;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let (data_tmp, repo) = setup_seeded_repo();

    // Verify defaults persist & serialize properly
    let defaults = repo.get_settings().unwrap();
    assert!(defaults.export_loudness_norm);
    assert!(defaults.export_bgm_ducking);
    assert_eq!(defaults.export_encoder, "libx264");

    // Reject unknown encoder in update_settings
    let mut bad_settings = defaults.clone();
    bad_settings.export_encoder = "mpeg4_hack".to_string();
    let err = repo.update_settings(bad_settings).unwrap_err();
    assert_eq!(err.code, ErrorCode::BadRequest);

    // Persist custom settings: loudnessNorm=false, bgmDucking=true, encoder=h264_videotoolbox
    let mut updated = defaults;
    updated.export_loudness_norm = false;
    updated.export_bgm_ducking = true;
    updated.export_encoder = "h264_videotoolbox".to_string();
    let saved = repo.update_settings(updated).unwrap();
    assert!(!saved.export_loudness_norm);
    assert_eq!(saved.export_encoder, "h264_videotoolbox");

    // Stub /health endpoint so start_export_task passes sidecar availability check
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base_url = format!("http://127.0.0.1:{}", addr.port());
    let stub = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                let _ = socket.read(&mut buf).await;
                let resp = r#"{"status":"ok","service":"docuvideo-engine","version":"0.1.0","ffmpegOk":true}"#;
                let http = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp.len(),
                    resp
                );
                let _ = socket.write_all(http.as_bytes()).await;
            });
        }
    });

    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter);
    let exec = TaskExecutor::new(repo.clone(), tasks, data_tmp.path().to_path_buf(), "tok".to_string())
        .with_base_url(&base_url);

    let verified_quality = || {
        serde_json::json!({
            "approved": true,
            "subtitleSync": {
                "maxErrorMs": 50.0,
                "crossSegment": false,
                "overlap": false,
            }
        })
    };

    // Reject invalid encoder override in start_export_task
    make_mat_batie_real_for_test(&repo, data_tmp.path());
    let bad_enc = exec
        .start_export_task(
            "proj-batie",
            "mat-batie-27",
            Some(data_tmp.path().to_str().unwrap()),
            None,
            Some(verified_quality()),
            None,
            None,
            Some(ExportOptionsInput {
                plan_confirmed: Some(true),
                encoder: Some("invalid_codec".to_string()),
                ..Default::default()
            }),
        )
        .await
        .unwrap_err();
    assert_eq!(bad_enc.code, ErrorCode::BadRequest);

    // Inherit persisted settings when ExportOptionsInput omits the three fields
    let res_inherited = exec
        .start_export_task(
            "proj-batie",
            "mat-batie-27",
            Some(data_tmp.path().to_str().unwrap()),
            None,
            Some(verified_quality()),
            None,
            None,
            Some(ExportOptionsInput {
                plan_confirmed: Some(true),
                ..Default::default()
            }),
        )
        .await
        .unwrap();
    let req_inherited = exec.build_sidecar_request(&res_inherited.task).unwrap();
    assert_eq!(req_inherited.payload["render"]["loudnessNorm"], false);
    assert_eq!(req_inherited.payload["render"]["bgmDucking"], true);
    assert_eq!(req_inherited.payload["render"]["encoder"], "h264_videotoolbox");

    // Explicit per-export overrides win over settings
    let res_override = exec
        .start_export_task(
            "proj-batie",
            "mat-batie-27",
            Some(data_tmp.path().to_str().unwrap()),
            None,
            Some(verified_quality()),
            None,
            None,
            Some(ExportOptionsInput {
                plan_confirmed: Some(true),
                loudness_norm: Some(true),
                bgm_ducking: Some(false),
                encoder: Some("libx264".to_string()),
                ..Default::default()
            }),
        )
        .await
        .unwrap();
    let req_override = exec.build_sidecar_request(&res_override.task).unwrap();
    assert_eq!(req_override.payload["render"]["loudnessNorm"], true);
    assert_eq!(req_override.payload["render"]["bgmDucking"], false);
    assert_eq!(req_override.payload["render"]["encoder"], "libx264");

    stub.abort();
}

#[tokio::test]
async fn optional_models_selection_env_injection_fallback_and_delete_protection() {
    use docuvideo_lib::model_manager::{
        annotate_active_models, build_bridge_env_vars_with_models,
        build_sidecar_env_vars_with_models, check_required_models_for_roles_with_settings,
        resolve_active_models, summarize_models_with_settings, ModelItem, ModelManager,
        ModelsListResponse, RecordingModelProgressEmitter,
    };
    use docuvideo_lib::sidecar::SidecarManager;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let (tmp, repo) = setup_seeded_repo();
    let data_dir = tmp.path().join("app-data");
    let models_root = data_dir.join("models");
    std::fs::create_dir_all(&models_root).unwrap();

    // Build a catalog with default required models AND optional larger models (not hardcoded to 5)
    let make_model = |id: &str, role: &str, required: bool, installed: bool, ollama: Option<&str>| ModelItem {
        id: id.to_string(),
        role: role.to_string(),
        name: id.to_string(),
        description: String::new(),
        required,
        license: "Apache-2.0".to_string(),
        source: "test".to_string(),
        version: "v1".to_string(),
        total_bytes: 1000,
        installed,
        status: if installed { "installed" } else { "missing" }.to_string(),
        installed_bytes: if installed { 1000 } else { 0 },
        files: Vec::new(),
        ollama_model: ollama.map(|s| s.to_string()),
        ollama_imported: None,
        missing_files: Vec::new(),
        invalid_files: Vec::new(),
        sha256_verified: None,
        error_message: None,
        progress: None,
        stage: None,
        task_id: None,
        active: false,
        min_memory_gb: None,
        recommended_memory_gb: None,
        tier: None,
        discovered: false,
    };

    let catalog = vec![
        make_model("qwen3-vl-2b", "vlm", true, true, Some("docuvideo-qwen3-vl:2b")),
        make_model("qwen3-vl-4b", "vlm", false, true, Some("docuvideo-qwen3-vl:4b")),
        make_model("qwen3-1.7b", "llm", true, true, Some("docuvideo-qwen3:1.7b")),
        make_model("qwen3-4b", "llm", false, false, Some("docuvideo-qwen3:4b")), // NOT installed -> should fall back!
        make_model("faster-whisper-small", "asr", true, true, None),
        make_model("faster-whisper-large-v3-turbo", "asr", false, true, None),
        make_model("piper-huayan", "tts", true, true, None),
    ];

    let mut settings = repo.get_settings().unwrap();
    settings.active_vlm_model_id = Some("qwen3-vl-4b".to_string());
    settings.active_llm_model_id = Some("qwen3-4b".to_string()); // missing optional
    settings.active_asr_model_id = Some("faster-whisper-large-v3-turbo".to_string());
    repo.update_settings(settings.clone()).unwrap();

    let resolved = resolve_active_models(&models_root, &settings, &catalog);
    assert_eq!(resolved.vlm_model_id, "qwen3-vl-4b");
    assert_eq!(resolved.vlm_tag, "docuvideo-qwen3-vl:4b");
    assert!(resolved.vlm_fallback_from.is_none());
    // LLM fell back to installed default qwen3-1.7b
    assert_eq!(resolved.llm_model_id, "qwen3-1.7b");
    assert_eq!(resolved.llm_tag, "docuvideo-qwen3:1.7b");
    assert_eq!(resolved.llm_fallback_from.as_deref(), Some("qwen3-4b"));
    // ASR resolved to modelsRoot/asr/faster-whisper-large-v3-turbo
    assert_eq!(resolved.asr_model_id, "faster-whisper-large-v3-turbo");
    assert!(resolved
        .whisper_path
        .ends_with("asr/faster-whisper-large-v3-turbo"));

    let bridge_env: std::collections::HashMap<_, _> = build_bridge_env_vars_with_models(
        &data_dir,
        &settings,
        "http://127.0.0.1:11435",
        None,
        &catalog,
    )
    .into_iter()
    .collect();
    assert_eq!(bridge_env["DOCUVIDEO_VLM_MODEL"], "docuvideo-qwen3-vl:4b");
    assert_eq!(bridge_env["DOCUVIDEO_LLM_MODEL"], "docuvideo-qwen3:1.7b");

    let sidecar_env: std::collections::HashMap<_, _> =
        build_sidecar_env_vars_with_models(&data_dir, &settings, None, &catalog)
            .into_iter()
            .collect();
    assert_eq!(sidecar_env["DOCUVIDEO_VLM_MODEL"], "docuvideo-qwen3-vl:4b");
    assert!(sidecar_env["DOCUVIDEO_WHISPER_PATH"].ends_with("asr/faster-whisper-large-v3-turbo"));

    let mut resp = ModelsListResponse {
        models_root: models_root.display().to_string(),
        disk_free_bytes: 1000,
        total_installed_bytes: 5000,
        sidecar_available: true,
        subdirs: vec!["vlm".into(), "llm".into(), "asr".into(), "tts".into(), "ollama".into()],
        message: None,
        models: catalog.clone(),
    };
    annotate_active_models(&mut resp, &resolved);
    let summary = summarize_models_with_settings(&resp, &settings);
    assert!(summary.all_required_ready);
    assert_eq!(summary.fallback_notices.len(), 1);
    assert!(summary.fallback_notices[0].contains("qwen3-4b"));
    assert!(check_required_models_for_roles_with_settings(&resp, &settings, &["vlm", "llm", "asr"], "test").is_ok());

    // Uninstalling superseded base models while stronger models are installed keeps all roles ready!
    let upgraded_catalog = vec![
        make_model("qwen3-vl-2b", "vlm", true, false, Some("docuvideo-qwen3-vl:2b")),
        make_model("qwen3-vl-8b", "vlm", false, true, Some("docuvideo-qwen3-vl:8b")),
        make_model("qwen3-1.7b", "llm", true, false, Some("docuvideo-qwen3:1.7b")),
        make_model("qwen3-8b", "llm", false, true, Some("docuvideo-qwen3:8b")),
        make_model("faster-whisper-small", "asr", true, false, None),
        make_model("faster-whisper-large-v3-turbo", "asr", false, true, None),
        make_model("piper-huayan", "tts", true, false, None),
        make_model("kokoro-zh", "tts", false, true, None),
    ];
    let mut upgraded_settings = settings.clone();
    upgraded_settings.active_vlm_model_id = Some("qwen3-vl-8b".to_string());
    upgraded_settings.active_llm_model_id = Some("qwen3-8b".to_string());
    upgraded_settings.active_asr_model_id = Some("faster-whisper-large-v3-turbo".to_string());
    let upgraded_resp = ModelsListResponse {
        models: upgraded_catalog,
        ..resp.clone()
    };
    let upgraded_summary = summarize_models_with_settings(&upgraded_resp, &upgraded_settings);
    assert!(upgraded_summary.all_required_ready);
    assert_eq!(upgraded_summary.required_installed, 4);
    assert!(check_required_models_for_roles_with_settings(
        &upgraded_resp,
        &upgraded_settings,
        &["vlm", "llm", "asr", "tts"],
        "test"
    )
    .is_ok());

    // Stub /models endpoint for ModelManager validation + delete protection
    let models_json = serde_json::to_string(&resp).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base_url = format!("http://127.0.0.1:{}", addr.port());
    let stub = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let body_json = models_json.clone();
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                let _ = socket.read(&mut buf).await;
                let http = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body_json.len(),
                    body_json
                );
                let _ = socket.write_all(http.as_bytes()).await;
            });
        }
    });

    let mgr = ModelManager::new(
        data_dir,
        None,
        repo,
        SidecarManager::new(),
        None,
        Arc::new(RecordingModelProgressEmitter::new()),
    );
    let client = docuvideo_lib::sidecar_client::SidecarClient::new(&base_url, "tok").unwrap();

    // Selecting uninstalled optional model must fail
    let missing_err = mgr
        .validate_and_persist_active_model(&client, "llm", "qwen3-4b")
        .await
        .unwrap_err();
    assert_eq!(missing_err.code, ErrorCode::ModelMissing);

    // Selecting installed optional model succeeds and persists
    let (role, id, saved) = mgr
        .validate_and_persist_active_model(&client, "vlm", "qwen3-vl-4b")
        .await
        .unwrap();
    assert_eq!(role, "vlm");
    assert_eq!(id, "qwen3-vl-4b");
    assert_eq!(saved.active_vlm_model_id.as_deref(), Some("qwen3-vl-4b"));

    // Deleting active in-use model is blocked with Conflict
    let del_err = mgr
        .start_model_operation(&client, "qwen3-vl-4b", "delete", false, None)
        .await
        .unwrap_err();
    assert_eq!(del_err.code, ErrorCode::Conflict);

    stub.abort();
}

#[tokio::test]
async fn get_media_peaks_stub_success_cache_invalidation_and_failure() {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let (dir, repo) = setup_seeded_repo();
    let media_file = dir.path().join("sample.mp4");
    std::fs::write(&media_file, b"fake-audio-v1").unwrap();

    let mat = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: "proj-batie".into(),
            category_id: Some("cat-truck".into()),
            episode_id: None,
            source_url: "local://sample-peaks.mp4".into(),
            title: "Sample".into(),
            duration_sec: Some(12.0),
            thumbnail: None,
            status: Some(MaterialStatus::Ready),
            role: None,
            rights_status: Some(RightsStatus::Cc),
            file_path: Some(media_file.display().to_string()),
            metadata: None,
        })
        .unwrap();

    let call_count = Arc::new(AtomicUsize::new(0));
    let fail_mode = Arc::new(AtomicBool::new(false));
    let cc = call_count.clone();
    let fm = fail_mode.clone();

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base_url = format!("http://127.0.0.1:{}", addr.port());
    let stub = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let cc = cc.clone();
            let fm = fm.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let raw = String::from_utf8_lossy(&buf[..n]);
                let first_line = raw.lines().next().unwrap_or("");
                let path = first_line.split_whitespace().nth(1).unwrap_or("/");
                if path == "/tasks" {
                    cc.fetch_add(1, Ordering::SeqCst);
                    let body = raw.split("\r\n\r\n").nth(1).unwrap_or("");
                    let req: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
                    let tid = req["taskId"].as_str().unwrap_or("pk-1").to_string();
                    let resp = serde_json::json!({ "taskId": tid, "status": "queued", "seq": 0 }).to_string();
                    let http = format!("HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", resp.len(), resp);
                    let _ = socket.write_all(http.as_bytes()).await;
                } else if path.contains("/events") {
                    let evt = if fm.load(Ordering::SeqCst) {
                        serde_json::json!({
                            "taskId": "pk-1",
                            "seq": 1,
                            "status": "failed",
                            "stage": "peaks",
                            "progress": 0,
                            "error": { "code": "INVALID_MEDIA", "message": "corrupt stream" }
                        })
                    } else {
                        serde_json::json!({
                            "taskId": "pk-1",
                            "seq": 1,
                            "status": "completed",
                            "stage": "peaks",
                            "progress": 100,
                            "result": { "peaks": [0.1, 0.5, 0.9, 0.3] }
                        })
                    }
                    .to_string();
                    let http = format!("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}\n", evt.len() + 1, evt);
                    let _ = socket.write_all(http.as_bytes()).await;
                }
            });
        }
    });

    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter);
    let exec = TaskExecutor::new(repo.clone(), tasks, dir.path().to_path_buf(), "tok".to_string())
        .with_base_url(&base_url);

    // 1) First call hits stub sidecar
    let res1 = exec.get_media_peaks(&mat.id, Some(4), None).await.unwrap();
    assert!(!res1.cached);
    assert_eq!(res1.peaks, vec![0.1, 0.5, 0.9, 0.3]);
    assert_eq!(res1.duration_sec, 12.0);
    assert_eq!(call_count.load(Ordering::SeqCst), 1);

    // 2) Second call returns cached result without calling sidecar
    let res2 = exec.get_media_peaks(&mat.id, Some(4), None).await.unwrap();
    assert!(res2.cached);
    assert_eq!(res2.peaks, vec![0.1, 0.5, 0.9, 0.3]);
    assert_eq!(call_count.load(Ordering::SeqCst), 1);

    // 3) Modifying file size invalidates cache and triggers sidecar again
    std::fs::write(&media_file, b"fake-audio-v2-longer-content").unwrap();
    let res3 = exec.get_media_peaks(&mat.id, Some(4), None).await.unwrap();
    assert!(!res3.cached);
    assert_eq!(call_count.load(Ordering::SeqCst), 2);

    // 4) Failure path surfaces sidecar error
    std::fs::write(&media_file, b"fake-audio-v3-broken-payload-bytes").unwrap();
    fail_mode.store(true, Ordering::SeqCst);
    let err = exec.get_media_peaks(&mat.id, Some(4), None).await.unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidMedia);
    assert_eq!(call_count.load(Ordering::SeqCst), 3);

    stub.abort();
}

#[test]
fn task_progress_throttle_coalesces_burst_preserves_stage_and_terminal() {
    use docuvideo_lib::models::TaskProgressCallback;

    let (_dir, repo) = setup_seeded_repo();
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter.clone());

    let task = tasks
        .enqueue(CreateTaskInput {
            project_id: "proj-batie".to_string(),
            material_id: Some("mat-batie-27".to_string()),
            kind: TaskKind::Export,
            stage: Some("encode".to_string()),
            payload: None,
            priority: None,
            estimated_cost: None,
            idempotency_key: None,
            model_used: None,
        })
        .unwrap();
    let _ = tasks.dispatch_next().unwrap();
    let baseline_events = emitter.snapshot().len();

    // Burst 50 rapid progress ticks in the same stage: must be throttled heavily.
    let burst_start = std::time::Instant::now();
    for i in 0..50 {
        let _ = tasks
            .apply_progress_callback(
                &task.id,
                TaskProgressCallback {
                    status: Some(TaskStatus::Running),
                    stage: Some("encode".to_string()),
                    progress: i,
                    model_used: None,
                    message: Some(format!("frame {i}")),
                    seq: Some((i + 1) as u64),
                    payload: None,
                },
            )
            .unwrap();
    }
    let burst_ms = burst_start.elapsed().as_secs_f64() * 1000.0;
    let after_burst_events = emitter.snapshot().len() - baseline_events;
    assert!(
        after_burst_events <= 3,
        "expected 50-event burst to be throttled to <=3 emits, got {after_burst_events} ({burst_ms:.2}ms)"
    );

    // Stage change MUST flush immediately despite throttle window.
    let _ = tasks
        .apply_progress_callback(
            &task.id,
            TaskProgressCallback {
                status: Some(TaskStatus::Running),
                stage: Some("mux".to_string()),
                progress: 60,
                model_used: None,
                message: Some("muxing audio".to_string()),
                seq: Some(60),
                payload: None,
            },
        )
        .unwrap();
    let after_stage_events = emitter.snapshot().len() - baseline_events;
    assert_eq!(after_stage_events, after_burst_events + 1);

    // Duplicate seq MUST still be deduplicated idempotently.
    let _ = tasks
        .apply_progress_callback(
            &task.id,
            TaskProgressCallback {
                status: Some(TaskStatus::Running),
                stage: Some("finalize".to_string()),
                progress: 90,
                model_used: None,
                message: Some("dup".to_string()),
                seq: Some(60),
                payload: None,
            },
        )
        .unwrap();
    assert_eq!(emitter.snapshot().len() - baseline_events, after_stage_events);

    // Terminal completion MUST flush immediately and never be dropped.
    let done = tasks
        .apply_complete_callback(
            &task.id,
            TaskCompleteCallback {
                stage: Some("done".to_string()),
                model_used: None,
                message: Some("ok".to_string()),
                seq: Some(100),
                result_payload: None,
                actual_cost: None,
            },
        )
        .unwrap();
    assert_eq!(done.status, TaskStatus::Completed);
    assert_eq!(done.progress, 100);
    assert_eq!(repo.get_task(&task.id).unwrap().sidecar_cursor_seq, 100);
    assert_eq!(emitter.snapshot().len() - baseline_events, after_stage_events + 1);
}

#[test]
fn log_rate_limiter_suppresses_burst_and_reports_count() {
    use docuvideo_lib::sidecar::LogRateLimiter;

    let limiter = LogRateLimiter::new(std::time::Duration::from_millis(80), 3);
    assert_eq!(limiter.check(), (true, 0));
    assert_eq!(limiter.check(), (true, 0));
    assert_eq!(limiter.check(), (true, 0));
    // Burst overflow suppressed
    assert_eq!(limiter.check(), (false, 0));
    assert_eq!(limiter.check(), (false, 0));
    // After window elapses, next event is allowed and carries suppressed count
    std::thread::sleep(std::time::Duration::from_millis(90));
    assert_eq!(limiter.check(), (true, 2));
}

#[test]
fn prune_peaks_cache_evicts_oldest_by_count_and_bytes() {
    use docuvideo_lib::executor::prune_peaks_cache_dir;

    let dir = tempfile::tempdir().unwrap();
    let peaks_dir = dir.path();
    let base_time = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);

    // Write 4 json files with ascending mtimes + 1 tmp file (ignored)
    let tmp_file = peaks_dir.join(".tmp-keep.json");
    std::fs::write(&tmp_file, [b'x'; 20]).unwrap();

    for i in 0..4u64 {
        let p = peaks_dir.join(format!("mat-{i}.json"));
        let f = std::fs::File::create(&p).unwrap();
        use std::io::Write;
        let mut f = f;
        f.write_all(&[b'a'; 100]).unwrap();
        f.set_modified(base_time + std::time::Duration::from_secs(i * 10)).unwrap();
    }

    // Limit to 2 files: mat-0 and mat-1 should be evicted
    let removed = prune_peaks_cache_dir(peaks_dir, 2, 10_000);
    assert_eq!(removed, 2);
    assert!(!peaks_dir.join("mat-0.json").exists());
    assert!(!peaks_dir.join("mat-1.json").exists());
    assert!(peaks_dir.join("mat-2.json").exists());
    assert!(peaks_dir.join("mat-3.json").exists());
    assert!(tmp_file.exists());

    // Limit to 150 bytes: mat-2 (100B, older) evicted, mat-3 (100B) kept
    let removed_bytes = prune_peaks_cache_dir(peaks_dir, 10, 150);
    assert_eq!(removed_bytes, 1);
    assert!(!peaks_dir.join("mat-2.json").exists());
    assert!(peaks_dir.join("mat-3.json").exists());
}

#[tokio::test]
async fn test_full_fidelity_edl_persistence_rollback_and_real_export_gates() {
    use docuvideo_lib::edl::{
        build_edl_for_material, build_edl_for_material_with_fidelity, build_sidecar_edl_payload,
    };
    use docuvideo_lib::models::{ExportOptionsInput, SegmentStatus};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let (data_tmp, repo) = setup_seeded_repo();
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter);

    // 1) Make an edit (delete seg-27-2) and capture standard summary/EDL
    let before_segs = repo.list_workbench_segments("mat-batie-27").unwrap();
    let target_seg = before_segs[1].id.clone();
    repo.set_segment_status(&target_seg, SegmentStatus::Delete)
        .unwrap();
    let edited_edl = build_edl_for_material(&repo, "mat-batie-27").unwrap();
    assert!(edited_edl.deleted_duration_sec > 0.0);
    assert!(edited_edl.edited_duration_sec < edited_edl.original_duration_sec);

    // 2) Enable fullFidelity in settings (persists in SQLite)
    let mut s = repo.get_settings().unwrap();
    assert!(!s.full_fidelity);
    s.full_fidelity = true;
    repo.update_settings(s).unwrap();
    assert!(repo.get_settings().unwrap().full_fidelity);

    let ff_edl = build_edl_for_material(&repo, "mat-batie-27").unwrap();
    assert_eq!(ff_edl.edited_duration_sec, ff_edl.original_duration_sec);
    assert_eq!(ff_edl.deleted_duration_sec, 0.0);
    assert_eq!(ff_edl.compression_ratio, 0.0);
    assert_eq!(ff_edl.clips.len(), 1);
    assert_eq!(ff_edl.clips[0].segment_id, "full-source");
    let ff_summary = repo.get_edit_summary("mat-batie-27").unwrap();
    assert_eq!(ff_summary.deleted_duration_sec, 0.0);
    assert_eq!(ff_summary.edited_duration_sec, ff_summary.original_duration_sec);
    let sidecar_ff = build_sidecar_edl_payload(&ff_edl, true);
    assert_eq!(sidecar_ff["fullFidelity"], true);

    // 3) Toggle fullFidelity back off -> exact original edits restored without data loss
    let mut s2 = repo.get_settings().unwrap();
    s2.full_fidelity = false;
    repo.update_settings(s2).unwrap();
    let restored_edl = build_edl_for_material(&repo, "mat-batie-27").unwrap();
    assert_eq!(
        restored_edl.edited_duration_sec,
        edited_edl.edited_duration_sec
    );
    assert_eq!(
        restored_edl.deleted_duration_sec,
        edited_edl.deleted_duration_sec
    );
    assert_eq!(
        build_edl_for_material_with_fidelity(&repo, "mat-batie-27", true)
            .unwrap()
            .clips[0]
            .segment_id,
        "full-source"
    );

    // 4) Stub /health endpoint for start_export_task gate verification
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base_url = format!("http://127.0.0.1:{}", addr.port());
    let stub = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                let _ = socket.read(&mut buf).await;
                let resp = r#"{"status":"ok","service":"docuvideo-engine","version":"0.1.0","ffmpegOk":true}"#;
                let http = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp.len(),
                    resp
                );
                let _ = socket.write_all(http.as_bytes()).await;
            });
        }
    });

    let exec = TaskExecutor::new(
        repo.clone(),
        tasks.clone(),
        data_tmp.path().to_path_buf(),
        "tok".to_string(),
    )
    .with_base_url(&base_url);

    // 4a) Missing planConfirmed -> INVALID_TRANSITION
    make_mat_batie_real_for_test(&repo, data_tmp.path());
    let err_plan = exec
        .start_export_task(
            "proj-batie",
            "mat-batie-27",
            Some(data_tmp.path().to_str().unwrap()),
            None,
            None,
            None,
            None,
            Some(ExportOptionsInput::default()),
        )
        .await
        .unwrap_err();
    assert_eq!(err_plan.code, ErrorCode::InvalidTransition);

    // 4b) Unverified subtitle sync report -> QUALITY_BLOCKED
    let err_qual = exec
        .start_export_task(
            "proj-batie",
            "mat-batie-27",
            Some(data_tmp.path().to_str().unwrap()),
            None,
            None,
            None,
            None,
            Some(ExportOptionsInput {
                plan_confirmed: Some(true),
                quality_approved: Some(true),
                ..Default::default()
            }),
        )
        .await
        .unwrap_err();
    assert_eq!(err_qual.code, ErrorCode::QualityBlocked);

    // 4c) Record failing subtitle sync (>300ms) -> still QUALITY_BLOCKED
    let sub_bad = tasks
        .enqueue(docuvideo_lib::models::CreateTaskInput {
            project_id: "proj-batie".to_string(),
            material_id: Some("mat-batie-27".to_string()),
            kind: TaskKind::Subtitle,
            stage: Some("字幕对齐".to_string()),
            model_used: None,
            idempotency_key: None,
            payload: None,
            priority: None,
            estimated_cost: Some(0.0),
        })
        .unwrap();
    tasks.dispatch_next().unwrap();
    tasks
        .apply_complete_callback(
            &sub_bad.id,
            docuvideo_lib::models::TaskCompleteCallback {
                stage: Some("字幕对齐".to_string()),
                model_used: None,
                message: None,
                seq: Some(1),
                result_payload: Some(serde_json::json!({
                    "result": {
                        "syncReview": { "maxErrorMs": 420.0, "crossSegment": false, "overlap": false }
                    }
                })),
                actual_cost: None,
            },
        )
        .unwrap();
    let err_sync = exec
        .start_export_task(
            "proj-batie",
            "mat-batie-27",
            Some(data_tmp.path().to_str().unwrap()),
            None,
            None,
            None,
            None,
            Some(ExportOptionsInput {
                plan_confirmed: Some(true),
                quality_approved: Some(true),
                ..Default::default()
            }),
        )
        .await
        .unwrap_err();
    assert_eq!(err_sync.code, ErrorCode::QualityBlocked);

    // 4d) Record passing subtitle sync (<=300ms, no cross/overlap)
    let sub_ok = tasks
        .enqueue(docuvideo_lib::models::CreateTaskInput {
            project_id: "proj-batie".to_string(),
            material_id: Some("mat-batie-27".to_string()),
            kind: TaskKind::Subtitle,
            stage: Some("字幕对齐".to_string()),
            model_used: None,
            idempotency_key: None,
            payload: None,
            priority: None,
            estimated_cost: Some(0.0),
        })
        .unwrap();
    tasks.dispatch_next().unwrap();
    tasks
        .apply_complete_callback(
            &sub_ok.id,
            docuvideo_lib::models::TaskCompleteCallback {
                stage: Some("字幕对齐".to_string()),
                model_used: None,
                message: None,
                seq: Some(1),
                result_payload: Some(serde_json::json!({
                    "result": {
                        "syncReview": { "maxErrorMs": 120.0, "crossSegment": false, "overlap": false }
                    }
                })),
                actual_cost: None,
            },
        )
        .unwrap();

    // 4e) Explicitly rejected budget -> BUDGET_BLOCKED
    let err_budget = exec
        .start_export_task(
            "proj-batie",
            "mat-batie-27",
            Some(data_tmp.path().to_str().unwrap()),
            None,
            None,
            None,
            None,
            Some(ExportOptionsInput {
                plan_confirmed: Some(true),
                quality_approved: Some(true),
                budget_approved: Some(false),
                ..Default::default()
            }),
        )
        .await
        .unwrap_err();
    assert_eq!(err_budget.code, ErrorCode::BudgetBlocked);

    // 4f) Valid real quality + planConfirmed + within budget + fullFidelity=true -> succeeds!
    let ok = exec
        .start_export_task(
            "proj-batie",
            "mat-batie-27",
            Some(data_tmp.path().to_str().unwrap()),
            None,
            None,
            None,
            None,
            Some(ExportOptionsInput {
                full_fidelity: Some(true),
                plan_confirmed: Some(true),
                quality_approved: Some(true),
                ..Default::default()
            }),
        )
        .await
        .unwrap();
    let req = exec.build_sidecar_request(&ok.task).unwrap();
    assert_eq!(req.payload["fullFidelity"], true);
    assert_eq!(req.payload["edl"]["fullFidelity"], true);
    assert_eq!(req.payload["planConfirmed"], true);
    assert_eq!(req.payload["budgetApproved"], true);
    assert_eq!(req.payload["quality"]["approved"], true);
    assert_eq!(req.payload["quality"]["subtitleSync"]["maxErrorMs"], 120.0);
    assert_eq!(ok.task.actual_cost, 0.0);

    // 5) Pause policy check on running task (docs/11)
    let running_task = tasks
        .enqueue(docuvideo_lib::models::CreateTaskInput {
            project_id: "proj-batie".to_string(),
            material_id: Some("mat-batie-27".to_string()),
            kind: TaskKind::Analyze,
            stage: Some("画面分析".to_string()),
            model_used: None,
            idempotency_key: None,
            payload: None,
            priority: None,
            estimated_cost: Some(0.0),
        })
        .unwrap();
    // Pause while queued succeeds, resume re-enters queued
    assert_eq!(
        tasks.pause(&running_task.id).unwrap().status,
        TaskStatus::Paused
    );
    assert_eq!(
        tasks.resume(&running_task.id).unwrap().status,
        TaskStatus::Queued
    );
    // Cancel the earlier queued export task so dispatch_next picks up `running_task`
    let _ = tasks.cancel(&ok.task.id).unwrap();
    let dispatched = tasks.dispatch_next().unwrap().unwrap();
    assert_eq!(dispatched.id, running_task.id);
    assert_eq!(dispatched.status, TaskStatus::Running);
    let pause_running_err = tasks.pause(&running_task.id).unwrap_err();
    assert_eq!(pause_running_err.code, ErrorCode::InvalidTransition);
    assert_eq!(
        pause_running_err.details.unwrap()["policy"],
        "pause_queued_only"
    );

    stub.abort();
}

#[test]
fn test_style_profile_draft_scoring_publish_gate_and_rollback() {
    let (_dir, repo) = setup_seeded_repo();

    // 1) Any newly saved profile auto-publishes immediately (no sample count/duration/manual-score gate)
    let p_v1 = repo
        .save_style_profile(
            "proj-batie",
            serde_json::json!({ "pacing": 80.0 }),
            serde_json::json!({ "videos": [{ "durationSec": 18.0 }, { "durationSec": 150.0 }] }),
            0.7,
            "ffmpeg-heuristic",
            vec![],
            vec![],
            vec!["/tmp/a.mp4".to_string(), "/tmp/b.mp4".to_string()],
        )
        .unwrap();
    assert_eq!(p_v1.status, StyleProfileStatus::Published);
    assert!(p_v1.published_at.is_some());
    assert_eq!(repo.get_project("proj-batie").unwrap().style_version, p_v1.version);
    assert_eq!(
        repo.get_latest_published_style_profile("proj-batie").unwrap().unwrap().id,
        p_v1.id
    );

    // 2) Saving a newer version auto-archives v1 so only one active published profile exists
    let p_v2 = repo
        .save_style_profile(
            "proj-batie",
            serde_json::json!({ "pacing": 85.0 }),
            serde_json::json!({ "videos": [{ "durationSec": 40.0 }] }),
            0.85,
            "ffmpeg-heuristic+faster-whisper",
            vec![],
            vec![],
            vec!["/tmp/4.mp4".to_string()],
        )
        .unwrap();
    assert_eq!(p_v2.status, StyleProfileStatus::Published);
    assert!(p_v2.published_at.is_some());
    assert_eq!(repo.get_style_profile(&p_v1.id).unwrap().status, StyleProfileStatus::Archived);
    assert_eq!(repo.get_project("proj-batie").unwrap().style_version, p_v2.version);
    let all = repo.list_style_profiles("proj-batie").unwrap();
    assert_eq!(all.iter().filter(|p| p.status == StyleProfileStatus::Published).count(), 1);
    assert_eq!(all.iter().filter(|p| p.status == StyleProfileStatus::Draft).count(), 0);

    // 3) Legacy API rollback/publish work without manual score gates
    let rolled = repo.rollback_style_profile(&p_v1.id).unwrap();
    assert_eq!(rolled.status, StyleProfileStatus::Published);
    assert_eq!(repo.get_style_profile(&p_v2.id).unwrap().status, StyleProfileStatus::Archived);
    assert_eq!(repo.get_project("proj-batie").unwrap().style_version, p_v1.version);

    // 4) Idempotent startup normalization restores latest version as the single published profile
    {
        let conn = repo.db().lock().unwrap();
        conn.execute(
            "UPDATE style_profiles SET status = 'draft', published_at = NULL WHERE project_id = 'proj-batie'",
            [],
        )
        .unwrap();
    }
    let normalized = repo.normalize_style_profiles_idempotent().unwrap();
    assert!(normalized > 0);
    assert_eq!(repo.get_style_profile(&p_v2.id).unwrap().status, StyleProfileStatus::Published);
    assert_eq!(repo.get_style_profile(&p_v1.id).unwrap().status, StyleProfileStatus::Archived);
    assert_eq!(repo.get_project("proj-batie").unwrap().style_version, p_v2.version);
}

#[test]
fn test_v16_migration_auto_publishes_latest_and_archives_legacy_drafts() {
    use docuvideo_lib::migrations::run_migrations;
    use rusqlite::Connection;

    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("legacy_v15_drafts.db");
    let mut conn = Connection::open(&db_path).unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL
        );",
    )
    .unwrap();
    for m in docuvideo_lib::migrations::MIGRATIONS {
        if m.version >= 16 {
            continue;
        }
        if m.version == 14 {
            conn.execute_batch("PRAGMA foreign_keys = OFF;").unwrap();
        }
        conn.execute_batch(m.sql).unwrap();
        conn.execute(
            "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
            rusqlite::params![m.version, m.name],
        )
        .unwrap();
        if m.version == 14 {
            conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        }
    }

    conn.execute(
        "INSERT INTO projects (id, name, group_name, avatar, is_favorite, budget_used, budget_limit, style_version, created_at, updated_at)
         VALUES ('p1', '项目一', 'recent', '', 0, 0.0, 100.0, 0, '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z')",
        [],
    )
    .unwrap();
    conn.execute_batch(
        "INSERT INTO style_profiles (id, project_id, version, scores_json, features_json, confidence, engine, notes_json, fallback_codes_json, source_videos_json, created_at, status, manual_scores_json, reviewer, review_notes, reviewed_at, published_at, sample_count) VALUES
         ('sp-1', 'p1', 1, '{}', '{}', 0.7, 'ffmpeg-heuristic', '[]', '[]', '[]', '2026-12-30T10:00:00Z', 'draft', '{}', '', '', NULL, NULL, 4),
         ('sp-2', 'p1', 2, '{}', '{}', 0.8, 'ffmpeg-heuristic', '[]', '[]', '[]', '2026-12-30T11:00:00Z', 'draft', '{}', '', '', NULL, NULL, 4);",
    )
    .unwrap();

    let ver = run_migrations(&mut conn).unwrap();
    assert_eq!(ver, 16);
    drop(conn);

    let db = Database::open(&db_path).unwrap();
    let repo = Repository::new(db);
    assert_eq!(repo.get_style_profile("sp-2").unwrap().status, StyleProfileStatus::Published);
    assert!(repo.get_style_profile("sp-2").unwrap().published_at.is_some());
    assert_eq!(repo.get_style_profile("sp-1").unwrap().status, StyleProfileStatus::Archived);
    assert_eq!(repo.get_project("p1").unwrap().style_version, 2);
}

#[tokio::test]
async fn test_batch_multistage_orchestration_approval_gates_retry_and_cache_reuse() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let (dir, repo) = setup_seeded_repo();
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter);
    let token = "batch-stub-token";

    // Create two local video files with identical content & rights=cc for two episodes
    let vid1 = dir.path().join("ep_a.mp4");
    let vid2 = dir.path().join("ep_b.mp4");
    std::fs::write(&vid1, b"stub-video-bytes").unwrap();
    std::fs::write(&vid2, b"stub-video-bytes").unwrap();

    let mat1 = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: "proj-batie".to_string(),
            category_id: Some("cat-truck".to_string()),
            episode_id: None,
            source_url: "local://ep_a.mp4".to_string(),
            title: "Batch Mat A".to_string(),
            duration_sec: Some(12.0),
            thumbnail: None,
            status: Some(MaterialStatus::Ready),
            role: Some(docuvideo_lib::models::MaterialRole::Source),
            rights_status: Some(RightsStatus::Cc),
            file_path: Some(vid1.display().to_string()),
            metadata: Some(serde_json::json!({ "collection": "测试合集" })),
        })
        .unwrap();
    {
        let mat1_meta_conn = repo.db().lock().unwrap();
        mat1_meta_conn
            .execute(
                "UPDATE materials SET raw_fingerprint = 'fp-shared-001', published_fingerprint = 'fp-shared-001' WHERE id = ?1",
                rusqlite::params![mat1.id],
            )
            .unwrap();
    }

    let mat2 = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: "proj-batie".to_string(),
            category_id: Some("cat-truck".to_string()),
            episode_id: None,
            source_url: "local://ep_b.mp4".to_string(),
            title: "Batch Mat B".to_string(),
            duration_sec: Some(12.0),
            thumbnail: None,
            status: Some(MaterialStatus::Ready),
            role: Some(docuvideo_lib::models::MaterialRole::Source),
            rights_status: Some(RightsStatus::Cc),
            file_path: Some(vid2.display().to_string()),
            metadata: Some(serde_json::json!({ "collection": "测试合集" })),
        })
        .unwrap();
    {
        let mat2_meta_conn = repo.db().lock().unwrap();
        mat2_meta_conn
            .execute(
                "UPDATE materials SET raw_fingerprint = 'fp-shared-001', published_fingerprint = 'fp-shared-001' WHERE id = ?1",
                rusqlite::params![mat2.id],
            )
            .unwrap();
    }

    let ep_a = repo
        .create_episode(CreateEpisodeInput {
            project_id: "proj-batie".to_string(),
            category_id: "cat-truck".to_string(),
            title: "批量测试集 A".to_string(),
            description: None,
            episode_number: Some(901),
            number_label: Some("E901".to_string()),
            status: None,
            duration: None,
            thumbnail: None,
            material_id: Some(mat1.id.clone()),
            cover_path: None,
            publish_title: None,
            publish_tags: None,
            ai_disclosure: None,
            ai_disclosure_text: None,
            publish_status: None,
        })
        .unwrap();
    let ep_b = repo
        .create_episode(CreateEpisodeInput {
            project_id: "proj-batie".to_string(),
            category_id: "cat-truck".to_string(),
            title: "批量测试集 B".to_string(),
            description: None,
            episode_number: Some(902),
            number_label: Some("E902".to_string()),
            status: None,
            duration: None,
            thumbnail: None,
            material_id: Some(mat2.id.clone()),
            cover_path: None,
            publish_title: None,
            publish_tags: None,
            ai_disclosure: None,
            ai_disclosure_text: None,
            publish_status: None,
        })
        .unwrap();

    // Ensure default voice preset allowed
    repo.sync_voice_preset_status("voice-docu-male", true, true, "verified")
        .unwrap();

    let voice_calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let voice_calls_srv = voice_calls.clone();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let stub = tokio::spawn(async move {
        let mut reqs: std::collections::HashMap<String, (String, serde_json::Value)> =
            std::collections::HashMap::new();
        loop {
            let Ok((mut socket, _)) = listener.accept().await else { break };
            let mut buf = vec![0u8; 65536];
            let Ok(n) = socket.read(&mut buf).await else { continue };
            if n == 0 { continue; }
            let raw = String::from_utf8_lossy(&buf[..n]).to_string();
            let first_line = raw.lines().next().unwrap_or("");
            let body_str = raw.split("\r\n\r\n").nth(1).unwrap_or("");
            if first_line.starts_with("GET /health ") {
                let body = r#"{"status":"ok","service":"docuvideo-engine","version":"0.1.0","ffmpegOk":true,"modelsReady":true,"vlmReady":true,"llmReady":true,"ttsReady":true,"asrReady":true}"#;
                let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                let _ = socket.write_all(resp.as_bytes()).await;
                continue;
            }
            if first_line.starts_with("POST /tasks ") {
                let json: serde_json::Value = serde_json::from_str(body_str).unwrap_or_default();
                let tid = json["taskId"].as_str().unwrap_or("").to_string();
                let kind = json["kind"].as_str().unwrap_or("").to_string();
                let payload = json["payload"].clone();
                reqs.insert(tid.clone(), (kind.clone(), payload));
                let body = serde_json::json!({"taskId": tid, "kind": kind, "status": "queued", "seq": 1}).to_string();
                let resp = format!("HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                let _ = socket.write_all(resp.as_bytes()).await;
                continue;
            }
            if first_line.starts_with("GET /tasks/") && first_line.contains("/events") {
                let path = first_line.split_whitespace().nth(1).unwrap_or("");
                let tid = path.trim_start_matches("/tasks/").split('/').next().unwrap_or("");
                let (kind, payload) = reqs.get(tid).cloned().unwrap_or_default();
                let ndjson = match kind.as_str() {
                    "pipeline.segment" => serde_json::json!({
                        "taskId": tid, "seq": 2, "status": "completed", "stage": "pipeline.segment", "progress": 100,
                        "result": {
                            "segments": [{
                                "id": "seg-batch-1",
                                "title": "主画面",
                                "srcIn": 0.0,
                                "srcOut": 6.0,
                                "sceneSummary": "测试场景",
                                "reasonType": "keep",
                                "reason": "保留",
                                "confidence": 95,
                                "aiSuggestedDelete": false
                            }]
                        }
                    }).to_string() + "\n",
                    "pipeline.script" => serde_json::json!({
                        "taskId": tid, "seq": 2, "status": "completed", "stage": "pipeline.script", "progress": 100,
                        "result": {
                            "candidates": [{ "text": "这是批量测试生成的解说文案。" }]
                        }
                    }).to_string() + "\n",
                    "pipeline.voice" | "pipeline.voiceRegenerate" => {
                        let count = voice_calls_srv.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        if count == 0 {
                            // Fail first voice attempt to exercise failed-only retry!
                            serde_json::json!({
                                "taskId": tid, "seq": 2, "status": "failed", "stage": "pipeline.voice", "progress": 100,
                                "error": { "code": "TTS_TEMP_ERROR", "message": "simulated voice failure" }
                            }).to_string() + "\n"
                        } else {
                            let seg_id = payload["segment"]["id"].as_str().unwrap_or("");
                            let out_path = payload["outPath"].as_str().unwrap_or("/tmp/voice.wav");
                            serde_json::json!({
                                "taskId": tid, "seq": 2, "status": "completed", "stage": "pipeline.voice", "progress": 100,
                                "result": { "segmentId": seg_id, "path": out_path, "durationSec": 4.0 }
                            }).to_string() + "\n"
                        }
                    }
                    "pipeline.subtitle" => serde_json::json!({
                        "taskId": tid, "seq": 2, "status": "completed", "stage": "pipeline.subtitle", "progress": 100,
                        "result": {
                            "cues": [{ "start": 0.0, "end": 4.0, "text": "这是批量测试生成的解说文案。" }],
                            "syncReview": { "maxErrorMs": 80.0, "crossSegment": false, "overlap": false },
                            "forcedAlignment": { "anchoredCueCount": 1, "fallbackCueCount": 0 }
                        }
                    }).to_string() + "\n",
                    "export" => serde_json::json!({
                        "taskId": tid, "seq": 2, "status": "completed", "stage": "export", "progress": 100,
                        "result": { "packagePath": payload["outputDir"].as_str().unwrap_or("/tmp/out") }
                    }).to_string() + "\n",
                    _ => serde_json::json!({
                        "taskId": tid, "seq": 2, "status": "completed", "stage": kind, "progress": 100, "result": {}
                    }).to_string() + "\n",
                };
                let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{ndjson}", ndjson.len());
                let _ = socket.write_all(resp.as_bytes()).await;
            }
        }
    });

    let exec = TaskExecutor::new(repo.clone(), tasks.clone(), dir.path().to_path_buf(), token.to_string())
        .with_base_url(format!("http://127.0.0.1:{}", addr.port()));

    // 1) Queue episode A -> runs Analyze -> MUST stop at awaiting-cut-approval!
    let queued_a = repo
        .queue_episodes(QueueEpisodesInput {
            project_id: Some("proj-batie".to_string()),
            category_id: None,
            episode_ids: Some(vec![ep_a.id.clone()]),
            kind: Some(TaskKind::Analyze),
            stage: None,
            model_used: None,
            estimated_cost: Some(0.0),
            skip_blocked: Some(false),
        })
        .unwrap();
    assert_eq!(queued_a.len(), 1);
    assert_eq!(exec.run_dispatch_cycle().await.unwrap(), 1);

    let item_a = repo.get_latest_batch_item_for_episode(&ep_a.id).unwrap().unwrap();
    assert_eq!(item_a.current_stage, BatchStage::AwaitingCutApproval);
    assert_eq!(item_a.status, BatchItemStatus::AwaitingApproval);
    // Gate check: continue_batch_episode cannot bypass cut approval!
    assert!(repo.continue_batch_episode(Some(&item_a.id), None).is_err());

    // 2) Queue episode B (identical fingerprint + model!) -> Analyze cache hit! Zero sidecar calls!
    let checks_b = repo
        .preview_batch_queue(&QueueEpisodesInput {
            project_id: Some("proj-batie".to_string()),
            category_id: None,
            episode_ids: Some(vec![ep_b.id.clone()]),
            kind: Some(TaskKind::Analyze),
            stage: None,
            model_used: None,
            estimated_cost: None,
            skip_blocked: None,
        })
        .unwrap();
    assert!(checks_b[0].cache_hit_available);
    let queued_b = repo
        .queue_episodes(QueueEpisodesInput {
            project_id: Some("proj-batie".to_string()),
            category_id: None,
            episode_ids: Some(vec![ep_b.id.clone()]),
            kind: Some(TaskKind::Analyze),
            stage: None,
            model_used: None,
            estimated_cost: Some(0.0),
            skip_blocked: Some(false),
        })
        .unwrap();
    assert!(queued_b.is_empty()); // Reused Analyze cache!
    let item_b = repo.get_latest_batch_item_for_episode(&ep_b.id).unwrap().unwrap();
    assert!(item_b.cache_hit);
    assert_eq!(item_b.current_stage, BatchStage::AwaitingCutApproval);
    assert_eq!(item_b.status, BatchItemStatus::AwaitingApproval);
    assert_eq!(repo.list_workbench_segments(&mat2.id).unwrap().len(), 1);
    // Skip episode B
    let skipped_b = repo.skip_batch_item(&item_b.id).unwrap();
    assert_eq!(skipped_b.status, BatchItemStatus::Skipped);

    // 3) Approve episode A cut plan -> queues Script -> stops at awaiting-script-approval!
    let after_cut = repo.approve_batch_cut_plan(Some(&item_a.id), None).unwrap();
    assert_eq!(after_cut.current_stage, BatchStage::Script);
    assert_eq!(exec.run_dispatch_cycle().await.unwrap(), 1);

    let item_a = repo.get_batch_item(&item_a.id).unwrap();
    assert_eq!(item_a.current_stage, BatchStage::AwaitingScriptApproval);
    assert_eq!(item_a.status, BatchItemStatus::AwaitingApproval);
    // Gate check: continue_batch_episode cannot bypass script approval!
    assert!(repo.continue_batch_episode(Some(&item_a.id), None).is_err());

    // 4) Approve episode A script -> queues Voice (first attempt fails!) -> failed!
    let after_script = repo.approve_batch_script(Some(&item_a.id), None).unwrap();
    assert_eq!(after_script.current_stage, BatchStage::Voice);
    assert_eq!(exec.run_dispatch_cycle().await.unwrap(), 1);
    let item_a = repo.get_batch_item(&item_a.id).unwrap();
    assert_eq!(item_a.current_stage, BatchStage::Voice);
    assert_eq!(item_a.status, BatchItemStatus::Failed);
    assert!(item_a.error_message.as_deref().unwrap_or("").contains("TTS_TEMP_ERROR"));

    // 5) Retry ONLY failed voice step -> Voice succeeds -> Subtitle -> Export -> Done!
    let retried = repo.retry_batch_item(&item_a.id).unwrap();
    assert_eq!(retried.current_stage, BatchStage::Voice);
    assert_eq!(retried.status, BatchItemStatus::Queued);
    assert_eq!(exec.run_dispatch_cycle().await.unwrap(), 3); // voice + subtitle + export

    let final_a = repo.get_batch_item(&item_a.id).unwrap();
    assert_eq!(final_a.current_stage, BatchStage::Done);
    assert_eq!(final_a.status, BatchItemStatus::Completed);

    let summary = repo.get_batch_summary(Some("proj-batie"), Some("cat-truck"), None).unwrap();
    assert_eq!(summary.total, 2);
    assert_eq!(summary.completed, 1);
    assert_eq!(summary.skipped, 1);
    assert_eq!(summary.cache_hits, 1);
    assert_eq!(summary.progress_pct, 100);

    stub.abort();
}

#[tokio::test]
async fn test_export_burn_subtitles_setting_and_payload_passthrough() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let (dir, repo) = setup_seeded_repo();
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter);
    let token = "burn-stub-token";

    // Default burnSubtitles setting is false
    let mut settings = repo.get_settings().unwrap();
    assert!(!settings.export_burn_subtitles);
    settings.export_burn_subtitles = true;
    repo.update_settings(settings).unwrap();
    assert!(repo.get_settings().unwrap().export_burn_subtitles);

    let vid = dir.path().join("burn_src.mp4");
    std::fs::write(&vid, b"mp4").unwrap();
    let mat = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: "proj-batie".to_string(),
            category_id: Some("cat-truck".to_string()),
            episode_id: None,
            source_url: "local://burn_src.mp4".to_string(),
            title: "Burn Test".to_string(),
            duration_sec: Some(6.0),
            thumbnail: None,
            status: Some(MaterialStatus::Ready),
            role: Some(docuvideo_lib::models::MaterialRole::Source),
            rights_status: Some(RightsStatus::Cc),
            file_path: Some(vid.display().to_string()),
            metadata: None,
        })
        .unwrap();
    repo.apply_analysis_segments(
        &mat.id,
        &[serde_json::json!({
            "id": "burn-seg-1",
            "title": "S1",
            "srcIn": 0.0,
            "srcOut": 6.0,
            "reasonType": "keep",
            "confidence": 90
        })],
    )
    .unwrap();
    repo.upsert_script_for_segment("burn-seg-1", "测试烧录字幕。").unwrap();

    let captured = Arc::new(std::sync::Mutex::new(Vec::<serde_json::Value>::new()));
    let captured_srv = captured.clone();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let stub = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else { break };
            let mut buf = vec![0u8; 65536];
            let Ok(n) = socket.read(&mut buf).await else { continue };
            if n == 0 { continue; }
            let raw = String::from_utf8_lossy(&buf[..n]).to_string();
            let first_line = raw.lines().next().unwrap_or("");
            let body_str = raw.split("\r\n\r\n").nth(1).unwrap_or("");
            if first_line.starts_with("GET /health ") {
                let body = r#"{"status":"ok","service":"docuvideo-engine","version":"0.1.0","ffmpegOk":true,"modelsReady":true}"#;
                let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                let _ = socket.write_all(resp.as_bytes()).await;
            } else if first_line.starts_with("POST /tasks ") {
                let json: serde_json::Value = serde_json::from_str(body_str).unwrap_or_default();
                captured_srv.lock().unwrap().push(json["payload"].clone());
                let tid = json["taskId"].as_str().unwrap_or("");
                let kind = json["kind"].as_str().unwrap_or("");
                let body = serde_json::json!({"taskId": tid, "kind": kind, "status": "queued", "seq": 1}).to_string();
                let resp = format!("HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                let _ = socket.write_all(resp.as_bytes()).await;
            } else if first_line.starts_with("GET /tasks/") && first_line.contains("/events") {
                let path = first_line.split_whitespace().nth(1).unwrap_or("");
                let tid = path.trim_start_matches("/tasks/").split('/').next().unwrap_or("");
                let ndjson = serde_json::json!({
                    "taskId": tid, "seq": 2, "status": "completed", "stage": "export", "progress": 100,
                    "result": { "packagePath": "/tmp/burn-out" }
                }).to_string() + "\n";
                let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{ndjson}", ndjson.len());
                let _ = socket.write_all(resp.as_bytes()).await;
            }
        }
    });

    let exec = TaskExecutor::new(repo.clone(), tasks, dir.path().to_path_buf(), token.to_string())
        .with_base_url(format!("http://127.0.0.1:{}", addr.port()));

    // 1) Implicitly inherits persisted settings.export_burn_subtitles = true
    let start_true = exec
        .start_export_task(
            "proj-batie",
            &mat.id,
            Some(dir.path().to_str().unwrap()),
            None,
            Some(serde_json::json!({
                "approved": true,
                "subtitleSync": { "maxErrorMs": 50.0, "crossSegment": false, "overlap": false }
            })),
            None,
            Some(serde_json::json!([])),
            Some(ExportOptionsInput {
                plan_confirmed: Some(true),
                budget_approved: Some(true),
                quality_approved: Some(true),
                ..Default::default()
            }),
        )
        .await
        .unwrap();
    assert_eq!(start_true.export.metadata["burnSubtitles"], serde_json::json!(true));
    assert_eq!(exec.run_dispatch_cycle().await.unwrap(), 1);

    // 2) Explicit override burn_subtitles = false takes precedence
    let start_false = exec
        .start_export_task(
            "proj-batie",
            &mat.id,
            Some(dir.path().to_str().unwrap()),
            None,
            Some(serde_json::json!({
                "approved": true,
                "subtitleSync": { "maxErrorMs": 50.0, "crossSegment": false, "overlap": false }
            })),
            None,
            Some(serde_json::json!([])),
            Some(ExportOptionsInput {
                plan_confirmed: Some(true),
                budget_approved: Some(true),
                quality_approved: Some(true),
                burn_subtitles: Some(false),
                ..Default::default()
            }),
        )
        .await
        .unwrap();
    assert_eq!(start_false.export.metadata["burnSubtitles"], serde_json::json!(false));
    assert_eq!(exec.run_dispatch_cycle().await.unwrap(), 1);

    let payloads = captured.lock().unwrap();
    assert_eq!(payloads.len(), 2);
    assert_eq!(payloads[0]["render"]["burnSubtitles"], serde_json::json!(true));
    assert_eq!(payloads[1]["render"]["burnSubtitles"], serde_json::json!(false));

    stub.abort();
}

#[tokio::test]
async fn test_search_similar_youtube_with_stub_sidecar() {
    use std::path::Path;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let tmp = TempDir::new().unwrap();
    let db = Database::open_in_dir(tmp.path()).unwrap();
    seed_demo_data(&db).unwrap();
    let repo = Repository::new(db);
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter);
    let token = "similar-token-abc".to_string();

    // Create sample local video files outside app data dir
    let src_dir = tmp.path().join("user_videos");
    std::fs::create_dir_all(&src_dir).unwrap();
    let vid1 = src_dir.join("seed_one.mp4");
    let vid2 = src_dir.join("seed_two.mp4");
    let vid_style = src_dir.join("style_ref.mov");
    let vid3 = src_dir.join("seed_three.mp4");
    let vid4 = src_dir.join("seed_four.mp4");
    let vid5 = src_dir.join("seed_five.mp4");
    let vid6 = src_dir.join("seed_six.mp4");
    for (idx, v) in [&vid1, &vid2, &vid_style, &vid3, &vid4, &vid5, &vid6]
        .into_iter()
        .enumerate()
    {
        std::fs::write(v, format!("fake-video-bytes-for-stub-{idx}")).unwrap();
    }
    let bad_ext = src_dir.join("notes.txt");
    std::fs::write(&bad_ext, b"not a video").unwrap();

    // Register a ready material with local file, and one without local file
    let mat_ready = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: "proj-batie".to_string(),
            category_id: None,
            episode_id: None,
            source_url: "https://www.youtube.com/watch?v=seedmat1".to_string(),
            title: "重卡变速箱大修种子".to_string(),
            duration_sec: Some(420.0),
            thumbnail: Some("/demo/seed.jpg".to_string()),
            status: Some(MaterialStatus::Ready),
            role: Some(docuvideo_lib::models::MaterialRole::Reference),
            rights_status: Some(RightsStatus::Authorized),
            file_path: Some(vid1.display().to_string()),
            metadata: None,
        })
        .unwrap();
    let mat_no_file = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: "proj-batie".to_string(),
            category_id: None,
            episode_id: None,
            source_url: "https://www.youtube.com/watch?v=nofile".to_string(),
            title: "尚未下载素材".to_string(),
            duration_sec: Some(120.0),
            thumbnail: None,
            status: Some(MaterialStatus::Queued),
            role: None,
            rights_status: Some(RightsStatus::Unknown),
            file_path: None,
            metadata: None,
        })
        .unwrap();

    // Save a style profile referencing `vid_style`
    let _ = repo
        .save_style_profile(
            "proj-batie",
            serde_json::json!({"pacing": 70.0}),
            serde_json::json!({}),
            0.7,
            "ffmpeg-heuristic",
            vec![],
            vec![],
            vec![vid_style.display().to_string()],
        )
        .unwrap();

    let captured_submissions = Arc::new(std::sync::Mutex::new(Vec::<serde_json::Value>::new()));
    let captured_cancel_ids = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let cancel_notify = Arc::new(tokio::sync::Notify::new());

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base_url = format!("http://{addr}");

    let sub_clone = captured_submissions.clone();
    let cancel_clone = captured_cancel_ids.clone();
    let notify_clone = cancel_notify.clone();
    let expected_token = token.clone();

    let stub = tokio::spawn(async move {
        let task_map = Arc::new(std::sync::Mutex::new(
            std::collections::HashMap::<String, (String, serde_json::Value)>::new(),
        ));
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let task_map = task_map.clone();
            let sub_clone = sub_clone.clone();
            let cancel_clone = cancel_clone.clone();
            let notify_clone = notify_clone.clone();
            let expected_token = expected_token.clone();

            tokio::spawn(async move {
                let mut buf = vec![0u8; 65536];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let raw = String::from_utf8_lossy(&buf[..n]).to_string();
                let header_end = raw.find("\r\n\r\n").unwrap_or(raw.len());
                let header_part = &raw[..header_end];
                let body = raw[header_end.min(raw.len())..].trim_start_matches("\r\n");
                let first_line = header_part.lines().next().unwrap_or("");

                // Enforce X-Internal-Token
                let has_token = header_part
                    .lines()
                    .any(|l| l.to_ascii_lowercase().starts_with("x-internal-token:") && l.contains(&expected_token));
                if !has_token {
                    let resp = "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                    let _ = socket.write_all(resp.as_bytes()).await;
                    return;
                }

                if first_line.starts_with("POST /tasks ") {
                    let parsed: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
                    let tid = parsed["taskId"].as_str().unwrap_or("").to_string();
                    let kind = parsed["kind"].as_str().unwrap_or("").to_string();
                    let payload = parsed["payload"].clone();
                    sub_clone.lock().unwrap().push(parsed.clone());
                    task_map.lock().unwrap().insert(tid.clone(), (kind.clone(), payload));
                    let snap = serde_json::json!({
                        "taskId": tid, "kind": kind, "status": "queued", "progress": 0
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{snap}",
                        snap.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                    return;
                }

                if first_line.starts_with("POST /tasks/") && first_line.contains("/cancel") {
                    let path = first_line.split_whitespace().nth(1).unwrap_or("");
                    let tid = path
                        .trim_start_matches("/tasks/")
                        .split('/')
                        .next()
                        .unwrap_or("")
                        .to_string();
                    cancel_clone.lock().unwrap().push(tid.clone());
                    notify_clone.notify_waiters();
                    let snap = serde_json::json!({
                        "taskId": tid, "kind": "ingest.findSimilar", "status": "cancelled", "progress": 30
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{snap}",
                        snap.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                    return;
                }

                if first_line.starts_with("GET /tasks/") && first_line.contains("/events") {
                    let path = first_line.split_whitespace().nth(1).unwrap_or("");
                    let tid = path
                        .trim_start_matches("/tasks/")
                        .split('/')
                        .next()
                        .unwrap_or("")
                        .to_string();
                    let (_kind, payload) = task_map
                        .lock()
                        .unwrap()
                        .get(&tid)
                        .cloned()
                        .unwrap_or_default();
                    let first_q = payload
                        .get("queries")
                        .and_then(|v| v.as_array())
                        .and_then(|a| a.first())
                        .and_then(|v| v.as_str())
                        .unwrap_or("");

                    if tid == "similar-cancel-test" {
                        let start = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nConnection: close\r\n\r\n{}\n",
                            serde_json::json!({
                                "taskId": tid, "seq": 1, "status": "running",
                                "stage": "understand", "progress": 25, "message": "正在理解画面…"
                            })
                        );
                        let _ = socket.write_all(start.as_bytes()).await;
                        notify_clone.notified().await;
                        let cancelled = format!(
                            "{}\n",
                            serde_json::json!({
                                "taskId": tid, "seq": 2, "status": "cancelled",
                                "stage": "cancelled", "progress": 25, "message": "已取消",
                                "error": {"code": "CANCELLED", "message": "Task cancelled"}
                            })
                        );
                        let _ = socket.write_all(cancelled.as_bytes()).await;
                        return;
                    }

                    let ndjson = match first_q {
                        "__model_missing__" => serde_json::json!({
                            "taskId": tid, "seq": 2, "status": "failed",
                            "stage": "understand", "progress": 100,
                            "error": {"code": "MODEL_MISSING", "message": "VLM model not installed"}
                        })
                        .to_string() + "\n",
                        "__rate_limit__" => serde_json::json!({
                            "taskId": tid, "seq": 2, "status": "failed",
                            "stage": "search", "progress": 100,
                            "error": {"code": "INGEST_RATE_LIMITED", "message": "HTTP 429"}
                        })
                        .to_string() + "\n",
                        "__heuristic__" => serde_json::json!({
                            "taskId": tid, "seq": 2, "status": "completed",
                            "stage": "completed", "progress": 100,
                            "result": {
                                "reference": {"summary": "未启用视觉模型，基于文件名推断"},
                                "queries": ["seed two"],
                                "method": "heuristic",
                                "notes": ["未配置本地视觉模型，已降级为启发式匹配"],
                                "candidates": [{
                                    "id": "heur0001",
                                    "title": "Low Confidence Heuristic Hit",
                                    "durationSec": 240.0,
                                    "uploader": "FallbackChan",
                                    "webpageUrl": "https://www.youtube.com/watch?v=heur0001",
                                    "similarity": 42,
                                    "similarityReason": "仅文件名关键词重合",
                                    "matchedQueries": ["seed two"],
                                    "seedIndex": 0,
                                    "method": "heuristic",
                                    "confidence": "low"
                                }]
                            }
                        })
                        .to_string() + "\n",
                        _ => {
                            let ref_paths = payload["referencePaths"].clone();
                            serde_json::json!({
                                "taskId": tid, "seq": 1, "status": "running",
                                "stage": "understand", "progress": 30, "message": "理解参考视频画面"
                            })
                            .to_string() + "\n" + &serde_json::json!({
                                "taskId": tid, "seq": 2, "status": "running",
                                "stage": "search", "progress": 65, "message": "检索 YouTube 候选"
                            })
                            .to_string() + "\n" + &serde_json::json!({
                                "taskId": tid, "seq": 3, "status": "completed",
                                "stage": "completed", "progress": 100,
                                "result": {
                                    "reference": {
                                        "path": ref_paths[0],
                                        "summary": "重卡维修实拍与车间拆解镜头",
                                        "framePaths": ["/tmp/frame1.jpg"]
                                    },
                                    "queries": ["truck gearbox repair", "diesel workshop overhaul"],
                                    "method": "vlm+search",
                                    "notes": ["已综合 2 条种子视频特征"],
                                    "candidates": [
                                        {
                                            "id": "simA1234",
                                            "title": "Diesel Gearbox Complete Overhaul",
                                            "durationSec": 780.0,
                                            "thumbnail": "https://i.ytimg.com/vi/simA1234/hqdefault.jpg",
                                            "uploader": "HeavyMech",
                                            "webpageUrl": "https://www.youtube.com/watch?v=simA1234",
                                            "rightsStatus": "unknown",
                                            "similarity": 87,
                                            "similarityReason": "场景均为重卡齿轮箱拆解与检修",
                                            "matchedQueries": ["truck gearbox repair"],
                                            "seedIndex": 0,
                                            "method": "vlm",
                                            "confidence": "medium"
                                        },
                                        {
                                            "id": "simB5678",
                                            "title": "Workshop Engine Rebuild",
                                            "durationSec": 510.0,
                                            "uploader": "GaragePro",
                                            "webpageUrl": "https://www.youtube.com/watch?v=simB5678",
                                            "similarity": 1,
                                            "reason": "车间风格与时长接近",
                                            "matchedQueries": ["diesel workshop overhaul"],
                                            "seedIndex": 1,
                                            "method": "heuristic",
                                            "confidence": "low"
                                        }
                                    ],
                                    "timingsMs": {"analyze": 120, "search": 450, "rerank": 80}
                                }
                            })
                            .to_string() + "\n"
                        }
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{ndjson}",
                        ndjson.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                }
            });
        }
    });

    let exec = TaskExecutor::new(repo.clone(), tasks, tmp.path().to_path_buf(), token)
        .with_base_url(base_url);
    let refs_dir = tmp.path().join("imports").join("references");

    // 1) Multi-seed search combining material_ids + reference_paths (with dedup)
    let mut progress_events = Vec::new();
    let res = exec
        .search_similar_youtube(
            Some(&[vid2.display().to_string(), vid1.display().to_string()]),
            None,
            Some(std::slice::from_ref(&mat_ready.id)),
            None,
            None,
            Some("proj-batie"),
            Some(false),
            Some(8),
            Some(&["重卡变速箱".to_string()]),
            Some(true),
            Some(true),
            Some(true),
            None,
            |evt| progress_events.push(evt),
        )
        .await
        .unwrap();

    assert_eq!(res.method, "vlm+search");
    assert_eq!(res.queries, vec!["truck gearbox repair", "diesel workshop overhaul"]);
    assert_eq!(res.notes, vec!["已综合 2 条种子视频特征"]);
    assert_eq!(res.references.len(), 2);
    assert_eq!(res.references[0].title.as_deref(), Some("重卡变速箱大修种子"));
    assert_eq!(res.references[0].duration_sec, Some(420.0));
    assert_eq!(res.references[1].title.as_deref(), Some("seed_two.mp4"));
    assert_eq!(res.candidates.len(), 2);
    assert_eq!(res.candidates[0].similarity, Some(87.0));
    assert_eq!(res.candidates[0].rights_status, "unknown");
    assert_eq!(res.candidates[0].matched_queries, vec!["truck gearbox repair"]);
    assert_eq!(res.candidates[0].seed_index, Some(0));
    assert_eq!(res.candidates[0].method.as_deref(), Some("vlm"));
    assert_eq!(res.candidates[0].confidence.as_deref(), Some("medium"));
    // CRITICAL: similarity `1` stays `1.0` (never treated as 0..=1 fraction and turned into 100!)
    assert_eq!(res.candidates[1].similarity, Some(1.0));
    assert_eq!(res.candidates[1].similarity_reason.as_deref(), Some("车间风格与时长接近"));
    assert_eq!(res.candidates[1].seed_index, Some(1));
    assert_eq!(res.candidates[1].method.as_deref(), Some("heuristic"));
    assert_eq!(res.candidates[1].confidence.as_deref(), Some("low"));
    assert_eq!(res.candidates[1].rights_status, "unknown");
    assert_eq!(res.timings_ms.as_ref().and_then(|t| t.get("search")).and_then(|v| v.as_u64()), Some(450));
    assert!(progress_events.len() >= 3);

    // Verify submitted payload and copied files live under `<data_dir>/imports/references/`
    {
        let subs = captured_submissions.lock().unwrap();
        assert_eq!(subs.len(), 1);
        assert_eq!(subs[0]["kind"], "ingest.findSimilar");
        assert!(
            subs[0]["payload"].get("referencePath").is_none(),
            "must NOT send both referencePaths and referencePath per sidecar contract"
        );
        let sent_paths = subs[0]["payload"]["referencePaths"].as_array().unwrap();
        assert_eq!(sent_paths.len(), 2);
        let canon_refs_dir = std::fs::canonicalize(&refs_dir).unwrap_or_else(|_| refs_dir.clone());
        for p in sent_paths {
            let path_str = p.as_str().unwrap();
            assert!(
                Path::new(path_str).starts_with(&canon_refs_dir),
                "expected copied path under {canon_refs_dir:?}, got {path_str}"
            );
            assert!(Path::new(path_str).is_file());
        }
        assert_eq!(subs[0]["payload"]["limit"], 18); // over-fetched for creation_history filter
        assert_eq!(subs[0]["payload"]["queries"], serde_json::json!(["重卡变速箱"]));
        assert_eq!(subs[0]["payload"]["excludeChinese"], serde_json::json!(true));
        assert_eq!(subs[0]["payload"]["minDurationSec"], serde_json::json!(600));
    }

    // 2) Auto-discovery via include_project_seeds (picks ready material + style profile ref)
    let auto_res = exec
        .search_similar_youtube(
            None,
            None,
            None,
            None,
            None,
            Some("proj-batie"),
            Some(true),
            Some(5),
            None,
            Some(true),
            Some(true),
            Some(true),
            None,
            |_| {},
        )
        .await
        .unwrap();
    assert_eq!(auto_res.references.len(), 2);
    assert_eq!(auto_res.references[0].title.as_deref(), Some("重卡变速箱大修种子"));
    assert_eq!(auto_res.references[1].title.as_deref(), Some("style_ref.mov"));

    // 3) Heuristic fallback succeeds with method & notes preserved
    let heur = exec
        .search_similar_youtube(
            Some(&[vid2.display().to_string()]),
            None,
            None,
            None,
            None,
            None,
            None,
            Some(5),
            Some(&["__heuristic__".to_string()]),
            Some(true),
            Some(true),
            Some(true),
            None,
            |_| {},
        )
        .await
        .unwrap();
    assert_eq!(heur.method, "heuristic");
    assert_eq!(heur.candidates[0].similarity, Some(42.0));
    assert_eq!(heur.candidates[0].confidence.as_deref(), Some("low"));
    assert_eq!(heur.candidates[0].seed_index, Some(0));
    assert!(heur.used_fallback);
    assert!(!heur.notes.is_empty());

    // 4) Validation & error mappings (demo / missing / empty seeds return NO_REAL_SEED_VIDEO)
    let empty_err = exec
        .search_similar_youtube(None, None, None, None, None, None, None, None, None, None, None, None, None, |_| {})
        .await
        .unwrap_err();
    assert_eq!(empty_err.code, ErrorCode::NoRealSeedVideo);
    assert!(empty_err.message.contains("没有可用于相似推荐的真实视频"));

    // Demo material `mat-batie-27` (/demo/demo-source.mp4) alone must be rejected before sidecar
    let demo_only_err = exec
        .search_similar_youtube(
            None, None, Some(&["mat-batie-27".to_string()]), None, None, None, None, None, None, None, None, None, None, |_| {}
        )
        .await
        .unwrap_err();
    assert_eq!(demo_only_err.code, ErrorCode::NoRealSeedVideo);
    assert_eq!(
        demo_only_err.details.as_ref().and_then(|d| d.get("demoCount")).and_then(|v| v.as_u64()),
        Some(1)
    );
    assert_eq!(
        demo_only_err.details.as_ref().and_then(|d| d.get("usableCount")).and_then(|v| v.as_u64()),
        Some(0)
    );

    // Demo path mixed with a real video must skip the demo path and only forward the real path
    let subs_before = captured_submissions.lock().unwrap().len();
    let mixed_res = exec
        .search_similar_youtube(
            Some(&["/demo/demo-source.mp4".to_string(), vid1.display().to_string()]),
            None, None, None, None, None, None, Some(5), None, Some(true), Some(true), Some(true), None, |_| {}
        )
        .await
        .unwrap();
    assert_eq!(mixed_res.references.len(), 1);
    {
        let subs = captured_submissions.lock().unwrap();
        assert_eq!(subs.len(), subs_before + 1);
        let sent_paths = subs.last().unwrap()["payload"]["referencePaths"].as_array().unwrap();
        assert_eq!(sent_paths.len(), 1);
        assert!(!sent_paths[0].as_str().unwrap().contains("/demo/"));
    }

    // Demo material analyze/export/style-training guards
    assert!(docuvideo_lib::executor::is_demo_media_path("/demo/demo-source.mp4"));
    assert!(!docuvideo_lib::executor::is_usable_local_seed_path("/demo/demo-source.mp4"));
    assert!(!docuvideo_lib::executor::is_usable_local_seed_path("relative/video.mp4"));
    let demo_export_err = exec
        .start_export_task("proj-batie", "mat-batie-27", None, None, None, None, None, None)
        .await
        .unwrap_err();
    assert_eq!(demo_export_err.code, ErrorCode::ReferenceOnlyMaterial);
    assert!(demo_export_err.message.contains("上传的参考视频仅用于风格训练与相似推荐"));
    let demo_style_err = exec
        .run_style_training("proj-batie", &["/demo/demo-source.mp4".to_string()], None, None, None, |_| {})
        .await
        .unwrap_err();
    assert_eq!(demo_style_err.code, ErrorCode::ValidationError);
    assert!(demo_style_err.message.contains("示例素材仅用于界面演示"));

    assert_eq!(
        exec.search_similar_youtube(
            Some(&[vid1.display().to_string()]),
            None, None, None, None, None, None, Some(25), None, None, None, None, None, |_| {}
        )
        .await
        .unwrap_err()
        .code,
        ErrorCode::BadRequest
    );
    // 6 seeds now succeed (limit raised from 5 to 50); 51 seeds return BadRequest.
    let ok_six = exec
        .search_similar_youtube(
            Some(&[
                vid1.display().to_string(),
                vid2.display().to_string(),
                vid3.display().to_string(),
                vid4.display().to_string(),
                vid5.display().to_string(),
                vid6.display().to_string(),
            ]),
            None, None, None, None, None, None, Some(5), None, None, None, None, None, |_| {}
        )
        .await
        .unwrap();
    assert_eq!(ok_six.references.len(), 6);
    let too_many: Vec<String> = (0..51)
        .map(|i| {
            let p = tmp.path().join(format!("extra_{i}.mp4"));
            if !p.exists() {
                std::fs::write(&p, format!("extra-{i}")).unwrap();
            }
            p.display().to_string()
        })
        .collect();
    assert_eq!(
        exec.search_similar_youtube(
            Some(&too_many),
            None, None, None, None, None, None, Some(5), None, None, None, None, None, |_| {}
        )
        .await
        .unwrap_err()
        .code,
        ErrorCode::BadRequest
    );
    assert_eq!(
        exec.search_similar_youtube(
            Some(&["/tmp/../etc/passwd.mp4".to_string()]),
            None, None, None, None, None, None, None, None, None, None, None, None, |_| {}
        )
        .await
        .unwrap_err()
        .code,
        ErrorCode::ValidationError
    );
    assert_eq!(
        exec.search_similar_youtube(
            Some(&[bad_ext.display().to_string()]),
            None, None, None, None, None, None, None, None, None, None, None, None, |_| {}
        )
        .await
        .unwrap_err()
        .code,
        ErrorCode::ValidationError
    );
    let missing_err = exec
        .search_similar_youtube(
            Some(&["/nonexistent/path/video.mp4".to_string()]),
            None, None, None, None, None, None, None, None, None, None, None, None, |_| {}
        )
        .await
        .unwrap_err();
    assert_eq!(missing_err.code, ErrorCode::NoRealSeedVideo);
    assert_eq!(
        missing_err.details.as_ref().and_then(|d| d.get("missingCount")).and_then(|v| v.as_u64()),
        Some(1)
    );
    let no_file_err = exec
        .search_similar_youtube(
            None, None, Some(std::slice::from_ref(&mat_no_file.id)), None, None, None, None, None, None, None, None, None, None, |_| {}
        )
        .await
        .unwrap_err();
    assert_eq!(no_file_err.code, ErrorCode::NoRealSeedVideo);
    assert_eq!(
        no_file_err.details.as_ref().and_then(|d| d.get("missingCount")).and_then(|v| v.as_u64()),
        Some(1)
    );
    assert_eq!(
        exec.search_similar_youtube(
            Some(&[vid1.display().to_string()]),
            None, None, None, None, None, None, None,
            Some(&["__model_missing__".to_string()]), None, None, None, None, |_| {}
        )
        .await
        .unwrap_err()
        .code,
        ErrorCode::ModelMissing
    );
    assert_eq!(
        exec.search_similar_youtube(
            Some(&[vid1.display().to_string()]),
            None, None, None, None, None, None, None,
            Some(&["__rate_limit__".to_string()]), None, None, None, None, |_| {}
        )
        .await
        .unwrap_err()
        .code,
        ErrorCode::IngestRateLimited
    );

    // 5) Cancellation path
    let exec_cancel = exec.clone();
    let cancel_task = tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        exec_cancel
            .cancel_similar_youtube_search("similar-cancel-test")
            .await
            .unwrap();
    });
    let cancel_err = exec
        .search_similar_youtube(
            Some(&[vid1.display().to_string()]),
            None,
            None,
            None,
            None,
            None,
            None,
            Some(5),
            None,
            Some(true),
            Some(true),
            Some(true),
            Some("similar-cancel-test"),
            |_| {},
        )
        .await
        .unwrap_err();
    cancel_task.await.unwrap();
    assert_eq!(cancel_err.code, ErrorCode::IngestFailed);
    assert_eq!(
        cancel_err.details.as_ref().and_then(|d| d.get("cancelled")).and_then(|v| v.as_bool()),
        Some(true)
    );
    assert!(captured_cancel_ids
        .lock()
        .unwrap()
        .contains(&"similar-cancel-test".to_string()));

    stub.abort();
}

#[tokio::test]
async fn test_creation_history_migration_filtering_force_and_persistence() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let tmp = TempDir::new().unwrap();
    let db_path = tmp.path().join("docuvideo.db");

    // Verify URL normalization & 11-char YouTube ID extraction
    assert_eq!(
        docuvideo_lib::creation_history::extract_youtube_video_id("https://youtu.be/dQw4w9WgXcQ?t=42"),
        Some("dQw4w9WgXcQ".to_string())
    );
    assert_eq!(
        docuvideo_lib::creation_history::extract_youtube_video_id("https://www.youtube.com/shorts/AbCdEfGhIjK"),
        Some("AbCdEfGhIjK".to_string())
    );
    let norm = docuvideo_lib::creation_history::normalize_source_identity(
        "https://m.youtube.com/watch?v=dQw4w9WgXcQ&feature=share",
        None,
    );
    assert_eq!(norm.source_kind, "youtube");
    assert_eq!(norm.video_id.as_deref(), Some("dQw4w9WgXcQ"));
    assert_eq!(norm.canonical_url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");

    // Open DB, seed, verify v13 migration backfills used/discarded but NOT style_profiles
    let db = Database::open(&db_path).unwrap();
    seed_demo_data(&db).unwrap();
    let repo = Repository::new(db);
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter);
    let token = "hist-token".to_string();

    // Add a style reference video (must NOT appear in creation_history!)
    let style_vid = tmp.path().join("style-only-ref.mp4");
    std::fs::write(&style_vid, b"style-video-bytes").unwrap();
    let _ = repo
        .save_style_profile(
            "proj-batie",
            serde_json::json!({"pacing": 75.0}),
            serde_json::json!({}),
            0.8,
            "ffmpeg-heuristic",
            vec![],
            vec![],
            vec![style_vid.display().to_string()],
        )
        .unwrap();
    assert!(repo
        .list_creation_history(Some("style-only-ref"), None, None, None)
        .unwrap()
        .is_empty());

    // Create material with YouTube ID `simHist0001`, transition ready -> used -> records history
    let seed_file = tmp.path().join("hist_seed.mp4");
    std::fs::write(&seed_file, b"hist-seed-bytes").unwrap();
    let mat_used = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: "proj-batie".to_string(),
            category_id: None,
            episode_id: None,
            source_url: "https://youtu.be/simHist0001?t=15".to_string(),
            title: "历史做过的重卡视频".to_string(),
            duration_sec: Some(360.0),
            thumbnail: Some("https://i.ytimg.com/vi/simHist0001/hqdefault.jpg".to_string()),
            status: Some(MaterialStatus::Ready),
            role: None,
            rights_status: Some(RightsStatus::Authorized),
            file_path: Some(seed_file.display().to_string()),
            metadata: None,
        })
        .unwrap();
    let _ = repo
        .update_material_status(UpdateMaterialStatusInput {
            material_id: mat_used.id.clone(),
            status: MaterialStatus::Used,
            progress: Some(100),
            error_message: None,
        })
        .unwrap();

    // Complete a real export on `mat_used` -> status upgrades to `exported`, export_count = 1
    let pkg_dir = tmp.path().join("pkg-simHist0001");
    std::fs::create_dir_all(&pkg_dir).unwrap();
    std::fs::write(pkg_dir.join("video.mp4"), b"rendered-mp4").unwrap();
    let exp = repo
        .create_export_record(
            "proj-batie",
            &mat_used.id,
            None,
            pkg_dir.to_str().unwrap(),
            None,
            serde_json::json!({}),
        )
        .unwrap();
    let _ = repo
        .apply_export_result(
            &exp.id,
            docuvideo_lib::models::ExportResultCallback {
                task_id: None,
                status: "completed".to_string(),
                package_path: Some(pkg_dir.display().to_string()),
                metadata: Some(serde_json::json!({"isPlaceholder": false})),
            },
        )
        .unwrap();

    let hits = repo
        .list_creation_history(Some("simHist0001"), None, None, None)
        .unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].source_kind, "youtube");
    assert_eq!(hits[0].video_id.as_deref(), Some("simHist0001"));
    assert_eq!(hits[0].canonical_url, "https://www.youtube.com/watch?v=simHist0001");
    assert_eq!(hits[0].status, "exported");
    assert_eq!(hits[0].export_count, 1);
    assert_eq!(hits[0].last_export_path.as_deref(), Some(pkg_dir.to_str().unwrap()));
    assert_eq!(hits[0].last_project_name.as_deref(), Some("巴铁维修号"));

    // Duplicate check on add_material_to_pool with a different YouTube URL shape
    let dup_err = repo
        .add_material_to_pool_with_options(
            AddMaterialInput {
                project_id: "proj-batie".to_string(),
                category_id: None,
                episode_id: None,
                source_url: "https://www.youtube.com/watch?v=simHist0001&ab_channel=Other".to_string(),
                title: "重复添加尝试".to_string(),
                duration_sec: Some(360.0),
                thumbnail: None,
                status: Some(MaterialStatus::Queued),
            role: None,
                rights_status: Some(RightsStatus::Unknown),
                file_path: None,
                metadata: None,
            },
            false,
        )
        .unwrap_err();
    assert_eq!(dup_err.code, ErrorCode::DuplicateAsset);
    assert_eq!(
        dup_err.details.as_ref().and_then(|d| d.get("reason")).and_then(|v| v.as_str()),
        Some("creation_history")
    );
    assert!(dup_err.message.contains("巴铁维修号"));

    // force = true allows explicit re-add
    let forced = repo
        .add_material_to_pool_with_options(
            AddMaterialInput {
                project_id: "proj-batie".to_string(),
                category_id: None,
                episode_id: None,
                source_url: "https://www.youtube.com/watch?v=simHist0001".to_string(),
                title: "确认覆盖再次加入".to_string(),
                duration_sec: Some(360.0),
                thumbnail: None,
                status: Some(MaterialStatus::Queued),
            role: None,
                rights_status: Some(RightsStatus::Unknown),
                file_path: None,
                metadata: None,
            },
            true,
        )
        .unwrap();
    assert_eq!(forced.title, "确认覆盖再次加入");

    // Stub sidecar returning one already-created video (`simHist0001`) and one fresh video (`freshVid002`)
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://{}", listener.local_addr().unwrap());
    let stub = tokio::spawn(async move {
        let task_map = Arc::new(std::sync::Mutex::new(
            std::collections::HashMap::<String, String>::new(),
        ));
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let task_map = task_map.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 32768];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let raw = String::from_utf8_lossy(&buf[..n]).to_string();
                let header_end = raw.find("\r\n\r\n").unwrap_or(raw.len());
                let first_line = raw.lines().next().unwrap_or("");
                let body = raw[header_end.min(raw.len())..].trim_start_matches("\r\n");

                if first_line.starts_with("POST /tasks ") {
                    let parsed: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
                    let tid = parsed["taskId"].as_str().unwrap_or("").to_string();
                    let kind = parsed["kind"].as_str().unwrap_or("").to_string();
                    task_map.lock().unwrap().insert(tid.clone(), kind.clone());
                    let snap = serde_json::json!({"taskId": tid, "kind": kind, "status": "queued", "progress": 0}).to_string();
                    let resp = format!("HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{snap}", snap.len());
                    let _ = socket.write_all(resp.as_bytes()).await;
                    return;
                }
                if first_line.starts_with("GET /tasks/") && first_line.contains("/events") {
                    let tid = first_line
                        .split_whitespace()
                        .nth(1)
                        .unwrap_or("")
                        .trim_start_matches("/tasks/")
                        .split('/')
                        .next()
                        .unwrap_or("");
                    let kind = task_map.lock().unwrap().get(tid).cloned().unwrap_or_default();
                    let candidates = serde_json::json!([
                        {
                            "id": "simHist0001",
                            "title": "Already Created Truck Video",
                            "durationSec": 360.0,
                            "uploader": "OldChan",
                            "webpageUrl": "https://www.youtube.com/watch?v=simHist0001",
                            "rightsStatus": "unknown",
                            "similarity": 92
                        },
                        {
                            "id": "freshVid002",
                            "title": "Brand New Truck Video",
                            "durationSec": 480.0,
                            "uploader": "NewChan",
                            "webpageUrl": "https://www.youtube.com/watch?v=freshVid002",
                            "rightsStatus": "unknown",
                            "similarity": 81
                        }
                    ]);
                    let ndjson = if kind == "ingest.findSimilar" {
                        serde_json::json!({
                            "taskId": tid, "seq": 1, "status": "completed", "stage": "completed", "progress": 100,
                            "result": {
                                "reference": {"durationSec": 360.0, "seedCount": 1},
                                "seeds": [{"durationSec": 360.0, "sampleFrames": ["/tmp/f.jpg"]}],
                                "queries": ["truck repair"],
                                "method": "vlm",
                                "usedFallback": false,
                                "candidates": candidates,
                                "notes": []
                            }
                        }).to_string() + "\n"
                    } else {
                        serde_json::json!({
                            "taskId": tid, "seq": 1, "status": "completed", "stage": "completed", "progress": 100,
                            "result": {"candidates": candidates}
                        }).to_string() + "\n"
                    };
                    let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{ndjson}", ndjson.len());
                    let _ = socket.write_all(resp.as_bytes()).await;
                }
            });
        }
    });

    let exec = TaskExecutor::new(repo.clone(), tasks, tmp.path().to_path_buf(), token)
        .with_base_url(base_url);

    // Verify excluded ID helper returns the 11-char YouTube ID for sidecar payload
    let (exc_ids, _exc_urls) = repo.list_excluded_youtube_ids_and_urls().unwrap();
    assert!(exc_ids.contains(&"simHist0001".to_string()));

    // Default `hideCreatedVideos = true`: filters out `simHist0001`
    assert!(repo.get_settings().unwrap().hide_created_videos);
    let filtered = exec
        .search_similar_youtube(
            Some(&[seed_file.display().to_string()]),
            None, None, None, None, None, None, Some(5), None, Some(true), Some(true), None, None, |_| {},
        )
        .await
        .unwrap();
    assert!(filtered.hide_created_applied);
    assert_eq!(filtered.filtered_created_count, 1);
    assert_eq!(filtered.candidates.len(), 1);
    assert_eq!(filtered.candidates[0].id, "freshVid002");
    assert!(filtered.candidates[0].created_history.is_none());

    // Keyword search also filters by default
    let kw_filtered = exec
        .search_youtube_candidates("truck repair", Some(5), Some("proj-batie"))
        .await
        .unwrap();
    assert_eq!(kw_filtered.len(), 1);
    assert_eq!(kw_filtered[0].id, "freshVid002");

    // Persist setting hideCreatedVideos = false -> keeps both & attaches created_history badge info
    let updated_settings = repo.set_hide_created_videos(false).unwrap();
    assert!(!updated_settings.hide_created_videos);
    assert!(!repo.get_settings().unwrap().hide_created_videos);

    let unfiltered = exec
        .search_similar_youtube(
            Some(&[seed_file.display().to_string()]),
            None, None, None, None, None, None, Some(5), None, Some(true), Some(true), None, None, |_| {},
        )
        .await
        .unwrap();
    assert!(!unfiltered.hide_created_applied);
    assert_eq!(unfiltered.filtered_created_count, 0);
    assert_eq!(unfiltered.candidates.len(), 2);
    assert!(unfiltered.candidates[0].created_history.is_some());
    assert_eq!(
        unfiltered.candidates[0].created_history.as_ref().unwrap().export_count,
        1
    );
    assert!(!unfiltered.used_fallback);

    // Removing history entry allows clean re-add without force
    repo.remove_creation_history(&hits[0].id).unwrap();
    assert!(repo
        .list_creation_history(Some("simHist0001"), None, None, None)
        .unwrap()
        .is_empty());

    stub.abort();
}

#[tokio::test]
async fn test_delete_material_all_statuses_and_safety() {
    let tmp = tempfile::tempdir().unwrap();
    let db = Database::open_in_dir(tmp.path()).unwrap();
    seed_demo_data(&db).unwrap();
    let repo = Repository::new(db.clone());
    let tasks = TaskService::new(repo.clone(), Arc::new(RecordingEmitter::new()));
    let exec = TaskExecutor::new(repo.clone(), tasks, tmp.path().to_path_buf(), String::new());

    // Create managed imports dir and an external dir
    let imports_dir = tmp.path().join("imports");
    std::fs::create_dir_all(&imports_dir).unwrap();
    let managed_file = imports_dir.join("managed_video.mp4");
    std::fs::write(&managed_file, b"managed-mp4-bytes").unwrap();
    let external_dir = tempfile::tempdir().unwrap();
    let external_file = external_dir.path().join("external_video.mp4");
    std::fs::write(&external_file, b"external-mp4-bytes").unwrap();

    // 1. Delete material with segments/scripts/episode link & managed file
    let mat_ready = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: "proj-batie".to_string(),
            category_id: None,
            episode_id: None,
            source_url: "local://managed-del-1".to_string(),
            title: "待删除已就绪素材".to_string(),
            duration_sec: Some(45.0),
            thumbnail: None,
            status: Some(MaterialStatus::Ready),
            role: Some(docuvideo_lib::models::MaterialRole::Source),
            rights_status: Some(RightsStatus::Authorized),
            file_path: Some(managed_file.display().to_string()),
            metadata: Some(serde_json::json!({"fingerprint": "fp-del-1"})),
        })
        .unwrap();
    let _ = repo.apply_material_result(
        &mat_ready.id,
        docuvideo_lib::models::MaterialResultCallback {
            task_id: None,
            status: Some(MaterialStatus::Ready),
            file_path: Some(managed_file.display().to_string()),
            duration_sec: Some(45.0),
            fingerprint: Some("fp-del-1".to_string()),
            raw_fingerprint: Some("fp-del-1".to_string()),
            published_fingerprint: Some("fp-del-1".to_string()),
            source_id: None,
            validator: None,
            error_message: None,
            metadata: None,
        },
    ).unwrap();
    {
        let conn = repo.db().lock().unwrap();
        conn.execute(
            "INSERT INTO workbench_segments (id, project_id, material_id, idx, timeline_order, track, title, start_sec, end_sec, src_in_sec, src_out_sec, thumbnail, audio_src, scene_summary, reason_type, reason, confidence, estimated_saved_sec, ai_suggested_delete, is_kept, status, created_at, updated_at)
             VALUES ('seg-del-1', 'proj-batie', ?1, 1, 1, 'video', '开场', 0.0, 10.0, 0.0, 10.0, '', '', '画面', 'keep', '', 90, 0.0, 0, 1, 'keep', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z')",
            rusqlite::params![mat_ready.id],
        )
        .unwrap();
    }
    let _ = repo.upsert_script_for_segment("seg-del-1", "测试文案").unwrap();

    // Link an episode to this material
    let cat = repo.list_categories(Some("proj-batie")).unwrap().remove(0);
    let ep = repo
        .create_episode(CreateEpisodeInput {
            project_id: "proj-batie".to_string(),
            category_id: cat.id,
            episode_number: Some(99),
            number_label: Some("第99集".to_string()),
            title: "关联剧集".to_string(),
            description: None,
            status: Some(EpisodeStatus::Pending),
            duration: None,
            thumbnail: None,
            material_id: Some(mat_ready.id.clone()),
            cover_path: None,
            publish_title: None,
            publish_tags: None,
            ai_disclosure: None,
            ai_disclosure_text: None,
            publish_status: None,
        })
        .unwrap();

    let counts = repo.get_material_related_counts(&mat_ready.id).unwrap();
    assert_eq!(counts.segments_count, 1);
    assert_eq!(counts.scripts_count, 1);
    assert_eq!(counts.episodes_count, 1);

    let del_res = exec.delete_material(&mat_ready.id, true, false).await.unwrap();
    assert_eq!(del_res.deleted_segments_count, 1);
    assert_eq!(del_res.deleted_scripts_count, 1);
    assert_eq!(del_res.unlinked_episodes_count, 1);
    assert_eq!(del_res.deleted_files.len(), 1);
    assert!(!managed_file.exists(), "managed file should be removed");
    assert!(repo.get_material(&mat_ready.id).is_err());
    // Episode remains intact with unlinked material_id
    let ep_after = repo.get_episode(&ep.id).unwrap();
    assert!(ep_after.material_id.is_none());

    // Fingerprint is released so re-adding with same fingerprint succeeds
    let readded = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: "proj-batie".to_string(),
            category_id: None,
            episode_id: None,
            source_url: "local://managed-del-1-retry".to_string(),
            title: "重新导入同指纹".to_string(),
            duration_sec: Some(45.0),
            thumbnail: None,
            status: Some(MaterialStatus::Ready),
            role: None,
            rights_status: Some(RightsStatus::Authorized),
            file_path: Some(external_file.display().to_string()),
            metadata: None,
        })
        .unwrap();
    assert!(readded.id != mat_ready.id);

    // 2. External file MUST NOT be deleted (anti path-escape)
    let ext_del = exec.delete_material(&readded.id, true, false).await.unwrap();
    assert!(ext_del.deleted_files.is_empty());
    assert_eq!(ext_del.skipped_files.len(), 1);
    assert!(external_file.exists(), "external file outside managed dirs must remain");

    // 3. Delete across queued, waiting_upload, failed, discarded
    for st in [
        MaterialStatus::Queued,
        MaterialStatus::WaitingUpload,
        MaterialStatus::Failed,
        MaterialStatus::Discarded,
    ] {
        let m = repo
            .add_material_to_pool(AddMaterialInput {
                project_id: "proj-batie".to_string(),
                category_id: None,
                episode_id: None,
                source_url: format!("https://example.com/{}", st.as_str()),
                title: format!("状态删除测试-{}", st.as_str()),
                duration_sec: Some(10.0),
                thumbnail: None,
                status: Some(st),
                role: None,
                rights_status: Some(RightsStatus::Unknown),
                file_path: None,
                metadata: None,
            })
            .unwrap();
        let res = exec.delete_material(&m.id, true, false).await.unwrap();
        assert_eq!(res.material_id, m.id);
        assert!(repo.get_material(&m.id).is_err());
    }

    // 4. Exported material: blocked when force=false, preserved export record when force=true
    let mat_exp = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: "proj-batie".to_string(),
            category_id: None,
            episode_id: None,
            source_url: "https://youtu.be/expKeep0001".to_string(),
            title: "已导出受保护素材".to_string(),
            duration_sec: Some(60.0),
            thumbnail: None,
            status: Some(MaterialStatus::Ready),
            role: None,
            rights_status: Some(RightsStatus::Authorized),
            file_path: None,
            metadata: None,
        })
        .unwrap();
    let _ = repo
        .update_material_status(UpdateMaterialStatusInput {
            material_id: mat_exp.id.clone(),
            status: MaterialStatus::Used,
            progress: Some(100),
            error_message: None,
        })
        .unwrap();
    let exp = repo
        .create_export_record(
            "proj-batie",
            &mat_exp.id,
            None,
            tmp.path().join("pkg-keep").to_str().unwrap(),
            None,
            serde_json::json!({}),
        )
        .unwrap();

    let blocked_err = exec.delete_material(&mat_exp.id, true, false).await.unwrap_err();
    assert_eq!(blocked_err.code, ErrorCode::Conflict);
    assert_eq!(
        blocked_err.details.as_ref().and_then(|d| d.get("reason")).and_then(|v| v.as_str()),
        Some("has_exports")
    );
    assert!(repo.get_material(&mat_exp.id).is_ok());

    let forced_res = exec.delete_material(&mat_exp.id, true, true).await.unwrap();
    assert_eq!(forced_res.unlinked_exports_count, 1);
    assert!(repo.get_material(&mat_exp.id).is_err());
    let exp_after = repo.get_export(&exp.id).unwrap();
    assert!(exp_after.material_id.is_none());
    assert_eq!(
        exp_after.metadata.get("materialDeleted").and_then(|v| v.as_bool()),
        Some(true)
    );
    // Creation history from `used` transition stays intact
    let hist = repo.list_creation_history(Some("expKeep0001"), None, None, None).unwrap();
    assert_eq!(hist.len(), 1);
}

#[test]
fn test_delete_task_and_clear_task_history() {
    let tmp = tempfile::tempdir().unwrap();
    let db = Database::open_in_dir(tmp.path()).unwrap();
    seed_demo_data(&db).unwrap();
    let repo = Repository::new(db);

    let mk_task = |status: TaskStatus, budget_state: &str, actual_cost: f64| -> docuvideo_lib::models::TaskRecord {
        let t = repo
            .create_task(CreateTaskInput {
                project_id: "proj-batie".to_string(),
                material_id: None,
                kind: TaskKind::Crawl,
                stage: Some("crawl".to_string()),
                model_used: None,
                idempotency_key: None,
                payload: Some(serde_json::json!({})),
                priority: None,
                estimated_cost: Some(0.0),
            })
            .unwrap();
        let conn = repo.db().lock().unwrap();
        conn.execute(
            "UPDATE tasks SET status = ?1, budget_state = ?2, actual_cost = ?3 WHERE id = ?4",
            rusqlite::params![status.as_str(), budget_state, actual_cost, t.id],
        )
        .unwrap();
        if matches!(status, TaskStatus::Completed | TaskStatus::Failed | TaskStatus::Cancelled) {
            conn.execute(
                "INSERT INTO task_callback_events (task_id, seq, event_kind, received_at) VALUES (?1, 1, 'done', '2026-12-30T00:00:00Z')",
                rusqlite::params![t.id],
            )
            .unwrap();
        }
        drop(conn);
        repo.get_task(&t.id).unwrap()
    };

    let t_running = mk_task(TaskStatus::Running, "none", 0.0);
    let t_queued = mk_task(TaskStatus::Queued, "none", 0.0);
    let t_paused = mk_task(TaskStatus::Paused, "reserved", 0.0);
    let t_done = mk_task(TaskStatus::Completed, "none", 0.0);
    let t_settled = mk_task(TaskStatus::Completed, "settled", 0.25);
    let t_failed = mk_task(TaskStatus::Failed, "none", 0.0);
    let t_cancelled = mk_task(TaskStatus::Cancelled, "none", 0.0);

    // Running & queued cannot be deleted directly
    for active in [&t_running, &t_queued] {
        let err = repo.delete_task(&active.id).unwrap_err();
        assert_eq!(err.code, ErrorCode::Conflict);
    }

    // Paused can be deleted explicitly
    let del_paused = repo.delete_task(&t_paused.id).unwrap();
    assert_eq!(del_paused.status, "paused");
    assert!(repo.get_task(&t_paused.id).is_err());

    // Invalid status filter rejected
    let bad = repo.clear_task_history(Some("proj-batie"), Some("invalid"), None).unwrap_err();
    assert_eq!(bad.code, ErrorCode::BadRequest);

    // Clear failed only
    let cleared_failed = repo
        .clear_task_history(Some("proj-batie"), Some("failed"), None)
        .unwrap();
    assert_eq!(cleared_failed.deleted_count, 1);
    assert_eq!(cleared_failed.deleted_events_count, 1);
    assert!(repo.get_task(&t_failed.id).is_err());
    assert!(repo.get_task(&t_done.id).is_ok());

    // Clear all terminal: removes completed (unsettled) + cancelled, protects current-month settled + running/queued
    let cleared_all = repo
        .clear_task_history(Some("proj-batie"), Some("all_terminal"), None)
        .unwrap();
    assert_eq!(cleared_all.deleted_count, 2);
    assert_eq!(cleared_all.skipped_budget_settled_count, 1);
    assert!(repo.get_task(&t_done.id).is_err());
    assert!(repo.get_task(&t_cancelled.id).is_err());
    assert!(repo.get_task(&t_settled.id).is_ok(), "current-month settled task preserved");
    assert!(repo.get_task(&t_running.id).is_ok());
    assert!(repo.get_task(&t_queued.id).is_ok());
}

#[tokio::test]
async fn test_search_similar_youtube_auto_collects_over_5_and_skipped_seeds() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let tmp = tempfile::tempdir().unwrap();
    let db = Database::open_in_dir(tmp.path()).unwrap();
    seed_demo_data(&db).unwrap();
    let repo = Repository::new(db);
    let tasks = TaskService::new(repo.clone(), Arc::new(RecordingEmitter::new()));

    // Create 12 real videos inside `<data_dir>/imports/` (exceeding old cap of 5)
    let imports_dir = tmp.path().join("imports");
    std::fs::create_dir_all(&imports_dir).unwrap();
    for i in 0..12 {
        let p = imports_dir.join(format!("auto_seed_{i:02}.mp4"));
        std::fs::write(&p, format!("bytes-{i}")).unwrap();
        let st = if i < 10 { MaterialStatus::Ready } else { MaterialStatus::WaitingUpload };
        repo.add_material_to_pool(AddMaterialInput {
            project_id: "proj-batie".to_string(),
            category_id: None,
            episode_id: None,
            source_url: format!("local://auto-seed-{i}"),
            title: format!("项目视频 {i}"),
            duration_sec: Some(30.0 + i as f64),
            thumbnail: None,
            status: Some(st),
            role: Some(docuvideo_lib::models::MaterialRole::Reference),
            rights_status: Some(RightsStatus::Authorized),
            file_path: Some(p.display().to_string()),
            metadata: None,
        })
        .unwrap();
    }

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://{}", listener.local_addr().unwrap());
    let received_counts = Arc::new(std::sync::Mutex::new(Vec::<usize>::new()));
    let rc_clone = received_counts.clone();
    let stub = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let rc_clone = rc_clone.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 65536];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                if first_line.starts_with("POST /tasks") {
                    if let Some(idx) = req.find("\r\n\r\n") {
                        let body = &req[idx + 4..];
                        if let Ok(json) = serde_json::from_str::<serde_json::Value>(body) {
                            let cnt = json["payload"]["referencePaths"]
                                .as_array()
                                .map(|a| a.len())
                                .unwrap_or(0);
                            rc_clone.lock().unwrap().push(cnt);
                        }
                    }
                    let resp_body = serde_json::json!({
                        "taskId": "auto-multi",
                        "kind": "ingest.findSimilar",
                        "status": "queued",
                        "stage": "queued",
                        "progress": 0
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                        resp_body.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                } else {
                    let evt = serde_json::json!({
                        "taskId": "auto-multi",
                        "seq": 1,
                        "stage": "completed",
                        "progress": 100,
                        "status": "completed",
                        "result": {
                            "reference": { "seedCount": 11, "durationSec": 390.0 },
                            "seeds": [
                                { "path": "/ok/1.mp4", "durationSec": 30.0, "sampleFrames": [] }
                            ],
                            "skippedSeeds": [
                                { "path": "/bad/missing.mp4", "reason": "unreadable" }
                            ],
                            "queries": ["workshop"],
                            "method": "heuristic",
                            "usedFallback": true,
                            "candidates": []
                        }
                    })
                    .to_string()
                        + "\n";
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{evt}",
                        evt.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                }
            });
        }
    });

    let exec = TaskExecutor::new(repo.clone(), tasks, tmp.path().to_path_buf(), "test-token".to_string())
        .with_base_url(base_url);
    let res = exec
        .search_similar_youtube(
            None,
            None,
            None,
            None,
            None,
            Some("proj-batie"),
            None, // default auto-collect ALL real videos
            Some(10),
            None,
            Some(true),
            Some(true),
            Some(false),
            Some("auto-multi"),
            |_| {},
        )
        .await
        .unwrap();

    // All 12 real videos were automatically sent without hitting old cap of 5
    let counts = received_counts.lock().unwrap().clone();
    assert_eq!(counts, vec![12]);
    assert_eq!(res.total_available_seeds, Some(12));
    assert_eq!(res.skipped_seeds.len(), 1);
    assert!(res.used_seed_summary.as_deref().unwrap_or("").contains("跳过 1"));

    stub.abort();
}

#[test]
fn test_sha256_and_managed_media_path_helpers() {
    use docuvideo_lib::executor::{compute_file_sha256_hex, is_managed_media_path};
    let tmp = tempfile::tempdir().unwrap();
    let f = tmp.path().join("abc.bin");
    std::fs::write(&f, b"abc").unwrap();
    assert_eq!(
        compute_file_sha256_hex(&f).as_deref(),
        Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    );

    let proj_media = tmp.path().join("projects").join("proj-batie").join("media");
    let proj_imports = tmp.path().join("projects").join("proj-batie").join("imports");
    let legacy_refs = tmp.path().join("imports").join("references");
    let outside = tmp.path().join("outside");
    std::fs::create_dir_all(&proj_media).unwrap();
    std::fs::create_dir_all(&proj_imports).unwrap();
    std::fs::create_dir_all(&legacy_refs).unwrap();
    std::fs::create_dir_all(&outside).unwrap();

    let p1 = proj_media.join("a.mp4");
    let p2 = proj_imports.join("b.mp4");
    let p3 = legacy_refs.join("c.mp4");
    let p4 = outside.join("d.mp4");
    std::fs::write(&p1, b"1").unwrap();
    std::fs::write(&p2, b"2").unwrap();
    std::fs::write(&p3, b"3").unwrap();
    std::fs::write(&p4, b"4").unwrap();

    assert!(is_managed_media_path(tmp.path(), &std::fs::canonicalize(&p1).unwrap()));
    assert!(is_managed_media_path(tmp.path(), &std::fs::canonicalize(&p2).unwrap()));
    assert!(is_managed_media_path(tmp.path(), &std::fs::canonicalize(&p3).unwrap()));
    assert!(!is_managed_media_path(tmp.path(), &std::fs::canonicalize(&p4).unwrap()));
}

#[tokio::test]
async fn test_reconcile_legacy_refs_and_delete_material_cleans_profile_and_files() {
    let tmp = tempfile::tempdir().unwrap();
    let db = Database::open_in_dir(tmp.path()).unwrap();
    seed_demo_data(&db).unwrap();
    let repo = Repository::new(db);
    let tasks = TaskService::new(repo.clone(), Arc::new(RecordingEmitter::new()));
    let exec = TaskExecutor::new(repo.clone(), tasks, tmp.path().to_path_buf(), "tok".to_string());

    let proj_media = tmp.path().join("projects").join("proj-batie").join("media");
    let refs_dir = tmp.path().join("imports").join("references");
    std::fs::create_dir_all(&proj_media).unwrap();
    std::fs::create_dir_all(&refs_dir).unwrap();

    let mat_file = proj_media.join("mat-local-001.mp4");
    let dup_ref_file = refs_dir.join("mat-local-001-copy.mp4");
    let unique_ref_file = refs_dir.join("legacy-unique.mp4");
    std::fs::write(&mat_file, b"identical-video-bytes-001").unwrap();
    std::fs::write(&dup_ref_file, b"identical-video-bytes-001").unwrap();
    std::fs::write(&unique_ref_file, b"unique-legacy-video-bytes-999").unwrap();

    let mat = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: "proj-batie".to_string(),
            category_id: None,
            episode_id: None,
            source_url: "local://mat-001".to_string(),
            title: "项目原视频1".to_string(),
            duration_sec: Some(42.0),
            thumbnail: None,
            status: Some(MaterialStatus::Ready),
            role: None,
            rights_status: Some(RightsStatus::Authorized),
            file_path: Some(mat_file.display().to_string()),
            metadata: None,
        })
        .unwrap();

    // Save a style profile pointing to both the duplicate copy and the unique legacy reference
    let prof = repo
        .save_style_profile(
            "proj-batie",
            serde_json::json!({"pacing": 70}),
            serde_json::json!({"sampleCount": 2}),
            0.7,
            "heuristic",
            vec![],
            vec![],
            vec![
                dup_ref_file.display().to_string(),
                unique_ref_file.display().to_string(),
            ],
        )
        .unwrap();

    // 1. Reconcile rewrites duplicate copy -> material real path, deletes duplicate file,
    //    and promotes unique legacy reference to a real ready material.
    let report = exec.reconcile_legacy_style_references(None).unwrap();
    assert_eq!(report.rewritten_profiles_count, 1);
    assert_eq!(report.deduplicated_refs_count, 1);
    assert_eq!(report.created_materials_count, 1);
    assert!(!dup_ref_file.exists(), "duplicate reference copy must be deleted");
    assert!(mat_file.exists(), "real project material file must stay intact");
    assert!(unique_ref_file.exists(), "unique legacy ref file must stay intact");

    let updated_prof = repo.get_style_profile(&prof.id).unwrap();
    assert_eq!(
        updated_prof.source_videos,
        vec![
            mat_file.display().to_string(),
            unique_ref_file.display().to_string(),
        ]
    );

    let mats_after = repo.list_materials(Some("proj-batie"), None).unwrap();
    let promoted = mats_after
        .iter()
        .find(|m| m.file_path.as_deref() == Some(unique_ref_file.to_str().unwrap()))
        .expect("unique legacy ref should be promoted to materials");
    assert_eq!(promoted.status, MaterialStatus::Ready);
    assert!(promoted.fingerprint.as_deref().unwrap_or("").starts_with("sha256:"));

    // 2. Idempotency: second run is a complete no-op
    let report2 = exec.reconcile_legacy_style_references(None).unwrap();
    assert_eq!(report2.rewritten_profiles_count, 0);
    assert_eq!(report2.created_materials_count, 0);
    assert!(report2.deleted_duplicate_files.is_empty());

    // 3. Re-introduce an orphaned duplicate copy in imports/references/ and delete material:
    //    delete_material MUST remove the project media file, the orphaned duplicate, AND clean profile refs.
    let orphan_dup = refs_dir.join("orphan-dup.mp4");
    std::fs::write(&orphan_dup, b"identical-video-bytes-001").unwrap();
    let del_res = exec.delete_material(&mat.id, true, false).await.unwrap();
    assert!(!mat_file.exists(), "projects/<proj>/media file must be deleted");
    assert!(!orphan_dup.exists(), "same-content orphan reference file must be deleted");
    assert!(del_res.deleted_files.len() >= 2);
    let prof_after_del = repo.get_style_profile(&prof.id).unwrap();
    assert_eq!(prof_after_del.source_videos, vec![unique_ref_file.display().to_string()]);
}

#[tokio::test]
async fn test_search_similar_youtube_deduplicates_identical_content_paths() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let tmp = tempfile::tempdir().unwrap();
    let db = Database::open_in_dir(tmp.path()).unwrap();
    seed_demo_data(&db).unwrap();
    let repo = Repository::new(db);
    let tasks = TaskService::new(repo.clone(), Arc::new(RecordingEmitter::new()));

    let proj_media = tmp.path().join("projects").join("proj-batie").join("media");
    let refs_dir = tmp.path().join("imports").join("references");
    std::fs::create_dir_all(&proj_media).unwrap();
    std::fs::create_dir_all(&refs_dir).unwrap();
    let f1 = proj_media.join("real.mp4");
    let f2 = refs_dir.join("dup.mp4");
    let f3 = proj_media.join("other.mp4");
    std::fs::write(&f1, b"same-content-abc").unwrap();
    std::fs::write(&f2, b"same-content-abc").unwrap();
    std::fs::write(&f3, b"different-content-xyz").unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://{}", listener.local_addr().unwrap());
    let received_counts = Arc::new(std::sync::Mutex::new(Vec::<usize>::new()));
    let rc_clone = received_counts.clone();
    let stub = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let rc_clone = rc_clone.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 65536];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                if first_line.starts_with("POST /tasks") {
                    if let Some(idx) = req.find("\r\n\r\n") {
                        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&req[idx + 4..]) {
                            let cnt = json
                                .get("payload")
                                .and_then(|p| p.get("referencePaths"))
                                .and_then(|r| r.as_array())
                                .map(|a| a.len())
                                .unwrap_or(0);
                            rc_clone.lock().unwrap().push(cnt);
                        }
                    }
                    let resp = serde_json::json!({
                        "taskId": "dedup-task",
                        "kind": "ingest.findSimilar",
                        "status": "queued",
                        "stage": "queued",
                        "progress": 0,
                        "seq": 0
                    })
                    .to_string();
                    let _ = socket
                        .write_all(
                            format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                                resp.len(),
                                resp
                            )
                            .as_bytes(),
                        )
                        .await;
                } else if first_line.starts_with("GET /tasks/") {
                    let evt = serde_json::json!({
                        "taskId": "dedup-task",
                        "seq": 1,
                        "status": "completed",
                        "stage": "done",
                        "progress": 100,
                        "result": { "candidates": [], "queries": [], "method": "heuristic", "notes": [] }
                    })
                    .to_string()
                        + "\n";
                    let _ = socket
                        .write_all(
                            format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\n\r\n{}",
                                evt.len(),
                                evt
                            )
                            .as_bytes(),
                        )
                        .await;
                }
            });
        }
    });

    let exec = TaskExecutor::new(repo, tasks, tmp.path().to_path_buf(), "tok".to_string())
        .with_base_url(base_url);
    let _ = exec
        .search_similar_youtube(
            Some(&[
                f1.display().to_string(),
                f2.display().to_string(),
                f3.display().to_string(),
            ]),
            None,
            None,
            None,
            None,
            Some("proj-batie"),
            Some(false),
            Some(5),
            None,
            Some(false),
            Some(true),
            Some(false),
            Some("dedup-task"),
            |_| {},
        )
        .await
        .unwrap();

    // f1 and f2 have identical bytes so only 2 distinct seeds are sent to sidecar
    assert_eq!(received_counts.lock().unwrap().clone(), vec![2]);
    stub.abort();
}

#[tokio::test]
async fn test_resolve_candidate_preview_happy_path_and_errors() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let tmp = tempfile::tempdir().unwrap();
    let db = Database::open_in_dir(tmp.path()).unwrap();
    seed_demo_data(&db).unwrap();
    let repo = Repository::new(db);
    let tasks = TaskService::new(repo.clone(), Arc::new(RecordingEmitter::new()));

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://{}", listener.local_addr().unwrap());
    let stub = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                let body = req.find("\r\n\r\n").map(|i| &req[i + 4..]).unwrap_or("");
                if body.contains("BAD_HTTP") {
                    let resp = serde_json::json!({
                        "videoId": "BAD_HTTP",
                        "streamUrl": "http://insecure.example/video.mp4"
                    })
                    .to_string();
                    let _ = socket
                        .write_all(
                            format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                                resp.len(),
                                resp
                            )
                            .as_bytes(),
                        )
                        .await;
                } else if body.contains("UNAVAIL") {
                    let resp = serde_json::json!({
                        "code": "INGEST_UNAVAILABLE",
                        "message": "Video is private"
                    })
                    .to_string();
                    let _ = socket
                        .write_all(
                            format!(
                                "HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                                resp.len(),
                                resp
                            )
                            .as_bytes(),
                        )
                        .await;
                } else {
                    let resp = serde_json::json!({
                        "videoId": "dQw4w9WgXcQ",
                        "streamUrl": "https://rr1---sn-test.googlevideo.com/videoplayback?itag=22",
                        "durationSec": 212.0,
                        "formatId": "22",
                        "height": 720,
                        "ext": "mp4"
                    })
                    .to_string();
                    let _ = socket
                        .write_all(
                            format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                                resp.len(),
                                resp
                            )
                            .as_bytes(),
                        )
                        .await;
                }
            });
        }
    });

    let exec = TaskExecutor::new(repo, tasks, tmp.path().to_path_buf(), "tok".to_string())
        .with_base_url(base_url);

    let ok = exec
        .resolve_candidate_preview(Some("dQw4w9WgXcQ"), Some("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), Some(720))
        .await
        .unwrap();
    assert_eq!(ok.video_id, "dQw4w9WgXcQ");
    assert_eq!(ok.height, Some(720));
    assert!(ok.stream_url.starts_with("https://"));

    let insecure_err = exec
        .resolve_candidate_preview(Some("BAD_HTTP"), None, None)
        .await
        .unwrap_err();
    assert_eq!(insecure_err.code, ErrorCode::IngestFailed);

    let unavail_err = exec
        .resolve_candidate_preview(Some("UNAVAIL"), None, None)
        .await
        .unwrap_err();
    assert_eq!(unavail_err.code, ErrorCode::IngestUnavailable);

    let empty_err = exec
        .resolve_candidate_preview(None, None, None)
        .await
        .unwrap_err();
    assert_eq!(empty_err.code, ErrorCode::BadRequest);

    stub.abort();
}

#[test]
fn test_multiple_used_materials_have_isolated_workbench_segments_and_scripts() {
    use docuvideo_lib::state_machine::validate_material_transition;

    // State machine must allow ready->used, used->used, and used->ready without global uniqueness.
    validate_material_transition(MaterialStatus::Ready, MaterialStatus::Used).unwrap();
    validate_material_transition(MaterialStatus::Used, MaterialStatus::Used).unwrap();
    validate_material_transition(MaterialStatus::Used, MaterialStatus::Ready).unwrap();

    let tmp = tempfile::tempdir().unwrap();
    let db = Database::open_in_dir(tmp.path()).unwrap();
    let repo = Repository::new(db);

    let project = repo
        .create_project(CreateProjectInput {
            name: "多视频工作台测试".to_string(),
            group_name: None,
            avatar: None,
            is_favorite: None,
            budget_limit: None,
        })
        .unwrap();

    let mat_a = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: project.id.clone(),
            category_id: None,
            episode_id: None,
            source_url: "https://www.youtube.com/watch?v=multi_vid_a1".to_string(),
            title: "视频 A".to_string(),
            duration_sec: Some(60.0),
            thumbnail: None,
            status: Some(MaterialStatus::Ready),
            role: Some(docuvideo_lib::models::MaterialRole::Source),
            rights_status: Some(RightsStatus::Authorized),
            file_path: Some("/tmp/multi-a.mp4".to_string()),
            metadata: None,
        })
        .unwrap();
    let mat_b = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: project.id.clone(),
            category_id: None,
            episode_id: None,
            source_url: "https://www.youtube.com/watch?v=multi_vid_b2".to_string(),
            title: "视频 B".to_string(),
            duration_sec: Some(90.0),
            thumbnail: None,
            status: Some(MaterialStatus::Ready),
            role: Some(docuvideo_lib::models::MaterialRole::Source),
            rights_status: Some(RightsStatus::Authorized),
            file_path: Some("/tmp/multi-b.mp4".to_string()),
            metadata: None,
        })
        .unwrap();

    // Both enter workbench (ready -> used), and re-opening used -> used is allowed.
    let mat_a = repo
        .update_material_status(UpdateMaterialStatusInput {
            material_id: mat_a.id.clone(),
            status: MaterialStatus::Used,
            progress: Some(100),
            error_message: None,
        })
        .unwrap();
    let mat_b = repo
        .update_material_status(UpdateMaterialStatusInput {
            material_id: mat_b.id.clone(),
            status: MaterialStatus::Used,
            progress: Some(100),
            error_message: None,
        })
        .unwrap();
    let mat_a_again = repo
        .update_material_status(UpdateMaterialStatusInput {
            material_id: mat_a.id.clone(),
            status: MaterialStatus::Used,
            progress: Some(100),
            error_message: None,
        })
        .unwrap();
    assert_eq!(mat_a.status, MaterialStatus::Used);
    assert_eq!(mat_b.status, MaterialStatus::Used);
    assert_eq!(mat_a_again.status, MaterialStatus::Used);

    let used_list = repo
        .list_materials(Some(&project.id), Some(MaterialStatus::Used))
        .unwrap();
    assert_eq!(used_list.len(), 2);

    // Populate independent segments and scripts for A and B.
    let sum_a = repo
        .apply_analysis_segments(
            &mat_a.id,
            &[
                serde_json::json!({ "title": "A-段1", "srcIn": 0.0, "srcOut": 12.0, "sceneSummary": "A开场" }),
                serde_json::json!({ "title": "A-段2", "srcIn": 12.0, "srcOut": 24.0, "sceneSummary": "A中段" }),
            ],
        )
        .unwrap();
    let sum_b = repo
        .apply_analysis_segments(
            &mat_b.id,
            &[serde_json::json!({ "title": "B-段1", "srcIn": 0.0, "srcOut": 30.0, "sceneSummary": "B开场" })],
        )
        .unwrap();
    assert_eq!(sum_a.segments.len(), 2);
    assert_eq!(sum_b.segments.len(), 1);

    repo.upsert_script_for_segment(&sum_a.segments[0].id, "视频 A 的独立文案")
        .unwrap();
    repo.upsert_script_for_segment(&sum_b.segments[0].id, "视频 B 的独立文案")
        .unwrap();

    let scripts_a = repo.list_scripts(&mat_a.id).unwrap();
    let scripts_b = repo.list_scripts(&mat_b.id).unwrap();
    assert_eq!(scripts_a.len(), 1);
    assert_eq!(scripts_b.len(), 1);
    assert_eq!(scripts_a[0].text, "视频 A 的独立文案");
    assert_eq!(scripts_b[0].text, "视频 B 的独立文案");

    // Moving A back to ready must NOT affect B's status, segments, or scripts.
    let mat_a_ready = repo
        .update_material_status(UpdateMaterialStatusInput {
            material_id: mat_a.id.clone(),
            status: MaterialStatus::Ready,
            progress: Some(100),
            error_message: None,
        })
        .unwrap();
    assert_eq!(mat_a_ready.status, MaterialStatus::Ready);
    assert_eq!(repo.get_material(&mat_b.id).unwrap().status, MaterialStatus::Used);
    assert_eq!(repo.get_workbench_summary(&mat_b.id).unwrap().segments.len(), 1);
    assert_eq!(repo.list_scripts(&mat_b.id).unwrap()[0].text, "视频 B 的独立文案");
}

#[test]
fn test_v15_migration_role_backfill_and_cleanup() {
    use docuvideo_lib::migrations::run_migrations;
    use docuvideo_lib::models::MaterialRole;
    use rusqlite::Connection;

    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("legacy_v14.db");
    let mut conn = Connection::open(&db_path).unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();

    // Apply migrations v1..v14 only by executing them directly, simulating an existing user DB.
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL
        );",
    )
    .unwrap();
    for m in docuvideo_lib::migrations::MIGRATIONS {
        if m.version >= 15 {
            continue;
        }
        if m.version == 14 {
            conn.execute_batch("PRAGMA foreign_keys = OFF;").unwrap();
        }
        conn.execute_batch(m.sql).unwrap();
        conn.execute(
            "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?1, ?2, '2026-12-30T00:00:00Z')",
            rusqlite::params![m.version, m.name],
        )
        .unwrap();
        if m.version == 14 {
            conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        }
    }

    // Seed project + uploaded reference material (mistakenly marked used with segments/scripts/history)
    // + demo mat-batie-27 + YouTube source material + YouTube manual-fallback material.
    conn.execute(
        "INSERT INTO projects (id, name, group_name, avatar, is_favorite, budget_used, budget_limit, style_version, created_at, updated_at)
         VALUES ('p1', '项目一', 'recent', '', 0, 0.0, 100.0, 0, '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z')",
        [],
    )
    .unwrap();
    conn.execute_batch(
        "INSERT INTO materials (id, project_id, source_url, title, duration_sec, thumbnail, status, progress, rights_status, file_path, metadata_json, created_at, updated_at) VALUES
         ('mat-up-1', 'p1', 'local://mat-local-1', '本地上传1', 120.0, '', 'used', 100, 'authorized', '/data/p1/media/mat-local-1.mp4', '{\"source\":\"seed-upload\"}', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z'),
         ('mat-batie-27', 'p1', 'https://www.youtube.com/watch?v=docuvideo_27', '示例27', 64.0, '', 'ready', 100, 'cc', '/demo/demo-source.mp4', '{\"isDemo\":true}', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z'),
         ('mat-yt-1', 'p1', 'https://www.youtube.com/watch?v=abcDEF12345', 'YT源视频', 200.0, '', 'used', 100, 'cc', '/data/p1/media/yt1.mp4', '{\"source\":\"youtube\"}', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z'),
         ('mat-yt-fallback', 'p1', 'https://www.youtube.com/watch?v=xyz789_ABCD', 'YT手动兜底', 180.0, '', 'ready', 100, 'authorized', '/data/p1/media/yt_fb.mp4', '{\"evidenceRef\":\"local-manual-upload\"}', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z');
         INSERT INTO workbench_segments (id, project_id, material_id, idx, timeline_order, track, title, start_sec, end_sec, src_in_sec, src_out_sec, thumbnail, audio_src, scene_summary, reason_type, reason, confidence, estimated_saved_sec, ai_suggested_delete, is_kept, status, created_at, updated_at, speed) VALUES
         ('seg-ref', 'p1', 'mat-up-1', 1, 1, 'video', '误分析段', 0, 10, 0, 10, '', '', '', 'keep', '', 90, 0, 0, 1, 'keep', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z', 1.0),
         ('seg-yt', 'p1', 'mat-yt-1', 1, 1, 'video', 'YT正常段', 0, 10, 0, 10, '', '', '', 'keep', '', 90, 0, 0, 1, 'keep', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z', 1.0);
         INSERT INTO scripts (id, segment_id, idx, text, time_range, char_count, target_sec, originality_score, de_ai_flags_json, created_at, updated_at) VALUES
         ('sc-ref', 'seg-ref', 1, '误生成文案', '00:00-00:10', 5, 10.0, 90, '[]', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z'),
         ('sc-yt', 'seg-yt', 1, 'YT正常文案', '00:00-00:10', 6, 10.0, 90, '[]', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z');
         INSERT INTO creation_history (id, source_kind, video_id, canonical_url, title, duration_sec, thumbnail, first_project_id, last_project_id, last_material_id, first_used_at, last_used_at, export_count, status, notes, created_at, updated_at) VALUES
         ('ch-ref', 'local', NULL, 'file:///data/p1/media/mat-local-1.mp4', '本地上传1', 120.0, '', 'p1', 'p1', 'mat-up-1', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z', 0, 'used', '', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z'),
         ('ch-yt', 'youtube', 'abcDEF12345', 'https://www.youtube.com/watch?v=abcDEF12345', 'YT源视频', 200.0, '', 'p1', 'p1', 'mat-yt-1', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z', 0, 'used', '', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z');",
    )
    .unwrap();

    // Run v15 & v16 migrations
    let ver = run_migrations(&mut conn).unwrap();
    assert_eq!(ver, 16);
    drop(conn);

    let db = Database::open(&db_path).unwrap();
    let repo = Repository::new(db);

    let m_up = repo.get_material("mat-up-1").unwrap();
    assert_eq!(m_up.role, MaterialRole::Reference);
    assert_eq!(m_up.status, MaterialStatus::Ready, "reference used must reset to ready");

    let m_demo = repo.get_material("mat-batie-27").unwrap();
    assert_eq!(m_demo.role, MaterialRole::Reference);

    let m_yt = repo.get_material("mat-yt-1").unwrap();
    assert_eq!(m_yt.role, MaterialRole::Source);
    assert_eq!(m_yt.status, MaterialStatus::Used);

    let m_fb = repo.get_material("mat-yt-fallback").unwrap();
    assert_eq!(m_fb.role, MaterialRole::Source, "YouTube manual fallback must stay source");

    // Reference segments, scripts, and history cleaned; YouTube ones preserved
    assert!(repo.list_workbench_segments("mat-up-1").unwrap().is_empty());
    assert!(repo.list_scripts("mat-up-1").unwrap().is_empty());
    assert_eq!(repo.list_workbench_segments("mat-yt-1").unwrap().len(), 1);
    assert_eq!(repo.list_scripts("mat-yt-1").unwrap().len(), 1);

    let hist = repo.list_creation_history(None, None, None, None).unwrap();
    assert_eq!(hist.len(), 1);
    assert_eq!(hist[0].video_id.as_deref(), Some("abcDEF12345"));
}

#[tokio::test]
async fn test_reference_material_blocked_from_workbench_scripts_voice_export_and_batch() {
    use docuvideo_lib::models::MaterialRole;

    let tmp = tempfile::tempdir().unwrap();
    let db = Database::open_in_dir(tmp.path()).unwrap();
    let repo = Repository::new(db);
    let tasks = TaskService::new(repo.clone(), Arc::new(RecordingEmitter::new()));
    let exec = TaskExecutor::new(repo.clone(), tasks, tmp.path().to_path_buf(), "tok".to_string());

    let project = repo
        .create_project(CreateProjectInput {
            name: "隔离测试".to_string(),
            group_name: None,
            avatar: None,
            is_favorite: None,
            budget_limit: None,
        })
        .unwrap();
    let cat = repo
        .create_category(CreateCategoryInput {
            project_id: project.id.clone(),
            name: "分类1".to_string(),
            subtitle: None,
            cover: None,
            style_version: None,
        })
        .unwrap();

    let ref_file = tmp.path().join("ref.mp4");
    std::fs::write(&ref_file, b"ref-bytes").unwrap();
    let mat_ref = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: project.id.clone(),
            category_id: Some(cat.id.clone()),
            episode_id: None,
            source_url: "local://ref-1".to_string(),
            title: "上传参考视频".to_string(),
            duration_sec: Some(60.0),
            thumbnail: None,
            status: Some(MaterialStatus::Ready),
            role: None, // inferred as Reference from local://
            rights_status: Some(RightsStatus::Authorized),
            file_path: Some(ref_file.display().to_string()),
            metadata: Some(serde_json::json!({ "source": "seed-upload" })),
        })
        .unwrap();
    assert_eq!(mat_ref.role, MaterialRole::Reference);

    let err_used = repo
        .update_material_status(UpdateMaterialStatusInput {
            material_id: mat_ref.id.clone(),
            status: MaterialStatus::Used,
            progress: Some(100),
            error_message: None,
        })
        .unwrap_err();
    assert_eq!(err_used.code, ErrorCode::ReferenceOnlyMaterial);

    let err_seg = repo
        .apply_analysis_segments(
            &mat_ref.id,
            &[serde_json::json!({ "title": "seg", "srcIn": 0.0, "srcOut": 10.0 })],
        )
        .unwrap_err();
    assert_eq!(err_seg.code, ErrorCode::ReferenceOnlyMaterial);

    let err_adopt = repo.adopt_all_deletion_suggestions(&mat_ref.id).unwrap_err();
    assert_eq!(err_adopt.code, ErrorCode::ReferenceOnlyMaterial);

    let err_edl = build_edl_for_material(&repo, &mat_ref.id).unwrap_err();
    assert_eq!(err_edl.code, ErrorCode::ReferenceOnlyMaterial);

    let err_exp = repo
        .create_export_placeholder(&project.id, &mat_ref.id, None)
        .unwrap_err();
    assert_eq!(err_exp.code, ErrorCode::ReferenceOnlyMaterial);

    let err_start_exp = exec
        .start_export_task(&project.id, &mat_ref.id, None, None, None, None, None, None)
        .await
        .unwrap_err();
    assert_eq!(err_start_exp.code, ErrorCode::ReferenceOnlyMaterial);

    let err_sub = exec
        .run_export_subtitle_check(&project.id, &mat_ref.id)
        .await
        .unwrap_err();
    assert_eq!(err_sub.code, ErrorCode::ReferenceOnlyMaterial);

    let ep = repo
        .create_episode(CreateEpisodeInput {
            project_id: project.id.clone(),
            category_id: cat.id.clone(),
            episode_number: Some(1),
            number_label: None,
            title: "绑定参考视频的集数".to_string(),
            description: None,
            status: None,
            duration: None,
            thumbnail: None,
            material_id: Some(mat_ref.id.clone()),
            cover_path: None,
            publish_title: None,
            publish_tags: None,
            ai_disclosure: None,
            ai_disclosure_text: None,
            publish_status: None,
        })
        .unwrap();
    let checks = repo
        .preview_batch_queue(&QueueEpisodesInput {
            project_id: Some(project.id.clone()),
            category_id: None,
            episode_ids: Some(vec![ep.id]),
            kind: Some(TaskKind::Analyze),
            stage: None,
            model_used: None,
            estimated_cost: None,
            skip_blocked: None,
        })
        .unwrap();
    assert!(!checks[0].ready);
    assert_eq!(checks[0].block_code.as_deref(), Some("REFERENCE_ONLY_MATERIAL"));

    // Deletion of reference material must still succeed cleanly
    let del = exec.delete_material(&mat_ref.id, true, false).await.unwrap();
    assert_eq!(del.material_id, mat_ref.id);
    assert!(repo.get_material(&mat_ref.id).is_err());
}

#[tokio::test]
async fn test_search_similar_auto_seeds_only_reference_and_sends_exclude_chinese() {
    use docuvideo_lib::models::MaterialRole;

    let tmp = tempfile::tempdir().unwrap();
    let db = Database::open_in_dir(tmp.path()).unwrap();
    let repo = Repository::new(db);
    let tasks = TaskService::new(repo.clone(), Arc::new(RecordingEmitter::new()));

    let project = repo
        .create_project(CreateProjectInput {
            name: "外语推荐测试".to_string(),
            group_name: None,
            avatar: None,
            is_favorite: None,
            budget_limit: None,
        })
        .unwrap();

    let ref_vid = tmp.path().join("only_ref.mp4");
    let src_vid = tmp.path().join("only_src.mp4");
    std::fs::write(&ref_vid, b"ref-video-unique-bytes").unwrap();
    std::fs::write(&src_vid, b"src-video-unique-bytes").unwrap();

    repo.add_material_to_pool(AddMaterialInput {
        project_id: project.id.clone(),
        category_id: None,
        episode_id: None,
        source_url: "local://only-ref".to_string(),
        title: "上传参考".to_string(),
        duration_sec: Some(60.0),
        thumbnail: None,
        status: Some(MaterialStatus::Ready),
        role: Some(MaterialRole::Reference),
        rights_status: Some(RightsStatus::Authorized),
        file_path: Some(ref_vid.display().to_string()),
        metadata: None,
    })
    .unwrap();
    repo.add_material_to_pool(AddMaterialInput {
        project_id: project.id.clone(),
        category_id: None,
        episode_id: None,
        source_url: "https://www.youtube.com/watch?v=srcVid12345".to_string(),
        title: "YT已抓取源视频".to_string(),
        duration_sec: Some(120.0),
        thumbnail: None,
        status: Some(MaterialStatus::Ready),
        role: Some(MaterialRole::Source),
        rights_status: Some(RightsStatus::Cc),
        file_path: Some(src_vid.display().to_string()),
        metadata: None,
    })
    .unwrap();

    let captured = Arc::new(std::sync::Mutex::new(Vec::<serde_json::Value>::new()));
    let cap_clone = captured.clone();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://{}", listener.local_addr().unwrap());
    let stub = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let cap = cap_clone.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 16384];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                if req.starts_with("POST /tasks ") {
                    let body = req.find("\r\n\r\n").map(|i| &req[i + 4..]).unwrap_or("{}");
                    let parsed: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
                    let tid = parsed["taskId"].as_str().unwrap_or("t1").to_string();
                    let kind = parsed["kind"].as_str().unwrap_or("").to_string();
                    cap.lock().unwrap().push(parsed);
                    let resp = serde_json::json!({
                        "taskId": tid, "kind": kind, "status": "queued", "stage": kind, "progress": 0, "seq": 0
                    })
                    .to_string();
                    let _ = socket
                        .write_all(
                            format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}", resp.len(), resp)
                                .as_bytes(),
                        )
                        .await;
                } else if req.starts_with("GET /tasks/") {
                    let evt = serde_json::json!({
                        "taskId": "t1", "seq": 1, "status": "completed", "stage": "done", "progress": 100,
                        "result": { "candidates": [], "queries": ["truck repair documentary"], "notes": ["filtered 2 Chinese videos"], "references": [] }
                    });
                    let ndjson = format!("{}\n", evt);
                    let _ = socket
                        .write_all(
                            format!("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\n\r\n{}", ndjson.len(), ndjson)
                                .as_bytes(),
                        )
                        .await;
                }
            });
        }
    });

    let exec = TaskExecutor::new(repo.clone(), tasks, tmp.path().to_path_buf(), "tok".to_string())
        .with_base_url(base_url);

    // 1. Auto similar search must ONLY send reference material and set excludeChinese: true
    let _ = exec
        .search_similar_youtube(
            None,
            None,
            None,
            None,
            None,
            Some(&project.id),
            Some(true),
            Some(5),
            None,
            Some(true),
            Some(true),
            Some(true),
            None,
            |_| {},
        )
        .await
        .unwrap();

    // 2. Manual search must send excludeChinese: true
    let _ = exec
        .search_youtube_candidates("truck repair", Some(5), Some(&project.id))
        .await
        .unwrap();

    // 3. run_style_training must reject source-role material path
    let style_err = exec
        .run_style_training(
            &project.id,
            &[src_vid.display().to_string()],
            None,
            None,
            None,
            |_| {},
        )
        .await
        .unwrap_err();
    assert_eq!(style_err.code, ErrorCode::ValidationError);

    let subs = captured.lock().unwrap();
    assert_eq!(subs.len(), 2);
    assert_eq!(subs[0]["kind"], "ingest.findSimilar");
    assert_eq!(subs[0]["payload"]["excludeChinese"], serde_json::json!(true));
    assert_eq!(subs[0]["payload"]["minDurationSec"], serde_json::json!(600));
    assert_eq!(subs[0]["payload"]["referencePaths"].as_array().unwrap().len(), 1);
    assert_eq!(subs[1]["kind"], "ingest.search");
    assert_eq!(subs[1]["payload"]["excludeChinese"], serde_json::json!(true));
    assert_eq!(subs[1]["payload"]["minDurationSec"], serde_json::json!(600));

    stub.abort();
}

#[tokio::test]
async fn test_resolve_candidate_preview_proxy_url_validation() {
    let tmp = tempfile::tempdir().unwrap();
    let db = Database::open_in_dir(tmp.path()).unwrap();
    let repo = Repository::new(db);
    let tasks = TaskService::new(repo.clone(), Arc::new(RecordingEmitter::new()));

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://{}", listener.local_addr().unwrap());
    let stub = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                let body = req.find("\r\n\r\n").map(|i| &req[i + 4..]).unwrap_or("");
                let resp = if body.contains("BAD_PROXY_EXT") {
                    serde_json::json!({
                        "videoId": "BAD_PROXY_EXT",
                        "streamUrl": "https://rr1---sn-test.googlevideo.com/videoplayback",
                        "proxyUrl": "http://evil.example:8080/preview/stream/0123456789abcdef0123456789abcdef"
                    })
                } else if body.contains("BAD_PROXY_PATH") {
                    serde_json::json!({
                        "videoId": "BAD_PROXY_PATH",
                        "streamUrl": "https://rr1---sn-test.googlevideo.com/videoplayback",
                        "proxyUrl": "http://127.0.0.1:54321/not-preview/0123456789abcdef"
                    })
                } else {
                    serde_json::json!({
                        "videoId": "dQw4w9WgXcQ",
                        "streamUrl": "https://rr1---sn-test.googlevideo.com/videoplayback?itag=22",
                        "proxyUrl": "http://127.0.0.1:54321/preview/stream/0123456789abcdef0123456789abcdef",
                        "durationSec": 212.0,
                        "height": 720,
                        "ext": "mp4"
                    })
                }
                .to_string();
                let _ = socket
                    .write_all(
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                            resp.len(),
                            resp
                        )
                        .as_bytes(),
                    )
                    .await;
            });
        }
    });

    let exec = TaskExecutor::new(repo, tasks, tmp.path().to_path_buf(), "tok".to_string())
        .with_base_url(base_url);

    let ok = exec
        .resolve_candidate_preview(Some("dQw4w9WgXcQ"), None, Some(720))
        .await
        .unwrap();
    assert_eq!(
        ok.proxy_url.as_deref(),
        Some("http://127.0.0.1:54321/preview/stream/0123456789abcdef0123456789abcdef")
    );
    assert!(ok.stream_url.starts_with("https://"));

    assert_eq!(
        exec.resolve_candidate_preview(Some("BAD_PROXY_EXT"), None, None)
            .await
            .unwrap_err()
            .code,
        ErrorCode::IngestFailed
    );
    assert_eq!(
        exec.resolve_candidate_preview(Some("BAD_PROXY_PATH"), None, None)
            .await
            .unwrap_err()
            .code,
        ErrorCode::IngestFailed
    );

    stub.abort();
}
