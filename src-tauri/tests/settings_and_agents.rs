use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use docuvideo_lib::cloud_api::{
    build_cloud_env_vars, save_cloud_api_config, test_cloud_api_connection_with_key,
    validate_cloud_api_url, CLOUD_API_SECRET_KEY,
};
use docuvideo_lib::db::Database;
use docuvideo_lib::error::ErrorCode;
use docuvideo_lib::executor::{parse_export_resolution, TaskExecutor};
use docuvideo_lib::external_agents::{
    check_external_agent_with_timeout, list_external_agents, sanitize_cli_output,
    update_external_agent_config, validate_extra_args, ExternalAgentPatch,
};
use docuvideo_lib::model_manager::{clear_temp_cache_dirs, compute_storage_summary};
use docuvideo_lib::models::{CreateTaskInput, TaskKind, TaskStatus};
use docuvideo_lib::repo::Repository;
use docuvideo_lib::secrets::{InMemorySecretBackend, SecretService};
use docuvideo_lib::seed::seed_demo_data;
use docuvideo_lib::tasks::{RecordingEmitter, TaskService};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn setup_repo() -> (TempDir, Repository) {
    let dir = TempDir::new().expect("temp dir");
    let db = Database::open_in_dir(dir.path()).expect("open db");
    seed_demo_data(&db).expect("seed");
    (dir, Repository::new(db))
}

fn write_exec_script(path: &Path, content: &str) {
    fs::write(path, content).expect("write script");
    let mut perms = fs::metadata(path).expect("metadata").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(path, perms).expect("chmod 755");
}

#[tokio::test]
async fn test_external_agents_config_validation_and_stub_checks() {
    let (dir, repo) = setup_repo();

    // Migration v8 seeds codex & agy
    let initial = list_external_agents(&repo).unwrap();
    assert_eq!(initial.len(), 2);
    assert_eq!(initial[0].id, "codex");
    assert_eq!(initial[1].id, "agy");

    // Validation rejections
    assert!(update_external_agent_config(
        &repo,
        "codex",
        ExternalAgentPatch {
            executable_path: Some("relative/codex".to_string()),
            ..Default::default()
        }
    )
    .is_err());

    let non_exec = dir.path().join("not-exec");
    fs::write(&non_exec, "#!/bin/sh\necho hi\n").unwrap();
    assert!(update_external_agent_config(
        &repo,
        "codex",
        ExternalAgentPatch {
            executable_path: Some(non_exec.display().to_string()),
            ..Default::default()
        }
    )
    .is_err());

    assert!(validate_extra_args("codex", &["-c".to_string(), "evil=1".to_string()]).is_err());
    assert!(validate_extra_args("codex", &["--full-auto;rm".to_string()]).is_err());
    assert!(validate_extra_args("agy", &["--quiet".to_string()]).is_ok());

    // Symlinked .gemini inside AGY home must be rejected
    let agy_bad_home = dir.path().join("agy-bad");
    let outside = dir.path().join("outside");
    fs::create_dir_all(&agy_bad_home).unwrap();
    fs::create_dir_all(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, agy_bad_home.join(".gemini")).unwrap();
    assert!(update_external_agent_config(
        &repo,
        "agy",
        ExternalAgentPatch {
            home_dir: Some(agy_bad_home.display().to_string()),
            ..Default::default()
        }
    )
    .is_err());

    // Codex stub verifying CODEX_HOME & CODEX_SQLITE_HOME injection
    let codex_home = dir.path().join("codex-home");
    let codex_stub = dir.path().join("codex-stub");
    write_exec_script(
        &codex_stub,
        r#"#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "codex-cli 0.180.0-stub"
  exit 0
fi
if [ "$1" = "login" ] && [ "$2" = "status" ]; then
  if [ -z "$CODEX_HOME" ] || [ "$CODEX_HOME" != "$CODEX_SQLITE_HOME" ]; then
    echo "missing CODEX_HOME" >&2
    exit 1
  fi
  echo "Logged in using ChatGPT"
  exit 0
fi
exit 2
"#,
    );

    let saved_codex = update_external_agent_config(
        &repo,
        "codex",
        ExternalAgentPatch {
            enabled: Some(true),
            executable_path: Some(codex_stub.display().to_string()),
            home_dir: Some(codex_home.display().to_string()),
            model: Some("gpt-5-codex".to_string()),
            extra_args: Some(vec!["--full-auto".to_string()]),
        },
    )
    .unwrap();
    assert!(saved_codex.enabled);
    assert!(saved_codex.suggested_login_command.contains("CODEX_HOME="));

    let checked_codex = check_external_agent_with_timeout(&repo, "codex", 5)
        .await
        .unwrap();
    assert_eq!(checked_codex.detected_version.as_deref(), Some("codex-cli 0.180.0-stub"));
    assert_eq!(checked_codex.login_status, "logged_in");
    assert_eq!(checked_codex.login_identity.as_deref(), Some("ChatGPT"));
    assert!(checked_codex.last_checked_at.is_some());

    // AGY stub verifying isolated HOME/GEMINI_HOME/XDG_* & email parsing
    let agy_home = dir.path().join("agy-home");
    let agy_stub = dir.path().join("agy-stub");
    write_exec_script(
        &agy_stub,
        r#"#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "1.6.4-stub"
  exit 0
fi
if [ "$1" = "login" ] && [ "$2" = "--status" ]; then
  if [ "$GEMINI_HOME" != "$HOME/.gemini" ] || [ "$XDG_CONFIG_HOME" != "$HOME/.config" ] || [ "$AGY_CLI_FORCE_FILE_TOKEN_STORAGE" != "1" ]; then
    echo "missing isolated agy env" >&2
    exit 1
  fi
  echo "Signed in as creator@example.com"
  exit 0
fi
exit 2
"#,
    );
    update_external_agent_config(
        &repo,
        "agy",
        ExternalAgentPatch {
            executable_path: Some(agy_stub.display().to_string()),
            home_dir: Some(agy_home.display().to_string()),
            ..Default::default()
        },
    )
    .unwrap();
    let checked_agy = check_external_agent_with_timeout(&repo, "agy", 5)
        .await
        .unwrap();
    assert_eq!(checked_agy.detected_version.as_deref(), Some("1.6.4-stub"));
    assert_eq!(checked_agy.login_status, "logged_in");
    assert_eq!(checked_agy.login_identity.as_deref(), Some("creator@example.com"));

    // AGY logged-out stub
    write_exec_script(
        &agy_stub,
        r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "1.6.4-stub"; exit 0; fi
echo "Error: not signed in; run 'agy login' to sign in" >&2
exit 1
"#,
    );
    let logged_out_agy = check_external_agent_with_timeout(&repo, "agy", 5)
        .await
        .unwrap();
    assert_eq!(logged_out_agy.login_status, "logged_out");
    assert!(logged_out_agy.login_identity.is_none());

    // Timeout stub
    write_exec_script(
        &agy_stub,
        "#!/bin/sh\nsleep 4\n",
    );
    let timed_out_agy = check_external_agent_with_timeout(&repo, "agy", 1)
        .await
        .unwrap();
    assert_eq!(timed_out_agy.login_status, "unknown");
    assert!(timed_out_agy.last_message.unwrap_or_default().contains("超时"));

    // Redaction sanity
    let sanitized = sanitize_cli_output("\x1b[32mBearer sk-secret1234567890abcd ok\x1b[0m");
    assert!(!sanitized.contains("sk-secret1234567890abcd"));
    assert!(!sanitized.contains("\x1b["));
}

