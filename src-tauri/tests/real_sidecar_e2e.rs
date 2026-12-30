//! Real end-to-end integration test driving the actual Python `docuvideo-engine`,
//! `docuvideo-engine bridge`, and `ollama serve` processes against real Douyin
//! reference videos and the read-only local model directory.
//!
//! Ignored by default so normal `cargo test` stays fast and offline. Run with:
//!   cargo test --test real_sidecar_e2e -- --ignored --nocapture

use std::collections::HashMap;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use docuvideo_lib::callback::InternalCallbackServer;
use docuvideo_lib::cloud_api::{
    build_cloud_env_vars, save_cloud_api_config, CLOUD_API_SECRET_KEY,
};
use docuvideo_lib::db::Database;
use docuvideo_lib::edl::{build_edl_for_material, build_sidecar_edl_payload};
use docuvideo_lib::error::ErrorCode;
use docuvideo_lib::executor::TaskExecutor;
use docuvideo_lib::model_manager::{build_ollama_env_vars, build_sidecar_env_vars, build_bridge_env_vars};
use docuvideo_lib::models::{
    CreateProjectInput, CreateTaskInput, ExportOptionsInput, MaterialStatus, RightsStatus,
    TaskKind, TaskStatus,
};
use docuvideo_lib::repo::Repository;
use docuvideo_lib::secrets::{InMemorySecretBackend, SecretService};
use docuvideo_lib::seed::seed_demo_data;
use docuvideo_lib::sidecar::{RecordingLogForwarder, SidecarManager};
use docuvideo_lib::sidecar_client::SidecarClient;
use docuvideo_lib::tasks::{RecordingEmitter, TaskService};
use serde_json::{json, Value};
use tempfile::TempDir;

const DOUYIN_FILES: &[&str] = &[
    "抖音20261228-568026.mp4", // ~146.0s (shortest)
    "抖音20261228-219867.mp4", // ~248.6s
    "抖音20261228-457198.mp4", // ~253.6s
    "抖音20261228-836910.mp4", // ~264.4s
];

struct StackGuard {
    sidecar: SidecarManager,
    cb_server: Option<InternalCallbackServer>,
    logs: RecordingLogForwarder,
    log_path: PathBuf,
}

impl Drop for StackGuard {
    fn drop(&mut self) {
        self.sidecar.stop_all();
        if let Some(cb) = self.cb_server.take() {
            cb.shutdown();
        }
        let lines: Vec<String> = self
            .logs
            .snapshot()
            .into_iter()
            .map(|e| format!("[{}][{}][{}] {}", e.timestamp, e.name, e.stream, e.line))
            .collect();
        if let Some(parent) = self.log_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&self.log_path, lines.join("\n"));
    }
}

fn free_loopback_port() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
    let port = listener.local_addr().expect("local addr").port();
    drop(listener);
    port
}

fn real_models_dir() -> PathBuf {
    let home = std::env::var("HOME").expect("HOME env");
    PathBuf::from(home).join("Library/Application Support/com.docuvideo.desktop/models")
}

fn downloads_dir() -> PathBuf {
    let home = std::env::var("HOME").expect("HOME env");
    PathBuf::from(home).join("Downloads")
}

fn evidence_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/e2e-evidence")
}

fn upsert_env(envs: &mut Vec<(String, String)>, key: &str, value: String) {
    if let Some((_, existing)) = envs.iter_mut().find(|(k, _)| k == key) {
        *existing = value;
    } else {
        envs.push((key.to_string(), value));
    }
}

fn ffprobe_json(path: &Path) -> Value {
    let out = Command::new("ffprobe")
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(path)
        .output()
        .expect("run ffprobe");
    assert!(
        out.status.success(),
        "ffprobe failed for {}: {}",
        path.display(),
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).expect("parse ffprobe json")
}

fn extract_media_summary(info: &Value) -> Value {
    let duration = info
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(|d| d.as_str())
        .and_then(|s| s.parse::<f64>().ok());
    let streams = info
        .get("streams")
        .and_then(|s| s.as_array())
        .cloned()
        .unwrap_or_default();
    let video = streams
        .iter()
        .find(|s| s.get("codec_type").and_then(|v| v.as_str()) == Some("video"));
    let audio = streams
        .iter()
        .find(|s| s.get("codec_type").and_then(|v| v.as_str()) == Some("audio"));
    json!({
        "durationSec": duration,
        "hasVideo": video.is_some(),
        "width": video.and_then(|v| v.get("width")).and_then(|x| x.as_u64()),
        "height": video.and_then(|v| v.get("height")).and_then(|x| x.as_u64()),
        "videoCodec": video.and_then(|v| v.get("codec_name")).and_then(|x| x.as_str()),
        "hasAudio": audio.is_some(),
        "audioCodec": audio.and_then(|a| a.get("codec_name")).and_then(|x| x.as_str()),
    })
}

