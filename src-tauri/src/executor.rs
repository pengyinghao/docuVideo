use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::callback::expand_home_path;
use crate::edl::{build_edl_for_material_with_fidelity, build_sidecar_edl_payload};
use crate::error::{AppError, AppResult};
use crate::file_picker::{
    validate_and_import_media_file, FilePickKind, MAX_AUDIO_IMPORT_BYTES, MAX_IMAGE_IMPORT_BYTES,
    MAX_VIDEO_IMPORT_BYTES,
};
use crate::models::{
    CreateTaskInput, ExportOptionsInput, ExportRecord, ExportResultCallback,
    MaterialResultCallback, MaterialStatus, PublishMetadataInput, RightsStatus, ScriptLine,
    SegmentStatus, SimilarSearchProgressEvent, SimilarSearchReference, SimilarSearchResult,
    StyleProfile, StyleProgressEvent, TaskCompleteCallback, TaskFailCallback, TaskKind,
    TaskProgressCallback, TaskRecord, TaskStatus, UpdateMaterialStatusInput, VoicePreset,
    YoutubeCandidate,
};
use crate::repo::Repository;
use crate::sidecar_client::{map_sidecar_error_code, SidecarClient, SidecarTaskEvent};
use crate::tasks::TaskService;

/// Maximum number of cached waveform peak JSON files retained under `<data_dir>/cache/peaks`.
pub const PEAKS_CACHE_MAX_FILES: usize = 200;
/// Maximum total bytes retained under `<data_dir>/cache/peaks` (50 MiB).
pub const PEAKS_CACHE_MAX_BYTES: u64 = 50 * 1024 * 1024;

/// Consistent user-facing message when an operation attempts to run on demo-only media.
pub const DEMO_MATERIAL_ERROR_MSG: &str = "示例素材仅用于界面演示，请上传/导入真实视频后操作";
/// Consistent user-facing message when no usable real seed video exists for similar search.
pub const NO_REAL_SEED_MSG: &str =
    "当前项目没有可用于相似推荐的真实视频，请先上传/导入本地视频或抓取 YouTube 视频";

/// Returns true for bundled web static asset paths (such as `/demo/demo-source.mp4`).
pub fn is_demo_media_path(path: &str) -> bool {
    let trimmed = path.trim();
    trimmed.starts_with("/demo/")
        || trimmed.starts_with("/images/")
        || trimmed.starts_with("/assets/")
        || trimmed.starts_with("/icons/")
}

/// Returns true if a material is flagged as demo metadata or references a bundled static path.
pub fn is_demo_material(mat: &crate::models::Material) -> bool {
    if mat
        .metadata
        .get("isDemo")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return true;
    }
    mat.file_path
        .as_deref()
        .map(is_demo_media_path)
        .unwrap_or(false)
}

/// Returns true only for absolute, non-demo, non-traversal paths pointing to an existing readable file.
pub fn is_usable_local_seed_path(path: &str) -> bool {
    let trimmed = path.trim();
    if trimmed.is_empty() || is_demo_media_path(trimmed) {
        return false;
    }
    let p = Path::new(trimmed);
    if !p.is_absolute()
        || p.components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return false;
    }
    let Ok(meta) = std::fs::metadata(p) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    std::fs::File::open(p).is_ok()
}

/// Checks whether two local files have identical bytes (short-circuiting on file length).
fn files_have_identical_content(a: &Path, b: &Path) -> bool {
    use std::io::Read;
    let (Ok(meta_a), Ok(meta_b)) = (std::fs::metadata(a), std::fs::metadata(b)) else {
        return false;
    };
    if !meta_a.is_file() || !meta_b.is_file() || meta_a.len() != meta_b.len() {
        return false;
    }
    let (Ok(mut fa), Ok(mut fb)) = (std::fs::File::open(a), std::fs::File::open(b)) else {
        return false;
    };
    let mut buf_a = [0u8; 64 * 1024];
    let mut buf_b = [0u8; 64 * 1024];
    loop {
        let (Ok(na), Ok(nb)) = (fa.read(&mut buf_a), fb.read(&mut buf_b)) else {
            return false;
        };
        if na != nb || buf_a[..na] != buf_b[..nb] {
            return false;
        }
        if na == 0 {
            return true;
        }
    }
}

/// Pure-Rust streaming FIPS 180-4 SHA-256 hex digest (zero extra crate dependencies).
pub fn compute_file_sha256_hex(path: &Path) -> Option<String> {
    use std::io::Read;
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    fn compress(state: &mut [u32; 8], block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    let mut file = std::fs::File::open(path).ok()?;
    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let mut total_bits: u64 = 0;
    let mut tail = Vec::<u8>::with_capacity(64);
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        total_bits = total_bits.checked_add((n as u64).checked_mul(8)?)?;
        let mut slice = &buf[..n];
        if !tail.is_empty() {
            let need = 64 - tail.len();
            let take = need.min(slice.len());
            tail.extend_from_slice(&slice[..take]);
            slice = &slice[take..];
            if tail.len() == 64 {
                let block: [u8; 64] = tail[..64].try_into().ok()?;
                compress(&mut state, &block);
                tail.clear();
            }
        }
        while slice.len() >= 64 {
            let block: [u8; 64] = slice[..64].try_into().ok()?;
            compress(&mut state, &block);
            slice = &slice[64..];
        }
        if !slice.is_empty() {
            tail.extend_from_slice(slice);
        }
    }
    tail.push(0x80);
    while (tail.len() % 64) != 56 {
        tail.push(0);
    }
    tail.extend_from_slice(&total_bits.to_be_bytes());
    for block in tail.as_chunks::<64>().0 {
        compress(&mut state, block);
    }
    let mut out = String::with_capacity(64);
    for word in state {
        use std::fmt::Write;
        let _ = write!(&mut out, "{word:08x}");
    }
    Some(out)
}

/// Returns `(file_len_bytes, sha256_hex)` for deduplication across distinct filesystem paths.
pub fn file_content_key(path: &Path) -> Option<(u64, String)> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let hash = compute_file_sha256_hex(path)?;
    Some((meta.len(), hash))
}

/// Returns true if a canonical path resides strictly inside one of the app-managed media dirs:
/// `<data_dir>/imports/`, `<data_dir>/media/`, `<data_dir>/projects/<proj>/media/`,
/// or `<data_dir>/projects/<proj>/imports/`.
pub fn is_managed_media_path(data_dir: &Path, canon: &Path) -> bool {
    let direct_roots = [data_dir.join("imports"), data_dir.join("media")];
    if direct_roots.iter().any(|root| {
        std::fs::canonicalize(root)
            .ok()
            .is_some_and(|canon_root| canon.starts_with(&canon_root))
    }) {
        return true;
    }
    let Ok(canon_projects) = std::fs::canonicalize(data_dir.join("projects")) else {
        return false;
    };
    let Ok(rel) = canon.strip_prefix(&canon_projects) else {
        return false;
    };
    let mut comps = rel.components();
    let Some(std::path::Component::Normal(_project_dir)) = comps.next() else {
        return false;
    };
    let Some(std::path::Component::Normal(sub)) = comps.next() else {
        return false;
    };
    (sub == "media" || sub == "imports") && comps.next().is_some()
}

/// Returns true strictly when `raw_path` resides inside `<data_dir>/imports/references/`
/// (rejecting symlinks and traversal when checking on disk, or matching lexically if missing).
fn is_inside_references_dir(data_dir: &Path, raw_path: &str) -> bool {
    let p = Path::new(raw_path.trim());
    if !p.is_absolute()
        || p.components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return false;
    }
    let refs_dir = data_dir.join("imports").join("references");
    if let (Ok(canon_refs), Ok(canon_p)) = (std::fs::canonicalize(&refs_dir), std::fs::canonicalize(p)) {
        if canon_p.starts_with(&canon_refs) && canon_p != canon_refs {
            return true;
        }
    }
    p.starts_with(&refs_dir) && p != refs_dir
}

/// Removes a duplicate file strictly inside `<data_dir>/imports/references/` (no symlinks).
fn remove_managed_reference_file(data_dir: &Path, raw_path: &str) -> Option<u64> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || is_demo_media_path(trimmed) {
        return None;
    }
    let path = Path::new(trimmed);
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return None;
    }
    let link_meta = std::fs::symlink_metadata(path).ok()?;
    if link_meta.file_type().is_symlink() || !link_meta.is_file() {
        return None;
    }
    let canon_refs = std::fs::canonicalize(data_dir.join("imports").join("references")).ok()?;
    let canon = std::fs::canonicalize(path).ok()?;
    if !canon.starts_with(&canon_refs) || canon == canon_refs {
        return None;
    }
    let bytes = link_meta.len();
    std::fs::remove_file(&canon).ok()?;
    Some(bytes)
}

/// Prunes `<data_dir>/cache/peaks` using mtime-based LRU so total entries stay within
/// `max_files` and total size stays within `max_bytes`. Returns count of removed files.
pub fn prune_peaks_cache_dir(peaks_dir: &Path, max_files: usize, max_bytes: u64) -> usize {
    let Ok(read_dir) = std::fs::read_dir(peaks_dir) else {
        return 0;
    };
    let mut entries: Vec<(PathBuf, u64, std::time::SystemTime)> = Vec::new();
    let mut total_bytes: u64 = 0;

    for entry in read_dir.flatten() {
        let path = entry.path();
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if name.starts_with(".tmp-") || !name.ends_with(".json") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let len = meta.len();
        let mtime = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
        total_bytes = total_bytes.saturating_add(len);
        entries.push((path, len, mtime));
    }

    if entries.len() <= max_files && total_bytes <= max_bytes {
        return 0;
    }

    // Oldest modified first (LRU eviction).
    entries.sort_by_key(|(_, _, mtime)| *mtime);
    let mut remaining_files = entries.len();
    let mut removed = 0usize;

    for (path, len, _) in entries {
        if remaining_files <= max_files && total_bytes <= max_bytes {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            remaining_files = remaining_files.saturating_sub(1);
            total_bytes = total_bytes.saturating_sub(len);
            removed += 1;
        }
    }
    removed
}