#[test]
fn test_budget_summary_real_sqlite_totals() {
    let (_dir, repo) = setup_repo();
    let initial = repo.get_budget_summary().unwrap();
    assert_eq!(initial.monthly_used, 0.0);
    assert_eq!(initial.monthly_reserved, 0.0);
    assert_eq!(initial.currency, "USD");

    let t = repo
        .create_task(CreateTaskInput {
            project_id: "proj-batie".to_string(),
            material_id: None,
            kind: TaskKind::Script,
            stage: Some("文案".to_string()),
            model_used: None,
            idempotency_key: None,
            payload: None,
            priority: None,
            estimated_cost: Some(0.25),
        })
        .unwrap();

    let after_reserve = repo.get_budget_summary().unwrap();
    assert!((after_reserve.monthly_reserved - 0.25).abs() < 1e-6);
    assert_eq!(after_reserve.active_reserved_task_count, 1);

    repo.update_task_progress_with_cost(
        &t.id,
        TaskStatus::Running,
        Some("文案"),
        Some(10),
        None,
        None,
        None,
    )
    .unwrap();
    repo.update_task_progress_with_cost(
        &t.id,
        TaskStatus::Completed,
        Some("文案"),
        Some(100),
        None,
        None,
        Some(0.12),
    )
    .unwrap();

    let after_settle = repo.get_budget_summary().unwrap();
    assert!((after_settle.monthly_used - 0.12).abs() < 1e-6);
    assert_eq!(after_settle.monthly_reserved, 0.0);
    assert!((after_settle.monthly_remaining - (50.0 - 0.12)).abs() < 1e-6);
}