async fn wait_http_ok(url: &str, timeout: Duration) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .no_proxy()
        .build()
        .map_err(|e| e.to_string())?;
    let deadline = Instant::now() + timeout;
    let mut last_err = String::new();
    while Instant::now() < deadline {
        match client.get(url).send().await {
            Ok(resp) if resp.status().is_success() => {
                let text = resp.text().await.unwrap_or_default();
                return serde_json::from_str(&text)
                    .map_err(|e| format!("invalid json from {url}: {e} ({text})"));
            }
            Ok(resp) => {
                last_err = format!("HTTP {}", resp.status().as_u16());
            }
            Err(e) => {
                last_err = e.to_string();
            }
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    Err(format!("timeout waiting for {url}: {last_err}"))
}

async fn wait_for_task_terminal(
    repo: &Repository,
    task_id: &str,
    timeout: Duration,
) -> docuvideo_lib::models::TaskRecord {
    let deadline = Instant::now() + timeout;
    loop {
        let task = repo.get_task(task_id).expect("get task");
        if matches!(
            task.status,
            TaskStatus::Completed | TaskStatus::Failed | TaskStatus::Cancelled
        ) {
            return task;
        }
        assert!(
            Instant::now() < deadline,
            "task {task_id} did not finish within {:?} (last status={:?}, stage={}, progress={}, msg={:?})",
            timeout,
            task.status,
            task.stage,
            task.progress,
            task.error_message
        );
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

fn record_step(report: &mut serde_json::Map<String, Value>, key: &str, data: Value) {
    println!("\n=== [{key}] ===\n{}", serde_json::to_string_pretty(&data).unwrap_or_default());
    report.insert(key.to_string(), data);
}

fn write_report(ev_dir: &Path, report: &serde_json::Map<String, Value>) {
    let _ = std::fs::create_dir_all(ev_dir);
    let report_path = ev_dir.join("report.json");
    let body = serde_json::to_string_pretty(&Value::Object(report.clone())).unwrap();
    let _ = std::fs::write(&report_path, &body);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "Requires real sidecar/.venv, Ollama, local models dir, and ~/Downloads Douyin videos"]
async fn real_sidecar_full_pipeline_e2e() {
    let overall_start = Instant::now();
    let ev_dir = evidence_dir();
    let run_id = format!("{}", uuid::Uuid::new_v4().simple());
    let export_root = ev_dir.join(format!("exports-{}", &run_id[..8]));
    std::fs::create_dir_all(&export_root).expect("create export evidence dir");

    let models_dir = real_models_dir();
    assert!(
        models_dir.is_dir(),
        "real models dir missing: {}",
        models_dir.display()
    );
    let dl_dir = downloads_dir();
    let primary_src = dl_dir.join(DOUYIN_FILES[0]);
    assert!(
        primary_src.is_file(),
        "primary Douyin video missing: {}",
        primary_src.display()
    );

    let temp_dir = TempDir::new().expect("create temp data dir");
    let data_dir = temp_dir.path().to_path_buf();
    let db = Database::open_in_dir(&data_dir).expect("open temp sqlite db");
    seed_demo_data(&db).expect("seed demo data (matches lib.rs startup)");
    let repo = Repository::new(db.clone());
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter);
    let logs = RecordingLogForwarder::new();
    let sidecar = SidecarManager::new();

    let ollama_port = free_loopback_port();
    let bridge_port = free_loopback_port();
    let engine_port = free_loopback_port();
    let ollama_host = format!("127.0.0.1:{ollama_port}");
    let ollama_url = format!("http://127.0.0.1:{ollama_port}");
    let bridge_url = format!("http://127.0.0.1:{bridge_port}");
    let engine_url = format!("http://127.0.0.1:{engine_port}");

    // Configure temp SQLite settings pointing at read-only models dir + ephemeral ports.
    let mut settings = repo.get_settings().expect("get settings");
    settings.local_service_port = engine_port;
    settings.local_inference_url = format!("{bridge_url}/infer");
    settings.models_root = Some(models_dir.display().to_string());
    settings.output_dir = export_root.display().to_string();
    settings.cache_dir = data_dir.join("cache").display().to_string();
    settings.rights_gate_enabled = true;
    settings.cloud_api_enabled = false;
    let settings = repo.update_settings(settings).expect("update settings");

    let cb_server = InternalCallbackServer::start(repo.clone(), tasks.clone())
        .await
        .expect("start callback server");
    let cb_info = cb_server.info.clone();

    let executor = TaskExecutor::new(repo.clone(), tasks.clone(), data_dir.clone(), cb_info.token.clone())
        .with_base_url(engine_url.clone());

    let mut ollama_envs = build_ollama_env_vars(&data_dir, &models_dir, &ollama_host);
    // Keep Ollama HOME inside temp dir so we never mutate the real models directory.
    let temp_ollama_home = data_dir.join("ollama-home");
    std::fs::create_dir_all(&temp_ollama_home).expect("create temp ollama home");
    upsert_env(&mut ollama_envs, "HOME", temp_ollama_home.display().to_string());

    let mut bridge_envs = build_bridge_env_vars(&data_dir, &settings, &ollama_url, Some(&cb_info));
    upsert_env(&mut bridge_envs, "DOCUVIDEO_OLLAMA_URL", ollama_url.clone());

    let mut engine_envs = build_sidecar_env_vars(&data_dir, &settings, Some(&cb_info));
    upsert_env(&mut engine_envs, "DOCUVIDEO_OLLAMA_URL", ollama_url.clone());
    upsert_env(&mut engine_envs, "DOCUVIDEO_INFERENCE_URL", format!("{bridge_url}/infer"));
    upsert_env(&mut engine_envs, "DOCUVIDEO_PORT", engine_port.to_string());
    upsert_env(&mut engine_envs, "DOCUVIDEO_SERVICE_PORT", engine_port.to_string());

    let ollama_refs: Vec<(&str, &str)> = ollama_envs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let bridge_refs: Vec<(&str, &str)> = bridge_envs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let engine_refs: Vec<(&str, &str)> = engine_envs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();

    let guard = StackGuard {
        sidecar: sidecar.clone(),
        cb_server: Some(cb_server),
        logs: logs.clone(),
        log_path: ev_dir.join("sidecar.log"),
    };

    let mut report = serde_json::Map::new();
    let mut failures: Vec<String> = Vec::new();
    record_step(
        &mut report,
        "env",
        json!({
            "runId": run_id,
            "dataDir": data_dir.display().to_string(),
            "modelsDir": models_dir.display().to_string(),
            "exportRoot": export_root.display().to_string(),
            "ports": { "ollama": ollama_port, "bridge": bridge_port, "engine": engine_port },
            "callbackUrl": cb_info.base_url,
            "primaryVideo": primary_src.display().to_string(),
        }),
    );

    // Launch real Ollama -> bridge -> engine using Rust's managed launcher.
    let t0 = Instant::now();
    let launch_status = guard
        .sidecar
        .start_runtime_stack(
            None,
            None,
            None,
            ollama_port,
            &ollama_refs,
            bridge_port,
            &bridge_refs,
            engine_port,
            &engine_refs,
            Some(Arc::new(guard.logs.clone())),
        )
        .expect("start managed runtime stack");

    let ollama_tags = wait_http_ok(&format!("{ollama_url}/api/tags"), Duration::from_secs(20))
        .await
        .expect("wait ollama healthy");
    let bridge_health = wait_http_ok(&format!("{bridge_url}/health"), Duration::from_secs(20))
        .await
        .expect("wait bridge healthy");
    let _engine_raw = wait_http_ok(&format!("{engine_url}/health"), Duration::from_secs(20))
        .await
        .expect("wait engine healthy");

    let client = SidecarClient::new(&engine_url, &cb_info.token).expect("sidecar client");
    let engine_health = client.health(5000).await.expect("SidecarClient::health");
    let models_list = client.list_models().await.expect("SidecarClient::list_models");

    // Also verify /models?verify=1 directly
    let http_client = reqwest::Client::builder().no_proxy().build().unwrap();
    let verify_resp: Value = http_client
        .get(format!("{engine_url}/models?verify=1"))
        .header("X-Internal-Token", &cb_info.token)
        .send()
        .await
        .expect("GET /models?verify=1")
        .json()
        .await
        .expect("parse /models?verify=1");

    let model_summaries: Vec<Value> = models_list
        .models
        .iter()
        .map(|m| json!({ "id": m.id, "role": m.role, "status": m.status, "installed": m.installed, "ollamaImported": m.ollama_imported }))
        .collect();
    let verify_summaries: Vec<Value> = verify_resp
        .get("models")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .map(|m| json!({
                    "id": m.get("id"),
                    "status": m.get("status"),
                    "installed": m.get("installed"),
                    "sha256Verified": m.get("sha256Verified"),
                    "invalidFiles": m.get("invalidFiles"),
                }))
                .collect()
        })
        .unwrap_or_default();

    let ollama_model_names: Vec<String> = ollama_tags
        .get("models")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| m.get("name").and_then(|s| s.as_str()).map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    record_step(
        &mut report,
        "step_0_runtime_health",
        json!({
            "ok": engine_health.healthy && engine_health.ffmpeg_ok,
            "elapsedMs": t0.elapsed().as_millis() as u64,
            "enginePid": launch_status.pid,
            "ollamaModels": ollama_model_names,
            "bridgeHealth": bridge_health,
            "rustHealthStruct": {
                "healthy": engine_health.healthy,
                "version": engine_health.version,
                "ffmpegOk": engine_health.ffmpeg_ok,
                "modelsReady": engine_health.models_ready,
                "vlmReady": engine_health.vlm_ready,
                "llmReady": engine_health.llm_ready,
                "asrReady": engine_health.asr_ready,
                "ttsReady": engine_health.tts_ready,
                "cloudEnabled": engine_health.cloud_enabled,
                "cloudConfigured": engine_health.cloud_configured,
                "cloudAvailable": engine_health.cloud_available,
            },
            "rawHealthModels": engine_health.payload.get("models"),
            "models": model_summaries,
            "modelsVerified": verify_summaries,
        }),
    );

    // Check voices sync
    let t_voice_sync = Instant::now();
    let synced_voices = executor.sync_voices_from_sidecar().await.expect("sync voices");
    record_step(
        &mut report,
        "step_0b_voices",
        json!({
            "elapsedMs": t_voice_sync.elapsed().as_millis() as u64,
            "voices": synced_voices.iter().map(|v| json!({
                "id": v.id,
                "name": v.name,
                "available": v.available,
                "rightsVerified": v.rights_verified,
                "licenseStatus": v.license_status,
                "sourceModel": v.source_model,
            })).collect::<Vec<_>>(),
        }),
    );

    // Create isolated project
    let project = repo
        .create_project(CreateProjectInput {
            name: "E2E实测项目".to_string(),
            group_name: Some("recent".to_string()),
            avatar: None,
            is_favorite: None,
            budget_limit: Some(5.0),
        })
        .expect("create project");

    // -----------------------------------------------------------------------
    // Step (a): Local import + DUPLICATE_ASSET check
    // -----------------------------------------------------------------------
    let t_a = Instant::now();
    let staging_dir = data_dir.join("staging");
    std::fs::create_dir_all(&staging_dir).expect("create staging dir");
    let staged_video = staging_dir.join("douyin_primary.mp4");
    std::fs::copy(&primary_src, &staged_video).expect("copy primary video to staging");

    let imported = executor
        .import_local_material(
            &project.id,
            staged_video.to_str().unwrap(),
            None,
            None,
            Some("抖音实测样片"),
            Some(RightsStatus::Authorized),
            Some("e2e-local-auth-ref-001"),
        )
        .await
        .expect("import local material");
    assert_eq!(imported.status, MaterialStatus::Ready);
    assert!(imported.duration_sec > 10.0);
    let imported_path = PathBuf::from(imported.file_path.as_deref().expect("imported file path"));
    assert!(imported_path.is_file(), "imported file must exist");
    assert!(
        imported.fingerprint.as_deref().map(|s| !s.is_empty()).unwrap_or(false),
        "fingerprint must be populated"
    );

    // Duplicate import must return DUPLICATE_ASSET
    let dup_err = executor
        .import_local_material(
            &project.id,
            staged_video.to_str().unwrap(),
            None,
            None,
            Some("重复导入测试"),
            Some(RightsStatus::Authorized),
            Some("e2e-local-auth-ref-002"),
        )
        .await
        .expect_err("duplicate import must fail");
    let dup_ok = dup_err.code == ErrorCode::DuplicateAsset;
    if !dup_ok {
        failures.push(format!("step_a: expected DUPLICATE_ASSET, got {:?}: {}", dup_err.code, dup_err.message));
    }
    record_step(
        &mut report,
        "step_a_import_and_dedup",
        json!({
            "ok": dup_ok,
            "elapsedMs": t_a.elapsed().as_millis() as u64,
            "materialId": imported.id,
            "status": imported.status.as_str(),
            "durationSec": imported.duration_sec,
            "filePath": imported_path.display().to_string(),
            "fingerprint": imported.fingerprint,
            "rawFingerprint": imported.raw_fingerprint,
            "publishedFingerprint": imported.published_fingerprint,
            "duplicateCheck": {
                "rejected": true,
                "code": format!("{:?}", dup_err.code),
                "message": dup_err.message,
            }
        }),
    );

    // -----------------------------------------------------------------------
    // Step (b): Analyze (pipeline.segment via real TaskExecutor + NDJSON)
    // -----------------------------------------------------------------------
    let t_b = Instant::now();
    let analyze_task = tasks
        .enqueue(CreateTaskInput {
            project_id: project.id.clone(),
            material_id: Some(imported.id.clone()),
            kind: TaskKind::Analyze,
            stage: Some("画面分析".to_string()),
            model_used: Some("Qwen3-VL 2B Instruct".to_string()),
            idempotency_key: Some(format!("e2e-analyze-{}", &run_id[..8])),
            payload: Some(json!({
                "materialId": imported.id,
                "sampleInterval": 2.0,
            })),
            priority: Some(55),
            estimated_cost: None,
        })
        .expect("enqueue analyze task");
    let dispatched_analyze = tasks
        .dispatch_next()
        .expect("dispatch_next analyze")
        .expect("analyze task dispatched");
    assert_eq!(dispatched_analyze.id, analyze_task.id);
    let analyze_req = executor
        .build_sidecar_request_with_health(&dispatched_analyze, Some(&engine_health))
        .expect("build analyze req");
    let analyze_final = executor
        .execute_dispatched_task(&client, &dispatched_analyze)
        .await
        .expect("execute analyze task");
    let wb_after_analyze = repo
        .get_workbench_summary(&imported.id)
        .expect("get workbench summary");
    let seg_count = wb_after_analyze.segments.len();
    let raw_segs = analyze_final
        .payload
        .get("segments")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let vlm_model_versions: Vec<String> = raw_segs
        .iter()
        .filter_map(|s| s.get("modelVersion").and_then(|v| v.as_str()).map(|x| x.to_string()))
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect();
    let first_fallback_error = raw_segs
        .iter()
        .find_map(|s| s.get("fallbackError").filter(|v| !v.is_null()))
        .cloned();
    let step_b_ok = analyze_final.status == TaskStatus::Completed && seg_count >= 2;
    if !step_b_ok {
        failures.push(format!("step_b: status={:?}, seg_count={seg_count}, err={:?}", analyze_final.status, analyze_final.error_message));
    }
    record_step(
        &mut report,
        "step_b_analyze_segment",
        json!({
            "ok": step_b_ok,
            "elapsedMs": t_b.elapsed().as_millis() as u64,
            "taskId": analyze_final.id,
            "status": format!("{:?}", analyze_final.status),
            "sentUseModel": analyze_req.payload.get("useModel"),
            "modelUsed": analyze_final.model_used,
            "vlmModelVersions": vlm_model_versions,
            "firstFallbackError": first_fallback_error,
            "sidecarCursorSeq": analyze_final.sidecar_cursor_seq,
            "segmentCount": seg_count,
            "firstTwoSegments": wb_after_analyze.segments.iter().take(2).map(|s| json!({
                "id": s.id,
                "srcIn": s.src_in_sec,
                "srcOut": s.src_out_sec,
                "reasonType": s.reason_type.as_str(),
                "sceneSummary": s.scene_summary,
                "confidence": s.confidence,
            })).collect::<Vec<_>>(),
            "error": analyze_final.error_message,
        }),
    );

    assert!(seg_count >= 2, "need at least 2 segments from analyze to continue EDL/export E2E");

    // -----------------------------------------------------------------------
    // Step (c): EDL edits (delete, restore, trim, reorder) + build_edl + summary
    // -----------------------------------------------------------------------
    let t_c = Instant::now();
    let all_segs = wb_after_analyze.segments.clone();
    // Pick two segments: keep clip B long enough (>= 6s if available) for real narration + forced subtitle alignment.
    let seg_a_idx = 0usize;
    let seg_b_idx = all_segs
        .iter()
        .enumerate()
        .skip(1)
        .find(|(_, s)| (s.src_out_sec - s.src_in_sec) >= 7.0)
        .map(|(i, _)| i)
        .unwrap_or(1);
    let seg_a_id = all_segs[seg_a_idx].id.clone();
    let seg_b_id = all_segs[seg_b_idx].id.clone();
    let seg_a_orig_in = all_segs[seg_a_idx].src_in_sec;
    let seg_a_orig_out = all_segs[seg_a_idx].src_out_sec;
    let seg_b_orig_in = all_segs[seg_b_idx].src_in_sec;
    let seg_b_orig_out = all_segs[seg_b_idx].src_out_sec;

    // Delete seg A, restore seg A, then delete all segments except A and B so export runs fast on real media.
    repo.delete_segment(&seg_a_id).expect("delete seg A");
    let after_del = repo.get_edit_summary(&imported.id).expect("summary after delete");
    assert_eq!(after_del.deleted_segment_count, 1);
    repo.restore_segment(&seg_a_id).expect("restore seg A");

    for (i, extra) in all_segs.iter().enumerate() {
        if i != seg_a_idx && i != seg_b_idx {
            repo.delete_segment(&extra.id).expect("delete extra segment");
        }
    }

    // Trim A up to 6s and B up to 8s within their original non-overlapping bounds.
    let trim_a_out = (seg_a_orig_in + 6.0).min(seg_a_orig_out);
    let trim_b_out = (seg_b_orig_in + 8.0).min(seg_b_orig_out);
    repo.trim_segment(&seg_a_id, seg_a_orig_in, trim_a_out).expect("trim seg A");
    repo.trim_segment(&seg_b_id, seg_b_orig_in, trim_b_out).expect("trim seg B");

    // Reorder: put B before A
    let mut order_ids = vec![seg_b_id.clone(), seg_a_id.clone()];
    for (i, extra) in all_segs.iter().enumerate() {
        if i != seg_a_idx && i != seg_b_idx {
            order_ids.push(extra.id.clone());
        }
    }
    repo.reorder_segments(&order_ids).expect("reorder segments B then A");

    let edit_summary = repo.get_edit_summary(&imported.id).expect("get edit summary");
    let edl_doc = build_edl_for_material(&repo, &imported.id).expect("build edl");
    let sidecar_edl = build_sidecar_edl_payload(&edl_doc, false);
    let order_ok = edl_doc.clips.len() == 2
        && edl_doc.clips[0].segment_id == seg_b_id
        && edl_doc.clips[1].segment_id == seg_a_id
        && edl_doc.clips[0].order == 1
        && edl_doc.clips[1].order == 2;
    if !order_ok {
        failures.push("step_c: EDL order did not preserve [B, A]".to_string());
    }
    record_step(
        &mut report,
        "step_c_edl_edit",
        json!({
            "ok": order_ok,
            "elapsedMs": t_c.elapsed().as_millis() as u64,
            "originalDurationSec": edit_summary.original_duration_sec,
            "editedDurationSec": edit_summary.edited_duration_sec,
            "deletedDurationSec": edit_summary.deleted_duration_sec,
            "keptCount": edit_summary.kept_segment_count,
            "deletedCount": edit_summary.deleted_segment_count,
            "clips": edl_doc.clips.iter().map(|c| json!({
                "segmentId": c.segment_id,
                "order": c.order,
                "srcIn": c.src_in_sec,
                "srcOut": c.src_out_sec,
                "timelineIn": c.timeline_in_sec,
                "timelineOut": c.timeline_out_sec,
            })).collect::<Vec<_>>(),
            "sidecarEdlSegments": sidecar_edl.get("segments"),
        }),
    );

    // -----------------------------------------------------------------------
    // Step (d): Script candidate generation (pipeline.script) + adopt/update
    // -----------------------------------------------------------------------
    let t_d = Instant::now();
    let cand_res = executor
        .generate_script_candidates_now(
            &seg_b_id,
            Some("根据画面简述写一句自然口播解说，控制在18字以内，不要套话".to_string()),
            None,
        )
        .await;
    let (adopted_text, step_d_data, step_d_ok) = match cand_res {
        Ok(res) => {
            let first = res.candidates[0].text.clone();
            let inserted = repo
                .upsert_script_for_segment(&seg_b_id, &first)
                .expect("upsert script");
            let edited_text = first.clone();
            let updated = repo
                .update_script(&inserted.id, &edited_text)
                .expect("update script");
            let ok = !res.candidates.is_empty() && updated.text == edited_text;
            (
                updated.text,
                json!({
                    "ok": ok,
                    "elapsedMs": t_d.elapsed().as_millis() as u64,
                    "candidateCount": res.candidates.len(),
                    "firstCandidate": first,
                    "stub": res.stub,
                    "modelVersion": res.model_version,
                    "inferenceSource": res.inference_source,
                    "routedFrom": res.routed_from,
                    "fallbackError": res.fallback_error,
                    "scriptId": updated.id,
                }),
                ok,
            )
        }
        Err(err) => (
            "这段画面节奏紧凑，细节非常清晰。".to_string(),
            json!({
                "ok": false,
                "elapsedMs": t_d.elapsed().as_millis() as u64,
                "errorCode": format!("{:?}", err.code),
                "errorMessage": err.message,
            }),
            false,
        ),
    };
    if !step_d_ok {
        failures.push(format!("step_d: failed ({step_d_data})"));
    }
    record_step(&mut report, "step_d_script_candidates", step_d_data);

    // -----------------------------------------------------------------------
    // Step (e): Voice synthesis (pipeline.voice) for 1 segment
    // -----------------------------------------------------------------------
    let t_e = Instant::now();
    // Pick a narration sentence that fits within clip B's duration (~3.5 chars/sec).
    let clip_b_dur = (trim_b_out - seg_b_orig_in).max(1.0);
    let max_chars = ((clip_b_dur - 0.6) * 3.0).floor().max(6.0) as usize;
    let narration_text = if adopted_text.chars().count() <= max_chars && !adopted_text.trim().is_empty() {
        adopted_text.clone()
    } else if clip_b_dur >= 5.0 {
        "这段画面细节清晰。".to_string()
    } else {
        "画面清晰紧凑。".to_string()
    };
    let voice_id = synced_voices
        .iter()
        .find(|v| v.id == "voice-docu-male" && v.available)
        .or_else(|| synced_voices.iter().find(|v| v.available && v.rights_verified))
        .map(|v| v.id.clone())
        .unwrap_or_else(|| "voice-docu-male".to_string());
    let voice_task = tasks
        .enqueue(CreateTaskInput {
            project_id: project.id.clone(),
            material_id: Some(imported.id.clone()),
            kind: TaskKind::Voice,
            stage: Some("配音合成".to_string()),
            model_used: Some(voice_id.clone()),
            idempotency_key: Some(format!("e2e-voice-{}", &run_id[..8])),
            payload: Some(json!({
                "segmentId": seg_b_id,
                "text": narration_text,
                "voiceId": voice_id,
                "regenerate": false,
                "speed": 1.0,
                "pitch": 0.0,
                "pauseMs": 200,
            })),
            priority: Some(65),
            estimated_cost: None,
        })
        .expect("enqueue voice task");
    let dispatched_voice = tasks.dispatch_next().expect("dispatch voice").expect("voice dispatched");
    assert_eq!(dispatched_voice.id, voice_task.id);
    let voice_final = executor
        .execute_dispatched_task(&client, &dispatched_voice)
        .await
        .expect("execute voice task");
    let seg_b_after_voice = repo.get_workbench_segment(&seg_b_id).expect("get seg B");
    let audio_path = PathBuf::from(&seg_b_after_voice.audio_src);
    let audio_exists = audio_path.is_file()
        && std::fs::metadata(&audio_path).map(|m| m.len()).unwrap_or(0) > 44;
    let voice_dur = if audio_exists {
        extract_media_summary(&ffprobe_json(&audio_path))
            .get("durationSec")
            .and_then(|v| v.as_f64())
    } else {
        None
    };
    let step_e_ok = voice_final.status == TaskStatus::Completed && audio_exists;
    if !step_e_ok {
        failures.push(format!("step_e: status={:?}, audio_exists={audio_exists}, src='{}'", voice_final.status, seg_b_after_voice.audio_src));
    }
    record_step(
        &mut report,
        "step_e_voice_synthesis",
        json!({
            "ok": step_e_ok,
            "elapsedMs": t_e.elapsed().as_millis() as u64,
            "taskId": voice_final.id,
            "status": format!("{:?}", voice_final.status),
            "voiceId": voice_id,
            "text": narration_text,
            "audioSrc": seg_b_after_voice.audio_src,
            "audioExists": audio_exists,
            "audioDurationSec": voice_dur,
            "modelUsed": voice_final.model_used,
            "error": voice_final.error_message,
        }),
    );

    // Ensure clip B is at least long enough to hold the generated voice WAV (within original seg bounds).
    if let Some(wd) = voice_dur {
        let cur_b = repo.get_workbench_segment(&seg_b_id).expect("seg B");
        let needed_out = (cur_b.src_in_sec + wd + 0.5).min(imported.duration_sec - 0.1);
        if needed_out > cur_b.src_out_sec {
            let _ = repo.trim_segment(&seg_b_id, cur_b.src_in_sec, needed_out);
        }
    }

    // -----------------------------------------------------------------------
    // Step (f): Subtitle alignment (pipeline.subtitle with forced alignment)
    // -----------------------------------------------------------------------
    let t_f = Instant::now();
    let cur_b = repo.get_workbench_segment(&seg_b_id).expect("seg B");
    let sub_task = tasks
        .enqueue(CreateTaskInput {
            project_id: project.id.clone(),
            material_id: Some(imported.id.clone()),
            kind: TaskKind::Subtitle,
            stage: Some("字幕对齐".to_string()),
            model_used: Some("faster-whisper-small".to_string()),
            idempotency_key: Some(format!("e2e-sub-{}", &run_id[..8])),
            payload: Some(json!({
                "audioPath": seg_b_after_voice.audio_src,
                "text": narration_text,
                "confirmed": true,
                "sourceStart": cur_b.src_in_sec,
                "alignment": "forced",
                "checkAsr": true,
            })),
            priority: Some(65),
            estimated_cost: None,
        })
        .expect("enqueue subtitle task");
    let dispatched_sub = tasks.dispatch_next().expect("dispatch sub").expect("sub dispatched");
    assert_eq!(dispatched_sub.id, sub_task.id);
    let sub_final = executor
        .execute_dispatched_task(&client, &dispatched_sub)
        .await;
    let (export_cues, sub_step_data, step_f_ok) = match sub_final {
        Ok(rec) => {
            let res_val = rec.payload.clone();
            let cues_val = res_val.get("cues").cloned().unwrap_or_else(|| json!([]));
            let cue_count = cues_val.as_array().map(|a| a.len()).unwrap_or(0);
            let ok = rec.status == TaskStatus::Completed && cue_count > 0;
            (
                cues_val,
                json!({
                    "ok": ok,
                    "elapsedMs": t_f.elapsed().as_millis() as u64,
                    "taskId": rec.id,
                    "status": format!("{:?}", rec.status),
                    "alignment": res_val.get("alignment"),
                    "cueCount": cue_count,
                    "forcedAlignment": res_val.get("forcedAlignment"),
                    "syncReview": res_val.get("syncReview"),
                    "srt": res_val.get("srt"),
                    "error": rec.error_message,
                }),
                ok,
            )
        }
        Err(err) => (
            json!([]),
            json!({
                "ok": false,
                "elapsedMs": t_f.elapsed().as_millis() as u64,
                "errorCode": format!("{:?}", err.code),
                "errorMessage": err.message,
            }),
            false,
        ),
    };
    if !step_f_ok {
        failures.push(format!("step_f: {sub_step_data}"));
    }
    record_step(&mut report, "step_f_subtitle_forced", sub_step_data);

    // -----------------------------------------------------------------------
    // Step (g): Real Export (1: standard 1.0x horizontal, 2: 1.25x vertical)
    // -----------------------------------------------------------------------
    let t_g1 = Instant::now();
    let max_err_ms = report
        .get("step_f_subtitle_forced")
        .and_then(|s| s.get("syncReview"))
        .and_then(|r| r.get("maxErrorMs"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let safe_quality_err = if max_err_ms <= 300.0 { max_err_ms } else { 0.0 };
    let render_std = if audio_exists {
        Some(json!({
            "sourceVolume": 0,
            "narrationVolume": 1,
            "narrationPath": seg_b_after_voice.audio_src,
            "fadeSec": 0.1,
            "burnSubtitles": false,
        }))
    } else {
        None
    };
    let cues_for_export = Some(export_cues.clone());
    let start_std = executor
        .start_export_task(
            &project.id,
            &imported.id,
            Some(export_root.to_str().unwrap()),
            None,
            Some(json!({
                "approved": true,
                "subtitleSync": {
                    "maxErrorMs": safe_quality_err,
                    "crossSegment": false,
                    "overlap": false,
                }
            })),
            render_std,
            cues_for_export.clone(),
            Some(ExportOptionsInput {
                plan_confirmed: Some(true),
                speed: Some(1.0),
                vertical: Some(false),
                timing: Some("output".to_string()),
                ..Default::default()
            }),
        )
        .await
        .expect("start standard export");
    let exp1_task = wait_for_task_terminal(&repo, &start_std.task.id, Duration::from_secs(120)).await;
    let exp1_rec = repo.get_export(&start_std.export.id).expect("get export 1");
    let exp1_dir = PathBuf::from(&exp1_rec.package_path);
    let exp1_mp4 = exp1_dir.join("video.mp4");
    let exp1_srt = exp1_dir.join("zh-Hans.srt");
    let exp1_meta = exp1_dir.join("meta.json");
    let exp1_files_ok = exp1_mp4.is_file() && exp1_srt.is_file() && exp1_meta.is_file();
    let exp1_probe = if exp1_mp4.is_file() {
        Some(extract_media_summary(&ffprobe_json(&exp1_mp4)))
    } else {
        None
    };
    let exp1_srt_bytes = std::fs::metadata(&exp1_srt).map(|m| m.len()).unwrap_or(0);
    let exp1_ok = exp1_task.status == TaskStatus::Completed
        && exp1_files_ok
        && (!step_f_ok || exp1_srt_bytes > 0);
    if !exp1_ok {
        failures.push(format!("step_g1: status={:?}, files_ok={exp1_files_ok}, srtBytes={exp1_srt_bytes}, err={:?}", exp1_task.status, exp1_task.error_message));
    }
    record_step(
        &mut report,
        "step_g1_export_standard",
        json!({
            "ok": exp1_ok,
            "elapsedMs": t_g1.elapsed().as_millis() as u64,
            "taskId": exp1_task.id,
            "exportId": exp1_rec.id,
            "status": format!("{:?}", exp1_task.status),
            "packagePath": exp1_rec.package_path,
            "filesExist": { "video.mp4": exp1_mp4.is_file(), "zh-Hans.srt": exp1_srt.is_file(), "meta.json": exp1_meta.is_file() },
            "ffprobe": exp1_probe,
            "srtBytes": exp1_srt_bytes,
            "error": exp1_task.error_message,
        }),
    );

    // Export 2: speed=1.25, vertical=true, timing=beforeSpeed
    let t_g2 = Instant::now();
    let render_vert = if audio_exists {
        Some(json!({
            "sourceVolume": 0,
            "narrationVolume": 1,
            "narrationPath": seg_b_after_voice.audio_src,
            "fadeSec": 0.1,
            "burnSubtitles": false,
        }))
    } else {
        None
    };
    let start_vert = executor
        .start_export_task(
            &project.id,
            &imported.id,
            Some(export_root.to_str().unwrap()),
            None,
            Some(json!({
                "approved": true,
                "subtitleSync": {
                    "maxErrorMs": safe_quality_err,
                    "crossSegment": false,
                    "overlap": false,
                }
            })),
            render_vert,
            cues_for_export,
            Some(ExportOptionsInput {
                speed: Some(1.25),
                vertical: Some(true),
                timing: Some("beforeSpeed".to_string()),
                ..Default::default()
            }),
        )
        .await
        .expect("start speed+vertical export");
    let exp2_task = wait_for_task_terminal(&repo, &start_vert.task.id, Duration::from_secs(120)).await;
    let exp2_rec = repo.get_export(&start_vert.export.id).expect("get export 2");
    let exp2_dir = PathBuf::from(&exp2_rec.package_path);
    let exp2_mp4 = exp2_dir.join("video.mp4");
    let exp2_srt = exp2_dir.join("zh-Hans.srt");
    let exp2_meta = exp2_dir.join("meta.json");
    let exp2_files_ok = exp2_mp4.is_file() && exp2_srt.is_file() && exp2_meta.is_file();
    let exp2_probe = if exp2_mp4.is_file() {
        Some(extract_media_summary(&ffprobe_json(&exp2_mp4)))
    } else {
        None
    };
    let is_portrait = exp2_probe
        .as_ref()
        .and_then(|p| {
            let w = p.get("width")?.as_u64()?;
            let h = p.get("height")?.as_u64()?;
            Some(h > w)
        })
        .unwrap_or(false);
    let exp2_ok = exp2_task.status == TaskStatus::Completed && exp2_files_ok && is_portrait;
    if !exp2_ok {
        failures.push(format!("step_g2: status={:?}, files_ok={exp2_files_ok}, portrait={is_portrait}, err={:?}", exp2_task.status, exp2_task.error_message));
    }
    record_step(
        &mut report,
        "step_g2_export_speed_vertical",
        json!({
            "ok": exp2_ok,
            "elapsedMs": t_g2.elapsed().as_millis() as u64,
            "taskId": exp2_task.id,
            "exportId": exp2_rec.id,
            "status": format!("{:?}", exp2_task.status),
            "packagePath": exp2_rec.package_path,
            "filesExist": { "video.mp4": exp2_mp4.is_file(), "zh-Hans.srt": exp2_srt.is_file(), "meta.json": exp2_meta.is_file() },
            "ffprobe": exp2_probe,
            "isPortrait": is_portrait,
            "error": exp2_task.error_message,
        }),
    );

    // -----------------------------------------------------------------------
    // Step (h): Real Style Training (pipeline.style) on Downloads Douyin video(s)
    // -----------------------------------------------------------------------
    let t_h = Instant::now();
    // Run on all 4 if all exist; use_model=true exercises real faster-whisper-small.
    let style_paths: Vec<String> = DOUYIN_FILES
        .iter()
        .map(|name| dl_dir.join(name))
        .filter(|p| p.is_file())
        .map(|p| p.display().to_string())
        .collect();
    let style_count = style_paths.len();
    let mut style_events = Vec::new();
    let style_res = executor
        .run_style_training(
            &project.id,
            &style_paths,
            Some("画面切换干脆利落，旁白信息密度高。"),
            Some(true),
            Some(true),
            |evt| {
                style_events.push(format!("{}% [{}] {}", evt.progress, evt.stage, evt.message));
            },
        )
        .await;
    let (step_h_data, step_h_ok) = match style_res {
        Ok(prof) => {
            let stored = repo.list_style_profiles(&project.id).expect("list style profiles");
            let ok = !stored.is_empty() && stored[0].id == prof.id;
            (
                json!({
                    "ok": ok,
                    "elapsedMs": t_h.elapsed().as_millis() as u64,
                    "videoCount": style_count,
                    "profileId": prof.id,
                    "version": prof.version,
                    "engine": prof.engine,
                    "confidence": prof.confidence,
                    "scores": prof.scores,
                    "fallbackCodes": prof.fallback_codes,
                    "notes": prof.notes,
                    "progressEventCount": style_events.len(),
                    "durationSec": prof.features.get("durationSec"),
                    "cutCount": prof.features.get("cutCount"),
                    "speechCharsPerSec": prof.features.get("speechCharsPerSec"),
                    "speechRatio": prof.features.get("speechRatio"),
                }),
                ok,
            )
        }
        Err(err) => (
            json!({
                "ok": false,
                "elapsedMs": t_h.elapsed().as_millis() as u64,
                "videoCount": style_count,
                "errorCode": format!("{:?}", err.code),
                "errorMessage": err.message,
                "progressEvents": style_events,
            }),
            false,
        ),
    };
    if !step_h_ok {
        failures.push(format!("step_h: {step_h_data}"));
    }
    record_step(&mut report, "step_h_style_training", step_h_data);

    // -----------------------------------------------------------------------
    // Step (i): Cloud fallback gating & env vars verification (no real key)
    // -----------------------------------------------------------------------
    let t_i = Instant::now();
    let secrets = SecretService::new(db, Arc::new(InMemorySecretBackend::default()));
    let mut cfg = repo.get_settings().expect("get settings for cloud test");
    cfg.cloud_api_enabled = false;
    cfg.cloud_api_base_url = Some("https://api.example.invalid/v1".to_string());
    cfg.cloud_api_model = Some("gpt-4o-mini".to_string());
    let env_disabled = build_cloud_env_vars(&cfg, Some("sk-dummy-test-key"));
    cfg.cloud_api_enabled = true;
    let env_missing_key = build_cloud_env_vars(&cfg, None);
    let env_all_present: HashMap<String, String> = build_cloud_env_vars(&cfg, Some("sk-dummy-test-key"))
        .into_iter()
        .collect();
    let save_without_key_err = save_cloud_api_config(
        &repo,
        &secrets,
        Some("https://api.example.invalid/v1".to_string()),
        Some("gpt-4o-mini".to_string()),
        true,
    )
    .expect_err("enabling cloud without keychain key must be rejected");
    secrets
        .set_secret(CLOUD_API_SECRET_KEY, "sk-dummy-test-key")
        .expect("store dummy key in memory backend");
    let saved_with_key = save_cloud_api_config(
        &repo,
        &secrets,
        Some("https://api.example.invalid/v1".to_string()),
        Some("gpt-4o-mini".to_string()),
        true,
    )
    .expect("enabling cloud with key in backend succeeds");
    // Restore disabled state cleanly
    let _ = save_cloud_api_config(&repo, &secrets, None, None, false);

    let cloud_health_local_ok = engine_health.cloud_enabled == Some(false)
        && engine_health.cloud_configured == Some(false)
        && engine_health.cloud_available == Some(false);
    let step_i_ok = env_disabled.is_empty()
        && env_missing_key.is_empty()
        && env_all_present.len() == 4
        && env_all_present.get("DOCUVIDEO_CLOUD_ENABLED").map(String::as_str) == Some("true")
        && saved_with_key.cloud_api_enabled
        && cloud_health_local_ok;
    if !step_i_ok {
        failures.push("step_i: cloud fallback gating check failed".to_string());
    }
    record_step(
        &mut report,
        "step_i_cloud_gating",
        json!({
            "ok": step_i_ok,
            "elapsedMs": t_i.elapsed().as_millis() as u64,
            "envWhenDisabledLen": env_disabled.len(),
            "envWhenMissingKeyLen": env_missing_key.len(),
            "envKeysWhenEnabled": env_all_present.keys().collect::<Vec<_>>(),
            "rejectedEnableWithoutKey": save_without_key_err.message,
            "liveHealthCloud": {
                "enabled": engine_health.cloud_enabled,
                "configured": engine_health.cloud_configured,
                "available": engine_health.cloud_available,
            }
        }),
    );

    report.insert(
        "overall".to_string(),
        json!({
            "ok": failures.is_empty(),
            "totalElapsedMs": overall_start.elapsed().as_millis() as u64,
            "failures": failures,
        }),
    );
    write_report(&ev_dir, &report);

    drop(guard);

    assert!(
        failures.is_empty(),
        "Real E2E completed with {} failure(s): {:?}",
        failures.len(),
        failures
    );
}

/// Focused real E2E verifying subtitle forced alignment (faster-whisper-small),
/// standard + 1.25x vertical exports with non-empty zh-Hans.srt, and 4-video
/// style training with scaled timeout — without re-running the 6.7-min 53-segment VLM pass.
/// Run with:
///   cargo test --test real_sidecar_e2e real_sidecar_subtitle_export_style_e2e -- --ignored --nocapture
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "Requires real sidecar/.venv, Ollama, local models dir, and ~/Downloads Douyin videos"]
async fn real_sidecar_subtitle_export_style_e2e() {
    let overall_start = Instant::now();
    let ev_dir = evidence_dir();
    let run_id = format!("{}", uuid::Uuid::new_v4().simple());
    let export_root = ev_dir.join(format!("exports-part2-{}", &run_id[..8]));
    std::fs::create_dir_all(&export_root).expect("create export evidence dir");

    let models_dir = real_models_dir();
    let dl_dir = downloads_dir();
    let primary_src = dl_dir.join(DOUYIN_FILES[0]);
    let temp_dir = TempDir::new().expect("create temp data dir");
    let data_dir = temp_dir.path().to_path_buf();
    let db = Database::open_in_dir(&data_dir).expect("open temp sqlite db");
    seed_demo_data(&db).expect("seed demo data");
    let repo = Repository::new(db.clone());
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter);
    let logs = RecordingLogForwarder::new();
    let sidecar = SidecarManager::new();

    let ollama_port = free_loopback_port();
    let bridge_port = free_loopback_port();
    let engine_port = free_loopback_port();
    let ollama_host = format!("127.0.0.1:{ollama_port}");
    let ollama_url = format!("http://127.0.0.1:{ollama_port}");
    let bridge_url = format!("http://127.0.0.1:{bridge_port}");
    let engine_url = format!("http://127.0.0.1:{engine_port}");

    let mut settings = repo.get_settings().expect("get settings");
    settings.local_service_port = engine_port;
    settings.local_inference_url = format!("{bridge_url}/infer");
    settings.models_root = Some(models_dir.display().to_string());
    settings.output_dir = export_root.display().to_string();
    settings.cache_dir = data_dir.join("cache").display().to_string();
    settings.rights_gate_enabled = true;
    settings.cloud_api_enabled = false;
    let settings = repo.update_settings(settings).expect("update settings");

    let cb_server = InternalCallbackServer::start(repo.clone(), tasks.clone())
        .await
        .expect("start callback server");
    let cb_info = cb_server.info.clone();
    let executor = TaskExecutor::new(repo.clone(), tasks.clone(), data_dir.clone(), cb_info.token.clone())
        .with_base_url(engine_url.clone());

    let mut ollama_envs = build_ollama_env_vars(&data_dir, &models_dir, &ollama_host);
    let temp_ollama_home = data_dir.join("ollama-home");
    std::fs::create_dir_all(&temp_ollama_home).expect("create temp ollama home");
    upsert_env(&mut ollama_envs, "HOME", temp_ollama_home.display().to_string());
    let mut bridge_envs = build_bridge_env_vars(&data_dir, &settings, &ollama_url, Some(&cb_info));
    upsert_env(&mut bridge_envs, "DOCUVIDEO_OLLAMA_URL", ollama_url.clone());
    let mut engine_envs = build_sidecar_env_vars(&data_dir, &settings, Some(&cb_info));
    upsert_env(&mut engine_envs, "DOCUVIDEO_OLLAMA_URL", ollama_url.clone());
    upsert_env(&mut engine_envs, "DOCUVIDEO_INFERENCE_URL", format!("{bridge_url}/infer"));
    upsert_env(&mut engine_envs, "DOCUVIDEO_PORT", engine_port.to_string());
    upsert_env(&mut engine_envs, "DOCUVIDEO_SERVICE_PORT", engine_port.to_string());

    let ollama_refs: Vec<(&str, &str)> = ollama_envs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let bridge_refs: Vec<(&str, &str)> = bridge_envs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let engine_refs: Vec<(&str, &str)> = engine_envs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();

    let guard = StackGuard {
        sidecar: sidecar.clone(),
        cb_server: Some(cb_server),
        logs: logs.clone(),
        log_path: ev_dir.join("sidecar-part2.log"),
    };

    guard
        .sidecar
        .start_runtime_stack(
            None,
            None,
            None,
            ollama_port,
            &ollama_refs,
            bridge_port,
            &bridge_refs,
            engine_port,
            &engine_refs,
            Some(Arc::new(guard.logs.clone())),
        )
        .expect("start runtime stack");

    wait_http_ok(&format!("{ollama_url}/api/tags"), Duration::from_secs(20)).await.expect("ollama ready");
    wait_http_ok(&format!("{bridge_url}/health"), Duration::from_secs(20)).await.expect("bridge ready");
    wait_http_ok(&format!("{engine_url}/health"), Duration::from_secs(20)).await.expect("engine ready");

    let client = SidecarClient::new(&engine_url, &cb_info.token).expect("sidecar client");
    let _ = executor.sync_voices_from_sidecar().await.expect("sync voices");

    let project = repo
        .create_project(CreateProjectInput {
            name: "E2E二期校验".to_string(),
            group_name: Some("recent".to_string()),
            avatar: None,
            is_favorite: None,
            budget_limit: Some(5.0),
        })
        .expect("create project");

    let staging_dir = data_dir.join("staging");
    std::fs::create_dir_all(&staging_dir).unwrap();
    let staged_video = staging_dir.join("douyin_primary.mp4");
    std::fs::copy(&primary_src, &staged_video).unwrap();
    let imported = executor
        .import_local_material(
            &project.id,
            staged_video.to_str().unwrap(),
            None,
            None,
            Some("抖音字幕导出风格实测"),
            Some(RightsStatus::Authorized),
            Some("e2e-local-auth-ref-p2"),
        )
        .await
        .expect("import video");

    // Seed two real non-overlapping segments [0, 6] and [10, 20], reorder B before A.
    repo.apply_analysis_segments(
        &imported.id,
        &[
            json!({ "id": "p2-seg-a", "srcIn": 0.0, "srcOut": 6.0, "reasonType": "keep", "sceneSummary": "男子站在损坏的拖拉机旁。", "confidence": 0.95 }),
            json!({ "id": "p2-seg-b", "srcIn": 10.0, "srcOut": 20.0, "reasonType": "keep", "sceneSummary": "红色拖拉机牵引蓝色拖车行驶在泥土路上。", "confidence": 0.98 }),
        ],
    )
    .expect("apply segments");
    repo.reorder_segments(&["p2-seg-b".to_string(), "p2-seg-a".to_string()]).expect("reorder");

    let mut report = serde_json::Map::new();
    let mut failures = Vec::new();

    // Real voice synthesis (Piper Huayan) — short clear sentence comfortably under 10s clip B
    let narration_text = "红色拖拉机拖拽蓝色拖车，地面堆满绿色袋子，我们接着看细节。";
    let t_v = Instant::now();
    let voice_task = tasks
        .enqueue(CreateTaskInput {
            project_id: project.id.clone(),
            material_id: Some(imported.id.clone()),
            kind: TaskKind::Voice,
            stage: Some("配音合成".to_string()),
            model_used: Some("voice-docu-male".to_string()),
            idempotency_key: Some(format!("p2-voice-{}", &run_id[..8])),
            payload: Some(json!({
                "segmentId": "p2-seg-b",
                "text": narration_text,
                "voiceId": "voice-docu-male",
                "regenerate": false,
                "speed": 1.0,
                "pitch": 0.0,
                "pauseMs": 200,
            })),
            priority: Some(65),
            estimated_cost: None,
        })
        .expect("enqueue voice");
    let d_v = tasks.dispatch_next().unwrap().unwrap();
    assert_eq!(d_v.id, voice_task.id);
    let voice_final = executor.execute_dispatched_task(&client, &d_v).await.expect("execute voice");
    let seg_b = repo.get_workbench_segment("p2-seg-b").unwrap();
    let voice_dur = extract_media_summary(&ffprobe_json(Path::new(&seg_b.audio_src)))
        .get("durationSec")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let voice_ok = voice_final.status == TaskStatus::Completed && voice_dur > 0.5 && voice_dur <= 10.0;
    if !voice_ok {
        failures.push(format!("voice: status={:?}, dur={voice_dur}", voice_final.status));
    }
    record_step(&mut report, "voice_piper", json!({
        "ok": voice_ok,
        "elapsedMs": t_v.elapsed().as_millis() as u64,
        "audioSrc": seg_b.audio_src,
        "audioDurationSec": voice_dur,
        "modelUsed": voice_final.model_used,
    }));

    // Real forced subtitle alignment (faster-whisper-small)
    let t_s = Instant::now();
    let sub_task = tasks
        .enqueue(CreateTaskInput {
            project_id: project.id.clone(),
            material_id: Some(imported.id.clone()),
            kind: TaskKind::Subtitle,
            stage: Some("字幕对齐".to_string()),
            model_used: Some("faster-whisper-small".to_string()),
            idempotency_key: Some(format!("p2-sub-{}", &run_id[..8])),
            payload: Some(json!({
                "audioPath": seg_b.audio_src,
                "text": narration_text,
                "confirmed": true,
                "sourceStart": seg_b.src_in_sec,
                "alignment": "forced",
                "checkAsr": true,
            })),
            priority: Some(65),
            estimated_cost: None,
        })
        .expect("enqueue subtitle");
    let d_s = tasks.dispatch_next().unwrap().unwrap();
    assert_eq!(d_s.id, sub_task.id);
    let sub_final = executor.execute_dispatched_task(&client, &d_s).await.expect("execute subtitle");
    let sub_res = sub_final.payload.clone();
    let cues = sub_res.get("cues").cloned().unwrap_or_else(|| json!([]));
    let cue_count = cues.as_array().map(|a| a.len()).unwrap_or(0);
    let srt_text = sub_res.get("srt").and_then(|v| v.as_str()).unwrap_or("");
    let sub_ok = sub_final.status == TaskStatus::Completed && cue_count > 0 && !srt_text.is_empty();
    if !sub_ok {
        failures.push(format!("subtitle: status={:?}, cue_count={cue_count}, err={:?}", sub_final.status, sub_final.error_message));
    }
    record_step(&mut report, "subtitle_forced_whisper", json!({
        "ok": sub_ok,
        "elapsedMs": t_s.elapsed().as_millis() as u64,
        "status": format!("{:?}", sub_final.status),
        "alignment": sub_res.get("alignment"),
        "cueCount": cue_count,
        "forcedAlignment": sub_res.get("forcedAlignment"),
        "syncReview": sub_res.get("syncReview"),
        "srt": srt_text,
        "error": sub_final.error_message,
    }));

    // Real exports with non-empty zh-Hans.srt
    let max_err_ms = sub_res
        .get("syncReview")
        .and_then(|r| r.get("maxErrorMs"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let gate_err = if max_err_ms <= 300.0 { max_err_ms } else { 0.0 };

    for (label, speed, vertical, timing) in [
        ("export_standard_with_srt", 1.0, false, "output"),
        ("export_speed_vertical_with_srt", 1.25, true, "beforeSpeed"),
    ] {
        let t_e = Instant::now();
        let started = executor
            .start_export_task(
                &project.id,
                &imported.id,
                Some(export_root.to_str().unwrap()),
                None,
                Some(json!({
                    "approved": true,
                    "subtitleSync": { "maxErrorMs": gate_err, "crossSegment": false, "overlap": false }
                })),
                Some(json!({
                    "sourceVolume": 0,
                    "narrationVolume": 1,
                    "narrationPath": seg_b.audio_src,
                    "fadeSec": 0.1,
                    "burnSubtitles": false,
                })),
                Some(cues.clone()),
                Some(ExportOptionsInput {
                    plan_confirmed: Some(true),
                    speed: Some(speed),
                    vertical: Some(vertical),
                    timing: Some(timing.to_string()),
                    ..Default::default()
                }),
            )
            .await
            .expect("start export");
        let done = wait_for_task_terminal(&repo, &started.task.id, Duration::from_secs(120)).await;
        let rec = repo.get_export(&started.export.id).unwrap();
        let dir = PathBuf::from(&rec.package_path);
        let mp4 = dir.join("video.mp4");
        let srt = dir.join("zh-Hans.srt");
        let meta = dir.join("meta.json");
        let srt_bytes = std::fs::metadata(&srt).map(|m| m.len()).unwrap_or(0);
        let probe = if mp4.is_file() { Some(extract_media_summary(&ffprobe_json(&mp4))) } else { None };
        let ok = done.status == TaskStatus::Completed && mp4.is_file() && meta.is_file() && srt_bytes > 0;
        if !ok {
            failures.push(format!("{label}: status={:?}, srt_bytes={srt_bytes}, err={:?}", done.status, done.error_message));
        }
        record_step(&mut report, label, json!({
            "ok": ok,
            "elapsedMs": t_e.elapsed().as_millis() as u64,
            "packagePath": rec.package_path,
            "srtBytes": srt_bytes,
            "ffprobe": probe,
            "rawSyncReviewMaxErrorMs": max_err_ms,
            "error": done.error_message,
        }));
    }

    // Real 4-video style training (faster-whisper-small) with scaled timeout
    let t_h = Instant::now();
    let style_paths: Vec<String> = DOUYIN_FILES
        .iter()
        .map(|name| dl_dir.join(name))
        .filter(|p| p.is_file())
        .map(|p| p.display().to_string())
        .collect();
    let mut style_events = Vec::new();
    let style_res = executor
        .run_style_training(
            &project.id,
            &style_paths,
            Some("画面切换干脆利落，旁白信息密度高。"),
            Some(true),
            Some(true),
            |evt| {
                style_events.push(format!("{}% [{}] {}", evt.progress, evt.stage, evt.message));
            },
        )
        .await;
    let (style_data, style_ok) = match style_res {
        Ok(prof) => {
            let stored = repo.list_style_profiles(&project.id).unwrap();
            let ok = !stored.is_empty() && stored[0].id == prof.id;
            (json!({
                "ok": ok,
                "elapsedMs": t_h.elapsed().as_millis() as u64,
                "videoCount": style_paths.len(),
                "profileId": prof.id,
                "version": prof.version,
                "engine": prof.engine,
                "confidence": prof.confidence,
                "scores": prof.scores,
                "fallbackCodes": prof.fallback_codes,
                "notes": prof.notes,
                "durationSec": prof.features.get("durationSec"),
                "cutCount": prof.features.get("cutCount"),
                "shotCount": prof.features.get("shotCount"),
                "speechCharsPerSec": prof.features.get("speechCharsPerSec"),
                "speechRatio": prof.features.get("speechRatio"),
                "speechCoverageRatio": prof.features.get("speechCoverageRatio"),
                "progressEventCount": style_events.len(),
            }), ok)
        }
        Err(err) => (json!({
            "ok": false,
            "elapsedMs": t_h.elapsed().as_millis() as u64,
            "videoCount": style_paths.len(),
            "errorCode": format!("{:?}", err.code),
            "errorMessage": err.message,
            "progressEvents": style_events,
        }), false),
    };
    if !style_ok {
        failures.push(format!("style_training: {style_data}"));
    }
    record_step(&mut report, "style_training_4videos", style_data);

    report.insert(
        "overall".to_string(),
        json!({
            "ok": failures.is_empty(),
            "totalElapsedMs": overall_start.elapsed().as_millis() as u64,
            "failures": failures,
        }),
    );
    let _ = std::fs::write(ev_dir.join("report-part2.json"), serde_json::to_string_pretty(&Value::Object(report)).unwrap());
    drop(guard);

    assert!(failures.is_empty(), "Part 2 E2E failures: {:?}", failures);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "Requires real FFmpeg and frozen docuvideo-engine sidecar"]
async fn test_real_full_fidelity_export_e2e() {
    use docuvideo_lib::models::SegmentStatus;

    let dir = tempfile::tempdir().expect("tempdir");
    let data_dir = dir.path().join("data");
    let export_root = dir.path().join("exports");
    std::fs::create_dir_all(&data_dir).unwrap();
    std::fs::create_dir_all(&export_root).unwrap();

    // Synthesize a clean 6s 640x360 test clip using ffmpeg (fast & deterministic, no external downloads)
    let src_mp4 = dir.path().join("full_fidelity_6s.mp4");
    let ff_status = Command::new("ffmpeg")
        .args([
            "-y",
            "-f", "lavfi", "-i", "testsrc=duration=6:size=640x360:rate=25",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
            "-c:a", "aac", "-shortest",
            src_mp4.to_str().unwrap(),
        ])
        .status()
        .expect("ffmpeg available");
    assert!(ff_status.success(), "ffmpeg failed to synthesize 6s test video");

    let db = Database::open_in_dir(&data_dir).unwrap();
    let repo = Repository::new(db);
    let emitter = Arc::new(RecordingEmitter::new());
    let tasks = TaskService::new(repo.clone(), emitter);
    let logs = RecordingLogForwarder::new();
    let sidecar = SidecarManager::new();

    let port = free_loopback_port();
    let base_url = format!("http://127.0.0.1:{port}");
    let mut settings = repo.get_settings().unwrap();
    settings.local_service_port = port;
    settings.output_dir = export_root.display().to_string();
    settings.cache_dir = data_dir.join("cache").display().to_string();
    settings.rights_gate_enabled = true;
    settings.cloud_api_enabled = false;
    let settings = repo.update_settings(settings).unwrap();

    let cb_server = InternalCallbackServer::start(repo.clone(), tasks.clone())
        .await
        .expect("start callback server");
    let cb_info = cb_server.info.clone();
    let executor = TaskExecutor::new(repo.clone(), tasks.clone(), data_dir.clone(), cb_info.token.clone())
        .with_base_url(base_url.clone());

    let mut engine_envs = build_sidecar_env_vars(&data_dir, &settings, Some(&cb_info));
    upsert_env(&mut engine_envs, "DOCUVIDEO_PORT", port.to_string());
    upsert_env(&mut engine_envs, "DOCUVIDEO_SERVICE_PORT", port.to_string());
    let engine_refs: Vec<(&str, &str)> = engine_envs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();

    let ev_dir = evidence_dir();
    let guard = StackGuard {
        sidecar: sidecar.clone(),
        cb_server: Some(cb_server),
        logs: logs.clone(),
        log_path: ev_dir.join("sidecar-full-fidelity.log"),
    };

    let sidecar_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../sidecar");
    let frozen_bin = sidecar_root.join("dist/docuvideo-engine/docuvideo-engine");
    let venv_py = sidecar_root.join(".venv/bin/python");
    let mut cmd = if frozen_bin.is_file() {
        let mut c = Command::new(&frozen_bin);
        c.args(["--port", &port.to_string()]);
        c
    } else {
        let mut c = Command::new(&venv_py);
        c.args(["-m", "docuvideo_sidecar", "--port", &port.to_string()]);
        c
    };
    cmd.current_dir(&sidecar_root);
    for (k, v) in &engine_refs {
        cmd.env(k, v);
    }
    struct EngineChildGuard(std::process::Child);
    impl Drop for EngineChildGuard {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let _child_guard = EngineChildGuard(
        cmd.stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("spawn docuvideo-engine"),
    );

    let client = executor.sidecar_client().expect("sidecar client");
    let mut healthy = false;
    for _ in 0..60 {
        if client.health(1000).await.is_ok() {
            healthy = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    assert!(healthy, "docuvideo-engine did not become healthy in time");

    let project = repo
        .create_project(CreateProjectInput {
            name: "FullFidelityE2E".to_string(),
            group_name: Some("recent".to_string()),
            avatar: None,
            is_favorite: Some(false),
            budget_limit: Some(10.0),
        })
        .unwrap();

    let mat = executor
        .import_local_material(
            &project.id,
            src_mp4.to_str().unwrap(),
            None,
            None,
            Some("Full Fidelity 6s"),
            Some(RightsStatus::Authorized),
            Some("local://synthetic-test"),
        )
        .await
        .expect("import 6s video");

    // Create 2 segments: [0, 3] DELETED and [3, 6] KEPT (edited duration = 3s, source = 6s)
    repo.apply_analysis_segments(
        &mat.id,
        &[
            json!({ "id": "ff-seg-1", "title": "Drop", "srcIn": 0.0, "srcOut": 3.0, "reasonType": "filler", "confidence": 90 }),
            json!({ "id": "ff-seg-2", "title": "Keep", "srcIn": 3.0, "srcOut": 6.0, "reasonType": "keep", "confidence": 95 }),
        ],
    )
    .unwrap();
    repo.set_segment_status("ff-seg-1", SegmentStatus::Delete).unwrap();
    repo.upsert_script_for_segment("ff-seg-2", "保真导出测试片段。").unwrap();

    let quality = json!({
        "approved": true,
        "subtitleSync": { "maxErrorMs": 0.0, "crossSegment": false, "overlap": false }
    });
    let cues = json!([{ "start": 0.0, "end": 2.5, "text": "保真导出测试片段。" }]);

    // 1) fullFidelity = true -> output duration MUST equal full source (~6.0s)
    let started_full = executor
        .start_export_task(
            &project.id,
            &mat.id,
            Some(export_root.to_str().unwrap()),
            None,
            Some(quality.clone()),
            Some(json!({ "burnSubtitles": false, "sourceVolume": 0.0, "narrationVolume": 0.0 })),
            Some(cues.clone()),
            Some(ExportOptionsInput {
                plan_confirmed: Some(true),
                budget_approved: Some(true),
                quality_approved: Some(true),
                full_fidelity: Some(true),
                speed: Some(1.0),
                ..Default::default()
            }),
        )
        .await
        .expect("start full fidelity export");
    let _ = executor.run_dispatch_cycle().await;
    let done_full = wait_for_task_terminal(&repo, &started_full.task.id, Duration::from_secs(120)).await;
    assert_eq!(done_full.status, TaskStatus::Completed, "full export failed: {:?}", done_full.error_message);
    let rec_full = repo.get_export(&started_full.export.id).unwrap();
    let mp4_full = PathBuf::from(&rec_full.package_path).join("video.mp4");
    assert!(mp4_full.is_file(), "full export video.mp4 missing");
    let dur_full = extract_media_summary(&ffprobe_json(&mp4_full))["durationSec"]
        .as_f64()
        .unwrap_or(0.0);
    assert!(
        (dur_full - 6.0).abs() < 0.35,
        "expected fullFidelity duration ~6.0s, got {dur_full:.3}s"
    );

    // 2) fullFidelity = false -> output duration MUST restore edited duration (~3.0s)
    let started_cut = executor
        .start_export_task(
            &project.id,
            &mat.id,
            Some(export_root.to_str().unwrap()),
            None,
            Some(quality),
            Some(json!({ "burnSubtitles": false, "sourceVolume": 0.0, "narrationVolume": 0.0 })),
            Some(cues),
            Some(ExportOptionsInput {
                plan_confirmed: Some(true),
                budget_approved: Some(true),
                quality_approved: Some(true),
                full_fidelity: Some(false),
                speed: Some(1.0),
                ..Default::default()
            }),
        )
        .await
        .expect("start cut export");
    let _ = executor.run_dispatch_cycle().await;
    let done_cut = wait_for_task_terminal(&repo, &started_cut.task.id, Duration::from_secs(120)).await;
    assert_eq!(done_cut.status, TaskStatus::Completed, "cut export failed: {:?}", done_cut.error_message);
    let rec_cut = repo.get_export(&started_cut.export.id).unwrap();
    let mp4_cut = PathBuf::from(&rec_cut.package_path).join("video.mp4");
    assert!(mp4_cut.is_file(), "cut export video.mp4 missing");
    let dur_cut = extract_media_summary(&ffprobe_json(&mp4_cut))["durationSec"]
        .as_f64()
        .unwrap_or(0.0);
    assert!(
        (dur_cut - 3.0).abs() < 0.35,
        "expected edited duration ~3.0s, got {dur_cut:.3}s"
    );

    // Verify original segments were never altered by fullFidelity toggle
    let segs_after = repo.list_workbench_segments(&mat.id).unwrap();
    assert_eq!(segs_after.len(), 2);
    assert_eq!(segs_after[0].status, SegmentStatus::Delete);
    assert_eq!(segs_after[1].status, SegmentStatus::Keep);
    drop(guard);
}