/// Sidecar task mapping result built from current SQLite state.
#[derive(Debug, Clone)]
pub struct SidecarTaskRequest {
    pub kind: &'static str,
    pub payload: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportTaskStartResult {
    pub export: ExportRecord,
    pub task: TaskRecord,
    pub package_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileReport {
    pub checked_task_ids: Vec<String>,
    pub updated_task_ids: Vec<String>,
    pub recovered_to_queue_ids: Vec<String>,
    pub failed_task_ids: Vec<String>,
}

/// Bridges Rust SQLite tasks and the local Python `docuvideo-engine` HTTP/NDJSON service (RV-01).
#[derive(Clone)]
pub struct TaskExecutor {
    repo: Repository,
    tasks: TaskService,
    data_dir: PathBuf,
    override_base_url: Option<String>,
    token: Arc<std::sync::Mutex<String>>,
    dispatch_running: Arc<AtomicBool>,
    cloud_fallback_active: Arc<AtomicBool>,
}

impl TaskExecutor {
    pub fn new(repo: Repository, tasks: TaskService, data_dir: PathBuf, token: String) -> Self {
        Self {
            repo,
            tasks,
            data_dir,
            override_base_url: None,
            token: Arc::new(std::sync::Mutex::new(token)),
            dispatch_running: Arc::new(AtomicBool::new(false)),
            cloud_fallback_active: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn set_cloud_fallback_active(&self, active: bool) {
        self.cloud_fallback_active.store(active, Ordering::SeqCst);
    }

    pub fn cloud_fallback_active(&self) -> bool {
        self.cloud_fallback_active.load(Ordering::SeqCst)
    }

    /// Overrides the sidecar base URL (used in integration tests with a stub loopback HTTP sidecar).
    pub fn with_base_url(mut self, url: impl Into<String>) -> Self {
        self.override_base_url = Some(url.into());
        self
    }

    pub fn set_token(&self, token: String) {
        if let Ok(mut g) = self.token.lock() {
            *g = token;
        }
    }

    pub fn token(&self) -> String {
        self.token
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn sidecar_client(&self) -> AppResult<SidecarClient> {
        let base_url = match self.override_base_url {
            Some(ref u) => u.clone(),
            None => {
                let settings = self.repo.get_settings()?;
                format!("http://127.0.0.1:{}", settings.local_service_port)
            }
        };
        SidecarClient::new(&base_url, self.token())
    }

    /// Syncs `/voices` availability and license metadata from the running sidecar into SQLite.
    /// Sidecar returns `licenseStatus: "verified"` (Kokoro presets) rather than `rightsVerified`,
    /// and permits `voice-docu-male` as the default built-in preset when Piper is ready.
    pub async fn sync_voices_from_sidecar(&self) -> AppResult<Vec<VoicePreset>> {
        let client = self.sidecar_client()?;
        let remote = client.list_voices().await?;
        for v in remote {
            let raw_lic = v
                .license_status
                .as_deref()
                .unwrap_or(if v.rights_verified {
                    "verified"
                } else {
                    "unverified"
                });
            let is_default_ready = v.id == "voice-docu-male" && v.available;
            let effective_verified =
                v.rights_verified || raw_lic == "verified" || is_default_ready;
            let effective_lic = if raw_lic == "verified" {
                "verified"
            } else if is_default_ready {
                "preset"
            } else {
                raw_lic
            };
            let _ = self.repo.upsert_voice_preset_metadata(
                &v.id,
                Some(v.name.as_str()).filter(|s| !s.trim().is_empty()),
                v.available,
                effective_verified,
                effective_lic,
                v.source_model.as_deref(),
                v.description.as_deref(),
            );
        }
        self.repo.list_voice_presets()
    }

    /// Generates (or reuses cached) short voice preview audio via sidecar `pipeline.voice`
    /// into `<data_dir>/cache/voice-previews/` so the Settings page can play real audio.
    /// Uses canonical sidecar params `{ speed, pitch, pauseMs }` (no illegal keys like `emotionLevel`).
    pub async fn preview_voice(
        &self,
        voice_id: &str,
        text_override: Option<&str>,
    ) -> AppResult<crate::models::VoicePreviewResult> {
        let preset = self.ensure_voice_allowed(voice_id)?;
        let settings = self.repo.get_settings()?;
        let text = text_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&preset.sample_text);
        if text.is_empty() {
            return Err(AppError::validation("试听文本不能为空"));
        }
        if text.chars().count() > 300 {
            return Err(AppError::validation("试听文本不能超过 300 个字符"));
        }

        let params = Self::build_canonical_voice_params(
            Some(settings.default_voice_speed),
            Some(0.0),
            Some(settings.default_pause_level),
            None,
            None,
        );
        let speed_val = params.get("speed").and_then(|v| v.as_f64()).unwrap_or(1.0);
        let pause_ms = params.get("pauseMs").and_then(|v| v.as_i64()).unwrap_or(400);

        let cache_dir = self.data_dir.join("cache").join("voice-previews");
        std::fs::create_dir_all(&cache_dir).map_err(|e| {
            AppError::io(format!("创建声线试听缓存目录失败：{e}"))
        })?;

        let key_material = format!(
            "{}|{}|{:.3}|{}",
            preset.id, text, speed_val, pause_ms
        );
        let hash_hex = fnv1a_64_hex(&key_material);
        let file_name = format!("{}-{}.wav", sanitize_path_component(&preset.id), hash_hex);
        let out_path = cache_dir.join(file_name);

        if let Ok(meta) = std::fs::metadata(&out_path) {
            if meta.is_file() && meta.len() > 44 {
                // Touch mtime on cache hit so LRU eviction preserves actively previewed voices.
                if let Ok(f) = std::fs::OpenOptions::new().write(true).open(&out_path) {
                    let _ = f.set_modified(std::time::SystemTime::now());
                }
                return Ok(crate::models::VoicePreviewResult {
                    voice_id: preset.id,
                    audio_path: out_path.display().to_string(),
                    cached: true,
                    params,
                    duration_sec: None,
                    model_version: Some(preset.source_model),
                });
            }
            let _ = std::fs::remove_file(&out_path);
        }

        let client = self.sidecar_client()?;
        let task_id = format!("preview-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let payload = serde_json::json!({
            "segment": {
                "id": format!("preview-{}", preset.id),
                "text": text,
                "confirmed": true,
            },
            "voiceId": preset.id,
            "params": params,
            "outPath": out_path.display().to_string(),
        });

        let snap = client.submit_task(&task_id, "pipeline.voice", payload).await?;
        let final_evt = tokio::time::timeout(
            std::time::Duration::from_secs(45),
            client.stream_events(&snap.task_id, 0, |_| {}),
        )
        .await
        .map_err(|_| {
            AppError::new(
                crate::error::ErrorCode::ProcessTimeout,
                "声线试听合成超时（45s）",
            )
        })??;

        let evt = final_evt.ok_or_else(|| {
            AppError::sidecar_unavailable("Sidecar 事件流在试听合成完成前关闭")
        })?;
        if evt.status == "failed" {
            return Err(sidecar_event_error(&evt, "声线试听合成失败"));
        }
        let result = evt.result.unwrap_or(serde_json::Value::Null);
        let resolved_path = result
            .get("path")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| out_path.display().to_string());
        let duration_sec = result
            .get("quality")
            .and_then(|q| q.get("duration"))
            .and_then(|v| v.as_f64());
        let model_version = result
            .get("modelVersion")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .or(Some(preset.source_model));

        // Enforce voice preview cache LRU bounds while protecting the newly generated file.
        let _ = crate::maintenance::prune_voice_previews_cache_dir(
            &cache_dir,
            crate::maintenance::VOICE_PREVIEW_CACHE_MAX_FILES,
            crate::maintenance::VOICE_PREVIEW_CACHE_MAX_BYTES,
            std::slice::from_ref(&out_path),
        );

        Ok(crate::models::VoicePreviewResult {
            voice_id: preset.id,
            audio_path: resolved_path,
            cached: false,
            params,
            duration_sec,
            model_version,
        })
    }

    /// Validates that a voice preset is allowed for synthesis.
    /// Unverified voices MUST be blocked with `VOICE_UNVERIFIED` / `RIGHTS_BLOCKED` (RV-03).
    pub fn ensure_voice_allowed(&self, voice_id: &str) -> AppResult<VoicePreset> {
        let preset = self.repo.get_voice_preset(voice_id)?;
        if !preset.rights_verified || preset.license_status == "unverified" {
            return Err(AppError::voice_unverified(format!(
                "声线「{}」({voice_id}) 版权/训练数据许可尚未核验，已阻断合成",
                preset.name
            )));
        }
        Ok(preset)
    }

    /// Builds canonical voice parameters `{ speed, pitch, pauseMs, pronunciations? }`
    /// aligned with Python sidecar (strips non-canonical keys like `pauseLevel`/`emotionLevel`).
    pub fn build_canonical_voice_params(
        speed: Option<f64>,
        pitch: Option<f64>,
        pause_level: Option<i32>,
        pause_ms: Option<i32>,
        pronunciations: Option<serde_json::Value>,
    ) -> serde_json::Value {
        let mut map = serde_json::Map::new();
        let sp = speed.unwrap_or(1.0).clamp(0.25, 4.0);
        let pt = pitch.unwrap_or(0.0).clamp(-24.0, 24.0);
        let pm = pause_ms
            .unwrap_or_else(|| {
                let lvl = pause_level.unwrap_or(50).clamp(0, 100);
                lvl * 8 // map 0..100 UI level -> 0..800 ms
            })
            .clamp(0, 5000);
        map.insert("speed".to_string(), serde_json::json!(sp));
        map.insert("pitch".to_string(), serde_json::json!(pt));
        map.insert("pauseMs".to_string(), serde_json::json!(pm));
        if let Some(serde_json::Value::Object(pr)) = pronunciations {
            if !pr.is_empty() {
                map.insert("pronunciations".to_string(), serde_json::Value::Object(pr));
            }
        }
        serde_json::Value::Object(map)
    }

    /// Maps an application `TaskRecord` + SQLite state into a Python sidecar request.
    pub fn build_sidecar_request(&self, task: &TaskRecord) -> AppResult<SidecarTaskRequest> {
        self.build_sidecar_request_with_health(task, None)
    }

    /// Maps an application `TaskRecord` + optional live `SidecarHealth` into a Python sidecar request.
    /// Using live health prevents `useModel` from staying permanently `false` when `settings.models`
    /// still holds initial `"missing"` seed defaults.
    pub fn build_sidecar_request_with_health(
        &self,
        task: &TaskRecord,
        health: Option<&crate::sidecar::SidecarHealth>,
    ) -> AppResult<SidecarTaskRequest> {
        let settings = self.repo.get_settings()?;

        match task.kind {
            TaskKind::Crawl => {
                let mat_id = task
                    .material_id
                    .as_deref()
                    .ok_or_else(|| AppError::validation("Crawl task missing materialId"))?;
                let mat = self.repo.get_material(mat_id)?;
                let (known_source_ids, known_fingerprints) = self
                    .repo
                    .list_project_dedup_sets(&mat.project_id, Some(mat_id))?;
                let media_dir = self
                    .data_dir
                    .join("projects")
                    .join(&mat.project_id)
                    .join("media");
                let dest = media_dir.join(format!("{}.mkv", sanitize_path_component(mat_id)));

                let rights = build_rights_snapshot(&mat, true);
                let mut payload = serde_json::json!({
                    "materialId": mat.id,
                    "url": mat.source_url,
                    "dest": dest.display().to_string(),
                    "rights": rights,
                    "rightsGateEnabled": settings.rights_gate_enabled,
                    "quality": crate::models::normalize_yt_quality(&settings.yt_quality),
                    "manualFallback": settings.yt_manual_fallback,
                    "maxConcurrency": settings.max_heavy_concurrency,
                    "knownSourceIds": known_source_ids,
                    "knownFingerprints": known_fingerprints,
                });
                if let Some(resume) = mat.metadata.get("resumeIdentity") {
                    if let Some(obj) = payload.as_object_mut() {
                        obj.insert("resumeIdentity".to_string(), resume.clone());
                    }
                }
                Ok(SidecarTaskRequest {
                    kind: "ingest.download",
                    payload,
                })
            }
            TaskKind::Analyze | TaskKind::Suggest | TaskKind::Prune => {
                let mat_id = task
                    .material_id
                    .as_deref()
                    .ok_or_else(|| AppError::validation("Analyze task missing materialId"))?;
                let mat = self.repo.get_material(mat_id)?;
                if is_demo_material(&mat) {
                    return Err(AppError::validation(DEMO_MATERIAL_ERROR_MSG));
                }
                let source_path = mat.file_path.clone().ok_or_else(|| {
                    AppError::validation(format!(
                        "Material '{}' has no local video filePath yet",
                        mat.title
                    ))
                })?;
                if is_demo_media_path(&source_path) {
                    return Err(AppError::validation(DEMO_MATERIAL_ERROR_MSG));
                }
                let vlm_ready = health
                    .and_then(|h| h.vlm_ready)
                    .unwrap_or(false)
                    || settings
                        .models
                        .iter()
                        .any(|m| m.role == "VLM" && m.status == "ready");
                let cloud_active = self.cloud_fallback_active()
                    || health
                        .map(|h| {
                            h.cloud_enabled.unwrap_or(false)
                                && h.cloud_configured.unwrap_or(false)
                        })
                        .unwrap_or(false);
                Ok(SidecarTaskRequest {
                    kind: "pipeline.segment",
                    payload: serde_json::json!({
                        "materialId": mat.id,
                        "path": source_path,
                        "useModel": vlm_ready || cloud_active,
                        "allowCloudFallback": true,
                        "allowFallback": true,
                        "sampleInterval": task.payload.get("sampleInterval").and_then(|v| v.as_f64()).unwrap_or(1.0),
                    }),
                })
            }
            TaskKind::Script => {
                let script_id = task
                    .payload
                    .get("scriptId")
                    .and_then(|v| v.as_str());
                let (segment_val, draft, instruction) = if let Some(sid) = script_id {
                    let line = self.repo.get_script(sid)?;
                    let seg = self.repo.get_workbench_segment(&line.segment_id)?;
                    let available = (seg.src_out_sec - seg.src_in_sec).max(0.5);
                    (
                        serde_json::json!({
                            "id": seg.id,
                            "title": seg.title,
                            "sceneSummary": seg.scene_summary,
                            "srcIn": seg.src_in_sec,
                            "srcOut": seg.src_out_sec,
                            "availableSec": available,
                        }),
                        line.text,
                        task.payload
                            .get("instruction")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                    )
                } else {
                    let seg_json = task
                        .payload
                        .get("segment")
                        .cloned()
                        .ok_or_else(|| AppError::validation("Script task missing scriptId or segment payload"))?;
                    let draft = task
                        .payload
                        .get("draft")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let instruction = task
                        .payload
                        .get("instruction")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    (seg_json, draft, instruction)
                };
                let llm_ready = health
                    .and_then(|h| h.llm_ready)
                    .unwrap_or(false)
                    || settings
                        .models
                        .iter()
                        .any(|m| m.role == "LLM" && m.status == "ready");
                let cloud_active = self.cloud_fallback_active()
                    || health
                        .map(|h| {
                            h.cloud_enabled.unwrap_or(false)
                                && h.cloud_configured.unwrap_or(false)
                        })
                        .unwrap_or(false);
        let style_profile = self
                    .repo
                    .get_latest_published_style_profile(&task.project_id)
                    .ok()
                    .flatten();
                let seg_dur = segment_val
                    .get("availableSec")
                    .and_then(|v| v.as_f64())
                    .filter(|v| v.is_finite() && *v > 0.0);
                let style_ctx = build_style_context(style_profile.as_ref(), &instruction, seg_dur);
                let mut payload = serde_json::json!({
                    "segment": segment_val,
                    "planConfirmed": true,
                    "authorizedNotes": style_ctx.authorized_notes,
                    "draft": draft,
                    "charsPerSec": style_ctx.chars_per_sec,
                    "pauseSec": style_ctx.pause_sec,
                    "useModel": llm_ready || cloud_active,
                    "allowCloudFallback": true,
                    "allowFallback": true,
                });
                if let Some(sp_json) = style_ctx.style_profile_json {
                    if let Some(obj) = payload.as_object_mut() {
                        obj.insert("styleProfile".to_string(), sp_json);
                    }
                }
                Ok(SidecarTaskRequest {
                    kind: "pipeline.script",
                    payload,
                })
            }
            TaskKind::Voice => {
                let voice_id = task
                    .payload
                    .get("voiceId")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&settings.default_voice_preset_id);
                let _preset = self.ensure_voice_allowed(voice_id)?;
                let seg_id = task
                    .payload
                    .get("segmentId")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| AppError::validation("Voice task missing segmentId"))?;
                let seg = self.repo.get_workbench_segment(seg_id)?;
                let text = task
                    .payload
                    .get("text")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_default();
                let out_path = self
                    .data_dir
                    .join("projects")
                    .join(&seg.project_id)
                    .join("voice")
                    .join(format!(
                        "{}-{}.wav",
                        sanitize_path_component(seg_id),
                        &Uuid::new_v4().simple().to_string()[..8]
                    ));
                let style_profile = self
                    .repo
                    .get_latest_published_style_profile(&task.project_id)
                    .ok()
                    .flatten();
                let style_ctx = build_style_context(style_profile.as_ref(), "", None);
                let effective_speed = task
                    .payload
                    .get("speed")
                    .and_then(|v| v.as_f64())
                    .or(style_ctx.voice_speed_default)
                    .or(Some(settings.default_voice_speed));
                let effective_pause_ms = task
                    .payload
                    .get("pauseMs")
                    .and_then(|v| v.as_i64())
                    .map(|v| v as i32)
                    .or(style_ctx.voice_pause_ms_default);
                let params = Self::build_canonical_voice_params(
                    effective_speed,
                    task.payload.get("pitch").and_then(|v| v.as_f64()),
                    Some(settings.default_pause_level),
                    effective_pause_ms,
                    task.payload.get("pronunciations").cloned(),
                );
                let kind = if task
                    .payload
                    .get("regenerate")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
                {
                    "pipeline.voiceRegenerate"
                } else {
                    "pipeline.voice"
                };
                Ok(SidecarTaskRequest {
                    kind,
                    payload: serde_json::json!({
                        "segment": {
                            "id": seg.id,
                            "text": text,
                            "confirmed": true,
                            "availableSec": (seg.src_out_sec - seg.src_in_sec).max(0.5),
                        },
                        "voiceId": voice_id,
                        "params": params,
                        "outPath": out_path.display().to_string(),
                    }),
                })
            }
            TaskKind::Subtitle => {
                let mut payload = task.payload.clone();
                if let Some(mat_id) = task.material_id.as_deref() {
                    let full_fidelity = task
                        .payload
                        .get("fullFidelity")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(settings.full_fidelity);
                    if let Ok(edl) =
                        build_edl_for_material_with_fidelity(&self.repo, mat_id, full_fidelity)
                    {
                        if let Some(obj) = payload.as_object_mut() {
                            obj.entry("edl".to_string()).or_insert_with(|| {
                                build_sidecar_edl_payload(&edl, full_fidelity)
                            });
                        }
                    }
                }
                Ok(SidecarTaskRequest {
                    kind: "pipeline.subtitle",
                    payload,
                })
            }
            TaskKind::Render | TaskKind::Export => {
                let mat_id = task
                    .material_id
                    .as_deref()
                    .ok_or_else(|| AppError::validation("Export task missing materialId"))?;
                let project = self.repo.get_project(&task.project_id)?;
                let mat = self.repo.get_material(mat_id)?;
                if mat.project_id != project.id {
                    return Err(AppError::validation(
                        "Export material does not belong to task project",
                    ));
                }
                if is_demo_material(&mat) {
                    return Err(AppError::validation(DEMO_MATERIAL_ERROR_MSG));
                }
                let source_path = mat.file_path.clone().ok_or_else(|| {
                    AppError::validation(format!(
                        "Material '{}' has no local source filePath to export",
                        mat.title
                    ))
                })?;
                if is_demo_media_path(&source_path) {
                    return Err(AppError::validation(DEMO_MATERIAL_ERROR_MSG));
                }
                let full_fidelity = task
                    .payload
                    .get("fullFidelity")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(settings.full_fidelity);
                let edl = build_edl_for_material_with_fidelity(&self.repo, mat_id, full_fidelity)?;
                let sidecar_edl = build_sidecar_edl_payload(&edl, full_fidelity);

                let export_id = task.payload.get("exportId").and_then(|v| v.as_str());
                let collection = mat
                    .metadata
                    .get("collection")
                    .and_then(|v| v.as_str())
                    .unwrap_or("默认合集");
                let episode_num = mat
                    .episode_id
                    .as_deref()
                    .and_then(|eid| self.repo.get_episode(eid).ok())
                    .map(|e| e.episode_number.max(1))
                    .unwrap_or(1);
                let revision = task
                    .payload
                    .get("revision")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(1)
                    .max(1);
                let output_dir = task
                    .payload
                    .get("outputDir")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .or_else(|| expand_home_path(&settings.output_dir).map(|p| p.display().to_string()))
                    .unwrap_or_else(|| self.data_dir.join("exports").display().to_string());

                let mut rights = build_rights_snapshot(&mat, false);
                if task
                    .payload
                    .get("bgmApproved")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
                {
                    if let Some(obj) = rights.as_object_mut() {
                        obj.insert("bgmApproved".to_string(), serde_json::json!(true));
                    }
                }
                let plan_confirmed = task
                    .payload
                    .get("planConfirmed")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let budget_approved_opt = task
                    .payload
                    .get("budgetApproved")
                    .and_then(|v| v.as_bool());
                let quality_approved_opt = task
                    .payload
                    .get("qualityApproved")
                    .and_then(|v| v.as_bool());
                let gates = self.validate_export_gates(
                    &task.project_id,
                    mat_id,
                    task.payload.get("quality").filter(|v| !v.is_null()).cloned(),
                    Some(plan_confirmed),
                    budget_approved_opt,
                    quality_approved_opt,
                )?;
                let cues = task
                    .payload
                    .get("cues")
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!([]));
                let (default_w, default_h, default_vert) =
                    parse_export_resolution(&settings.export_resolution);
                let render = task.payload.get("render").cloned().unwrap_or_else(|| {
                    serde_json::json!({
                        "sourceVolume": 0,
                        "narrationVolume": 1,
                        "fadeSec": 0.1,
                        "width": default_w,
                        "height": default_h,
                        "vertical": settings.export_vertical || default_vert,
                        "burnSubtitles": settings.export_burn_subtitles,
                    })
                });

                let mut payload = serde_json::json!({
                    "sourcePath": source_path,
                    "edl": sidecar_edl,
                    "fullFidelity": full_fidelity,
                    "outputDir": output_dir,
                    "project": project.name,
                    "collection": collection,
                    "episode": episode_num,
                    "revision": revision,
                    "editPlanVersion": edl.version,
                    "source": {
                        "materialId": mat.id,
                        "sourceUrl": mat.source_url,
                        "fingerprint": mat.fingerprint,
                        "rawFingerprint": mat.raw_fingerprint,
                    },
                    "rights": rights,
                    "quality": gates.quality,
                    "planConfirmed": gates.plan_confirmed,
                    "budgetApproved": gates.budget_approved,
                    "budgetSnapshot": gates.budget_snapshot,
                    "cues": cues,
                    "render": render,
                });
                if let Some(eid) = export_id {
                    if let Some(obj) = payload.as_object_mut() {
                        obj.insert(
                            "exportId".to_string(),
                            serde_json::Value::String(eid.to_string()),
                        );
                    }
                }
                Ok(SidecarTaskRequest {
                    kind: "export",
                    payload,
                })
            }
        }
    }

    /// Triggers the single-slot dispatch loop in the background if not already running.
    pub fn trigger_dispatch(&self) {
        let exec = self.clone();
        tokio::spawn(async move {
            let _ = exec.run_dispatch_cycle().await;
        });
    }

    /// Checks sidecar health, dispatches queued tasks sequentially (single-slot), streams NDJSON
    /// events, persists cursors/progress/artifacts, and continues until queue empty or unhealthy.
    pub async fn run_dispatch_cycle(&self) -> AppResult<usize> {
        if self
            .dispatch_running
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Ok(0);
        }

        let _guard = DispatchFlagGuard(self.dispatch_running.clone());
        let mut executed = 0usize;

        loop {
            let client = match self.sidecar_client() {
                Ok(c) => c,
                Err(_) => break,
            };
            if client.health(1500).await.is_err() {
                // Sidecar not healthy: never dispatch tasks while engine is down.
                break;
            }

            let next_task = match self.tasks.dispatch_next()? {
                Some(t) => t,
                None => break,
            };

            let _ = self.execute_dispatched_task(&client, &next_task).await;
            executed += 1;
        }

        Ok(executed)
    }

    /// Executes an already-`running` task against the sidecar HTTP + NDJSON contract.
    pub async fn execute_dispatched_task(
        &self,
        client: &SidecarClient,
        task: &TaskRecord,
    ) -> AppResult<TaskRecord> {
        let live_health = match task.kind {
            TaskKind::Analyze | TaskKind::Suggest | TaskKind::Prune | TaskKind::Script => {
                client.health(2000).await.ok()
            }
            _ => None,
        };
        let req = match self.build_sidecar_request_with_health(task, live_health.as_ref()) {
            Ok(r) => r,
            Err(err) => {
                let _ = self.tasks.apply_fail_callback(
                    &task.id,
                    TaskFailCallback {
                        error_code: format!("{:?}", err.code).to_uppercase(),
                        error_message: err.message.clone(),
                        stage: Some(task.stage.clone()),
                        seq: None,
                        actual_cost: None,
                    },
                );
                return Err(err);
            }
        };

        // Mark batch item running when its task begins execution.
        let _ = self.repo.sync_batch_item_running_for_task(&task.id);

        // Mark material crawling when a crawl task begins execution.
        if task.kind == TaskKind::Crawl {
            if let Some(ref mat_id) = task.material_id {
                let _ = self.repo.update_material_status(UpdateMaterialStatusInput {
                    material_id: mat_id.clone(),
                    status: MaterialStatus::Crawling,
                    progress: Some(0),
                    error_message: None,
                });
            }
        }

        let submitted = match client.submit_task(&task.id, req.kind, req.payload).await {
            Ok(s) => s,
            Err(err) => {
                let code_str = err_code_to_wire(err.code);
                let _ = self.tasks.apply_fail_callback(
                    &task.id,
                    TaskFailCallback {
                        error_code: code_str.to_string(),
                        error_message: err.message.clone(),
                        stage: Some(task.stage.clone()),
                        seq: None,
                        actual_cost: None,
                    },
                );
                return Err(err);
            }
        };

        let _ = self.repo.set_task_sidecar_id(&task.id, &submitted.task_id);
        let after_seq = task.sidecar_cursor_seq.max(0) as u64;

        let tasks_svc = self.tasks.clone();
        let repo = self.repo.clone();
        let task_clone = task.clone();

        let terminal_res = client
            .stream_events(&submitted.task_id, after_seq, |evt| {
                apply_sidecar_event(&repo, &tasks_svc, &task_clone, evt);
            })
            .await;

        match terminal_res {
            Ok(Some(evt)) => {
                if evt.status == "completed" {
                    if let Some(result) = evt.result {
                        let _ = self.apply_terminal_artifacts(task, &result);
                    }
                    if matches!(task.kind, TaskKind::Analyze | TaskKind::Suggest | TaskKind::Prune) {
                        if let Some(ref mat_id) = task.material_id {
                            if let Err(err) = self.ensure_segment_thumbnails(mat_id).await {
                                tracing::warn!(
                                    material_id = %mat_id,
                                    error = %err,
                                    "failed to generate segment thumbnails after analysis (non-blocking)"
                                );
                            }
                        }
                    }
                } else if evt.status == "failed" {
                    self.apply_failure_artifacts(task, evt.error.as_ref());
                }
                self.repo.get_task(&task.id)
            }
            Ok(None) => {
                // Stream closed before terminal event; poll snapshot once.
                match client.get_task(&submitted.task_id).await {
                    Ok(snap) => {
                        let synth = SidecarTaskEvent {
                            task_id: snap.task_id,
                            seq: snap.seq,
                            status: snap.status,
                            stage: snap.stage,
                            progress: snap.progress,
                            message: snap.message,
                            result: snap.result,
                            error: snap.error,
                        };
                        apply_sidecar_event(&self.repo, &self.tasks, task, &synth);
                        if synth.status == "completed" {
                            if let Some(result) = synth.result {
                                let _ = self.apply_terminal_artifacts(task, &result);
                            }
                        } else if synth.status == "failed" {
                            self.apply_failure_artifacts(task, synth.error.as_ref());
                        }
                        self.repo.get_task(&task.id)
                    }
                    Err(err) => Err(err),
                }
            }
            Err(err) => {
                // Stream disconnected; leave task marked failed/retryable with clear code.
                let code_str = err_code_to_wire(err.code);
                let _ = self.tasks.apply_fail_callback(
                    &task.id,
                    TaskFailCallback {
                        error_code: code_str.to_string(),
                        error_message: err.message.clone(),
                        stage: Some(task.stage.clone()),
                        seq: None,
                        actual_cost: None,
                    },
                );
                let _ = self
                    .repo
                    .mark_batch_item_failed_for_task(&task.id, &format!("{code_str}: {}", err.message), false);
                Err(err)
            }
        }
    }

    /// Reconciles `running` tasks against sidecar snapshots/events after reconnect or restart (RV-01 / D05).
    pub async fn reconcile_running_tasks(&self) -> AppResult<ReconcileReport> {
        let client = self.sidecar_client()?;
        let running = self.repo.list_tasks(None, Some(TaskStatus::Running))?;
        let mut report = ReconcileReport {
            checked_task_ids: Vec::new(),
            updated_task_ids: Vec::new(),
            recovered_to_queue_ids: Vec::new(),
            failed_task_ids: Vec::new(),
        };

        for task in running {
            report.checked_task_ids.push(task.id.clone());
            let Some(ref sidecar_id) = task.sidecar_task_id else {
                // No sidecar task was ever submitted: return cleanly to queued.
                let _ = self.repo.transition_task_status_with_cost(
                    &task.id,
                    TaskStatus::Failed,
                    Some(&task.stage),
                    None,
                    Some("INTERRUPTED".to_string()),
                    Some("任务未提交到 sidecar，已标记可重试".to_string()),
                    None,
                );
                report.failed_task_ids.push(task.id);
                continue;
            };

            match client.get_task(sidecar_id).await {
                Ok(snap) => {
                    let after_seq = task.sidecar_cursor_seq.max(0) as u64;
                    if snap.seq > after_seq {
                        let repo = self.repo.clone();
                        let tasks_svc = self.tasks.clone();
                        let task_clone = task.clone();
                        if let Ok(Some(last)) = client
                            .stream_events(sidecar_id, after_seq, |evt| {
                                apply_sidecar_event(&repo, &tasks_svc, &task_clone, evt);
                            })
                            .await
                        {
                            if last.status == "completed" {
                                if let Some(result) = last.result {
                                    let _ = self.apply_terminal_artifacts(&task, &result);
                                }
                            } else if last.status == "failed" {
                                self.apply_failure_artifacts(&task, last.error.as_ref());
                            }
                            report.updated_task_ids.push(task.id);
                        }
                    }
                }
                Err(_) => {
                    let _ = self.tasks.apply_fail_callback(
                        &task.id,
                        TaskFailCallback {
                            error_code: "SIDECAR_UNAVAILABLE".to_string(),
                            error_message: "sidecar 丢失任务快照，已标记为失败可重试".to_string(),
                            stage: Some(task.stage.clone()),
                            seq: None,
                            actual_cost: None,
                        },
                    );
                    report.failed_task_ids.push(task.id);
                }
            }
        }

        Ok(report)
    }

    /// Cancels a task in SQLite and sends cooperative cancellation to the running sidecar task.
    pub async fn cancel_task(&self, task_id: &str) -> AppResult<TaskRecord> {
        let existing = self.repo.get_task(task_id)?;
        if existing.status == TaskStatus::Running {
            if let Some(ref sid) = existing.sidecar_task_id {
                if let Ok(client) = self.sidecar_client() {
                    let _ = client.cancel_task(sid).await;
                }
            }
        }
        self.tasks.cancel(task_id)
    }

    /// Real `regenerate_script` backed by sidecar `pipeline.script` (no longer `NOT_IMPLEMENTED`).
    /// If sidecar is unavailable, returns a structured error without faking success.
    pub async fn regenerate_script_now(
        &self,
        script_id: &str,
        instruction: Option<String>,
    ) -> AppResult<ScriptLine> {
        let line = self.repo.get_script(script_id)?;
        let seg = self.repo.get_workbench_segment(&line.segment_id)?;
        self.repo.ensure_material_is_source(&seg.material_id)?;
        let client = self.sidecar_client()?;
        let health = client.health(2000).await.map_err(|e| {
            AppError::inference_unavailable(format!(
                "Python sidecar 不可用，无法重生成文案：{}",
                e.message
            ))
        })?;
        let cloud_active = self.cloud_fallback_active()
            || (health.cloud_enabled.unwrap_or(false) && health.cloud_configured.unwrap_or(false));
        let use_model = health.llm_ready.unwrap_or(health.models_ready) || cloud_active;

        let style_profile = self
            .repo
            .get_latest_published_style_profile(&seg.project_id)
            .ok()
            .flatten();
        let seg_dur = (seg.src_out_sec - seg.src_in_sec).max(0.5);
        let style_ctx = build_style_context(
            style_profile.as_ref(),
            instruction.as_deref().unwrap_or(""),
            Some(seg_dur),
        );
        let task_id = format!("script-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let mut payload = serde_json::json!({
            "segment": {
                "id": seg.id,
                "title": seg.title,
                "sceneSummary": seg.scene_summary,
                "srcIn": seg.src_in_sec,
                "srcOut": seg.src_out_sec,
                "availableSec": seg_dur,
            },
            "planConfirmed": true,
            "authorizedNotes": style_ctx.authorized_notes,
            "draft": line.text,
            "charsPerSec": style_ctx.chars_per_sec,
            "pauseSec": style_ctx.pause_sec,
            "useModel": use_model,
            "allowCloudFallback": true,
            "allowFallback": true,
        });
        if let Some(sp_json) = style_ctx.style_profile_json {
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("styleProfile".to_string(), sp_json);
            }
        }

        let snap = client.submit_task(&task_id, "pipeline.script", payload).await?;
        let final_evt = client.stream_events(&snap.task_id, 0, |_| {}).await?;
        let evt = final_evt.ok_or_else(|| {
            AppError::inference_unavailable("Sidecar stream closed before script completed")
        })?;
        if evt.status == "failed" {
            if let Some(err) = evt.error {
                return Err(AppError::new(
                    map_sidecar_error_code(&err.code),
                    err.message,
                ));
            }
            return Err(AppError::inference_unavailable("Script regeneration failed"));
        }
        let result = evt.result.unwrap_or(serde_json::Value::Null);
        let text = extract_first_script_candidate(&result).ok_or_else(|| {
            AppError::inference_unavailable("Sidecar returned no script candidates")
        })?;
        self.repo.update_script(script_id, &text)
    }

    /// Generates script/polish candidate options via sidecar `pipeline.script` without auto-overwriting DB,
    /// preserving `inferenceSource` (`local`/`cloud`), `routedFrom`, and `fallbackError`.
    pub async fn generate_script_candidates_now(
        &self,
        segment_id: &str,
        instruction: Option<String>,
        draft_override: Option<String>,
    ) -> AppResult<crate::models::ScriptCandidatesResult> {
        let seg = self.repo.get_workbench_segment(segment_id)?;
        self.repo.ensure_material_is_source(&seg.material_id)?;
        let existing_script = self
            .repo
            .list_scripts(&seg.material_id)?
            .into_iter()
            .find(|s| s.segment_id == segment_id);
        let script_id = existing_script.as_ref().map(|s| s.id.clone());
        let draft = draft_override
            .or_else(|| existing_script.map(|s| s.text))
            .unwrap_or_default();

        let client = self.sidecar_client()?;
        let health = client.health(2000).await.map_err(|e| {
            AppError::inference_unavailable(format!(
                "Python sidecar 不可用，无法生成候选文案：{}",
                e.message
            ))
        })?;
        let cloud_active = self.cloud_fallback_active()
            || (health.cloud_enabled.unwrap_or(false) && health.cloud_configured.unwrap_or(false));
        let use_model = health.llm_ready.unwrap_or(health.models_ready) || cloud_active;

        let style_profile = self
            .repo
            .get_latest_published_style_profile(&seg.project_id)
            .ok()
            .flatten();
        let seg_dur = (seg.src_out_sec - seg.src_in_sec).max(0.5);
        let style_ctx = build_style_context(
            style_profile.as_ref(),
            instruction.as_deref().unwrap_or(""),
            Some(seg_dur),
        );
        let task_id = format!("polish-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let mut payload = serde_json::json!({
            "segment": {
                "id": seg.id,
                "title": seg.title,
                "status": seg.status.as_str(),
                "sceneSummary": seg.scene_summary,
                "srcIn": seg.src_in_sec,
                "srcOut": seg.src_out_sec,
                "availableSec": seg_dur,
            },
            "planConfirmed": true,
            "authorizedNotes": style_ctx.authorized_notes,
            "draft": draft,
            "charsPerSec": style_ctx.chars_per_sec,
            "pauseSec": style_ctx.pause_sec,
            "useModel": use_model,
            "allowCloudFallback": true,
            "allowFallback": true,
        });
        if let Some(sp_json) = style_ctx.style_profile_json {
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("styleProfile".to_string(), sp_json);
            }
        }

        let snap = client.submit_task(&task_id, "pipeline.script", payload).await?;
        let final_evt = client.stream_events(&snap.task_id, 0, |_| {}).await?;
        let evt = final_evt.ok_or_else(|| {
            AppError::inference_unavailable("Sidecar stream closed before candidates returned")
        })?;
        if evt.status == "failed" {
            return Err(sidecar_event_error(&evt, "AI 辅助润色失败"));
        }
        let result = evt.result.unwrap_or(serde_json::Value::Null);
        let raw_cands = result
            .get("candidates")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let mut candidates = Vec::new();
        for item in raw_cands {
            if let Some(s) = item.as_str() {
                if !s.trim().is_empty() {
                    candidates.push(crate::models::ScriptCandidateItem {
                        text: s.trim().to_string(),
                        de_ai_hits: Vec::new(),
                        needs_review: false,
                        timing: None,
                    });
                }
            } else if let Some(s) = item.get("text").and_then(|v| v.as_str()) {
                if !s.trim().is_empty() {
                    let de_ai = item.get("deAi");
                    let hits = de_ai
                        .and_then(|d| d.get("hits"))
                        .and_then(|v| v.as_array())
                        .cloned()
                        .unwrap_or_default();
                    let needs_review = de_ai
                        .and_then(|d| d.get("needsReview"))
                        .and_then(|v| v.as_bool())
                        .unwrap_or(!hits.is_empty());
                    candidates.push(crate::models::ScriptCandidateItem {
                        text: s.trim().to_string(),
                        de_ai_hits: hits,
                        needs_review,
                        timing: item.get("timing").cloned(),
                    });
                }
            }
        }
        if candidates.is_empty() {
            return Err(AppError::inference_unavailable("Sidecar 返回候选文案为空"));
        }

        Ok(crate::models::ScriptCandidatesResult {
            segment_id: segment_id.to_string(),
            script_id,
            candidates,
            stub: result
                .get("stub")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
            model_version: result
                .get("modelVersion")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .to_string(),
            inference_source: result
                .get("inferenceSource")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            routed_from: result
                .get("routedFrom")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            fallback_error: result
                .get("fallbackError")
                .filter(|v| !v.is_null())
                .cloned(),
            cloud_usage: extract_cloud_usage(&result),
        })
    }

    /// Imports a local video file into the project pool via sidecar `ingest.importLocal`
    /// (validating container, copying to project imports dir, computing fingerprint, enforcing dedup).
    #[allow(clippy::too_many_arguments)]
    pub async fn import_local_material(
        &self,
        project_id: &str,
        file_path: &str,
        material_id: Option<&str>,
        category_id: Option<&str>,
        title: Option<&str>,
        rights_status: Option<RightsStatus>,
        evidence_ref: Option<&str>,
    ) -> AppResult<crate::models::Material> {
        let _ = self.repo.get_project(project_id)?;
        let imports_dir = self
            .data_dir
            .join("projects")
            .join(project_id)
            .join("imports");
        let copied = validate_and_import_media_file(
            file_path,
            &imports_dir,
            FilePickKind::Video,
            MAX_VIDEO_IMPORT_BYTES,
        )?;
        let dest_dir = self
            .data_dir
            .join("projects")
            .join(project_id)
            .join("media");
        std::fs::create_dir_all(&dest_dir)
            .map_err(|e| AppError::io(format!("创建项目媒体目录失败：{e}")))?;
        let ext = copied
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("mp4");
        let target_id = material_id
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("mat-local-{}", &Uuid::new_v4().simple().to_string()[..8]));
        let dest = dest_dir.join(format!("{}.{}", sanitize_path_component(&target_id), ext));

        let (_, known_fingerprints) = self
            .repo
            .list_project_dedup_sets(project_id, material_id)?;

        let eff_rights = rights_status.unwrap_or(RightsStatus::Authorized);
        let eff_evidence = evidence_ref
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("local-manual-upload");
        let rights_json = serde_json::json!({
            "status": match eff_rights {
                RightsStatus::Cc => "CC",
                RightsStatus::Authorized => "AUTHORIZED",
                RightsStatus::Restricted => "RESTRICTED",
                RightsStatus::Unknown => "UNKNOWN",
            },
            "evidenceRef": eff_evidence,
            "scopeApproved": matches!(eff_rights, RightsStatus::Cc | RightsStatus::Authorized),
            "validNow": matches!(eff_rights, RightsStatus::Cc | RightsStatus::Authorized),
        });

        let client = self.sidecar_client()?;
        let task_id = format!("import-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let payload = serde_json::json!({
            "path": copied.display().to_string(),
            "dest": dest.display().to_string(),
            "rights": rights_json,
            "knownFingerprints": known_fingerprints,
        });
        let snap = client
            .submit_task(&task_id, "ingest.importLocal", payload)
            .await?;
        let final_evt = tokio::time::timeout(
            std::time::Duration::from_secs(120),
            client.stream_events(&snap.task_id, 0, |_| {}),
        )
        .await
        .map_err(|_| AppError::new(crate::error::ErrorCode::ProcessTimeout, "本地视频导入超时"))??;

        let evt = final_evt
            .ok_or_else(|| AppError::sidecar_unavailable("Sidecar 事件流在导入完成前关闭"))?;
        if evt.status == "failed" {
            let mut err = sidecar_event_error(&evt, "本地视频导入失败");
            if err.code == crate::error::ErrorCode::DuplicateAsset {
                if let Ok(existing_mats) = self.repo.list_materials(Some(project_id), None) {
                    let matched_id = existing_mats.into_iter().find_map(|m| {
                        if m.status == MaterialStatus::Discarded || is_demo_material(&m) {
                            return None;
                        }
                        let fp = m.file_path.as_deref()?;
                        if files_have_identical_content(&copied, Path::new(fp)) {
                            Some(m.id)
                        } else {
                            None
                        }
                    });
                    if let Some(existing_id) = matched_id {
                        err = err.with_details(serde_json::json!({
                            "existingMaterialId": existing_id,
                            "reason": "duplicate_material",
                        }));
                    }
                }
            }
            let _ = std::fs::remove_file(&copied);
            return Err(err);
        }
        let result = evt.result.unwrap_or(serde_json::Value::Null);
        let out_file = result
            .get("filePath")
            .and_then(|v| v.as_str())
            .unwrap_or(&dest.display().to_string())
            .to_string();
        let pub_fp = result
            .get("publishedFingerprint")
            .or_else(|| result.get("fingerprint"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let raw_fp = result
            .get("rawFingerprint")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let dur_sec = result.get("durationSec").and_then(|v| v.as_f64());
        let meta = result.get("metadata").cloned();

        // Remove staged copy if sidecar published a separate file.
        if out_file != copied.display().to_string() {
            let _ = std::fs::remove_file(&copied);
        }

        let saved_mat = if let Some(existing_id) = material_id.filter(|s| !s.trim().is_empty()) {
            let existing = self.repo.get_material(existing_id)?;
            if matches!(
                existing.status,
                MaterialStatus::Failed | MaterialStatus::Queued | MaterialStatus::Candidate
            ) {
                let _ = self.repo.update_material_status(UpdateMaterialStatusInput {
                    material_id: existing_id.to_string(),
                    status: MaterialStatus::WaitingUpload,
                    progress: Some(0),
                    error_message: None,
                })?;
            }
            self.repo.apply_material_result(
                existing_id,
                MaterialResultCallback {
                    task_id: None,
                    status: Some(MaterialStatus::Ready),
                    file_path: Some(out_file),
                    duration_sec: dur_sec,
                    fingerprint: pub_fp.clone(),
                    raw_fingerprint: raw_fp,
                    published_fingerprint: pub_fp,
                    source_id: None,
                    validator: None,
                    error_message: None,
                    metadata: meta,
                },
            )?
        } else {
            let fallback_title = std::path::Path::new(file_path)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("本地导入视频");
            let created = self.repo.add_material_to_pool(crate::models::AddMaterialInput {
                project_id: project_id.to_string(),
                category_id: category_id.map(|s| s.to_string()),
                episode_id: None,
                source_url: format!("local://{target_id}"),
                title: title
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(fallback_title)
                    .to_string(),
                duration_sec: dur_sec,
                thumbnail: None,
                status: Some(MaterialStatus::WaitingUpload),
                role: Some(crate::models::MaterialRole::Reference),
                rights_status: Some(eff_rights),
                file_path: Some(out_file.clone()),
                metadata: Some(serde_json::json!({
                    "evidenceRef": eff_evidence,
                    "source": if eff_evidence == "local-seed-upload" {
                        "seed-upload"
                    } else {
                        "manual-upload"
                    },
                })),
            })?;
            self.repo.apply_material_result(
                &created.id,
                MaterialResultCallback {
                    task_id: None,
                    status: Some(MaterialStatus::Ready),
                    file_path: Some(out_file),
                    duration_sec: dur_sec,
                    fingerprint: pub_fp.clone(),
                    raw_fingerprint: raw_fp,
                    published_fingerprint: pub_fp,
                    source_id: None,
                    validator: None,
                    error_message: None,
                    metadata: meta,
                },
            )?
        };

        // Best-effort single cover thumbnail extraction so imported videos display real frames.
        if saved_mat.thumbnail.trim().is_empty() {
            if let Some(ref media_path) = saved_mat.file_path {
                if is_usable_local_seed_path(media_path) {
                    if let Some(cover_path) = self
                        .extract_material_cover_thumbnail(
                            &saved_mat.id,
                            media_path,
                            saved_mat.duration_sec,
                        )
                        .await
                    {
                        if let Ok(updated) = self.repo.update_material_metadata(
                            crate::models::UpdateMaterialMetadataInput {
                                material_id: saved_mat.id.clone(),
                                category_id: None,
                                clear_category: None,
                                episode_id: None,
                                clear_episode: None,
                                title: None,
                                thumbnail: Some(cover_path),
                                rights_status: None,
                                metadata: None,
                            },
                        ) {
                            return Ok(updated);
                        }
                    }
                }
            }
        }

        Ok(saved_mat)
    }

    /// Best-effort extraction of a single cover frame via sidecar `media.thumbnails`.
    async fn extract_material_cover_thumbnail(
        &self,
        material_id: &str,
        media_path: &str,
        duration_sec: f64,
    ) -> Option<String> {
        let client = self.sidecar_client().ok()?;
        let thumb_root = self
            .data_dir
            .join("cache")
            .join("thumbs")
            .join(sanitize_path_component(material_id));
        std::fs::create_dir_all(&thumb_root).ok()?;
        let dest_path = thumb_root.join("cover.jpg");
        if dest_path.is_file() {
            return Some(dest_path.display().to_string());
        }
        let batch_dir =
            thumb_root.join(format!("cover-{}", &Uuid::new_v4().simple().to_string()[..8]));
        let sample_time = if duration_sec.is_finite() && duration_sec > 0.4 {
            (duration_sec * 0.25).clamp(0.1, 2.0)
        } else {
            0.0
        };
        let task_id = format!("cover-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let payload = serde_json::json!({
            "path": media_path,
            "times": [(sample_time * 1000.0).round() / 1000.0],
            "outputDir": batch_dir.display().to_string(),
            "width": 320,
            "imageFormat": "jpg",
        });
        let snap = client
            .submit_task(&task_id, "media.thumbnails", payload)
            .await
            .ok()?;
        let evt = tokio::time::timeout(
            std::time::Duration::from_secs(15),
            client.stream_events(&snap.task_id, 0, |_| {}),
        )
        .await
        .ok()?
        .ok()??;
        let out = if evt.status == "completed" {
            let src_from_result = evt
                .result
                .as_ref()
                .and_then(|v| {
                    v.as_array()
                        .or_else(|| v.get("thumbnails").and_then(|t| t.as_array()))
                        .or_else(|| v.get("frames").and_then(|t| t.as_array()))
                })
                .and_then(|arr| arr.first())
                .and_then(|item| item.get("path"))
                .and_then(|v| v.as_str())
                .map(PathBuf::from)
                .filter(|p| p.is_file());
            let fallback_src = batch_dir.join("frame-0000.jpg");
            let chosen =
                src_from_result.or_else(|| fallback_src.is_file().then_some(fallback_src));
            if let Some(src_file) = chosen {
                let moved = std::fs::rename(&src_file, &dest_path)
                    .or_else(|_| std::fs::copy(&src_file, &dest_path).map(|_| ()));
                if moved.is_ok() {
                    Some(dest_path.display().to_string())
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };
        let _ = std::fs::remove_dir_all(&batch_dir);
        out
    }

    /// IN-03: Searches YouTube candidates interactively via sidecar `ingest.search` without
    /// occupying the single-slot batch queue. Never downloads video files.
    /// Automatically filters or annotates candidates present in `creation_history`.
    pub async fn search_youtube_candidates(
        &self,
        query: &str,
        limit: Option<u32>,
        project_id: Option<&str>,
    ) -> AppResult<Vec<YoutubeCandidate>> {
        self.search_youtube_candidates_with_filter(query, limit, project_id, None)
            .await
    }

    pub async fn search_youtube_candidates_with_filter(
        &self,
        query: &str,
        limit: Option<u32>,
        project_id: Option<&str>,
        hide_created_override: Option<bool>,
    ) -> AppResult<Vec<YoutubeCandidate>> {
        let trimmed = query.trim();
        if trimmed.is_empty() || trimmed.chars().count() > 200 {
            return Err(AppError::new(
                crate::error::ErrorCode::BadRequest,
                "搜索关键词长度须在 1–200 个字符之间",
            ));
        }
        let effective_limit = limit.unwrap_or(10);
        if !(1..=20).contains(&effective_limit) {
            return Err(AppError::new(
                crate::error::ErrorCode::BadRequest,
                "搜索数量 limit 须在 1–20 之间",
            ));
        }

        let hide_created = hide_created_override.unwrap_or_else(|| {
            self.repo
                .get_settings()
                .map(|s| s.hide_created_videos)
                .unwrap_or(true)
        });
        let request_limit = if hide_created {
            (effective_limit + 10).min(20)
        } else {
            effective_limit
        };

        let client = self.sidecar_client()?;
        let task_id = format!("search-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let mut payload = serde_json::json!({
            "query": trimmed,
            "limit": request_limit,
            "excludeChinese": true,
            "minDurationSec": 600,
        });
        if hide_created {
            if let Ok((exclude_ids, exclude_urls)) = self.repo.list_excluded_youtube_ids_and_urls() {
                if let Some(obj) = payload.as_object_mut() {
                    if !exclude_ids.is_empty() {
                        obj.insert("excludeIds".to_string(), serde_json::json!(exclude_ids));
                    }
                    if !exclude_urls.is_empty() {
                        obj.insert("excludeUrls".to_string(), serde_json::json!(exclude_urls));
                    }
                }
            }
        }
        if let Some(pid) = project_id.filter(|s| !s.trim().is_empty()) {
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("projectId".to_string(), serde_json::json!(pid));
            }
        }

        let snap = client.submit_task(&task_id, "ingest.search", payload).await?;
        let final_evt = tokio::time::timeout(
            std::time::Duration::from_secs(45),
            client.stream_events(&snap.task_id, 0, |_| {}),
        )
        .await
        .map_err(|_| {
            AppError::new(
                crate::error::ErrorCode::IngestNetwork,
                "YouTube 关键词搜索超时（45s），请检查网络或稍后重试",
            )
        })??;

        let evt = final_evt.ok_or_else(|| {
            AppError::sidecar_unavailable("Sidecar 事件流在搜索完成前关闭")
        })?;
        if evt.status == "failed" {
            return Err(sidecar_event_error(&evt, "YouTube 搜索失败"));
        }
        if evt.status == "cancelled" {
            return Err(AppError::new(
                crate::error::ErrorCode::IngestFailed,
                "搜索任务已取消",
            ));
        }

        let result = evt.result.unwrap_or(serde_json::Value::Null);
        let raw_items = result
            .get("candidates")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let mut out = Vec::with_capacity(raw_items.len().min(effective_limit as usize));
        for item in raw_items {
            if let Some(mut cand) = parse_search_candidate_value(&item) {
                let hit = self
                    .repo
                    .find_creation_history_for_candidate(&cand.id, &cand.webpage_url)
                    .ok()
                    .flatten();
                if hide_created && hit.is_some() {
                    continue;
                }
                cand.created_history = hit;
                out.push(cand);
                if out.len() >= effective_limit as usize {
                    break;
                }
            }
        }
        Ok(out)
    }

    /// IN-03: Parses a single YouTube URL interactively via sidecar `ingest.parse` and normalizes
    /// metadata into `YoutubeCandidate`. Never downloads video files.
    pub async fn parse_youtube_url(&self, url: &str) -> AppResult<YoutubeCandidate> {
        let trimmed = url.trim();
        if trimmed.is_empty()
            || (!trimmed.starts_with("http://") && !trimmed.starts_with("https://"))
        {
            return Err(AppError::new(
                crate::error::ErrorCode::BadRequest,
                "请输入合法的 http/https YouTube 视频链接",
            ));
        }

        let client = self.sidecar_client()?;
        let task_id = format!("parse-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let payload = serde_json::json!({ "url": trimmed });
        let snap = client.submit_task(&task_id, "ingest.parse", payload).await?;
        let final_evt = tokio::time::timeout(
            std::time::Duration::from_secs(45),
            client.stream_events(&snap.task_id, 0, |_| {}),
        )
        .await
        .map_err(|_| {
            AppError::new(
                crate::error::ErrorCode::IngestNetwork,
                "YouTube 链接解析超时（45s），请检查网络或稍后重试",
            )
        })??;

        let evt = final_evt.ok_or_else(|| {
            AppError::sidecar_unavailable("Sidecar 事件流在解析完成前关闭")
        })?;
        if evt.status == "failed" {
            return Err(sidecar_event_error(&evt, "YouTube 链接解析失败"));
        }

        let result = evt.result.unwrap_or(serde_json::Value::Null);
        let id = result
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let webpage_url = result
            .get("sourceUrl")
            .or_else(|| result.get("webpageUrl"))
            .and_then(|v| v.as_str())
            .unwrap_or(trimmed)
            .to_string();
        let license = result
            .get("license")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let rights_status = if license
            .as_deref()
            .map(|l| l.to_ascii_uppercase().contains("CC"))
            .unwrap_or(false)
        {
            "cc".to_string()
        } else {
            "unknown".to_string()
        };

        let normalized_id = if id.is_empty() {
            format!("yt-{}", &Uuid::new_v4().simple().to_string()[..8])
        } else {
            id
        };
        let created_history = self
            .repo
            .find_creation_history_for_candidate(&normalized_id, &webpage_url)
            .ok()
            .flatten();

        Ok(YoutubeCandidate {
            id: normalized_id,
            title: result
                .get("title")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            duration_sec: result
                .get("durationSec")
                .or_else(|| result.get("duration"))
                .and_then(|v| v.as_f64()),
            thumbnail: result
                .get("thumbnail")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            uploader: result
                .get("uploader")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            webpage_url,
            rights_status,
            license,
            width: result
                .get("width")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32),
            height: result
                .get("height")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32),
            similarity: None,
            similarity_reason: None,
            matched_queries: Vec::new(),
            seed_index: None,
            method: None,
            confidence: None,
            created_history,
        })
    }

    /// Safely deletes a material across ALL statuses.
    /// - Checks `exports` references before cancelling tasks when `!force`.
    /// - Best-effort cancels any active (`queued`/`running`/`paused`) tasks for the material.
    /// - Deletes associated segments/scripts, unlinks episodes/batch_items/exports (when `force`),
    ///   releases raw/published fingerprints, and leaves `creation_history` intact.
    /// - Cleans `<data_dir>/cache/thumbs/<sanitized_id>` and optionally removes the local media file
    ///   ONLY when it resolves strictly inside `<data_dir>/imports/` or `<data_dir>/media/` and is
    ///   not referenced by any other material row.
    pub async fn delete_material(
        &self,
        material_id: &str,
        delete_files: bool,
        force: bool,
    ) -> AppResult<crate::models::DeleteMaterialResult> {
        let counts = self.repo.get_material_related_counts(material_id)?;
        if counts.exports_count > 0 && !force {
            let mat = self.repo.get_material(material_id)?;
            return Err(AppError::conflict(format!(
                "素材「{}」已关联 {} 条导出记录，请确认保留导出记录并解除关联后再删除",
                mat.title, counts.exports_count
            ))
            .with_details(serde_json::json!({
                "reason": "has_exports",
                "exportCount": counts.exports_count,
                "materialId": material_id,
            })));
        }

        let active_task_ids = self.repo.list_active_task_ids_for_material(material_id)?;
        let mut cancelled_tasks_count = 0usize;
        for tid in active_task_ids {
            if self.cancel_task(&tid).await.is_ok() {
                cancelled_tasks_count += 1;
            }
        }

        let mat_before = self.repo.get_material(material_id)?;
        let mat_file_path_opt = mat_before
            .file_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        let mat_content_key = mat_file_path_opt
            .as_deref()
            .filter(|fp| !is_demo_media_path(fp))
            .and_then(|fp| file_content_key(Path::new(fp)));

        let (mat, mut summary) = self.repo.delete_material_record(material_id, force)?;
        summary.cancelled_tasks_count = cancelled_tasks_count;

        // Collect all style_profile source_videos paths pointing at this material file OR any
        // legacy `<data_dir>/imports/references/` copy with identical content so deleted items
        // never reappear as "历史参考" or seeds.
        let mut paths_to_unlink: Vec<String> = Vec::new();
        let mut candidate_ref_files_to_remove: Vec<String> = Vec::new();
        if let Some(ref raw_fp) = mat_file_path_opt {
            paths_to_unlink.push(raw_fp.clone());
            if let Ok(canon) = std::fs::canonicalize(raw_fp) {
                let cs = canon.display().to_string();
                if cs != *raw_fp {
                    paths_to_unlink.push(cs);
                }
            }
        }
        if let Some(ref target_key) = mat_content_key {
            if let Ok(profiles) = self.repo.list_style_profiles(&mat.project_id) {
                for prof in profiles {
                    for src in prof.source_videos {
                        let trimmed = src.trim();
                        if trimmed.is_empty() || !is_inside_references_dir(&self.data_dir, trimmed) {
                            continue;
                        }
                        if file_content_key(Path::new(trimmed)).as_ref() == Some(target_key) {
                            if !paths_to_unlink.iter().any(|p| p == trimmed) {
                                paths_to_unlink.push(trimmed.to_string());
                            }
                            if !candidate_ref_files_to_remove.iter().any(|p| p == trimmed) {
                                candidate_ref_files_to_remove.push(trimmed.to_string());
                            }
                        }
                    }
                }
            }
            // Also check orphaned duplicate copies sitting in `<data_dir>/imports/references/`.
            let refs_dir = self.data_dir.join("imports").join("references");
            if let Ok(entries) = std::fs::read_dir(&refs_dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if !p.is_file() {
                        continue;
                    }
                    if file_content_key(&p).as_ref() == Some(target_key) {
                        let ps = p.display().to_string();
                        if !paths_to_unlink.iter().any(|x| x == &ps) {
                            paths_to_unlink.push(ps.clone());
                        }
                        if !candidate_ref_files_to_remove.iter().any(|x| x == &ps) {
                            candidate_ref_files_to_remove.push(ps);
                        }
                    }
                }
            }
        }
        if !paths_to_unlink.is_empty() {
            let _ = self
                .repo
                .remove_paths_from_style_profiles(Some(&mat.project_id), &paths_to_unlink);
        }

        let sanitized = sanitize_path_component(&mat.id);
        let (removed_thumbs, thumb_bytes) =
            crate::maintenance::remove_material_thumb_cache_dir(&self.data_dir, &sanitized);
        summary.removed_thumb_files = removed_thumbs;
        summary.freed_bytes = summary.freed_bytes.saturating_add(thumb_bytes);

        if delete_files {
            if let Some(raw_fp) = mat.file_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                if is_demo_media_path(raw_fp) {
                    summary.skipped_files.push(raw_fp.to_string());
                } else {
                    let still_used = self
                        .repo
                        .is_file_path_referenced_by_other_material(&mat.id, raw_fp)
                        .unwrap_or(true)
                        || self
                            .repo
                            .is_file_path_referenced_by_any_style_profile(raw_fp)
                            .unwrap_or(true);
                    if still_used {
                        summary.skipped_files.push(raw_fp.to_string());
                    } else if let Some(freed) =
                        remove_managed_media_file(&self.data_dir, raw_fp)
                    {
                        summary.deleted_files.push(raw_fp.to_string());
                        summary.freed_bytes = summary.freed_bytes.saturating_add(freed);
                    } else {
                        summary.skipped_files.push(raw_fp.to_string());
                    }
                }
            }
            for ref_fp in candidate_ref_files_to_remove {
                if summary.deleted_files.iter().any(|d| d == &ref_fp) {
                    continue;
                }
                let still_used = self
                    .repo
                    .is_file_path_referenced_by_other_material(&mat.id, &ref_fp)
                    .unwrap_or(true)
                    || self
                        .repo
                        .is_file_path_referenced_by_any_style_profile(&ref_fp)
                        .unwrap_or(true);
                if !still_used {
                    if let Some(freed) = remove_managed_reference_file(&self.data_dir, &ref_fp) {
                        summary.deleted_files.push(ref_fp);
                        summary.freed_bytes = summary.freed_bytes.saturating_add(freed);
                    }
                }
            }
        }

        Ok(summary)
    }

    /// Idempotently reconciles legacy `<data_dir>/imports/references/` entries stored in
    /// `style_profiles.source_videos_json`:
    /// - If a reference file's content matches an existing material in the same project
    ///   (size + SHA-256), rewrites the profile path to the material's real `file_path`
    ///   and deletes the duplicate copy under `imports/references/` once unreferenced.
    /// - If a reference file is unique (no matching material), creates a `ready` material row
    ///   (`source = "style-reference"`) with fingerprint so it can be listed, played, deleted,
    ///   and used in similar search uniformly.
    pub fn reconcile_legacy_style_references(
        &self,
        project_id: Option<&str>,
    ) -> AppResult<crate::models::LegacyRefReconcileReport> {
        let mut report = crate::models::LegacyRefReconcileReport::default();
        let profiles = match project_id {
            Some(pid) => self.repo.list_style_profiles(pid)?,
            None => self.repo.list_all_style_profiles()?,
        };
        if profiles.is_empty() {
            return Ok(report);
        }

        // Quick exit when no profile references `<data_dir>/imports/references/`
        let has_legacy = profiles.iter().any(|prof| {
            prof.source_videos
                .iter()
                .any(|p| is_inside_references_dir(&self.data_dir, p))
        });
        if !has_legacy {
            return Ok(report);
        }

        // Group profiles by project_id so we only hash each project's materials once.
        let mut by_project: std::collections::BTreeMap<String, Vec<StyleProfile>> =
            std::collections::BTreeMap::new();
        for prof in profiles {
            by_project
                .entry(prof.project_id.clone())
                .or_default()
                .push(prof);
        }

        let mut candidate_files_to_delete: Vec<String> = Vec::new();
        let mut hash_cache: std::collections::HashMap<String, Option<(u64, String)>> =
            std::collections::HashMap::new();
        let mut get_key = |path: &str| -> Option<(u64, String)> {
            if let Some(cached) = hash_cache.get(path) {
                return cached.clone();
            }
            let val = file_content_key(Path::new(path));
            hash_cache.insert(path.to_string(), val.clone());
            val
        };

        for (pid, proj_profiles) in by_project {
            // Map content key -> canonical material file_path for existing real materials.
            let mut key_to_mat_path: std::collections::HashMap<(u64, String), String> =
                std::collections::HashMap::new();
            let mut known_mat_paths: std::collections::HashSet<String> =
                std::collections::HashSet::new();
            if let Ok(mats) = self.repo.list_materials(Some(&pid), None) {
                for m in mats {
                    if m.status == MaterialStatus::Discarded || is_demo_material(&m) {
                        continue;
                    }
                    let Some(fp) = m.file_path.as_deref().map(str::trim).filter(|s| !s.is_empty())
                    else {
                        continue;
                    };
                    if !is_usable_local_seed_path(fp) {
                        continue;
                    }
                    known_mat_paths.insert(fp.to_string());
                    if let Ok(canon) = std::fs::canonicalize(fp) {
                        known_mat_paths.insert(canon.display().to_string());
                    }
                    if let Some(k) = get_key(fp) {
                        key_to_mat_path.entry(k).or_insert_with(|| fp.to_string());
                    }
                }
            }

            for prof in proj_profiles {
                let mut changed = false;
                let mut new_sources: Vec<String> = Vec::with_capacity(prof.source_videos.len());
                for raw in &prof.source_videos {
                    let trimmed = raw.trim();
                    if trimmed.is_empty() {
                        changed = true;
                        continue;
                    }
                    let candidate = if !is_inside_references_dir(&self.data_dir, trimmed) {
                        trimmed.to_string()
                    } else if known_mat_paths.contains(trimmed) {
                        // Already represented as a material row pointing at this exact file.
                        trimmed.to_string()
                    } else if !is_usable_local_seed_path(trimmed) {
                        report.skipped_missing_count += 1;
                        trimmed.to_string()
                    } else if let Some(key) = get_key(trimmed) {
                        if let Some(existing_mat_path) = key_to_mat_path.get(&key).cloned() {
                            changed = true;
                            report.deduplicated_refs_count += 1;
                            if existing_mat_path != trimmed
                                && !candidate_files_to_delete.iter().any(|p| p == trimmed)
                            {
                                candidate_files_to_delete.push(trimmed.to_string());
                            }
                            existing_mat_path
                        } else {
                            // Unique legacy reference video: promote to a real `materials` row
                            // so it is uniformly listed, playable, deletable, and used in seeds.
                            let stem = Path::new(trimmed)
                                .file_stem()
                                .and_then(|s| s.to_str())
                                .filter(|s| !s.trim().is_empty())
                                .unwrap_or("历史参考视频");
                            let short_hash = &key.1[..key.1.len().min(12)];
                            let source_url = format!("local://style-ref-{short_hash}");
                            let created_opt = self
                                .repo
                                .add_material_to_pool(crate::models::AddMaterialInput {
                                    project_id: pid.clone(),
                                    category_id: None,
                                    episode_id: None,
                                    source_url,
                                    title: stem.to_string(),
                                    duration_sec: None,
                                    thumbnail: None,
                                    status: Some(MaterialStatus::WaitingUpload),
                                    role: Some(crate::models::MaterialRole::Reference),
                                    rights_status: Some(RightsStatus::Authorized),
                                    file_path: Some(trimmed.to_string()),
                                    metadata: Some(serde_json::json!({
                                        "source": "style-reference",
                                        "reconciledFrom": trimmed,
                                    })),
                                })
                                .and_then(|mat| {
                                    let fp_str = format!("sha256:{}", key.1);
                                    self.repo.apply_material_result(
                                        &mat.id,
                                        MaterialResultCallback {
                                            task_id: None,
                                            status: Some(MaterialStatus::Ready),
                                            file_path: Some(trimmed.to_string()),
                                            duration_sec: None,
                                            fingerprint: Some(fp_str.clone()),
                                            raw_fingerprint: Some(fp_str.clone()),
                                            published_fingerprint: Some(fp_str),
                                            source_id: None,
                                            validator: None,
                                            error_message: None,
                                            metadata: Some(serde_json::json!({
                                                "source": "style-reference",
                                                "reconciledFrom": trimmed,
                                            })),
                                        },
                                    )
                                });
                            if let Ok(_promoted) = created_opt {
                                report.created_materials_count += 1;
                                known_mat_paths.insert(trimmed.to_string());
                                key_to_mat_path.insert(key, trimmed.to_string());
                            }
                            trimmed.to_string()
                        }
                    } else {
                        report.skipped_missing_count += 1;
                        trimmed.to_string()
                    };

                    if new_sources.iter().any(|existing| existing == &candidate) {
                        changed = true;
                    } else {
                        new_sources.push(candidate);
                    }
                }

                if changed {
                    self.repo
                        .update_style_profile_source_videos(&prof.id, &new_sources)?;
                    report.rewritten_profiles_count += 1;
                }
            }
        }

        // Delete duplicate files in `<data_dir>/imports/references/` only if unreferenced everywhere.
        for dup_path in candidate_files_to_delete {
            let used_by_profile = self
                .repo
                .is_file_path_referenced_by_any_style_profile(&dup_path)
                .unwrap_or(true);
            let used_by_material = self
                .repo
                .is_file_path_referenced_by_other_material("", &dup_path)
                .unwrap_or(true);
            if !used_by_profile
                && !used_by_material
                && remove_managed_reference_file(&self.data_dir, &dup_path).is_some()
            {
                report.deleted_duplicate_files.push(dup_path);
            }
        }

        Ok(report)
    }

    /// Best-effort async extraction of missing cover thumbnails for real local ready/used materials.
    pub async fn backfill_missing_material_thumbnails(&self) -> usize {
        let Ok(mats) = self.repo.list_materials(None, None) else {
            return 0;
        };
        let mut updated_count = 0usize;
        for mat in mats {
            if !matches!(mat.status, MaterialStatus::Ready | MaterialStatus::Used)
                || is_demo_material(&mat)
                || !mat.thumbnail.trim().is_empty()
            {
                continue;
            }
            let Some(ref media_path) = mat.file_path else {
                continue;
            };
            if !is_usable_local_seed_path(media_path) {
                continue;
            }
            if let Some(cover_path) = self
                .extract_material_cover_thumbnail(&mat.id, media_path, mat.duration_sec)
                .await
            {
                if self
                    .repo
                    .update_material_metadata(crate::models::UpdateMaterialMetadataInput {
                        material_id: mat.id.clone(),
                        category_id: None,
                        clear_category: None,
                        episode_id: None,
                        clear_episode: None,
                        title: None,
                        thumbnail: Some(cover_path),
                        rights_status: None,
                        metadata: None,
                    })
                    .is_ok()
                {
                    updated_count += 1;
                }
            }
        }
        updated_count
    }

    /// Resolves a progressive HTTPS stream URL for previewing a YouTube candidate video
    /// via sidecar `POST /preview`.
    pub async fn resolve_candidate_preview(
        &self,
        video_id: Option<&str>,
        source_url: Option<&str>,
        max_height: Option<u32>,
    ) -> AppResult<crate::models::CandidatePreviewResult> {
        let client = self.sidecar_client()?;
        client.resolve_preview(video_id, source_url, max_height).await
    }

    /// Searches YouTube for videos similar to one or more project seed videos (materials,
    /// style-training reference videos, or newly selected local videos) via sidecar
    /// `ingest.findSimilar`. Copies external paths into `<data_dir>/imports/references/`.
    /// Never downloads candidate videos.
    #[allow(clippy::too_many_arguments)]
    pub async fn search_similar_youtube<F>(
        &self,
        reference_paths: Option<&[String]>,
        seed_paths: Option<&[String]>,
        material_ids: Option<&[String]>,
        reference_path: Option<&str>,
        material_id: Option<&str>,
        project_id: Option<&str>,
        include_project_seeds: Option<bool>,
        limit: Option<u32>,
        queries: Option<&[String]>,
        use_model: Option<bool>,
        allow_fallback: Option<bool>,
        hide_created_override: Option<bool>,
        search_id: Option<&str>,
        mut on_progress: F,
    ) -> AppResult<SimilarSearchResult>
    where
        F: FnMut(SimilarSearchProgressEvent) + Send,
    {
        const MAX_SEEDS: usize = 50;
        let effective_limit = limit.unwrap_or(10);
        if !(1..=20).contains(&effective_limit) {
            return Err(AppError::new(
                crate::error::ErrorCode::BadRequest,
                "搜索数量 limit 须在 1–20 之间",
            ));
        }

        let cleaned_queries: Vec<String> = match queries {
            Some(list) => {
                let mut out = Vec::new();
                for raw in list {
                    let trimmed = raw.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    if trimmed.chars().count() > 200 {
                        return Err(AppError::new(
                            crate::error::ErrorCode::BadRequest,
                            "附加关键词单条长度不能超过 200 个字符",
                        ));
                    }
                    if !out.iter().any(|existing: &String| existing == trimmed) {
                        out.push(trimmed.to_string());
                    }
                }
                if out.len() > 8 {
                    return Err(AppError::new(
                        crate::error::ErrorCode::BadRequest,
                        "附加关键词最多支持 8 条",
                    ));
                }
                out
            }
            None => Vec::new(),
        };

        struct ResolvedSeed {
            raw_path: String,
            fallback_title: Option<String>,
            fallback_duration: Option<f64>,
            fallback_thumbnail: Option<String>,
            source_kind: &'static str,
        }

        let mut raw_seeds: Vec<ResolvedSeed> = Vec::new();
        let mut skipped_demo: Vec<serde_json::Value> = Vec::new();
        let mut skipped_missing: Vec<serde_json::Value> = Vec::new();

        // 1. Collect explicit material IDs (single + multi), skipping demo/empty/unreadable files
        let mut mat_ids: Vec<String> = Vec::new();
        if let Some(list) = material_ids {
            for raw in list {
                let trimmed = raw.trim();
                if !trimmed.is_empty() && !mat_ids.iter().any(|x| x == trimmed) {
                    mat_ids.push(trimmed.to_string());
                }
            }
        }
        if let Some(mid) = material_id.map(str::trim).filter(|s| !s.is_empty()) {
            if !mat_ids.iter().any(|x| x == mid) {
                mat_ids.push(mid.to_string());
            }
        }
        for mid in &mat_ids {
            let mat = self.repo.get_material(mid)?;
            let fp = mat
                .file_path
                .as_deref()
                .map(str::trim)
                .unwrap_or("");
            if is_demo_material(&mat) || is_demo_media_path(fp) {
                skipped_demo.push(serde_json::json!({
                    "materialId": mat.id,
                    "title": mat.title,
                    "path": fp,
                    "reason": "demo",
                }));
                continue;
            }
            if !is_usable_local_seed_path(fp) {
                skipped_missing.push(serde_json::json!({
                    "materialId": mat.id,
                    "title": mat.title,
                    "path": fp,
                    "reason": if fp.is_empty() { "empty" } else { "missing_or_unreadable" },
                }));
                continue;
            }
            let thumb = if mat.thumbnail.trim().is_empty() {
                None
            } else {
                Some(mat.thumbnail.clone())
            };
            let dur = if mat.duration_sec.is_finite() && mat.duration_sec > 0.0 {
                Some(mat.duration_sec)
            } else {
                None
            };
            raw_seeds.push(ResolvedSeed {
                raw_path: fp.to_string(),
                fallback_title: Some(mat.title),
                fallback_duration: dur,
                fallback_thumbnail: thumb,
                source_kind: "material",
            });
        }

        // 2. Collect explicit reference/seed paths (single + multi), rejecting path traversal
        //    and skipping demo static paths or missing/unreadable files.
        let mut explicit_paths: Vec<String> = Vec::new();
        for group in [reference_paths, seed_paths].into_iter().flatten() {
            for raw in group {
                let trimmed = raw.trim();
                if !trimmed.is_empty() && !explicit_paths.iter().any(|x| x == trimmed) {
                    explicit_paths.push(trimmed.to_string());
                }
            }
        }
        if let Some(p) = reference_path.map(str::trim).filter(|s| !s.is_empty()) {
            if !explicit_paths.iter().any(|x| x == p) {
                explicit_paths.push(p.to_string());
            }
        }
        for path in explicit_paths {
            if is_demo_media_path(&path) {
                skipped_demo.push(serde_json::json!({
                    "path": path,
                    "reason": "demo",
                }));
                continue;
            }
            let p = Path::new(&path);
            if p.components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
            {
                return Err(AppError::validation(format!(
                    "文件路径不允许包含 '..'：'{path}'"
                )));
            }
            if !is_usable_local_seed_path(&path) {
                skipped_missing.push(serde_json::json!({
                    "path": path,
                    "reason": if !p.is_absolute() { "non_absolute" } else { "missing_or_unreadable" },
                }));
                continue;
            }
            let title = p
                .file_name()
                .and_then(|n| n.to_str())
                .map(|s| s.to_string());
            raw_seeds.push(ResolvedSeed {
                raw_path: path,
                fallback_title: title,
                fallback_duration: None,
                fallback_thumbnail: None,
                source_kind: "reference",
            });
        }

        // 3. Auto-discovery from ALL real usable local videos in the current project
        //    (defaults to true when no explicit seeds are supplied).
        let explicit_requested = !raw_seeds.is_empty();
        let mut total_available_seeds: usize = 0;
        let mut auto_capped_note: Option<String> = None;
        if raw_seeds.is_empty() && include_project_seeds.unwrap_or(true) {
            if let Some(pid) = project_id.map(str::trim).filter(|s| !s.is_empty()) {
                let mut seen_auto_paths = std::collections::HashSet::new();
                if let Ok(mut mats) = self
                    .repo
                    .list_materials_filtered(Some(pid), None, Some(crate::models::MaterialRole::Reference))
                {
                    // Prioritize ready materials first, then any other reference row with a real local file.
                    mats.sort_by_key(|m| match m.status {
                        MaterialStatus::Ready | MaterialStatus::Used => 0_u8,
                        _ => 1_u8,
                    });
                    for mat in mats {
                        let fp = mat.file_path.as_deref().map(str::trim).unwrap_or("");
                        if is_demo_material(&mat) || is_demo_media_path(fp) {
                            skipped_demo.push(serde_json::json!({
                                "materialId": mat.id,
                                "title": mat.title,
                                "path": fp,
                                "reason": "demo",
                            }));
                            continue;
                        }
                        if !is_usable_local_seed_path(fp) {
                            if !fp.is_empty() {
                                skipped_missing.push(serde_json::json!({
                                    "materialId": mat.id,
                                    "title": mat.title,
                                    "path": fp,
                                    "reason": "missing_or_unreadable",
                                }));
                            }
                            continue;
                        }
                        let canon_key = std::fs::canonicalize(fp)
                            .map(|p| p.display().to_string())
                            .unwrap_or_else(|_| fp.to_string());
                        if !seen_auto_paths.insert(canon_key) {
                            continue;
                        }
                        total_available_seeds += 1;
                        if raw_seeds.len() >= MAX_SEEDS {
                            continue;
                        }
                        raw_seeds.push(ResolvedSeed {
                            raw_path: fp.to_string(),
                            fallback_title: Some(mat.title),
                            fallback_duration: if mat.duration_sec.is_finite()
                                && mat.duration_sec > 0.0
                            {
                                Some(mat.duration_sec)
                            } else {
                                None
                            },
                            fallback_thumbnail: if mat.thumbnail.trim().is_empty() {
                                None
                            } else {
                                Some(mat.thumbnail)
                            },
                            source_kind: "material",
                        });
                    }
                }
                if let Ok(profiles) = self.repo.list_style_profiles(pid) {
                    for profile in profiles {
                        for src in profile.source_videos {
                            let trimmed = src.trim();
                            if trimmed.is_empty() {
                                continue;
                            }
                            if is_demo_media_path(trimmed) {
                                skipped_demo.push(serde_json::json!({
                                    "path": trimmed,
                                    "reason": "demo",
                                }));
                                continue;
                            }
                            if !is_usable_local_seed_path(trimmed) {
                                skipped_missing.push(serde_json::json!({
                                    "path": trimmed,
                                    "reason": "missing_or_unreadable",
                                }));
                                continue;
                            }
                            let canon_key = std::fs::canonicalize(trimmed)
                                .map(|p| p.display().to_string())
                                .unwrap_or_else(|_| trimmed.to_string());
                            if !seen_auto_paths.insert(canon_key) {
                                continue;
                            }
                            total_available_seeds += 1;
                            if raw_seeds.len() >= MAX_SEEDS {
                                continue;
                            }
                            let title = Path::new(trimmed)
                                .file_name()
                                .and_then(|n| n.to_str())
                                .map(|s| s.to_string());
                            raw_seeds.push(ResolvedSeed {
                                raw_path: trimmed.to_string(),
                                fallback_title: title,
                                fallback_duration: None,
                                fallback_thumbnail: None,
                                source_kind: "style_reference",
                            });
                        }
                    }
                }
                if total_available_seeds > MAX_SEEDS {
                    auto_capped_note = Some(format!(
                        "当前项目共有 {total_available_seeds} 条可用真实视频，已自动选取前 {MAX_SEEDS} 条参与相似分析"
                    ));
                }
            }
        } else {
            total_available_seeds = raw_seeds.len();
        }

        if raw_seeds.is_empty() {
            return Err(AppError::new(
                crate::error::ErrorCode::NoRealSeedVideo,
                NO_REAL_SEED_MSG,
            )
            .with_details(serde_json::json!({
                "usableCount": 0,
                "demoCount": skipped_demo.len(),
                "missingCount": skipped_missing.len(),
                "skippedDemo": skipped_demo,
                "skippedMissing": skipped_missing,
            })));
        }

        // Validate and deduplicate canonical source paths AND content hashes before importing.
        // Files already stored inside app-managed dirs (including `<data_dir>/projects/<proj>/media/`)
        // are reused in place to avoid duplicating up to 50 videos on every search.
        let refs_dir = self.data_dir.join("imports").join("references");
        let mut seen_canonical = std::collections::HashSet::new();
        let mut seen_content_keys = std::collections::HashSet::new();
        let mut imported_seeds: Vec<(String, ResolvedSeed)> = Vec::new();
        for seed in raw_seeds {
            let trimmed = seed.raw_path.trim();
            if trimmed.is_empty() || is_demo_media_path(trimmed) {
                continue;
            }
            if !is_usable_local_seed_path(trimmed) {
                continue;
            }
            // Reject parent traversal / relative paths before checking duplicates
            let src_path = Path::new(trimmed);
            let mut canonical_opt = None;
            if src_path.is_absolute()
                && !src_path
                    .components()
                    .any(|c| matches!(c, std::path::Component::ParentDir))
            {
                if let Ok(canon) = std::fs::canonicalize(src_path) {
                    if !seen_canonical.insert(canon.clone()) {
                        continue;
                    }
                    if let Some(content_key) = file_content_key(&canon) {
                        if !seen_content_keys.insert(content_key) {
                            continue;
                        }
                    }
                    canonical_opt = Some(canon);
                }
            }
            if imported_seeds.len() >= MAX_SEEDS {
                if explicit_requested {
                    return Err(AppError::new(
                        crate::error::ErrorCode::BadRequest,
                        format!("每次最多支持传入 {MAX_SEEDS} 条种子视频进行相似推荐"),
                    ));
                }
                break;
            }
            let already_managed = canonical_opt.as_ref().is_some_and(|canon| {
                if !is_managed_media_path(&self.data_dir, canon) {
                    return false;
                }
                let ext = canon
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.to_ascii_lowercase())
                    .unwrap_or_default();
                FilePickKind::Video.extensions().contains(&ext.as_str())
            });
            let imported_str = if already_managed {
                canonical_opt
                    .map(|c| c.display().to_string())
                    .unwrap_or_else(|| trimmed.to_string())
            } else {
                let imported_path = validate_and_import_media_file(
                    trimmed,
                    &refs_dir,
                    FilePickKind::Video,
                    MAX_VIDEO_IMPORT_BYTES,
                )?;
                imported_path.display().to_string()
            };
            if !is_usable_local_seed_path(&imported_str) {
                continue;
            }
            imported_seeds.push((imported_str, seed));
        }

        if imported_seeds.is_empty() {
            return Err(AppError::new(
                crate::error::ErrorCode::NoRealSeedVideo,
                NO_REAL_SEED_MSG,
            )
            .with_details(serde_json::json!({
                "usableCount": 0,
                "demoCount": skipped_demo.len(),
                "missingCount": skipped_missing.len(),
                "skippedDemo": skipped_demo,
                "skippedMissing": skipped_missing,
            })));
        }

        let task_id = match search_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw_id) if is_valid_sidecar_task_id(raw_id) => raw_id.to_string(),
            Some(_) => {
                return Err(AppError::new(
                    crate::error::ErrorCode::BadRequest,
                    "任务 ID 格式不合法（仅允许字母、数字、下划线和连字符，长度 1–128）",
                ));
            }
            None => format!("similar-{}", &Uuid::new_v4().simple().to_string()[..8]),
        };

        let imported_paths: Vec<String> = imported_seeds
            .iter()
            .map(|(path, _)| path.clone())
            .filter(|p| is_usable_local_seed_path(p))
            .collect();
        if imported_paths.is_empty() {
            return Err(AppError::new(
                crate::error::ErrorCode::NoRealSeedVideo,
                NO_REAL_SEED_MSG,
            )
            .with_details(serde_json::json!({
                "usableCount": 0,
                "demoCount": skipped_demo.len(),
                "missingCount": skipped_missing.len(),
                "skippedDemo": skipped_demo,
                "skippedMissing": skipped_missing,
            })));
        }
        let primary_path = imported_paths[0].clone();

        let hide_created = hide_created_override.unwrap_or_else(|| {
            self.repo
                .get_settings()
                .map(|s| s.hide_created_videos)
                .unwrap_or(true)
        });
        let request_limit = if hide_created {
            (effective_limit + 10).min(20)
        } else {
            effective_limit
        };

        let client = self.sidecar_client()?;
        // NOTE: sidecar `ingest.findSimilar` forbids conflicting `referencePaths` + `referencePath`.
        // Pass only `referencePaths` and forward creation history as `excludeIds`/`excludeUrls`.
        let mut payload = serde_json::json!({
            "referencePaths": imported_paths,
            "limit": request_limit,
            "useModel": use_model.unwrap_or(true),
            "allowFallback": allow_fallback.unwrap_or(true),
            "excludeChinese": true,
            "minDurationSec": 600,
        });
        if hide_created {
            if let Ok((exclude_ids, exclude_urls)) = self.repo.list_excluded_youtube_ids_and_urls() {
                if let Some(obj) = payload.as_object_mut() {
                    if !exclude_ids.is_empty() {
                        obj.insert("excludeIds".to_string(), serde_json::json!(exclude_ids));
                    }
                    if !exclude_urls.is_empty() {
                        obj.insert("excludeUrls".to_string(), serde_json::json!(exclude_urls));
                    }
                }
            }
        }
        if !cleaned_queries.is_empty() {
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("queries".to_string(), serde_json::json!(cleaned_queries));
            }
        }

        let snap = client
            .submit_task(&task_id, "ingest.findSimilar", payload)
            .await?;
        on_progress(SimilarSearchProgressEvent {
            task_id: snap.task_id.clone(),
            stage: "ingest.findSimilar".to_string(),
            progress: 5,
            status: "running".to_string(),
            message: format!(
                "已提交 {} 条项目种子视频至相似视频推荐引擎…",
                imported_paths.len()
            ),
        });

        let timeout_secs = (120_u64 + (imported_paths.len() as u64) * 3).clamp(180, 300);
        let stream_res = tokio::time::timeout(
            std::time::Duration::from_secs(timeout_secs),
            client.stream_events(&snap.task_id, 0, |evt| {
                on_progress(SimilarSearchProgressEvent {
                    task_id: evt.task_id.clone(),
                    stage: evt.stage.clone(),
                    progress: evt.progress,
                    status: evt.status.clone(),
                    message: evt.message.clone().unwrap_or_default(),
                });
            }),
        )
        .await;

        let final_evt = match stream_res {
            Ok(inner) => inner?,
            Err(_) => {
                let _ = client.cancel_task(&snap.task_id).await;
                return Err(AppError::new(
                    crate::error::ErrorCode::ProcessTimeout,
                    format!("相似视频检索超时（{timeout_secs}s），已请求取消后台任务"),
                ));
            }
        };

        let evt = final_evt.ok_or_else(|| {
            AppError::sidecar_unavailable("Sidecar 事件流在相似视频检索完成前关闭")
        })?;
        if evt.status == "failed" {
            return Err(sidecar_event_error(&evt, "相似视频检索失败"));
        }
        if evt.status == "cancelled" {
            return Err(
                AppError::new(crate::error::ErrorCode::IngestFailed, "相似视频检索已取消")
                    .with_details(serde_json::json!({ "cancelled": true })),
            );
        }

        let result = evt.result.unwrap_or(serde_json::Value::Null);

        let mut references_out: Vec<SimilarSearchReference> = Vec::new();
        let sidecar_seeds = result
            .get("seeds")
            .or_else(|| result.get("references"))
            .and_then(|v| v.as_array());
        if let Some(arr) = sidecar_seeds {
            for (idx, item) in arr.iter().enumerate() {
                let seed_meta = imported_seeds.get(idx);
                let mut ref_item = parse_similar_reference_value(
                    Some(item),
                    seed_meta
                        .map(|(p, _)| p.as_str())
                        .unwrap_or(primary_path.as_str()),
                    seed_meta.and_then(|(_, s)| s.fallback_title.clone()),
                    seed_meta.and_then(|(_, s)| s.fallback_duration),
                    seed_meta.and_then(|(_, s)| s.fallback_thumbnail.clone()),
                );
                if let Some((_, seed)) = seed_meta {
                    if let Some(obj) = ref_item.metadata.as_object_mut() {
                        obj.entry("sourceKind".to_string())
                            .or_insert_with(|| serde_json::json!(seed.source_kind));
                    }
                }
                references_out.push(ref_item);
            }
        } else {
            // Build per-seed summaries combining sidecar `reference` on the first item
            let primary_raw = result.get("reference");
            for (idx, (imp_path, seed)) in imported_seeds.iter().enumerate() {
                let mut ref_item = parse_similar_reference_value(
                    if idx == 0 { primary_raw } else { None },
                    imp_path,
                    seed.fallback_title.clone(),
                    seed.fallback_duration,
                    seed.fallback_thumbnail.clone(),
                );
                if let Some(obj) = ref_item.metadata.as_object_mut() {
                    obj.entry("sourceKind".to_string())
                        .or_insert_with(|| serde_json::json!(seed.source_kind));
                }
                references_out.push(ref_item);
            }
        }

        let reference = references_out
            .first()
            .cloned()
            .unwrap_or_else(|| SimilarSearchReference {
                path: Some(primary_path),
                ..Default::default()
            });

        let queries_out = parse_string_array(result.get("queries"));
        let mut notes_out = match result.get("notes") {
            Some(serde_json::Value::Array(_)) => parse_string_array(result.get("notes")),
            Some(serde_json::Value::String(s)) if !s.trim().is_empty() => {
                vec![s.trim().to_string()]
            }
            _ => Vec::new(),
        };
        if let Some(cap_note) = auto_capped_note {
            if !notes_out.contains(&cap_note) {
                notes_out.insert(0, cap_note);
            }
        }
        let method = result
            .get("method")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("unknown")
            .to_string();
        let used_fallback = result
            .get("usedFallback")
            .and_then(|v| v.as_bool())
            .unwrap_or_else(|| {
                let m = method.to_ascii_lowercase();
                m.contains("heuristic") || m.contains("fallback") || m == "mixed"
            });

        let sidecar_excluded_ids = parse_string_array(result.get("excludedIds"));
        let sidecar_excluded_count = result
            .get("excludedCount")
            .and_then(|v| v.as_u64())
            .map(|n| n as u32)
            .unwrap_or(sidecar_excluded_ids.len() as u32);
        let excluded_short_count = result
            .get("excludedShortCount")
            .and_then(|v| v.as_u64())
            .map(|n| n as u32)
            .unwrap_or(0);
        let min_duration_sec = result
            .get("minDurationSec")
            .and_then(|v| v.as_u64())
            .map(|n| n as u32)
            .unwrap_or(600);
        let timings_ms = result.get("timingsMs").cloned();
        let raw_items = result
            .get("candidates")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let mut candidates = Vec::with_capacity(raw_items.len().min(effective_limit as usize));
        let mut local_excluded_ids = sidecar_excluded_ids;
        let mut local_filtered_count: u32 = 0;
        for item in raw_items {
            if let Some(mut cand) = parse_search_candidate_value(&item) {
                let hit = self
                    .repo
                    .find_creation_history_for_candidate(&cand.id, &cand.webpage_url)
                    .ok()
                    .flatten();
                if hide_created && hit.is_some() {
                    if !local_excluded_ids.iter().any(|x| x == &cand.id) {
                        local_excluded_ids.push(cand.id.clone());
                    }
                    local_filtered_count += 1;
                    continue;
                }
                cand.created_history = hit;
                if candidates.len() < effective_limit as usize {
                    candidates.push(cand);
                }
            }
        }
        let filtered_created_count = sidecar_excluded_count.max(local_excluded_ids.len() as u32).max(sidecar_excluded_count + local_filtered_count);
        let skipped_seeds = result
            .get("skippedSeeds")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let used_seed_count = references_out.len();
        let used_seed_summary = if !skipped_seeds.is_empty() {
            format!(
                "已分析 {used_seed_count} 条有效项目视频（跳过 {} 条无效/不可读种子）",
                skipped_seeds.len()
            )
        } else if total_available_seeds > used_seed_count {
            format!("已自动分析 {used_seed_count}/{total_available_seeds} 条项目真实视频")
        } else {
            format!("已自动分析全部 {used_seed_count} 条项目真实视频")
        };

        Ok(SimilarSearchResult {
            task_id: snap.task_id,
            reference,
            references: references_out,
            queries: queries_out,
            candidates,
            method,
            used_fallback,
            filtered_created_count,
            excluded_short_count,
            min_duration_sec,
            excluded_ids: local_excluded_ids,
            hide_created_applied: hide_created,
            timings_ms,
            notes: notes_out,
            total_available_seeds: Some(total_available_seeds.max(used_seed_count) as u32),
            used_seed_summary: Some(used_seed_summary),
            skipped_seeds,
        })
    }

    /// Best-effort cancellation for an in-flight interactive `ingest.findSimilar` sidecar task.
    pub async fn cancel_similar_youtube_search(&self, task_id: &str) -> AppResult<()> {
        let trimmed = task_id.trim();
        if !is_valid_sidecar_task_id(trimmed) {
            return Err(AppError::new(
                crate::error::ErrorCode::BadRequest,
                "任务 ID 格式不合法",
            ));
        }
        let client = self.sidecar_client()?;
        match client.cancel_task(trimmed).await {
            Ok(_) => Ok(()),
            Err(err) if err.code == crate::error::ErrorCode::NotFound => Ok(()),
            Err(err) => Err(err),
        }
    }

    /// NEW-03: Validates & copies local reference videos into `<data_dir>/imports/references/`,
    /// submits sidecar `pipeline.style`, streams progress events via `on_progress`, persists the
    /// resulting `StyleProfile` with auto-incremented version, and updates `projects.style_version`.
    #[allow(clippy::too_many_arguments)]
    pub async fn run_style_training<F>(
        &self,
        project_id: &str,
        video_paths: &[String],
        sample_text: Option<&str>,
        use_model: Option<bool>,
        allow_fallback: Option<bool>,
        mut on_progress: F,
    ) -> AppResult<StyleProfile>
    where
        F: FnMut(StyleProgressEvent) + Send,
    {
        const MAX_STYLE_VIDEOS: usize = 50;
        let _ = self.repo.get_project(project_id)?;
        if video_paths.is_empty() || video_paths.len() > MAX_STYLE_VIDEOS {
            return Err(AppError::new(
                crate::error::ErrorCode::BadRequest,
                format!("请选择 1–{MAX_STYLE_VIDEOS} 条本地参考视频进行分析"),
            ));
        }
        if let Some(txt) = sample_text {
            if txt.chars().count() > 20_000 {
                return Err(AppError::new(
                    crate::error::ErrorCode::BadRequest,
                    "样本文本长度不能超过 20,000 字符",
                ));
            }
        }

        // Reject any path that belongs to a `source`-role (YouTube crawled) material in the project pool.
        let source_mat_paths: std::collections::HashSet<String> = self
            .repo
            .list_materials_filtered(Some(project_id), None, Some(crate::models::MaterialRole::Source))
            .unwrap_or_default()
            .into_iter()
            .filter_map(|m| {
                let fp = m.file_path?.trim().to_string();
                if fp.is_empty() {
                    return None;
                }
                Some(
                    std::fs::canonicalize(&fp)
                        .map(|p| p.display().to_string())
                        .unwrap_or(fp),
                )
            })
            .collect();

        let refs_dir = self.data_dir.join("imports").join("references");
        let mut imported_paths = Vec::with_capacity(video_paths.len());
        for raw in video_paths {
            if is_demo_media_path(raw) {
                return Err(AppError::validation(DEMO_MATERIAL_ERROR_MSG));
            }
            let raw_trimmed = raw.trim();
            let raw_canon = std::fs::canonicalize(raw_trimmed)
                .map(|p| p.display().to_string())
                .unwrap_or_else(|_| raw_trimmed.to_string());
            if source_mat_paths.contains(&raw_canon) {
                return Err(AppError::validation(
                    "素材池中的 YouTube 源视频仅用于剪辑制作，不能用于风格训练；请选择上传的参考视频",
                ));
            }
            let raw_path = Path::new(raw.trim());
            let already_managed = raw_path.is_absolute()
                && !raw_path
                    .components()
                    .any(|c| matches!(c, std::path::Component::ParentDir))
                && std::fs::canonicalize(raw_path).ok().is_some_and(|canon| {
                    if !is_managed_media_path(&self.data_dir, &canon) {
                        return false;
                    }
                    let ext = canon
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|e| e.to_ascii_lowercase())
                        .unwrap_or_default();
                    FilePickKind::Video.extensions().contains(&ext.as_str())
                });
            if already_managed {
                if let Ok(canon) = std::fs::canonicalize(raw_path) {
                    imported_paths.push(canon.display().to_string());
                    continue;
                }
            }
            let copied = validate_and_import_media_file(
                raw,
                &refs_dir,
                FilePickKind::Video,
                MAX_VIDEO_IMPORT_BYTES,
            )?;
            imported_paths.push(copied.display().to_string());
        }

        let client = self.sidecar_client()?;
        let task_id = format!("style-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let mut payload = serde_json::json!({
            "videoPaths": imported_paths,
            "useModel": use_model.unwrap_or(true),
            "allowFallback": allow_fallback.unwrap_or(true),
        });
        if let Some(txt) = sample_text.map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("sampleText".to_string(), serde_json::json!(txt));
            }
        }

        let snap = client.submit_task(&task_id, "pipeline.style", payload).await?;
        on_progress(StyleProgressEvent {
            project_id: project_id.to_string(),
            task_id: snap.task_id.clone(),
            stage: "pipeline.style".to_string(),
            progress: 2,
            status: "running".to_string(),
            message: "已提交参考视频至本地风格分析引擎…".to_string(),
        });

        let project_id_owned = project_id.to_string();
        let timeout_secs = (imported_paths.len() as u64 * 180).clamp(180, 900);
        let stream_res = tokio::time::timeout(
            std::time::Duration::from_secs(timeout_secs),
            client.stream_events(&snap.task_id, 0, |evt| {
                on_progress(StyleProgressEvent {
                    project_id: project_id_owned.clone(),
                    task_id: evt.task_id.clone(),
                    stage: evt.stage.clone(),
                    progress: evt.progress,
                    status: evt.status.clone(),
                    message: evt.message.clone().unwrap_or_default(),
                });
            }),
        )
        .await;
        let final_evt = match stream_res {
            Ok(inner) => inner?,
            Err(_) => {
                let _ = client.cancel_task(&snap.task_id).await;
                return Err(AppError::new(
                    crate::error::ErrorCode::ProcessTimeout,
                    format!(
                        "风格训练分析超时（{timeout_secs}s），已请求取消后台任务；请减少参考视频数量或缩短时长后重试"
                    ),
                ));
            }
        };

        let evt = final_evt.ok_or_else(|| {
            AppError::sidecar_unavailable("Sidecar 事件流在风格分析完成前关闭")
        })?;
        if evt.status == "failed" {
            return Err(sidecar_event_error(&evt, "风格训练分析失败"));
        }
        if evt.status == "cancelled" {
            return Err(AppError::new(
                crate::error::ErrorCode::ProcessFailed,
                "风格训练任务已取消",
            ));
        }

        let result = evt.result.unwrap_or(serde_json::Value::Null);
        let profile = result.get("styleProfile").ok_or_else(|| {
            AppError::sidecar_unavailable("Sidecar 返回缺少 styleProfile 字段")
        })?;

        let scores = profile
            .get("scores")
            .cloned()
            .unwrap_or_else(|| serde_json::json!({}));
        let features = profile
            .get("features")
            .cloned()
            .unwrap_or_else(|| serde_json::json!({}));
        let confidence = profile
            .get("confidence")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let engine = profile
            .get("engine")
            .and_then(|v| v.as_str())
            .unwrap_or("ffmpeg-heuristic")
            .to_string();
        let notes: Vec<String> = profile
            .get("notes")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| item.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        let fallback_codes: Vec<String> = profile
            .get("fallbackCodes")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| item.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();

        self.repo.save_style_profile(
            project_id,
            scores,
            features,
            confidence,
            &engine,
            notes,
            fallback_codes,
            imported_paths,
        )
    }

    /// Creates a real export record & queued task bound together and triggers dispatch.
    /// Fails with structured `RIGHTS_BLOCKED` or `SIDECAR_UNAVAILABLE` rather than faking success.
    #[allow(clippy::too_many_arguments)]
    pub async fn start_export_task(
        &self,
        project_id: &str,
        material_id: &str,
        output_dir: Option<&str>,
        publish_meta: Option<PublishMetadataInput>,
        quality: Option<serde_json::Value>,
        render: Option<serde_json::Value>,
        cues: Option<serde_json::Value>,
        export_options: Option<ExportOptionsInput>,
    ) -> AppResult<ExportTaskStartResult> {
        let project = self.repo.get_project(project_id)?;
        let mat = self.repo.get_material(material_id)?;
        if mat.project_id != project.id {
            return Err(AppError::validation(
                "Material does not belong to the specified project",
            ));
        }
        crate::repo::Repository::ensure_source_role(&mat)?;
        if is_demo_material(&mat) {
            return Err(AppError::validation(DEMO_MATERIAL_ERROR_MSG));
        }

        let settings = self.repo.get_settings()?;
        if settings.rights_gate_enabled
            && matches!(
                mat.rights_status,
                RightsStatus::Unknown | RightsStatus::Restricted
            )
        {
            return Err(AppError::rights_blocked(format!(
                "导出被权利门禁拦截：素材「{}」当前权利状态为 {}",
                mat.title,
                mat.rights_status.as_str()
            )));
        }

        // Merge & validate ED-03 advanced export options (speed / vertical / BGM / fullFidelity / gates)
        let opts = export_options.unwrap_or_default();
        let full_fidelity = opts.full_fidelity.unwrap_or(settings.full_fidelity);

        // Validate EDL before enqueueing (respecting fullFidelity)
        let edl = build_edl_for_material_with_fidelity(&self.repo, material_id, full_fidelity)?;

        // Enforce real plan confirmation, quality report, and budget gates (no hardcoded bypasses).
        let gates = self.validate_export_gates(
            project_id,
            material_id,
            quality,
            opts.plan_confirmed,
            opts.budget_approved,
            opts.quality_approved,
        )?;

        let speed = opts.speed.unwrap_or(settings.export_speed);
        if !speed.is_finite() || !(0.5..=2.0).contains(&speed) {
            return Err(AppError::new(
                crate::error::ErrorCode::BadRequest,
                format!("导出倍速必须在 0.5–2.0 之间（当前：{speed}）"),
            ));
        }
        let (default_w, default_h, res_is_vertical) =
            parse_export_resolution(&settings.export_resolution);
        let vertical = opts
            .vertical
            .unwrap_or(settings.export_vertical || res_is_vertical);
        let raw_bgm = opts
            .bgm_path
            .as_deref()
            .or(settings.bgm_path.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let bgm_volume = opts.bgm_volume.unwrap_or(settings.bgm_volume);
        if !bgm_volume.is_finite() || !(0.0..=1.0).contains(&bgm_volume) {
            return Err(AppError::new(
                crate::error::ErrorCode::BadRequest,
                format!("BGM 音量必须在 0–1 之间（当前：{bgm_volume}）"),
            ));
        }
        let bgm_fade_sec = opts.bgm_fade_sec.unwrap_or(settings.bgm_fade_sec);
        if !bgm_fade_sec.is_finite() || bgm_fade_sec < 0.0 {
            return Err(AppError::new(
                crate::error::ErrorCode::BadRequest,
                format!("BGM 淡出秒数不能为负数（当前：{bgm_fade_sec}）"),
            ));
        }
        let bgm_approved = opts.bgm_approved.unwrap_or(settings.bgm_approved);
        let loudness_norm = opts.loudness_norm.unwrap_or(settings.export_loudness_norm);
        let bgm_ducking = opts.bgm_ducking.unwrap_or(settings.export_bgm_ducking);
        let raw_encoder = opts
            .encoder
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(settings.export_encoder.as_str());
        let encoder = crate::models::validate_export_encoder(raw_encoder)?.to_string();
        let raw_quality_preset = opts
            .quality_preset
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(settings.export_quality_preset.as_str());
        let (quality_tier, tier_preset, tier_crf) =
            crate::models::resolve_export_quality_preset(raw_quality_preset)?;
        let x264_preset = match opts.preset.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(p) => crate::models::validate_x264_preset(p)?.to_string(),
            None => tier_preset.to_string(),
        };
        let x264_crf = match opts.crf {
            Some(c) => crate::models::validate_crf(c)?,
            None => tier_crf,
        };

        // Enforce BGM authorization gate & copy user-picked BGM into imports/bgm/ (allowed root)
        let imported_bgm_path: Option<String> = if let Some(bgm_raw) = raw_bgm {
            if !bgm_approved {
                return Err(AppError::rights_blocked(
                    "使用背景音乐 (BGM) 前必须勾选并确认音乐使用授权",
                ));
            }
            let bgm_dir = self.data_dir.join("imports").join("bgm");
            let copied = validate_and_import_media_file(
                bgm_raw,
                &bgm_dir,
                FilePickKind::Audio,
                MAX_AUDIO_IMPORT_BYTES,
            )?;
            Some(copied.display().to_string())
        } else {
            None
        };

        // Import cover image into app data if it is a local absolute path outside bundled assets
        let normalized_publish_meta = publish_meta.map(|mut pm| {
            if let Some(ref cov) = pm.cover_path {
                let t = cov.trim();
                let is_bundled = t.starts_with("/demo/")
                    || t.starts_with("/images/")
                    || t.starts_with("/assets/");
                if !t.is_empty() && !is_bundled && std::path::Path::new(t).is_absolute() {
                    let covers_dir = self.data_dir.join("imports").join("covers");
                    if let Ok(copied) = validate_and_import_media_file(
                        t,
                        &covers_dir,
                        FilePickKind::Image,
                        MAX_IMAGE_IMPORT_BYTES,
                    ) {
                        pm.cover_path = Some(copied.display().to_string());
                    }
                }
            }
            pm
        });

        let timing = opts
            .timing
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("output");
        if timing != "output" && timing != "beforeSpeed" {
            return Err(AppError::new(
                crate::error::ErrorCode::BadRequest,
                format!("不支持的 render.timing 值：'{timing}'"),
            ));
        }

        // Build sidecar `render` payload — omit `bgmPath` completely when no BGM is selected!
        let mut render_map = match render {
            Some(serde_json::Value::Object(m)) => m,
            _ => serde_json::Map::new(),
        };
        render_map.entry("sourceVolume".to_string()).or_insert_with(|| {
            serde_json::json!(opts.source_volume.unwrap_or(0.0))
        });
        render_map.entry("narrationVolume".to_string()).or_insert_with(|| {
            serde_json::json!(opts.narration_volume.unwrap_or(1.0))
        });
        render_map.entry("fadeSec".to_string()).or_insert_with(|| {
            serde_json::json!(opts.fade_sec.unwrap_or(0.1))
        });
        render_map.insert("speed".to_string(), serde_json::json!(speed));
        render_map.insert("vertical".to_string(), serde_json::json!(vertical));
        render_map
            .entry("width".to_string())
            .or_insert_with(|| serde_json::json!(default_w));
        render_map
            .entry("height".to_string())
            .or_insert_with(|| serde_json::json!(default_h));
        render_map.insert("timing".to_string(), serde_json::json!(timing));
        render_map.insert("loudnessNorm".to_string(), serde_json::json!(loudness_norm));
        render_map.insert("bgmDucking".to_string(), serde_json::json!(bgm_ducking));
        render_map.insert("encoder".to_string(), serde_json::json!(encoder));
        render_map
            .entry("preset".to_string())
            .or_insert_with(|| serde_json::json!(x264_preset));
        render_map
            .entry("crf".to_string())
            .or_insert_with(|| serde_json::json!(x264_crf));
        let burn_subtitles = opts.burn_subtitles.unwrap_or(settings.export_burn_subtitles);
        render_map.insert("burnSubtitles".to_string(), serde_json::json!(burn_subtitles));
        if let Some(ref bgm_abs) = imported_bgm_path {
            render_map.insert("bgmPath".to_string(), serde_json::json!(bgm_abs));
            render_map.insert("bgmVolume".to_string(), serde_json::json!(bgm_volume));
            render_map.insert("bgmFadeSec".to_string(), serde_json::json!(bgm_fade_sec));
        } else {
            render_map.remove("bgmPath");
        }
        let merged_render = serde_json::Value::Object(render_map);

        // Check sidecar availability up front so UI gets immediate structured error when down.
        let client = self.sidecar_client()?;
        let _health = client.health(2000).await?;

        let base_dir = output_dir
            .map(|s| s.to_string())
            .or_else(|| expand_home_path(&settings.output_dir).map(|p| p.display().to_string()))
            .unwrap_or_else(|| self.data_dir.join("exports").display().to_string());
        let collection = mat
            .metadata
            .get("collection")
            .and_then(|v| v.as_str())
            .unwrap_or("默认合集");
        let episode_num = mat
            .episode_id
            .as_deref()
            .and_then(|eid| self.repo.get_episode(eid).ok())
            .map(|e| e.episode_number.max(1))
            .unwrap_or(1);
        let existing_count = self
            .repo
            .list_exports(Some(project_id))?
            .into_iter()
            .filter(|e| e.material_id.as_deref() == Some(material_id))
            .count() as i64;
        let revision = (existing_count + 1).max(1);
        let pkg_name = format!(
            "{}-{}-E{:03}-r{:02}",
            sanitize_path_component(&project.name),
            sanitize_path_component(collection),
            episode_num,
            revision
        );
        let package_dir = format!("{}/{pkg_name}", base_dir.trim_end_matches('/'));

        let output_duration_sec: f64 = if full_fidelity {
            edl.original_duration_sec / speed.max(0.5)
        } else {
            edl.clips
                .iter()
                .map(|c| {
                    let raw = (c.src_out_sec - c.src_in_sec).max(0.0);
                    let eff_speed = if (c.speed - 1.0).abs() > 1e-4 {
                        c.speed
                    } else {
                        speed
                    };
                    raw / eff_speed.max(0.5)
                })
                .sum()
        };

        let export = self.repo.create_export_record(
            project_id,
            material_id,
            None,
            &package_dir,
            normalized_publish_meta,
            serde_json::json!({
                "originalDurationSec": edl.original_duration_sec,
                "keptDurationSec": edl.edited_duration_sec,
                "outputDurationSec": (output_duration_sec * 1000.0).round() / 1000.0,
                "deletedDurationSec": edl.deleted_duration_sec,
                "fullFidelity": full_fidelity,
                "planConfirmed": gates.plan_confirmed,
                "budgetApproved": gates.budget_approved,
                "budgetSnapshot": gates.budget_snapshot,
                "quality": gates.quality,
                "revision": revision,
                "packageName": pkg_name,
                "speed": speed,
                "vertical": vertical,
                "burnSubtitles": burn_subtitles,
                "timing": timing,
                "bgmPath": imported_bgm_path,
                "bgmVolume": bgm_volume,
                "bgmFadeSec": bgm_fade_sec,
                "bgmApproved": imported_bgm_path.is_some() && bgm_approved,
                "encoder": encoder,
                "qualityPreset": quality_tier,
                "preset": x264_preset,
                "crf": x264_crf,
            }),
        )?;

        let task = self.tasks.enqueue(CreateTaskInput {
            project_id: project_id.to_string(),
            material_id: Some(material_id.to_string()),
            kind: TaskKind::Export,
            stage: Some("导出封装".to_string()),
            model_used: Some("FFmpeg".to_string()),
            idempotency_key: Some(format!("export:{}:r{revision}", export.id)),
            payload: Some(serde_json::json!({
                "exportId": export.id,
                "outputDir": base_dir,
                "revision": revision,
                "episodeLabel": format!("E{episode_num:03}"),
                "projectLabel": collection,
                "fullFidelity": full_fidelity,
                "planConfirmed": gates.plan_confirmed,
                "budgetApproved": gates.budget_approved,
                "qualityApproved": true,
                "budgetSnapshot": gates.budget_snapshot,
                "quality": gates.quality,
                "render": merged_render,
                "cues": cues,
                "bgmApproved": imported_bgm_path.is_some() && bgm_approved,
            })),
            priority: Some(60),
            estimated_cost: None,
        })?;

        self.repo.bind_export_task(&export.id, &task.id)?;
        let bound_export = self.repo.get_export(&export.id)?;

        // Kick off scheduler in background
        self.trigger_dispatch();

        Ok(ExportTaskStartResult {
            export: bound_export,
            task,
            package_dir,
        })
    }

    /// Extracts and caches real segment thumbnail frames via sidecar `media.thumbnails`
    /// into `<app_data>/cache/thumbs/<materialId>/seg-<id>.jpg`.
    /// Existing cached thumbnail files are reused without invoking the sidecar.
    /// Non-blocking: missing files, unavailable sidecar, or ffmpeg failures log warnings and return current segments.
    pub async fn ensure_segment_thumbnails(
        &self,
        material_id: &str,
    ) -> AppResult<crate::models::WorkbenchSummary> {
        let mat = self.repo.get_material(material_id)?;
        let segments = self.repo.list_workbench_segments(material_id)?;
        let Some(ref source_path) = mat.file_path else {
            return self.repo.get_workbench_summary(material_id);
        };
        if source_path.trim().is_empty()
            || source_path.starts_with("/demo/")
            || !Path::new(source_path).is_file()
            || segments.is_empty()
        {
            return self.repo.get_workbench_summary(material_id);
        }

        let thumb_root = self
            .data_dir
            .join("cache")
            .join("thumbs")
            .join(sanitize_path_component(material_id));
        let mut missing: Vec<(String, f64, PathBuf)> = Vec::new();
        for seg in &segments {
            let has_real_file = !seg.thumbnail.is_empty()
                && !seg.thumbnail.starts_with("/demo/")
                && Path::new(&seg.thumbnail).is_file();
            if has_real_file {
                continue;
            }
            let cached_path = thumb_root.join(format!("seg-{}.jpg", sanitize_path_component(&seg.id)));
            if cached_path.is_file() {
                let _ = self
                    .repo
                    .update_segment_thumbnail(&seg.id, &cached_path.display().to_string());
                continue;
            }
            let mut mid = ((seg.src_in_sec + seg.src_out_sec) / 2.0).max(0.0);
            if mat.duration_sec > 0.2 {
                mid = mid.min((mat.duration_sec - 0.1).max(0.0));
            }
            missing.push((seg.id.clone(), (mid * 1000.0).round() / 1000.0, cached_path));
        }

        if missing.is_empty() {
            return self.repo.get_workbench_summary(material_id);
        }

        let client = match self.sidecar_client() {
            Ok(c) => c,
            Err(err) => {
                tracing::warn!(material_id = %material_id, error = %err, "sidecar unavailable for thumbnails");
                return self.repo.get_workbench_summary(material_id);
            }
        };

        if let Err(err) = std::fs::create_dir_all(&thumb_root) {
            tracing::warn!(material_id = %material_id, error = %err, "failed to create thumbnail cache dir");
            return self.repo.get_workbench_summary(material_id);
        }

        let batch_dir = thumb_root.join(format!("batch-{}", &Uuid::new_v4().simple().to_string()[..8]));
        let times: Vec<f64> = missing.iter().map(|(_, t, _)| *t).collect();
        let task_id = format!("thumbs-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let payload = serde_json::json!({
            "path": source_path,
            "times": times,
            "outputDir": batch_dir.display().to_string(),
            "width": 320,
            "imageFormat": "jpg",
        });

        let snap = match client.submit_task(&task_id, "media.thumbnails", payload).await {
            Ok(s) => s,
            Err(err) => {
                tracing::warn!(material_id = %material_id, error = %err, "media.thumbnails submit failed");
                return self.repo.get_workbench_summary(material_id);
            }
        };

        let stream_res = tokio::time::timeout(
            std::time::Duration::from_secs(30),
            client.stream_events(&snap.task_id, 0, |_| {}),
        )
        .await;

        let evt = match stream_res {
            Ok(Ok(Some(e))) if e.status == "completed" => e,
            other => {
                tracing::warn!(material_id = %material_id, outcome = ?other, "media.thumbnails did not complete");
                let _ = std::fs::remove_dir_all(&batch_dir);
                return self.repo.get_workbench_summary(material_id);
            }
        };

        let items = evt
            .result
            .as_ref()
            .and_then(|v| {
                v.as_array()
                    .or_else(|| v.get("thumbnails").and_then(|t| t.as_array()))
                    .or_else(|| v.get("frames").and_then(|t| t.as_array()))
            })
            .cloned()
            .unwrap_or_default();

        for (idx, (seg_id, _, dest_path)) in missing.iter().enumerate() {
            let src_from_result = items
                .get(idx)
                .and_then(|item| item.get("path"))
                .and_then(|v| v.as_str())
                .map(PathBuf::from)
                .filter(|p| p.is_file());
            let fallback_src = batch_dir.join(format!("frame-{idx:04}.jpg"));
            let chosen = src_from_result.or_else(|| fallback_src.is_file().then_some(fallback_src));
            if let Some(src_file) = chosen {
                let moved = std::fs::rename(&src_file, dest_path).or_else(|_| {
                    std::fs::copy(&src_file, dest_path).map(|_| ())
                });
                if moved.is_ok() {
                    let _ = self
                        .repo
                        .update_segment_thumbnail(seg_id, &dest_path.display().to_string());
                }
            }
        }
        let _ = std::fs::remove_dir_all(&batch_dir);

        // Enforce thumbnail cache LRU bounds while protecting the active material's directory.
        let _ = crate::maintenance::prune_thumbs_cache_dir(
            &self.data_dir.join("cache").join("thumbs"),
            crate::maintenance::THUMBS_CACHE_MAX_FILES,
            crate::maintenance::THUMBS_CACHE_MAX_BYTES,
            std::slice::from_ref(&thumb_root),
        );

        self.repo.get_workbench_summary(material_id)
    }

    /// Computes or returns cached real audio waveform peaks via sidecar `media.peaks`.
    /// Cache key includes canonical path, file size, mtime, and requested bucket count so
    /// modifying or replacing the media file invalidates stale peaks automatically.
    pub async fn get_media_peaks(
        &self,
        material_id: &str,
        buckets: Option<usize>,
        audio_path: Option<&str>,
    ) -> AppResult<crate::models::MediaPeaksResult> {
        let mat = self.repo.get_material(material_id)?;
        let requested_buckets = buckets.unwrap_or(320).clamp(1, 2000);
        let target_raw = audio_path
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| mat.file_path.as_deref().map(str::trim).filter(|s| !s.is_empty()))
            .ok_or_else(|| {
                AppError::validation(format!("素材「{material_id}」没有可用的音视频文件路径"))
            })?;
        if target_raw.starts_with("/demo/") {
            return Err(AppError::validation("演示资源无需通过 sidecar 提取波形"));
        }

        let target_raw_owned = target_raw.to_string();
        let peaks_dir = self.data_dir.join("cache").join("peaks");
        let mat_id_owned = material_id.to_string();

        #[derive(serde::Serialize, serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct CachedPeaksPayload {
            path: String,
            size_bytes: u64,
            modified_ns: u128,
            buckets: usize,
            duration_sec: f64,
            peaks: Vec<f64>,
        }

        let (canonical_str, size_bytes, modified_ns, cache_file, cached_hit) = {
            let peaks_dir_read = peaks_dir.clone();
            let target_read = target_raw_owned.clone();
            let mat_id_read = mat_id_owned.clone();
            tokio::task::spawn_blocking(move || -> AppResult<_> {
                let target_path = Path::new(&target_read);
                let meta = std::fs::metadata(target_path).map_err(|e| {
                    AppError::io(format!(
                        "无法读取媒体文件元信息 '{}': {e}",
                        target_path.display()
                    ))
                })?;
                if !meta.is_file() {
                    return Err(AppError::validation(format!(
                        "媒体路径不是普通文件: '{}'",
                        target_path.display()
                    )));
                }
                let canonical_str = std::fs::canonicalize(target_path)
                    .unwrap_or_else(|_| target_path.to_path_buf())
                    .display()
                    .to_string();
                let size_bytes = meta.len();
                let modified_ns = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos())
                    .unwrap_or(0);
                let path_hash = {
                    use std::collections::hash_map::DefaultHasher;
                    use std::hash::{Hash, Hasher};
                    let mut h = DefaultHasher::new();
                    canonical_str.hash(&mut h);
                    h.finish()
                };
                let cache_file = peaks_dir_read.join(format!(
                    "{}-{:016x}-b{}.json",
                    sanitize_path_component(&mat_id_read),
                    path_hash,
                    requested_buckets
                ));
                let mut hit: Option<crate::models::MediaPeaksResult> = None;
                if let Ok(raw) = std::fs::read_to_string(&cache_file) {
                    if let Ok(cached) = serde_json::from_str::<CachedPeaksPayload>(&raw) {
                        if cached.path == canonical_str
                            && cached.size_bytes == size_bytes
                            && cached.modified_ns == modified_ns
                            && cached.buckets == requested_buckets
                        {
                            // Best-effort LRU touch so frequently accessed peaks stay warm.
                            if let Ok(f) = std::fs::File::options().write(true).open(&cache_file) {
                                let _ = f.set_modified(std::time::SystemTime::now());
                            }
                            hit = Some(crate::models::MediaPeaksResult {
                                material_id: mat_id_read,
                                path: canonical_str.clone(),
                                buckets: cached.buckets,
                                peaks: cached.peaks,
                                duration_sec: cached.duration_sec,
                                cached: true,
                            });
                        }
                    }
                }
                Ok((canonical_str, size_bytes, modified_ns, cache_file, hit))
            })
            .await
            .map_err(|e| AppError::internal(format!("读取波形缓存任务异常：{e}")))??
        };

        if let Some(hit) = cached_hit {
            return Ok(hit);
        }

        let client = self.sidecar_client()?;
        let task_id = format!("peaks-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let payload = serde_json::json!({
            "path": target_raw,
            "buckets": requested_buckets,
        });
        let snap = client.submit_task(&task_id, "media.peaks", payload).await?;
        let evt = tokio::time::timeout(
            std::time::Duration::from_secs(30),
            client.stream_events(&snap.task_id, 0, |_| {}),
        )
        .await
        .map_err(|_| {
            AppError::new(
                crate::error::ErrorCode::ProcessTimeout,
                "提取音频波形超时（media.peaks > 30s）",
            )
        })??
        .ok_or_else(|| AppError::sidecar_unavailable("media.peaks 事件流意外结束"))?;

        if evt.status != "completed" {
            let msg = evt
                .error
                .as_ref()
                .map(|e| e.message.clone())
                .or_else(|| evt.message.clone())
                .unwrap_or_else(|| format!("media.peaks 状态为 {}", evt.status));
            let code = evt
                .error
                .as_ref()
                .map(|e| crate::sidecar_client::map_sidecar_error_code(&e.code))
                .unwrap_or(crate::error::ErrorCode::ProcessFailed);
            return Err(AppError::new(code, msg));
        }

        let peaks: Vec<f64> = evt
            .result
            .as_ref()
            .and_then(|r| r.get("peaks"))
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_f64())
                    .map(|n| if n.is_finite() { n.clamp(0.0, 1.0) } else { 0.0 })
                    .collect()
            })
            .unwrap_or_default();

        // Keep fallback duration from material if audio path matches material file;
        // otherwise let caller/UI keep decoded or clip duration.
        let duration_sec = evt
            .result
            .as_ref()
            .and_then(|r| r.get("durationSec"))
            .and_then(|v| v.as_f64())
            .filter(|d| d.is_finite() && *d > 0.0)
            .unwrap_or_else(|| {
                if audio_path.is_none() || audio_path == mat.file_path.as_deref() {
                    mat.duration_sec
                } else {
                    0.0
                }
            });

        let peaks_dir_write = peaks_dir.clone();
        let cache_file_write = cache_file.clone();
        let mat_id_write = mat_id_owned.clone();
        let cached_write = CachedPeaksPayload {
            path: canonical_str.clone(),
            size_bytes,
            modified_ns,
            buckets: requested_buckets,
            duration_sec,
            peaks: peaks.clone(),
        };
        let _ = tokio::task::spawn_blocking(move || {
            if std::fs::create_dir_all(&peaks_dir_write).is_ok() {
                if let Ok(json) = serde_json::to_string(&cached_write) {
                    let tmp_path = peaks_dir_write.join(format!(
                        ".tmp-{}-{}.json",
                        sanitize_path_component(&mat_id_write),
                        &Uuid::new_v4().simple().to_string()[..8]
                    ));
                    if std::fs::write(&tmp_path, json).is_ok() {
                        let _ = std::fs::rename(&tmp_path, &cache_file_write);
                        let _ = prune_peaks_cache_dir(
                            &peaks_dir_write,
                            PEAKS_CACHE_MAX_FILES,
                            PEAKS_CACHE_MAX_BYTES,
                        );
                    }
                }
            }
        })
        .await;

        Ok(crate::models::MediaPeaksResult {
            material_id: material_id.to_string(),
            path: canonical_str,
            buckets: requested_buckets,
            peaks,
            duration_sec,
            cached: false,
        })
    }

    fn apply_terminal_artifacts(&self, task: &TaskRecord, result: &serde_json::Value) -> AppResult<()> {
        match task.kind {
            TaskKind::Crawl => {
                if let Some(ref mat_id) = task.material_id {
                    let status = result
                        .get("materialStatus")
                        .and_then(|v| v.as_str())
                        .and_then(|s| s.parse::<MaterialStatus>().ok())
                        .unwrap_or(MaterialStatus::Ready);
                    let raw_fp = result
                        .get("rawFingerprint")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    let pub_fp = result
                        .get("publishedFingerprint")
                        .or_else(|| result.get("fingerprint"))
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    let _ = self.repo.apply_material_result(
                        mat_id,
                        MaterialResultCallback {
                            task_id: Some(task.id.clone()),
                            status: Some(status),
                            file_path: result.get("filePath").and_then(|v| v.as_str()).map(|s| s.to_string()),
                            duration_sec: result.get("durationSec").and_then(|v| v.as_f64()),
                            fingerprint: pub_fp.clone(),
                            raw_fingerprint: raw_fp,
                            published_fingerprint: pub_fp,
                            source_id: result.get("sourceId").and_then(|v| v.as_str()).map(|s| s.to_string()),
                            validator: result.get("validator").and_then(|v| v.as_str()).map(|s| s.to_string()),
                            error_message: None,
                            metadata: result.get("metadata").cloned(),
                        },
                    );
                }
            }
            TaskKind::Analyze | TaskKind::Suggest | TaskKind::Prune => {
                if let Some(ref mat_id) = task.material_id {
                    if let Some(segs) = result.get("segments").and_then(|v| v.as_array()) {
                        let _ = self.repo.apply_analysis_segments(mat_id, segs);
                    }
                }
            }
            TaskKind::Script => {
                if let Some(text) = extract_first_script_candidate(result) {
                    if let Some(script_id) = task.payload.get("scriptId").and_then(|v| v.as_str()) {
                        let _ = self.repo.update_script(script_id, &text);
                    } else if let Some(seg_id) = task.payload.get("segmentId").and_then(|v| v.as_str()) {
                        let _ = self.repo.upsert_script_for_segment(seg_id, &text);
                    }
                }
            }
            TaskKind::Voice => {
                if let (Some(seg_id), Some(audio_path)) = (
                    result.get("segmentId").and_then(|v| v.as_str()),
                    result.get("path").and_then(|v| v.as_str()),
                ) {
                    let _ = self.repo.update_segment_audio_src(seg_id, audio_path);
                }
            }
            TaskKind::Export | TaskKind::Render => {
                if let Some(export_id) = task.payload.get("exportId").and_then(|v| v.as_str()) {
                    let _ = self.repo.apply_export_result(
                        export_id,
                        ExportResultCallback {
                            task_id: Some(task.id.clone()),
                            status: "completed".to_string(),
                            package_path: result
                                .get("packagePath")
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_string()),
                            metadata: merge_inference_metadata(result.get("metadata"), result),
                        },
                    );
                }
            }
            TaskKind::Subtitle => {}
        }
        let _ = self.advance_batch_item_after_task(task, result);
        Ok(())
    }

    fn advance_batch_item_after_task(
        &self,
        task: &TaskRecord,
        result: &serde_json::Value,
    ) -> AppResult<()> {
        use crate::models::{BatchItemStatus, BatchStage};

        let Some(item) = self.repo.get_batch_item_by_task(&task.id)? else {
            return Ok(());
        };
        if matches!(
            item.status,
            BatchItemStatus::Skipped | BatchItemStatus::Cancelled | BatchItemStatus::Completed
        ) {
            return Ok(());
        }

        match task.kind {
            TaskKind::Analyze | TaskKind::Suggest | TaskKind::Prune => {
                // Hard gate: never auto-advance past human cut-plan approval (docs/09).
                self.repo.update_batch_item_state(
                    &item.id,
                    BatchStage::AwaitingCutApproval,
                    BatchItemStatus::AwaitingApproval,
                    None,
                    Some(None),
                    None,
                    None,
                )?;
            }
            TaskKind::Script => {
                let remaining: Vec<String> = task
                    .payload
                    .get("remainingSegmentIds")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                if let Some((next_seg, rest)) = remaining.split_first() {
                    if let Err(err) =
                        self.repo
                            .enqueue_batch_script_stage(&item, rest.to_vec(), next_seg)
                    {
                        let _ = self.repo.update_batch_item_state(
                            &item.id,
                            BatchStage::Script,
                            BatchItemStatus::Failed,
                            None,
                            Some(Some(&err.message)),
                            None,
                            None,
                        );
                    }
                } else if item.requires_script_approval {
                    // Hard gate: stop at awaiting-script-approval before voice/subtitle/export.
                    self.repo.update_batch_item_state(
                        &item.id,
                        BatchStage::AwaitingScriptApproval,
                        BatchItemStatus::AwaitingApproval,
                        None,
                        Some(None),
                        None,
                        None,
                    )?;
                } else if let Some(mat_id) = item.material_id.as_deref() {
                    let kept_ids: Vec<String> = self
                        .repo
                        .list_workbench_segments(mat_id)?
                        .into_iter()
                        .filter(|s| s.is_kept && s.status == SegmentStatus::Keep)
                        .map(|s| s.id)
                        .collect();
                    if let Some((first_seg, rest)) = kept_ids.split_first() {
                        if let Ok(None) = self
                            .repo
                            .enqueue_batch_voice_stage(&item, rest.to_vec(), first_seg)
                        {
                            let _ = self.repo.enqueue_batch_subtitle_stage(&item);
                        }
                    }
                }
            }
            TaskKind::Voice => {
                let remaining: Vec<String> = task
                    .payload
                    .get("remainingSegmentIds")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                if let Some((next_seg, rest)) = remaining.split_first() {
                    match self
                        .repo
                        .enqueue_batch_voice_stage(&item, rest.to_vec(), next_seg)
                    {
                        Ok(Some(_)) => {}
                        Ok(None) => {
                            let _ = self.repo.enqueue_batch_subtitle_stage(&item);
                        }
                        Err(err) => {
                            let _ = self.repo.update_batch_item_state(
                                &item.id,
                                BatchStage::Voice,
                                BatchItemStatus::Failed,
                                None,
                                Some(Some(&err.message)),
                                None,
                                None,
                            );
                        }
                    }
                } else if let Err(err) = self.repo.enqueue_batch_subtitle_stage(&item) {
                    let _ = self.repo.update_batch_item_state(
                        &item.id,
                        BatchStage::Subtitle,
                        BatchItemStatus::Failed,
                        None,
                        Some(Some(&err.message)),
                        None,
                        None,
                    );
                }
            }
            TaskKind::Subtitle => {
                let Some(mat_id) = item.material_id.as_deref() else {
                    let _ = self.repo.update_batch_item_state(
                        &item.id,
                        BatchStage::Blocked,
                        BatchItemStatus::Blocked,
                        None,
                        Some(Some("缺少关联素材，无法进入导出")),
                        None,
                        None,
                    );
                    return Ok(());
                };
                let sync_quality = result
                    .get("syncReview")
                    .or_else(|| result.get("subtitleSync"))
                    .cloned()
                    .map(|sync| {
                        let sync_ok = sync
                            .get("maxErrorMs")
                            .and_then(|v| v.as_f64())
                            .map(|e| e.is_finite() && (0.0..=300.0).contains(&e))
                            .unwrap_or(false)
                            && sync.get("crossSegment").and_then(|v| v.as_bool()) == Some(false)
                            && sync.get("overlap").and_then(|v| v.as_bool()) == Some(false);
                        serde_json::json!({
                            "approved": sync_ok,
                            "subtitleSync": sync,
                        })
                    });
                let cues = result
                    .get("cues")
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!([]));
                let settings = self.repo.get_settings().unwrap_or_default();
                let mat = self.repo.get_material(mat_id)?;
                if settings.rights_gate_enabled
                    && matches!(
                        mat.rights_status,
                        RightsStatus::Unknown | RightsStatus::Restricted
                    )
                {
                    let _ = self.repo.update_batch_item_state(
                        &item.id,
                        BatchStage::Blocked,
                        BatchItemStatus::Blocked,
                        None,
                        Some(Some("RIGHTS_BLOCKED：素材权利状态为 unknown/restricted，已阻断批量导出")),
                        None,
                        None,
                    );
                    return Ok(());
                }
                let gates = match self.validate_export_gates(
                    &item.project_id,
                    mat_id,
                    sync_quality,
                    Some(item.cut_approved_at.is_some()),
                    None,
                    Some(true),
                ) {
                    Ok(g) => g,
                    Err(err) => {
                        let _ = self.repo.update_batch_item_state(
                            &item.id,
                            BatchStage::Blocked,
                            BatchItemStatus::Blocked,
                            None,
                            Some(Some(&err.message)),
                            None,
                            None,
                        );
                        return Ok(());
                    }
                };
                let base_dir = expand_home_path(&settings.output_dir)
                    .map(|p| p.display().to_string())
                    .unwrap_or_else(|| self.data_dir.join("exports").display().to_string());
                let (default_w, default_h, default_vert) =
                    parse_export_resolution(&settings.export_resolution);
                let render = serde_json::json!({
                    "sourceVolume": 0.0,
                    "narrationVolume": 1.0,
                    "fadeSec": 0.1,
                    "speed": settings.export_speed,
                    "vertical": settings.export_vertical || default_vert,
                    "width": default_w,
                    "height": default_h,
                    "timing": "output",
                    "loudnessNorm": settings.export_loudness_norm,
                    "bgmDucking": settings.export_bgm_ducking,
                    "encoder": settings.export_encoder,
                    "burnSubtitles": settings.export_burn_subtitles,
                });
                let project = self.repo.get_project(&item.project_id)?;
                let ep_num = self
                    .repo
                    .get_episode(&item.episode_id)
                    .map(|e| e.episode_number.max(1))
                    .unwrap_or(1);
                let pkg_name = format!(
                    "{}-{}-E{:03}-batch",
                    sanitize_path_component(&project.name),
                    sanitize_path_component(&item.batch_id),
                    ep_num
                );
                let package_dir = format!("{}/{pkg_name}", base_dir.trim_end_matches('/'));
                let export = self.repo.create_export_record(
                    &item.project_id,
                    mat_id,
                    None,
                    &package_dir,
                    None,
                    serde_json::json!({
                        "batchId": item.batch_id,
                        "batchItemId": item.id,
                        "burnSubtitles": settings.export_burn_subtitles,
                        "fullFidelity": settings.full_fidelity,
                    }),
                )?;
                let export_task = self.tasks.enqueue(CreateTaskInput {
                    project_id: item.project_id.clone(),
                    material_id: Some(mat_id.to_string()),
                    kind: TaskKind::Export,
                    stage: Some("批量导出".to_string()),
                    model_used: Some("FFmpeg".to_string()),
                    idempotency_key: Some(format!("batch-export:{}:{}", item.id, Uuid::new_v4().simple())),
                    payload: Some(serde_json::json!({
                        "batch": true,
                        "batchId": item.batch_id,
                        "batchItemId": item.id,
                        "episodeId": item.episode_id,
                        "episodeLabel": item.episode_label,
                        "projectLabel": item.category_id,
                        "exportId": export.id,
                        "outputDir": base_dir,
                        "revision": 1,
                        "fullFidelity": settings.full_fidelity,
                        "planConfirmed": gates.plan_confirmed,
                        "budgetApproved": gates.budget_approved,
                        "qualityApproved": true,
                        "budgetSnapshot": gates.budget_snapshot,
                        "quality": gates.quality,
                        "render": render,
                        "cues": cues,
                        "failedOnlyRetry": true,
                    })),
                    priority: Some(30),
                    estimated_cost: None,
                })?;
                let _ = self.repo.bind_export_task(&export.id, &export_task.id);
                self.repo.update_batch_item_state(
                    &item.id,
                    BatchStage::Export,
                    BatchItemStatus::Queued,
                    Some(Some(&export_task.id)),
                    Some(None),
                    None,
                    None,
                )?;
            }
            TaskKind::Export | TaskKind::Render => {
                self.repo.update_batch_item_state(
                    &item.id,
                    BatchStage::Done,
                    BatchItemStatus::Completed,
                    None,
                    Some(None),
                    None,
                    None,
                )?;
            }
            TaskKind::Crawl => {}
        }
        Ok(())
    }

    fn apply_failure_artifacts(&self, task: &TaskRecord, error: Option<&crate::sidecar_client::SidecarErrorBody>) {
        if task.kind == TaskKind::Crawl {
            if let Some(ref mat_id) = task.material_id {
                let code = error.map(|e| e.code.as_str()).unwrap_or("");
                let next_status = if matches!(
                    code,
                    "RIGHTS_BLOCKED" | "INGEST_LOGIN_REQUIRED" | "INGEST_RATE_LIMITED" | "INGEST_UNAVAILABLE"
                ) {
                    MaterialStatus::WaitingUpload
                } else {
                    MaterialStatus::Failed
                };
                let _ = self.repo.update_material_status(UpdateMaterialStatusInput {
                    material_id: mat_id.clone(),
                    status: next_status,
                    progress: None,
                    error_message: error.map(|e| e.message.clone()),
                });
            }
        }
        if matches!(task.kind, TaskKind::Export | TaskKind::Render) {
            if let Some(export_id) = task.payload.get("exportId").and_then(|v| v.as_str()) {
                let _ = self.repo.apply_export_result(
                    export_id,
                    ExportResultCallback {
                        task_id: Some(task.id.clone()),
                        status: "failed".to_string(),
                        package_path: None,
                        metadata: error.map(|e| {
                            serde_json::json!({
                                "errorCode": e.code,
                                "errorMessage": e.message,
                            })
                        }),
                    },
                );
            }
        }
        let err_msg = error
            .map(|e| format!("{}: {}", e.code, e.message))
            .unwrap_or_else(|| "任务执行失败".to_string());
        let _ = self
            .repo
            .mark_batch_item_failed_for_task(&task.id, &err_msg, false);
    }
}