#[tokio::test]
async fn test_cloud_api_config_env_injection_and_http_stub() {
    let (_dir, repo) = setup_repo();
    let secrets = SecretService::new(repo.db().clone(), Arc::new(InMemorySecretBackend::new()));

    // URL validation
    assert!(validate_cloud_api_url("http://127.0.0.1:8000/v1").is_ok());
    assert!(validate_cloud_api_url("https://api.openai.com/v1").is_ok());
    assert!(validate_cloud_api_url("ftp://example.com/v1").is_err());
    assert!(validate_cloud_api_url("https://user:pass@api.openai.com/v1").is_err());

    // Cannot enable without url/model/key
    assert!(save_cloud_api_config(&repo, &secrets, None, None, true).is_err());
    assert!(save_cloud_api_config(
        &repo,
        &secrets,
        Some("http://127.0.0.1:9999/v1".to_string()),
        Some("gpt-4o-mini".to_string()),
        true
    )
    .is_err());

    // Disabled -> NO env vars injected
    let disabled = save_cloud_api_config(
        &repo,
        &secrets,
        Some("http://127.0.0.1:9999/v1".to_string()),
        Some("gpt-4o-mini".to_string()),
        false,
    )
    .unwrap();
    assert!(build_cloud_env_vars(&disabled, Some("sk-test-secret-123456")).is_empty());

    // Write key to keychain and enable -> all 4 env vars injected
    secrets
        .set_secret(CLOUD_API_SECRET_KEY, "sk-test-secret-123456")
        .unwrap();
    let enabled = save_cloud_api_config(
        &repo,
        &secrets,
        Some("http://127.0.0.1:9999/v1".to_string()),
        Some("gpt-4o-mini".to_string()),
        true,
    )
    .unwrap();
    let envs = build_cloud_env_vars(&enabled, Some("sk-test-secret-123456"));
    assert_eq!(envs.len(), 4);
    assert!(envs.contains(&("DOCUVIDEO_CLOUD_ENABLED".to_string(), "true".to_string())));
    assert!(envs.contains(&(
        "DOCUVIDEO_CLOUD_BASE_URL".to_string(),
        "http://127.0.0.1:9999/v1".to_string()
    )));
    assert!(envs.contains(&("DOCUVIDEO_CLOUD_MODEL".to_string(), "gpt-4o-mini".to_string())));
    assert!(envs.contains(&(
        "DOCUVIDEO_CLOUD_API_KEY".to_string(),
        "sk-test-secret-123456".to_string()
    )));

    // Stub HTTP server: 200 ok, 401 echo secret, 302 redirect, timeout
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first = req.lines().next().unwrap_or("");
                let resp = if first.starts_with("GET /ok/models ") {
                    let body = r#"{"data":[{"id":"gpt-4o-mini"},{"id":"gpt-4.1"}]}"#;
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                        body.len(),
                        body
                    )
                } else if first.starts_with("GET /unauth/models ") {
                    let body = "bad key sk-super-secret-xyz999";
                    format!(
                        "HTTP/1.1 401 Unauthorized\r\nContent-Length: {}\r\n\r\n{}",
                        body.len(),
                        body
                    )
                } else if first.starts_with("GET /redir/models ") {
                    "HTTP/1.1 302 Found\r\nLocation: http://evil.example/steal\r\nContent-Length: 0\r\n\r\n"
                        .to_string()
                } else {
                    tokio::time::sleep(Duration::from_secs(3)).await;
                    "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}".to_string()
                };
                let _ = sock.write_all(resp.as_bytes()).await;
            });
        }
    });

    let ok_res = test_cloud_api_connection_with_key(
        &format!("http://127.0.0.1:{port}/ok"),
        Some("gpt-4o-mini"),
        Some("sk-super-secret-xyz999"),
        3,
    )
    .await
    .unwrap();
    assert!(ok_res.ok);
    assert_eq!(ok_res.model_count, Some(2));
    assert!(ok_res.message.contains("gpt-4o-mini"));

    let unauth_res = test_cloud_api_connection_with_key(
        &format!("http://127.0.0.1:{port}/unauth"),
        Some("gpt-4o-mini"),
        Some("sk-super-secret-xyz999"),
        3,
    )
    .await
    .unwrap();
    assert!(!unauth_res.ok);
    assert_eq!(unauth_res.status_code, Some(401));
    assert!(!unauth_res.message.contains("sk-super-secret-xyz999"));

    let redir_res = test_cloud_api_connection_with_key(
        &format!("http://127.0.0.1:{port}/redir"),
        None,
        Some("sk-super-secret-xyz999"),
        3,
    )
    .await
    .unwrap();
    assert!(!redir_res.ok);
    assert_eq!(redir_res.status_code, Some(302));

    let timeout_res = test_cloud_api_connection_with_key(
        &format!("http://127.0.0.1:{port}/slow"),
        None,
        None,
        1,
    )
    .await
    .unwrap();
    assert!(!timeout_res.ok);
    assert!(timeout_res.message.contains("超时"));

    server.abort();
}

#[tokio::test]
async fn test_voice_sync_preview_cache_and_storage_cleanup() {
    let (dir, repo) = setup_repo();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let captured_params = Arc::new(std::sync::Mutex::new(Option::<serde_json::Value>::None));
    let cap_clone = captured_params.clone();

    let server = tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            let cap = cap_clone.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first = req.lines().next().unwrap_or("");
                let resp = if first.starts_with("GET /voices ") {
                    let body = serde_json::json!({
                        "voices": [
                            { "id": "voice-docu-male", "name": "纪录片旁白", "available": true, "licenseStatus": "unverified" },
                            { "id": "voice-warm-female", "name": "温暖女声", "available": true, "licenseStatus": "verified" },
                            { "id": "voice-news-anchor", "name": "新闻播报", "available": false, "licenseStatus": "unverified" }
                        ]
                    })
                    .to_string();
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                        body.len(),
                        body
                    )
                } else if first.starts_with("POST /tasks ") {
                    if let Some(pos) = req.find("\r\n\r\n") {
                        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&req[pos + 4..]) {
                            let params = json["payload"]["params"].clone();
                            *cap.lock().unwrap() = Some(params);
                            if let Some(out_path) = json["payload"]["outPath"].as_str() {
                                let p = Path::new(out_path);
                                if let Some(parent) = p.parent() {
                                    let _ = fs::create_dir_all(parent);
                                }
                                let _ = fs::write(p, vec![0u8; 128]);
                            }
                        }
                    }
                    let body = r#"{"taskId":"t-prev-1","status":"completed","stage":"voice","progress":100,"seq":1}"#;
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                        body.len(),
                        body
                    )
                } else if first.starts_with("GET /tasks/") {
                    let body = "{\"taskId\":\"t-prev-1\",\"seq\":1,\"status\":\"completed\",\"stage\":\"voice\",\"progress\":100,\"result\":{\"quality\":{\"duration\":1.2}}}\n";
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\n\r\n{}",
                        body.len(),
                        body
                    )
                } else {
                    "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".to_string()
                };
                let _ = sock.write_all(resp.as_bytes()).await;
            });
        }
    });

    let tasks = TaskService::new(repo.clone(), Arc::new(RecordingEmitter::new()));
    let exec = TaskExecutor::new(repo.clone(), tasks, dir.path().to_path_buf(), "tok".to_string())
        .with_base_url(format!("http://127.0.0.1:{port}"));

    let synced = exec.sync_voices_from_sidecar().await.unwrap();
    let docu = synced.iter().find(|v| v.id == "voice-docu-male").unwrap();
    assert!(docu.available && docu.rights_verified && docu.license_status == "preset");
    let warm = synced.iter().find(|v| v.id == "voice-warm-female").unwrap();
    assert!(warm.available && warm.rights_verified && warm.license_status == "verified");
    let news = synced.iter().find(|v| v.id == "voice-news-anchor").unwrap();
    assert!(!news.rights_verified && news.license_status == "unverified");

    // Unverified voice must remain blocked
    let blocked = exec.preview_voice("voice-news-anchor", Some("hi")).await.unwrap_err();
    assert_eq!(blocked.code, ErrorCode::VoiceUnverified);

    // Verified voice preview generates cache and uses canonical params only
    let first = exec.preview_voice("voice-warm-female", Some("测试试听")).await.unwrap();
    assert!(!first.cached);
    assert!(Path::new(&first.audio_path).exists());
    let params = captured_params.lock().unwrap().clone().unwrap();
    assert!(params.get("speed").is_some());
    assert!(params.get("pauseMs").is_some());
    assert!(params.get("emotionLevel").is_none());
    assert!(params.get("pauseLevel").is_none());

    let second = exec.preview_voice("voice-warm-female", Some("测试试听")).await.unwrap();
    assert!(second.cached);
    assert_eq!(first.audio_path, second.audio_path);

    // Storage summary & safe temp cache cleanup
    let mut settings = repo.get_settings().unwrap();
    let models_root = dir.path().join("models");
    let kokoro_dir = models_root.join("tts/kokoro-zh");
    fs::create_dir_all(&kokoro_dir).unwrap();
    fs::write(kokoro_dir.join("model.int8.onnx"), vec![1u8; 20_000_000]).unwrap();
    fs::write(kokoro_dir.join("voices.bin"), vec![1u8; 100]).unwrap();
    for extra in [
        "tokens.txt",
        "lexicon-zh.txt",
        "lexicon-us-en.txt",
        "date-zh.fst",
        "number-zh.fst",
        "phone-zh.fst",
        "LICENSE",
    ] {
        fs::write(kokoro_dir.join(extra), b"ok").unwrap();
    }
    fs::create_dir_all(dir.path().join("tmp")).unwrap();
    fs::write(dir.path().join("tmp/scratch.bin"), vec![2u8; 4096]).unwrap();
    fs::create_dir_all(dir.path().join("exports")).unwrap();
    let export_file = dir.path().join("exports/final.mp4");
    fs::write(&export_file, vec![3u8; 512]).unwrap();
    settings.models_root = Some(models_root.display().to_string());
    settings.yt_quality = "4k".to_string();
    settings.yt_manual_fallback = false;
    settings.export_resolution = "1080x1920".to_string();
    repo.update_settings(settings.clone()).unwrap();

    assert_eq!(parse_export_resolution(&settings.export_resolution), (1080, 1920, true));

    let before = compute_storage_summary(dir.path(), &settings, None);
    assert_eq!(before.installed_model_count, 1); // kokoro-zh detected via fallback catalog!
    assert!(before.temp_cache_bytes >= 4096);
    assert!(before.models_bytes >= 20_000_100);

    let cleared = clear_temp_cache_dirs(dir.path(), &settings, None).unwrap();
    assert!(cleared.freed_bytes >= 4096);
    assert_eq!(cleared.storage.temp_cache_bytes, 0);
    assert!(export_file.exists());
    assert!(kokoro_dir.join("model.int8.onnx").exists());

    server.abort();
}