struct DispatchFlagGuard(Arc<AtomicBool>);
impl Drop for DispatchFlagGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// Extracts optional cloud/token usage payload emitted by the Python sidecar
/// (`cloudUsage` preferred, fallback to `usage`). Never fabricates monetary costs.
fn extract_cloud_usage(result: &serde_json::Value) -> Option<serde_json::Value> {
    result
        .get("cloudUsage")
        .or_else(|| result.get("usage"))
        .filter(|v| !v.is_null())
        .cloned()
}

struct ValidatedExportGates {
    quality: serde_json::Value,
    plan_confirmed: bool,
    budget_approved: bool,
    budget_snapshot: serde_json::Value,
}

impl TaskExecutor {
    /// Validates real plan confirmation, quality report / subtitle sync snapshot, and budget state
    /// before exporting (docs/10, docs/18, docs/22). Never fabricates `approved: true` or `maxErrorMs: 0`.
    fn validate_export_gates(
        &self,
        project_id: &str,
        material_id: &str,
        explicit_quality: Option<serde_json::Value>,
        plan_confirmed: Option<bool>,
        budget_approved: Option<bool>,
        quality_approved: Option<bool>,
    ) -> AppResult<ValidatedExportGates> {
        if plan_confirmed != Some(true) {
            return Err(AppError::new(
                crate::error::ErrorCode::InvalidTransition,
                "导出方案尚未确认：请在导出页核对剪辑方案与成片摘要后勾选「已确认剪辑方案」",
            )
            .with_details(serde_json::json!({
                "gate": "planConfirmed",
                "fixAction": "export-confirm-plan",
            })));
        }

        // 1) Quality gate: validate caller-supplied snapshot strictly OR build from real DB report
        let quality_val = if let Some(q) = explicit_quality {
            let approved = q
                .get("approved")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if !approved {
                return Err(AppError::quality_blocked(
                    "质量审核未通过（quality.approved 必须为 true），请完成质检复核后重试",
                )
                .with_details(serde_json::json!({
                    "gate": "quality",
                    "fixAction": "export-confirm-quality",
                })));
            }
            let sync = q.get("subtitleSync").and_then(|v| v.as_object());
            let max_err = sync
                .and_then(|s| s.get("maxErrorMs"))
                .and_then(|v| v.as_f64());
            let cross = sync
                .and_then(|s| s.get("crossSegment"))
                .and_then(|v| v.as_bool());
            let overlap = sync
                .and_then(|s| s.get("overlap"))
                .and_then(|v| v.as_bool());
            let mut blockers = Vec::new();
            match max_err {
                None => blockers.push("缺少 subtitleSync.maxErrorMs 实测值（未检测字幕同步）".to_string()),
                Some(e) if !e.is_finite() || e < 0.0 => {
                    blockers.push(format!("字幕同步误差值无效（{e}）"))
                }
                Some(e) if e > 300.0 => {
                    blockers.push(format!("字幕同步最大误差 {e:.0}ms 超过硬门禁阈值 300ms"))
                }
                _ => {}
            }
            if cross != Some(false) {
                blockers.push("字幕存在跨剪辑段问题或未核验（crossSegment 必须为 false）".to_string());
            }
            if overlap != Some(false) {
                blockers.push("字幕存在时间重叠问题或未核验（overlap 必须为 false）".to_string());
            }
            if !blockers.is_empty() {
                return Err(AppError::quality_blocked(format!(
                    "导出被质量门禁拦截：{}",
                    blockers.join("；")
                ))
                .with_details(serde_json::json!({
                    "gate": "quality",
                    "blockers": blockers,
                    "fixAction": "export-quality-check",
                })));
            }
            q
        } else {
            let report = self.repo.get_export_quality_report(material_id)?;
            let mut hard_blockers: Vec<String> = Vec::new();
            let mut soft_warnings: Vec<String> = Vec::new();

            if !report.originality_checked {
                hard_blockers.push(
                    "尚未检测到已保存的解说文案（原创性未检测），请前往工作台撰写并保存文案".to_string(),
                );
            }
            if !report.subtitle_sync_checked || report.subtitle_sync_max_error_ms.is_none() {
                hard_blockers.push(
                    "尚未完成字幕同步检测（ASR 强制对齐），请先点击「执行检测」或在工作台完成字幕对齐".to_string(),
                );
            } else {
                let err_ms = report.subtitle_sync_max_error_ms.unwrap_or(f64::INFINITY);
                if !err_ms.is_finite() || err_ms < 0.0 || err_ms > 300.0 {
                    hard_blockers.push(format!(
                        "字幕同步最大误差 {err_ms:.0}ms 超过硬门禁阈值 300ms，请前往工作台校时或重新对齐"
                    ));
                }
                if report.subtitle_sync_cross_segment != Some(false) {
                    hard_blockers.push("字幕存在跨剪辑段问题或尚未核验，请重新对齐字幕".to_string());
                }
                if report.subtitle_sync_overlap != Some(false) {
                    hard_blockers.push("字幕存在时间重叠问题或尚未核验，请重新对齐字幕".to_string());
                }
            }

            if report.de_ai_hit_count > 0 {
                soft_warnings.push(format!(
                    "去 AI 味检测到 {} 处套话命中，建议返回工作台改写",
                    report.de_ai_hit_count
                ));
            }
            match report.naturalness_score {
                None => soft_warnings.push("尚未完成配音自然度检测，导出前请确认已人工试听".to_string()),
                Some(sc) if sc < 70.0 => {
                    soft_warnings.push(format!("配音自然度评分偏低（{sc:.1} 分），建议试听复核"))
                }
                _ => {}
            }
            if report.subtitle_fallback_count.unwrap_or(0) > 0 {
                soft_warnings.push(format!(
                    "字幕中有 {} 条依赖时长分摊回退，建议人工复核起止时间",
                    report.subtitle_fallback_count.unwrap_or(0)
                ));
            }

            if !hard_blockers.is_empty() {
                return Err(AppError::quality_blocked(format!(
                    "导出被质量门禁拦截：{}",
                    hard_blockers.join("；")
                ))
                .with_details(serde_json::json!({
                    "gate": "quality",
                    "blockers": hard_blockers,
                    "softWarnings": soft_warnings,
                    "fixAction": "export-quality-check",
                    "report": report,
                })));
            }
            if quality_approved != Some(true) {
                return Err(AppError::quality_blocked(
                    "请先复核质量检查报告并勾选「已复核质量报告，允许导出」",
                )
                .with_details(serde_json::json!({
                    "gate": "qualityApproved",
                    "softWarnings": soft_warnings,
                    "fixAction": "export-confirm-quality",
                    "report": report,
                })));
            }

            serde_json::json!({
                "approved": true,
                "checkedAt": crate::time_util::now_iso8601(),
                "originality": {
                    "checked": report.originality_checked,
                    "score": report.originality_score,
                    "scriptCount": report.script_count,
                },
                "deAi": {
                    "hitCount": report.de_ai_hit_count,
                },
                "naturalness": {
                    "score": report.naturalness_score,
                    "status": report.naturalness_status,
                    "checkedCount": report.naturalness_checked_count,
                    "totalSegments": report.naturalness_total_segments,
                },
                "subtitleSync": {
                    "checked": report.subtitle_sync_checked,
                    "maxErrorMs": report.subtitle_sync_max_error_ms.unwrap_or(0.0),
                    "crossSegment": report.subtitle_sync_cross_segment.unwrap_or(false),
                    "overlap": report.subtitle_sync_overlap.unwrap_or(false),
                    "anchoredCueCount": report.subtitle_anchored_count,
                    "fallbackCueCount": report.subtitle_fallback_count,
                },
                "softWarnings": soft_warnings,
            })
        };

        // 2) Budget gate: real monthly summary + project budget state (actual cost stays 0 without pricing)
        let summary = self.repo.get_budget_summary()?;
        let proj_budget = self.tasks.get_budget_state(project_id)?;
        let est_cost = 0.0_f64;
        let monthly_total = summary.monthly_used + summary.monthly_reserved + est_cost;
        let monthly_over =
            summary.monthly_budget_limit > 0.0 && monthly_total > summary.monthly_budget_limit + 1e-6;
        let project_total = proj_budget.budget_used + proj_budget.budget_reserved + est_cost;
        let project_over =
            proj_budget.budget_limit > 0.0 && project_total > proj_budget.budget_limit + 1e-6;
        let within_budget = !monthly_over && !project_over;

        let budget_snapshot = serde_json::json!({
            "month": summary.month,
            "currency": summary.currency,
            "monthlyUsed": summary.monthly_used,
            "monthlyReserved": summary.monthly_reserved,
            "monthlyLimit": summary.monthly_budget_limit,
            "monthlyRemaining": summary.monthly_remaining,
            "projectUsed": proj_budget.budget_used,
            "projectReserved": proj_budget.budget_reserved,
            "projectLimit": proj_budget.budget_limit,
            "cloudApiEnabled": summary.cloud_api_enabled,
            "estimatedCost": est_cost,
            "withinBudget": within_budget,
        });

        if !within_budget || budget_approved == Some(false) {
            let reason = if monthly_over {
                format!(
                    "月度预算已超限（已用 ${:.2} + 预留 ${:.2} > 上限 ${:.2}），请前往系统设置调整预算或释放队列任务",
                    summary.monthly_used, summary.monthly_reserved, summary.monthly_budget_limit
                )
            } else if project_over {
                format!(
                    "项目预算已超限（已用 ${:.2} + 预留 ${:.2} > 上限 ${:.2}），请调整项目预算或等待队列结算",
                    proj_budget.budget_used, proj_budget.budget_reserved, proj_budget.budget_limit
                )
            } else {
                "导出预算未获确认（budgetApproved 为 false），请确认预算状态后重试".to_string()
            };
            return Err(AppError::budget_blocked(reason).with_details(serde_json::json!({
                "gate": "budget",
                "budget": budget_snapshot,
                "fixAction": "settings-budget",
            })));
        }

        Ok(ValidatedExportGates {
            quality: quality_val,
            plan_confirmed: true,
            budget_approved: true,
            budget_snapshot,
        })
    }