#[tokio::test]
#[ignore = "live host CLI verification (run with --ignored --nocapture)"]
async fn test_live_host_codex_and_agy_detection() {
    let (_dir, repo) = setup_repo();
    for id in ["codex", "agy"] {
        let info = check_external_agent_with_timeout(&repo, id, 12)
            .await
            .unwrap();
        println!(
            "[LIVE {id}] exe={:?} version={:?} status={} identity={:?} msg={:?}",
            info.effective_executable_path,
            info.detected_version,
            info.login_status,
            info.login_identity,
            info.last_message
        );
    }
}

#[test]
fn test_parse_codex_and_agy_usage_parsers() {
    use docuvideo_lib::quotas::{parse_agy_usage_json, parse_codex_usage};
    use serde_json::json;

    // Codex rateLimitsByLimitId primary + secondary
    let codex_val = json!({
        "rateLimitsByLimitId": {
            "codex": {
                "limitName": "Codex",
                "primary": { "usedPercent": 7, "windowDurationMins": 300, "resetsAt": 1798607210 },
                "secondary": { "usedPercent": 41.5, "windowDurationMins": 10080, "resetsAt": 1799106291 }
            }
        }
    });
    let groups = parse_codex_usage(&codex_val).unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].name, "Codex");
    assert_eq!(groups[0].buckets.len(), 2);
    assert_eq!(groups[0].buckets[0].window, "5h");
    assert_eq!(groups[0].buckets[0].remaining_percent, 93.0);
    assert_eq!(groups[0].buckets[0].reset_time.as_deref(), Some("1798607210"));
    assert_eq!(groups[0].buckets[1].window, "本周");
    assert_eq!(groups[0].buckets[1].remaining_percent, 58.5);

    // Codex fallback to rateLimits
    let fallback_val = json!({
        "rateLimits": {
            "primary": { "usedPercent": 20, "windowDurationMins": 60 }
        }
    });
    let fg = parse_codex_usage(&fallback_val).unwrap();
    assert_eq!(fg.len(), 1);
    assert_eq!(fg[0].buckets[0].window, "1h");
    assert_eq!(fg[0].buckets[0].remaining_percent, 80.0);
    assert!(fg[0].buckets[0].reset_time.is_none());

    // Invalid percentage rejected
    assert!(parse_codex_usage(&json!({
        "rateLimits": { "primary": { "usedPercent": 150, "windowDurationMins": 300 } }
    }))
    .is_err());

    // AGY nested response wrapper + ANSI + remaining_fraction & remaining_percent
    let agy_raw = "\x1b[32mnotice\x1b[0m\n{\"response\":{\"command\":{\"data\":{\"groups\":[{\"name\":\"Gemini\",\"buckets\":[{\"id\":\"g-5h\",\"name\":\"5h\",\"window\":\"5h\",\"remaining_fraction\":0.753,\"reset_time\":\"2026-12-30T10:00:00Z\"},{\"id\":\"g-wk\",\"name\":\"本周\",\"window\":\"7d\",\"remaining_percent\":42.2,\"resetTime\":\"2027-01-05T00:00:00Z\"}]}]}}}}\n";
    let ag = parse_agy_usage_json(agy_raw).unwrap();
    assert_eq!(ag.len(), 1);
    assert_eq!(ag[0].name, "Gemini");
    assert_eq!(ag[0].buckets[0].remaining_percent, 75.3);
    assert_eq!(ag[0].buckets[0].reset_time.as_deref(), Some("2026-12-30T10:00:00Z"));
    assert_eq!(ag[0].buckets[1].remaining_percent, 42.2);
    assert_eq!(ag[0].buckets[1].reset_time.as_deref(), Some("2027-01-05T00:00:00Z"));

    // Invalid JSON / missing groups rejected
    assert!(parse_agy_usage_json("not json").is_err());
    assert!(parse_agy_usage_json("{\"foo\":1}").is_err());
}