    /// Enqueues a real `pipeline.subtitle` alignment check for `material_id` using kept segments'
    /// confirmed scripts and local audio files (if available) or duration estimate, so the export
    /// quality gate receives real ASR / syncReview metrics.
    pub async fn run_export_subtitle_check(
        &self,
        project_id: &str,
        material_id: &str,
    ) -> AppResult<TaskRecord> {
        let _ = self.repo.ensure_material_is_source(material_id)?;
        let scripts = self.repo.list_scripts(material_id)?;
        let segments = self.repo.list_workbench_segments(material_id)?;
        let kept: Vec<_> = segments
            .iter()
            .filter(|s| s.is_kept && s.status == crate::models::SegmentStatus::Keep)
            .collect();
        if kept.is_empty() {
            return Err(AppError::quality_blocked(
                "当前素材没有保留的画面分段，无法执行字幕对齐检测",
            ));
        }

        // Prefer the first kept segment that has both saved script text and local audio file;
        // otherwise combine kept scripts with total kept duration.
        let script_by_seg: std::collections::HashMap<&str, &str> = scripts
            .iter()
            .map(|s| (s.segment_id.as_str(), s.text.trim()))
            .collect();
        let mut chosen_audio: Option<String> = None;
        let mut combined_texts: Vec<String> = Vec::new();
        let mut total_dur = 0.0_f64;
        for seg in &kept {
            let text = script_by_seg.get(seg.id.as_str()).copied().unwrap_or("");
            if !text.is_empty() {
                combined_texts.push(text.to_string());
                total_dur += (seg.src_out_sec - seg.src_in_sec).max(0.5);
                if chosen_audio.is_none()
                    && !seg.audio_src.trim().is_empty()
                    && Path::new(seg.audio_src.trim()).is_file()
                {
                    chosen_audio = Some(seg.audio_src.trim().to_string());
                }
            }
        }
        if combined_texts.is_empty() {
            return Err(AppError::quality_blocked(
                "尚未检测到已保存的解说文案，请先在工作台撰写并保存文案后再执行字幕对齐检测",
            ));
        }

        let mut payload = serde_json::json!({
            "text": combined_texts.join("\n"),
            "confirmed": true,
            "alignment": "forced",
            "checkAsr": chosen_audio.is_some(),
        });
        if let Some(audio_path) = chosen_audio {
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("audioPath".to_string(), serde_json::json!(audio_path));
            }
        } else if let Some(obj) = payload.as_object_mut() {
            obj.insert("audioDuration".to_string(), serde_json::json!(total_dur.max(1.0)));
        }

        let task = self.tasks.enqueue(CreateTaskInput {
            project_id: project_id.to_string(),
            material_id: Some(material_id.to_string()),
            kind: TaskKind::Subtitle,
            stage: Some("字幕对齐检测".to_string()),
            model_used: None,
            idempotency_key: None,
            payload: Some(payload),
            priority: Some(15),
            estimated_cost: Some(0.0),
        })?;
        self.trigger_dispatch();
        Ok(task)
    }
}

/// Preserves inference provenance fields (`inferenceSource`, `routedFrom`, `fallbackError`,
/// `cloudUsage`/`usage`, and top-level `quality` summary) on export metadata without overwriting
/// existing fields or fabricating cost.
fn merge_inference_metadata(
    base_meta: Option<&serde_json::Value>,
    result: &serde_json::Value,
) -> Option<serde_json::Value> {
    let source = result.get("inferenceSource").filter(|v| !v.is_null());
    let routed = result.get("routedFrom").filter(|v| !v.is_null());
    let fallback_err = result.get("fallbackError").filter(|v| !v.is_null());
    let usage = extract_cloud_usage(result);
    let top_quality = result.get("quality").filter(|v| !v.is_null());

    if source.is_none()
        && routed.is_none()
        && fallback_err.is_none()
        && usage.is_none()
        && top_quality.is_none()
    {
        return base_meta.cloned();
    }

    let mut obj = match base_meta {
        Some(serde_json::Value::Object(map)) => map.clone(),
        Some(other) => {
            let mut m = serde_json::Map::new();
            m.insert("raw".to_string(), other.clone());
            m
        }
        None => serde_json::Map::new(),
    };
    if let Some(q) = top_quality {
        obj.entry("quality".to_string()).or_insert_with(|| q.clone());
    }
    if let Some(v) = source {
        obj.entry("inferenceSource".to_string())
            .or_insert_with(|| v.clone());
    }
    if let Some(v) = routed {
        obj.entry("routedFrom".to_string())
            .or_insert_with(|| v.clone());
    }
    if let Some(v) = fallback_err {
        obj.entry("fallbackError".to_string())
            .or_insert_with(|| v.clone());
    }
    if let Some(v) = usage {
        obj.entry("cloudUsage".to_string()).or_insert(v);
    }
    Some(serde_json::Value::Object(obj))
}