#[tokio::test]
async fn test_cli_quotas_stubs_cache_force_redaction_and_toggles() {
    use docuvideo_lib::quotas::{fetch_cli_quotas, query_gemini_quota_with_config, QuotaCacheEntry};
    use std::sync::Mutex;

    let (dir, repo) = setup_repo();
    let codex_home = dir.path().join("codex-q-home");
    let agy_home = dir.path().join("agy-q-home");
    let counter_file = dir.path().join("codex-calls.txt");
    let codex_stub = dir.path().join("codex-quota-stub");
    let agy_stub = dir.path().join("agy-quota-stub");

    write_exec_script(
        &codex_stub,
        &format!(
            r#"#!/usr/bin/env python3
import sys, json, os
if os.environ.get("CODEX_HOME") != os.environ.get("CODEX_SQLITE_HOME"):
    sys.exit(2)
with open({counter:?}, "a") as f:
    f.write("1\n")
for line in sys.stdin:
    msg = json.loads(line)
    mid = msg.get("id")
    m = msg.get("method")
    if m == "initialize":
        print(json.dumps({{"id": mid, "result": {{"userAgent": "stub"}}}}), flush=True)
    elif m == "account/read":
        print(json.dumps({{"id": mid, "result": {{"account": {{"email": "dev@example.com", "planType": "plus"}}}}}}), flush=True)
    elif m == "account/rateLimits/read":
        print(json.dumps({{"id": mid, "result": {{"rateLimitsByLimitId": {{"codex": {{
            "limitName": "Codex",
            "primary": {{"usedPercent": 12, "windowDurationMins": 300, "resetsAt": 1798607210}},
            "secondary": {{"usedPercent": 35, "windowDurationMins": 10080, "resetsAt": 1799106291}}
        }}}}}}}}), flush=True)
        break
"#,
            counter = counter_file.display().to_string()
        ),
    );

    // AGY stub that exits 0 with unauthenticated message (matches real CLI behavior!)
    write_exec_script(
        &agy_stub,
        r#"#!/bin/sh
echo "Error: Please sign in to view account usage. sk-secret-1234567890"
exit 0
"#,
    );

    update_external_agent_config(
        &repo,
        "codex",
        ExternalAgentPatch {
            executable_path: Some(codex_stub.display().to_string()),
            home_dir: Some(codex_home.display().to_string()),
            ..Default::default()
        },
    )
    .unwrap();
    update_external_agent_config(
        &repo,
        "agy",
        ExternalAgentPatch {
            executable_path: Some(agy_stub.display().to_string()),
            home_dir: Some(agy_home.display().to_string()),
            ..Default::default()
        },
    )
    .unwrap();

    // Default settings have both toggles enabled
    let mut settings = repo.get_settings().unwrap();
    assert!(settings.show_codex_quota);
    assert!(settings.show_gemini_quota);

    let cache: Mutex<Option<QuotaCacheEntry>> = Mutex::new(None);
    let q1 = fetch_cli_quotas(&repo, &cache, false, 10).await.unwrap();
    assert_eq!(q1.codex.status, "ok");
    assert_eq!(q1.codex.plan.as_deref(), Some("plus"));
    assert_eq!(q1.codex.groups[0].buckets[0].remaining_percent, 88.0);
    assert_eq!(q1.gemini.status, "unauthenticated");
    let gmsg = q1.gemini.message.unwrap_or_default();
    assert!(gmsg.contains("AGY_UNLOGGED"));
    assert!(!gmsg.contains("sk-secret-1234567890"));
    assert!(gmsg.contains("***"));

    // Cached call must not spawn codex again
    let q2 = fetch_cli_quotas(&repo, &cache, false, 10).await.unwrap();
    assert_eq!(q2.codex.status, "ok");
    let calls_after_cache = fs::read_to_string(&counter_file).unwrap().lines().count();
    assert_eq!(calls_after_cache, 1);

    // Force bypasses cache
    let _q3 = fetch_cli_quotas(&repo, &cache, true, 10).await.unwrap();
    let calls_after_force = fs::read_to_string(&counter_file).unwrap().lines().count();
    assert_eq!(calls_after_force, 2);

    // Toggle persistence & disabled status invalidates cache
    settings.show_codex_quota = false;
    repo.update_settings(settings.clone()).unwrap();
    let reloaded = repo.get_settings().unwrap();
    assert!(!reloaded.show_codex_quota);
    assert!(reloaded.show_gemini_quota);

    let q4 = fetch_cli_quotas(&repo, &cache, false, 10).await.unwrap();
    assert_eq!(q4.codex.status, "disabled");
    assert_eq!(q4.gemini.status, "unauthenticated");

    // Timeout stub check for AGY
    let slow_stub = dir.path().join("agy-slow-stub");
    write_exec_script(&slow_stub, "#!/bin/sh\nsleep 5\n");
    let slow_res = query_gemini_quota_with_config(
        Some(&slow_stub.display().to_string()),
        None,
        1,
    )
    .await;
    assert_eq!(slow_res.status, "unavailable");
    assert!(slow_res.message.unwrap_or_default().contains("超时"));
}