fn log_inference_metadata(task_id: &str, result: &serde_json::Value) {
    let source = result.get("inferenceSource").and_then(|v| v.as_str());
    let routed = result.get("routedFrom").and_then(|v| v.as_str());
    let usage = extract_cloud_usage(result);
    if source.is_some() || routed.is_some() || usage.is_some() {
        tracing::info!(
            task_id = %task_id,
            inference_source = source.unwrap_or("unknown"),
            routed_from = routed.unwrap_or(""),
            cloud_usage = ?usage,
            "sidecar task completed with inference provenance"
        );
    }
}

fn apply_sidecar_event(
    _repo: &Repository,
    tasks: &TaskService,
    task: &TaskRecord,
    evt: &SidecarTaskEvent,
) {
    match evt.status.as_str() {
        "completed" => {
            if let Some(ref res) = evt.result {
                log_inference_metadata(&task.id, res);
            }
            let _ = tasks.apply_complete_callback(
                &task.id,
                TaskCompleteCallback {
                    stage: if evt.stage.is_empty() { None } else { Some(evt.stage.clone()) },
                    model_used: evt
                        .result
                        .as_ref()
                        .and_then(|r| r.get("modelVersion"))
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    message: evt.message.clone(),
                    seq: Some(evt.seq),
                    result_payload: evt.result.clone(),
                    actual_cost: None,
                },
            );
        }
        "failed" => {
            let (code, msg) = match evt.error {
                Some(ref e) => (e.code.clone(), e.message.clone()),
                None => ("SIDECAR_FAILED".to_string(), "Sidecar task failed".to_string()),
            };
            let _ = tasks.apply_fail_callback(
                &task.id,
                TaskFailCallback {
                    error_code: code.clone(),
                    error_message: msg.clone(),
                    stage: if evt.stage.is_empty() { None } else { Some(evt.stage.clone()) },
                    seq: Some(evt.seq),
                    actual_cost: None,
                },
            );
            let _ = _repo.mark_batch_item_failed_for_task(&task.id, &format!("{code}: {msg}"), false);
        }
        "cancelled" => {
            let _ = tasks.apply_progress_callback(
                &task.id,
                TaskProgressCallback {
                    status: Some(TaskStatus::Cancelled),
                    stage: if evt.stage.is_empty() { None } else { Some(evt.stage.clone()) },
                    progress: evt.progress,
                    model_used: None,
                    message: evt.message.clone().or_else(|| Some("任务已取消".to_string())),
                    seq: Some(evt.seq),
                    payload: None,
                },
            );
            let _ = _repo.mark_batch_item_failed_for_task(&task.id, "任务已取消", true);
        }
        "running" | "queued" => {
            let _ = tasks.apply_progress_callback(
                &task.id,
                TaskProgressCallback {
                    status: Some(TaskStatus::Running),
                    stage: if evt.stage.is_empty() { None } else { Some(evt.stage.clone()) },
                    progress: evt.progress,
                    model_used: None,
                    message: evt.message.clone(),
                    seq: Some(evt.seq),
                    payload: None,
                },
            );
        }
        _ => {}
    }
}