#[tokio::test]
#[ignore = "live host CLI quota query (run with --ignored --nocapture)"]
async fn test_live_host_cli_quotas() {
    use docuvideo_lib::quotas::{fetch_cli_quotas, QuotaCacheEntry};
    use std::sync::Mutex;

    let (_dir, repo) = setup_repo();
    let cache: Mutex<Option<QuotaCacheEntry>> = Mutex::new(None);
    let q = fetch_cli_quotas(&repo, &cache, true, 25).await.unwrap();
    println!(
        "[LIVE CODEX QUOTA] status={} plan={:?} groups={:?} msg={:?}",
        q.codex.status, q.codex.plan, q.codex.groups, q.codex.message
    );
    println!(
        "[LIVE GEMINI QUOTA] status={} plan={:?} groups={:?} msg={:?}",
        q.gemini.status, q.gemini.plan, q.gemini.groups, q.gemini.message
    );
}

#[test]
fn test_yt_quality_and_export_preset_normalization() {
    use docuvideo_lib::models::{
        normalize_yt_quality, resolve_export_quality_preset, validate_crf, validate_x264_preset,
        AppSettings,
    };

    assert_eq!(normalize_yt_quality("1080p"), "1080p");
    assert_eq!(normalize_yt_quality("1080p（推荐）"), "1080p");
    assert_eq!(normalize_yt_quality("4K 超清"), "4k");
    assert_eq!(normalize_yt_quality("4k"), "4k");
    assert_eq!(normalize_yt_quality("2160p"), "4k");
    assert_eq!(normalize_yt_quality("720p 省流"), "720p");
    assert_eq!(normalize_yt_quality("720P"), "720p");
    assert_eq!(normalize_yt_quality("best"), "best");
    assert_eq!(normalize_yt_quality("最高画质"), "best");
    assert_eq!(normalize_yt_quality("invalid-quality"), "1080p");
    assert_eq!(normalize_yt_quality(""), "1080p");

    // Deserializing legacy Chinese label in JSON auto-migrates to canonical value
    let mut legacy_json = serde_json::to_value(AppSettings::default()).unwrap();
    legacy_json["ytQuality"] = serde_json::json!("4K 超清");
    let decoded: AppSettings = serde_json::from_value(legacy_json).unwrap();
    assert_eq!(decoded.yt_quality, "4k");
    assert_eq!(decoded.export_quality_preset, "balanced");
    assert_eq!(decoded.data_retention_days, 30);

    // Invalid JSON ytQuality falls back to default "1080p"
    let mut bad_json = serde_json::to_value(AppSettings::default()).unwrap();
    bad_json["ytQuality"] = serde_json::json!("8888p-bogus");
    let decoded_bad: AppSettings = serde_json::from_value(bad_json).unwrap();
    assert_eq!(decoded_bad.yt_quality, "1080p");

    // Missing optional new fields default cleanly
    let mut old_json = serde_json::to_value(AppSettings::default()).unwrap();
    let obj = old_json.as_object_mut().unwrap();
    obj.remove("ytQuality");
    obj.remove("exportQualityPreset");
    obj.remove("dataRetentionDays");
    let decoded_old: AppSettings = serde_json::from_value(old_json).unwrap();
    assert_eq!(decoded_old.yt_quality, "1080p");
    assert_eq!(decoded_old.export_quality_preset, "balanced");
    assert_eq!(decoded_old.data_retention_days, 30);

    // Repository update_settings normalizes yt_quality and validates export_quality_preset / data_retention_days
    let (_dir, repo) = setup_repo();
    let mut s = repo.get_settings().unwrap();
    s.yt_quality = "720p 省流".to_string();
    s.export_quality_preset = "HIGH".to_string();
    s.data_retention_days = 90;
    let saved = repo.update_settings(s.clone()).unwrap();
    assert_eq!(saved.yt_quality, "720p");
    assert_eq!(saved.export_quality_preset, "high");
    assert_eq!(saved.data_retention_days, 90);

    let mut invalid_preset = saved.clone();
    invalid_preset.export_quality_preset = "ultra-invalid".to_string();
    assert!(repo.update_settings(invalid_preset).is_err());

    let mut invalid_days = saved.clone();
    invalid_days.data_retention_days = 9999;
    assert!(repo.update_settings(invalid_days).is_err());

    // Preset mapping & x264 validation
    assert_eq!(resolve_export_quality_preset("fast").unwrap(), ("fast", "veryfast", 23));
    assert_eq!(resolve_export_quality_preset("balanced").unwrap(), ("balanced", "fast", 20));
    assert_eq!(resolve_export_quality_preset("high").unwrap(), ("high", "medium", 18));
    assert!(resolve_export_quality_preset("unknown").is_err());
    assert_eq!(validate_x264_preset("veryfast").unwrap(), "veryfast");
    assert!(validate_x264_preset("turbo").is_err());
    assert_eq!(validate_crf(20).unwrap(), 20);
    assert!(validate_crf(-1).is_err());
    assert!(validate_crf(52).is_err());
}