fn build_rights_snapshot(mat: &crate::models::Material, platform: bool) -> serde_json::Value {
    let status = match mat.rights_status {
        RightsStatus::Cc => "CC",
        RightsStatus::Authorized => "AUTHORIZED",
        RightsStatus::Restricted => "RESTRICTED",
        RightsStatus::Unknown => "UNKNOWN",
    };
    let evidence_ref = mat
        .metadata
        .get("evidenceRef")
        .and_then(|v| v.as_str())
        .unwrap_or(if matches!(mat.rights_status, RightsStatus::Cc | RightsStatus::Authorized) {
            "user-verified-record"
        } else {
            ""
        });
    let approved = matches!(mat.rights_status, RightsStatus::Cc | RightsStatus::Authorized);
    let attribution = mat
        .metadata
        .get("attribution")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let local_audio = mat
        .metadata
        .get("localSourceAudioApproved")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let mut map = serde_json::Map::new();
    map.insert("status".to_string(), serde_json::json!(status));
    map.insert("evidenceRef".to_string(), serde_json::json!(evidence_ref));
    map.insert("scopeApproved".to_string(), serde_json::json!(approved));
    map.insert("validNow".to_string(), serde_json::json!(approved));
    map.insert("localSourceAudioApproved".to_string(), serde_json::json!(local_audio));
    if platform {
        map.insert("platformPathApproved".to_string(), serde_json::json!(approved));
    }
    if !attribution.is_empty() {
        map.insert("attribution".to_string(), serde_json::json!(attribution));
    }
    serde_json::Value::Object(map)
}

fn extract_first_script_candidate(result: &serde_json::Value) -> Option<String> {
    if let Some(arr) = result.get("candidates").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(s) = item.as_str() {
                if !s.trim().is_empty() {
                    return Some(s.trim().to_string());
                }
            } else if let Some(s) = item.get("text").and_then(|v| v.as_str()) {
                if !s.trim().is_empty() {
                    return Some(s.trim().to_string());
                }
            }
        }
    }
    result
        .get("text")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn sanitize_path_component(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_whitespace() => '-',
            other => other,
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '.' || c == ' ');
    if trimmed.is_empty() {
        "item".to_string()
    } else {
        trimmed.chars().take(64).collect()
    }
}

fn err_code_to_wire(code: crate::error::ErrorCode) -> &'static str {
    use crate::error::ErrorCode;
    match code {
        ErrorCode::InvalidTransition => "INVALID_TRANSITION",
        ErrorCode::NotFound => "NOT_FOUND",
        ErrorCode::ValidationError => "VALIDATION_ERROR",
        ErrorCode::Conflict => "CONFLICT",
        ErrorCode::DbError => "DB_ERROR",
        ErrorCode::MigrationError => "MIGRATION_ERROR",
        ErrorCode::ModelMissing => "MODEL_MISSING",
        ErrorCode::MemoryInsufficient => "MEMORY_INSUFFICIENT",
        ErrorCode::InferenceUnavailable => "INFERENCE_UNAVAILABLE",
        ErrorCode::SidecarNotFound => "SIDECAR_NOT_FOUND",
        ErrorCode::SidecarUnavailable => "SIDECAR_UNAVAILABLE",
        ErrorCode::Unauthorized => "UNAUTHORIZED",
        ErrorCode::RightsBlocked => "RIGHTS_BLOCKED",
        ErrorCode::VoiceUnverified => "VOICE_UNVERIFIED",
        ErrorCode::QualityBlocked => "QUALITY_BLOCKED",
        ErrorCode::BudgetBlocked => "BUDGET_BLOCKED",
        ErrorCode::DuplicateAsset => "DUPLICATE_ASSET",
        ErrorCode::ReferenceOnlyMaterial => "REFERENCE_ONLY_MATERIAL",
        ErrorCode::NoRealSeedVideo => "NO_REAL_SEED_VIDEO",
        ErrorCode::BadRequest => "BAD_REQUEST",
        ErrorCode::PathForbidden => "PATH_FORBIDDEN",
        ErrorCode::YtdlpNotFound => "YTDLP_NOT_FOUND",
        ErrorCode::InvalidMedia => "INVALID_MEDIA",
        ErrorCode::ProcessFailed => "PROCESS_FAILED",
        ErrorCode::ProcessTimeout => "PROCESS_TIMEOUT",
        ErrorCode::IngestNetwork => "INGEST_NETWORK",
        ErrorCode::IngestRateLimited => "INGEST_RATE_LIMITED",
        ErrorCode::IngestUnavailable => "INGEST_UNAVAILABLE",
        ErrorCode::IngestFailed => "INGEST_FAILED",
        ErrorCode::NotImplemented => "NOT_IMPLEMENTED",
        ErrorCode::IoError => "IO_ERROR",
        ErrorCode::InternalError => "INTERNAL_ERROR",
    }
}

fn sidecar_event_error(evt: &SidecarTaskEvent, fallback_msg: &str) -> AppError {
    if let Some(ref err) = evt.error {
        let mut app_err = AppError::new(map_sidecar_error_code(&err.code), err.message.clone());
        if let Some(ref detail) = err.detail {
            app_err = app_err.with_details(detail.clone());
        }
        return app_err;
    }
    AppError::sidecar_unavailable(evt.message.clone().unwrap_or_else(|| fallback_msg.to_string()))
}

fn is_valid_sidecar_task_id(raw: &str) -> bool {
    let len = raw.len();
    (1..=128).contains(&len)
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn parse_string_array(value: Option<&serde_json::Value>) -> Vec<String> {
    let Some(arr) = value.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect()
}

/// Sidecar `ingest.findSimilar` emits integer similarity scores directly in `[0, 100]`
/// (heuristic caps at 50). Clamp without rescaling so `1` stays `1`, never `100`.
fn normalize_similarity_score(raw: Option<&serde_json::Value>) -> Option<f64> {
    let val = raw.and_then(|v| v.as_f64())?;
    if !val.is_finite() {
        return None;
    }
    Some(val.clamp(0.0, 100.0))
}

fn parse_similar_reference_value(
    raw: Option<&serde_json::Value>,
    imported_path: &str,
    fallback_title: Option<String>,
    fallback_duration: Option<f64>,
    fallback_thumbnail: Option<String>,
) -> SimilarSearchReference {
    let obj = raw.and_then(|v| v.as_object());
    let path = obj
        .and_then(|m| m.get("path"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| Some(imported_path.to_string()));
    let title = obj
        .and_then(|m| m.get("title"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or(fallback_title);
    let duration_sec = obj
        .and_then(|m| m.get("durationSec").or_else(|| m.get("duration")))
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite() && *v >= 0.0)
        .or(fallback_duration);
    let width = obj
        .and_then(|m| m.get("width"))
        .and_then(|v| v.as_u64())
        .map(|n| n as u32);
    let height = obj
        .and_then(|m| m.get("height"))
        .and_then(|v| v.as_u64())
        .map(|n| n as u32);

    let frame_paths: Vec<String> = obj
        .and_then(|m| {
            m.get("framePaths")
                .or_else(|| m.get("sampleFrames"))
                .or_else(|| m.get("frames"))
        })
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    item.as_str()
                        .or_else(|| item.get("path").and_then(|p| p.as_str()))
                })
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default();

    let thumbnail = obj
        .and_then(|m| m.get("thumbnail"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| frame_paths.first().cloned())
        .or(fallback_thumbnail);

    let summary = obj
        .and_then(|m| m.get("summary").or_else(|| m.get("sceneSummary")))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    let metadata = raw
        .cloned()
        .unwrap_or_else(|| serde_json::Value::Object(serde_json::Map::new()));

    SimilarSearchReference {
        path,
        title,
        duration_sec,
        width,
        height,
        thumbnail,
        frame_paths,
        summary,
        metadata,
    }
}

fn parse_search_candidate_value(item: &serde_json::Value) -> Option<YoutubeCandidate> {
    let id = item.get("id")?.as_str()?.to_string();
    let webpage_url = item
        .get("webpageUrl")
        .or_else(|| item.get("sourceUrl"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("https://www.youtube.com/watch?v={id}"));
    Some(YoutubeCandidate {
        id,
        title: item
            .get("title")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        duration_sec: item
            .get("durationSec")
            .or_else(|| item.get("duration"))
            .and_then(|v| v.as_f64()),
        thumbnail: item
            .get("thumbnail")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        uploader: item
            .get("uploader")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        webpage_url,
        rights_status: item
            .get("rightsStatus")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_string(),
        license: item
            .get("license")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        width: item.get("width").and_then(|v| v.as_u64()).map(|n| n as u32),
        height: item.get("height").and_then(|v| v.as_u64()).map(|n| n as u32),
        similarity: normalize_similarity_score(item.get("similarity")),
        similarity_reason: item
            .get("similarityReason")
            .or_else(|| item.get("reason"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string()),
        matched_queries: parse_string_array(item.get("matchedQueries")),
        seed_index: item
            .get("seedIndex")
            .and_then(|v| v.as_u64())
            .map(|n| n as u32),
        method: item
            .get("method")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string()),
        confidence: item
            .get("confidence")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string()),
        created_history: None,
    })
}

// Sanity helper for tests
pub fn ensure_parent_dir(path: &Path) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    Ok(())
}

/// Deterministic 64-bit FNV-1a hex digest for voice preview cache filenames (zero extra deps).
pub fn fnv1a_64_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in input.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// Derived script & voice generation defaults computed from the project's latest **published** `StyleProfile`.
#[derive(Debug, Clone)]
pub struct StyleGenerationContext {
    pub authorized_notes: String,
    pub style_profile_json: Option<serde_json::Value>,
    pub chars_per_sec: f64,
    pub pause_sec: f64,
    pub voice_speed_default: Option<f64>,
    pub voice_pause_ms_default: Option<i32>,
    pub fallback_notice: Option<String>,
}

/// Maps a project's latest **published** `StyleProfile` (if any) into concrete script/voice payload
/// defaults plus a structured `styleProfile` object and readable `authorizedNotes` summary.
/// Draft and archived profiles are NEVER injected (docs/04).
pub fn build_style_context(
    profile: Option<&StyleProfile>,
    base_notes: &str,
    seg_duration: Option<f64>,
) -> StyleGenerationContext {
    let base_trimmed = base_notes.trim();
    let published = profile.filter(|p| p.status == crate::models::StyleProfileStatus::Published);
    let Some(p) = published else {
        let pause_sec = match seg_duration {
            Some(dur) if dur.is_finite() && dur > 0.0 => 0.3_f64.min((dur * 0.4).max(0.0)),
            _ => 0.3,
        };
        let fallback_notice = if profile.is_some() {
            Some("当前风格档案仍为草稿/已归档（未发布），已忽略并使用默认参数".to_string())
        } else {
            Some("项目暂无已发布风格档案，已使用默认参数".to_string())
        };
        return StyleGenerationContext {
            authorized_notes: base_trimmed.to_string(),
            style_profile_json: None,
            chars_per_sec: 3.5,
            pause_sec,
            voice_speed_default: None,
            voice_pause_ms_default: None,
            fallback_notice,
        };
    };

    let speech_cps = p
        .features
        .get("speechCharsPerSec")
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite() && *v > 0.5);
    let avg_shot_sec = p
        .features
        .get("avgShotDurationSec")
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite() && *v > 0.0);
    let pacing_score = p
        .scores
        .get("speechPacing")
        .and_then(|v| v.as_f64())
        .or_else(|| p.scores.get("pacing").and_then(|v| v.as_f64()))
        .filter(|v| v.is_finite());

    let chars_per_sec = speech_cps
        .map(|v| ((v.clamp(2.0, 6.0)) * 100.0).round() / 100.0)
        .unwrap_or(3.5);

    let raw_pause_sec: f64 = match pacing_score {
        Some(score) if score >= 75.0 => 0.15,
        Some(score) if score >= 50.0 => 0.25,
        Some(_) => 0.40,
        None => 0.30,
    };
    let pause_sec = match seg_duration {
        Some(dur) if dur.is_finite() && dur > 0.0 => raw_pause_sec.min((dur * 0.4).max(0.0)),
        _ => raw_pause_sec,
    };
    let pause_sec = (pause_sec * 100.0).round() / 100.0;

    let voice_speed_default = speech_cps.map(|cps| {
        let ratio = (cps / 3.5).clamp(0.85, 1.25);
        (ratio * 100.0).round() / 100.0
    });
    let voice_pause_ms_default = pacing_score.map(|_| ((raw_pause_sec * 1000.0).round() as i32).clamp(100, 600));

    let mut summary_parts = Vec::new();
    summary_parts.push(format!("档案 v{}", p.version));
    if let Some(score) = pacing_score {
        let pace_label = if score >= 75.0 {
            "紧凑快节奏"
        } else if score >= 50.0 {
            "适中节奏"
        } else {
            "舒缓稳重"
        };
        summary_parts.push(format!("节奏：{pace_label}（{:.0}）", score));
    }
    if let Some(cps) = speech_cps {
        summary_parts.push(format!("口播语速约 {:.1} 字/秒", cps));
    }
    if let Some(shot) = avg_shot_sec {
        summary_parts.push(format!("平均镜头 {:.1}s", shot));
    }
    let note_snippets: Vec<&str> = p
        .notes
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .take(2)
        .collect();
    if !note_snippets.is_empty() {
        summary_parts.push(note_snippets.join("；"));
    }

    let style_line = format!("风格要求：{}", summary_parts.join("，"));
    let authorized_notes = if base_trimmed.is_empty() {
        style_line
    } else {
        format!("{base_trimmed}\n{style_line}")
    };

    let compact_features = serde_json::json!({
        "speechCharsPerSec": p.features.get("speechCharsPerSec").cloned().unwrap_or(serde_json::Value::Null),
        "avgShotDurationSec": p.features.get("avgShotDurationSec").cloned().unwrap_or(serde_json::Value::Null),
        "activeAudioRatio": p.features.get("activeAudioRatio").cloned().unwrap_or(serde_json::Value::Null),
        "silenceRatio": p.features.get("silenceRatio").cloned().unwrap_or(serde_json::Value::Null),
        "sampleTextStats": p.features.get("sampleTextStats").cloned().unwrap_or(serde_json::Value::Null),
    });

    let style_profile_json = serde_json::json!({
        "id": p.id,
        "version": p.version,
        "engine": p.engine,
        "confidence": p.confidence,
        "scores": p.scores,
        "features": compact_features,
        "notes": p.notes,
        "derivedCharsPerSec": chars_per_sec,
        "derivedPauseSec": pause_sec,
    });

    StyleGenerationContext {
        authorized_notes,
        style_profile_json: Some(style_profile_json),
        chars_per_sec,
        pause_sec,
        voice_speed_default,
        voice_pause_ms_default,
        fallback_notice: None,
    }
}

/// Parses an export resolution setting (`"1920x1080"`, `"1080x1920"`, `"3840x2160"`, or label strings)
/// into `(width, height, is_vertical)`.
pub fn parse_export_resolution(raw: &str) -> (u32, u32, bool) {
    let normalized = raw.to_ascii_lowercase();
    if normalized.contains("3840") || normalized.contains("2160") || normalized.contains("4k") {
        (3840, 2160, false)
    } else if normalized.contains("1080x1920")
        || normalized.contains("1080 × 1920")
        || normalized.contains("9:16")
    {
        (1080, 1920, true)
    } else {
        (1920, 1080, false)
    }
}

/// Safely removes a single media file ONLY when its canonical path resides strictly inside
/// `<data_dir>/imports/` or `<data_dir>/media/`, rejecting symlinks and path traversal.
/// Returns `Some(freed_bytes)` when removed, or `None` if skipped/outside managed dirs.
pub fn remove_managed_media_file(data_dir: &Path, raw_path: &str) -> Option<u64> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || is_demo_media_path(trimmed) {
        return None;
    }
    let path = Path::new(trimmed);
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return None;
    }
    let link_meta = std::fs::symlink_metadata(path).ok()?;
    if link_meta.file_type().is_symlink() || !link_meta.is_file() {
        return None;
    }
    let canon = std::fs::canonicalize(path).ok()?;
    if !is_managed_media_path(data_dir, &canon) {
        return None;
    }
    let bytes = link_meta.len();
    std::fs::remove_file(&canon).ok()?;
    Some(bytes)
}