#[test]
fn test_cache_lru_pruning_voice_previews_and_thumbs() {
    use docuvideo_lib::maintenance::{
        prune_thumbs_cache_dir, prune_voice_previews_cache_dir, remove_material_thumb_cache_dir,
    };
    use std::time::{Duration, SystemTime};

    let dir = tempfile::tempdir().unwrap();
    let base_time = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);

    // Voice previews: create 4 wav files, 1 .tmp partial, and 1 symlink pointing outside
    let vp_dir = dir.path().join("cache").join("voice-previews");
    fs::create_dir_all(&vp_dir).unwrap();
    let outside_wav = dir.path().join("outside-keep.wav");
    fs::write(&outside_wav, vec![7u8; 64]).unwrap();

    for (idx, offset) in [(1, 10u64), (2, 20), (3, 30), (4, 40)] {
        let p = vp_dir.join(format!("v{idx}.wav"));
        let f = fs::File::create(&p).unwrap();
        use std::io::Write;
        let mut f = f;
        f.write_all(&[idx as u8; 100]).unwrap();
        f.set_modified(base_time + Duration::from_secs(offset)).unwrap();
    }
    let tmp_wav = vp_dir.join(".tmp-inflight.wav");
    fs::write(&tmp_wav, vec![9u8; 200]).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside_wav, vp_dir.join("link.wav")).unwrap();

    // Protect v1.wav even though it is oldest; keep max 2 files
    let (removed, freed) = prune_voice_previews_cache_dir(
        &vp_dir,
        2,
        1024,
        &[vp_dir.join("v1.wav")],
    );
    assert_eq!(removed, 2);
    assert_eq!(freed, 200);
    assert!(vp_dir.join("v1.wav").exists()); // protected
    assert!(!vp_dir.join("v2.wav").exists()); // evicted
    assert!(!vp_dir.join("v3.wav").exists()); // evicted
    assert!(vp_dir.join("v4.wav").exists()); // newest kept
    assert!(tmp_wav.exists()); // in-flight tmp skipped
    assert!(outside_wav.exists()); // symlink target untouched
    #[cfg(unix)]
    assert!(vp_dir.join("link.wav").symlink_metadata().is_ok());

    // Thumbnails: 2 material dirs + 1 in-progress batch dir + 1 symlink dir
    let thumbs_root = dir.path().join("cache").join("thumbs");
    let mat_old = thumbs_root.join("mat-old");
    let mat_new = thumbs_root.join("mat-new");
    let mat_batch = thumbs_root.join("batch-temp");
    fs::create_dir_all(&mat_old).unwrap();
    fs::create_dir_all(&mat_new).unwrap();
    fs::create_dir_all(&mat_batch).unwrap();
    let outside_dir = dir.path().join("outside-thumbs");
    fs::create_dir_all(&outside_dir).unwrap();
    fs::write(outside_dir.join("keep.jpg"), vec![1u8; 80]).unwrap();

    let old_thumb = mat_old.join("seg-1.jpg");
    let f = fs::File::create(&old_thumb).unwrap();
    use std::io::Write;
    let mut f = f;
    f.write_all(&[1u8; 100]).unwrap();
    f.set_modified(base_time + Duration::from_secs(10)).unwrap();

    let new_thumb = mat_new.join("seg-2.jpg");
    let mut f2 = fs::File::create(&new_thumb).unwrap();
    f2.write_all(&[2u8; 100]).unwrap();
    f2.set_modified(base_time + Duration::from_secs(50)).unwrap();

    let batch_file = mat_batch.join("frame-0000.jpg");
    fs::write(&batch_file, vec![3u8; 100]).unwrap();

    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside_dir, thumbs_root.join("mat-link")).unwrap();

    let (t_files, t_dirs, t_freed) = prune_thumbs_cache_dir(&thumbs_root, 1, 1024, &[]);
    assert_eq!(t_files, 1);
    assert_eq!(t_dirs, 1);
    assert_eq!(t_freed, 100);
    assert!(!mat_old.exists()); // emptied and removed
    assert!(new_thumb.exists());
    assert!(batch_file.exists()); // batch dir skipped
    assert!(outside_dir.join("keep.jpg").exists()); // symlink target untouched

    // remove_material_thumb_cache_dir: refuses traversal and symlinks
    assert_eq!(remove_material_thumb_cache_dir(dir.path(), "../outside-thumbs"), (0, 0));
    #[cfg(unix)]
    assert_eq!(remove_material_thumb_cache_dir(dir.path(), "mat-link"), (0, 0));
    assert!(outside_dir.join("keep.jpg").exists());

    // Valid discard cleanup removes mat-new directory
    let (rm_files, rm_bytes) = remove_material_thumb_cache_dir(dir.path(), "mat-new");
    assert_eq!(rm_files, 1);
    assert_eq!(rm_bytes, 100);
    assert!(!mat_new.exists());
}

#[test]
fn test_db_retention_cleanup_preserves_running_exports_and_budget() {
    use docuvideo_lib::maintenance::run_maintenance;
    use docuvideo_lib::models::{CreateProjectInput, MaterialStatus, RightsStatus, AddMaterialInput};
    use docuvideo_lib::time_util::now_iso8601;

    let (dir, repo) = setup_repo();
    let project = repo
        .create_project(CreateProjectInput {
            name: "保留测试".to_string(),
            group_name: Some("recent".to_string()),
            avatar: None,
            is_favorite: Some(false),
            budget_limit: Some(10.0),
        })
        .unwrap();
    let mat = repo
        .add_material_to_pool(AddMaterialInput {
            project_id: project.id.clone(),
            category_id: None,
            episode_id: None,
            source_url: "https://example.com/v1".to_string(),
            title: "测试素材".to_string(),
            duration_sec: Some(60.0),
            thumbnail: None,
            status: Some(MaterialStatus::Ready),
            role: None,
            rights_status: Some(RightsStatus::Cc),
            file_path: None,
            metadata: None,
        })
        .unwrap();

    // Protect files in models/, backups/, exports/
    let models_file = dir.path().join("models").join("weights.bin");
    let backup_file = dir.path().join("backups").join("snap.db");
    let export_file = dir.path().join("exports").join("video.mp4");
    fs::create_dir_all(models_file.parent().unwrap()).unwrap();
    fs::create_dir_all(backup_file.parent().unwrap()).unwrap();
    fs::create_dir_all(export_file.parent().unwrap()).unwrap();
    fs::write(&models_file, b"model").unwrap();
    fs::write(&backup_file, b"backup").unwrap();
    fs::write(&export_file, b"export").unwrap();

    let old_ts = "2020-01-01T00:00:00Z";
    let recent_ts = now_iso8601();

    {
        let conn = repo.db().lock().unwrap();
        // 1. Old completed task (no export ref) + old callback event -> SHOULD BE DELETED
        conn.execute(
            "INSERT INTO tasks (id, project_id, material_id, kind, status, stage, progress, attempt, payload_json, created_at, updated_at, finished_at)
             VALUES ('t-old-done', ?1, ?2, 'analyze', 'completed', 'done', 100, 1, '{}', ?3, ?3, ?3)",
            rusqlite::params![project.id, mat.id, old_ts],
        ).unwrap();
        conn.execute(
            "INSERT INTO task_callback_events (task_id, seq, event_kind, received_at) VALUES ('t-old-done', 1, 'progress', ?1)",
            rusqlite::params![old_ts],
        ).unwrap();

        // 2. Old running task + old callback event -> MUST BE PRESERVED
        conn.execute(
            "INSERT INTO tasks (id, project_id, material_id, kind, status, stage, progress, attempt, payload_json, created_at, updated_at)
             VALUES ('t-old-run', ?1, ?2, 'analyze', 'running', 'running', 50, 1, '{}', ?3, ?3)",
            rusqlite::params![project.id, mat.id, old_ts],
        ).unwrap();
        conn.execute(
            "INSERT INTO task_callback_events (task_id, seq, event_kind, received_at) VALUES ('t-old-run', 1, 'progress', ?1)",
            rusqlite::params![old_ts],
        ).unwrap();

        // 3. Old completed task referenced by exports -> task & export MUST BE PRESERVED; old event deleted
        conn.execute(
            "INSERT INTO tasks (id, project_id, material_id, kind, status, stage, progress, attempt, payload_json, created_at, updated_at, finished_at)
             VALUES ('t-old-export', ?1, ?2, 'export', 'completed', 'done', 100, 1, '{}', ?3, ?3, ?3)",
            rusqlite::params![project.id, mat.id, old_ts],
        ).unwrap();
        conn.execute(
            "INSERT INTO task_callback_events (task_id, seq, event_kind, received_at) VALUES ('t-old-export', 1, 'complete', ?1)",
            rusqlite::params![old_ts],
        ).unwrap();
        conn.execute(
            "INSERT INTO exports (id, project_id, material_id, task_id, format, package_path, status, metadata_json, created_at)
             VALUES ('exp-1', ?1, ?2, 't-old-export', 'mp4+srt+meta', '/tmp/pkg', 'completed', '{}', ?3)",
            rusqlite::params![project.id, mat.id, old_ts],
        ).unwrap();

        // 4. Current-month settled task (even if marked old finished_at) -> MUST BE PRESERVED for budget summary
        conn.execute(
            "INSERT INTO tasks (id, project_id, material_id, kind, status, stage, progress, attempt, payload_json, budget_state, created_at, updated_at, finished_at)
             VALUES ('t-settled-month', ?1, ?2, 'script', 'completed', 'done', 100, 1, '{}', 'settled', ?3, ?4, ?4)",
            rusqlite::params![project.id, mat.id, recent_ts, old_ts],
        ).unwrap();

        // 5. Recent completed task + recent event -> MUST BE PRESERVED
        conn.execute(
            "INSERT INTO tasks (id, project_id, material_id, kind, status, stage, progress, attempt, payload_json, created_at, updated_at, finished_at)
             VALUES ('t-recent-done', ?1, ?2, 'analyze', 'completed', 'done', 100, 1, '{}', ?3, ?3, ?3)",
            rusqlite::params![project.id, mat.id, recent_ts],
        ).unwrap();
        conn.execute(
            "INSERT INTO task_callback_events (task_id, seq, event_kind, received_at) VALUES ('t-recent-done', 1, 'complete', ?1)",
            rusqlite::params![recent_ts],
        ).unwrap();
    }

    // retention_days = 0 disables DB cleanup
    let disabled = run_maintenance(repo.db(), dir.path(), 0).unwrap();
    assert_eq!(disabled.removed_callback_events, 0);
    assert_eq!(disabled.removed_tasks, 0);

    // retention_days = 30 cleans only eligible expired records
    let rep = run_maintenance(repo.db(), dir.path(), 30).unwrap();
    assert_eq!(rep.removed_callback_events, 2); // t-old-done + t-old-export
    assert_eq!(rep.removed_tasks, 1); // only t-old-done

    let conn = repo.db().lock().unwrap();
    let task_exists = |id: &str| -> bool {
        conn.query_row("SELECT COUNT(*) FROM tasks WHERE id = ?1", rusqlite::params![id], |r| r.get::<_, i64>(0)).unwrap() > 0
    };
    let event_exists = |id: &str| -> bool {
        conn.query_row("SELECT COUNT(*) FROM task_callback_events WHERE task_id = ?1", rusqlite::params![id], |r| r.get::<_, i64>(0)).unwrap() > 0
    };
    assert!(!task_exists("t-old-done"));
    assert!(!event_exists("t-old-done"));
    assert!(task_exists("t-old-run"));
    assert!(event_exists("t-old-run"));
    assert!(task_exists("t-old-export"));
    assert!(!event_exists("t-old-export"));
    assert!(task_exists("t-settled-month"));
    assert!(task_exists("t-recent-done"));
    assert!(event_exists("t-recent-done"));
    let exp_count: i64 = conn.query_row("SELECT COUNT(*) FROM exports WHERE id = 'exp-1'", [], |r| r.get(0)).unwrap();
    assert_eq!(exp_count, 1);

    // Protected directories remain untouched
    assert!(models_file.exists());
    assert!(backup_file.exists());
    assert!(export_file.exists());
}
