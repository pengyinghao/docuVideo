use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use fs4::available_space;
use serde::{Deserialize, Serialize};
use tauri::Emitter;
use uuid::Uuid;
use walkdir::WalkDir;

use crate::callback::{expand_home_path, CallbackEndpointInfo};
use crate::error::{AppError, AppResult};
use crate::models::{AppSettings, TaskKind};
use crate::repo::{validate_settings_path, Repository};
use crate::sidecar::{LogForwarder, SidecarManager};
use crate::sidecar_client::{SidecarClient, SidecarTaskEvent};

/// Tauri event channel for model download / verify / delete progress updates.
pub const EVENT_MODEL_PROGRESS: &str = "model://progress";

/// Required subdirectories inside the unified `<modelsRoot>` directory.
pub const MODEL_SUBDIRS: [&str; 5] = ["vlm", "llm", "asr", "tts", "ollama"];

/// Canonical default Ollama model tags passed to the sidecar.
pub const DEFAULT_VLM_MODEL_TAG: &str = "docuvideo-qwen3-vl:2b";
pub const DEFAULT_LLM_MODEL_TAG: &str = "docuvideo-qwen3:1.7b";

/// Canonical default local inference endpoints for managed Ollama and Bridge runtimes.
pub const DEFAULT_OLLAMA_PORT: u16 = 11435;
pub const DEFAULT_OLLAMA_HOST: &str = "127.0.0.1:11435";
pub const DEFAULT_OLLAMA_URL: &str = "http://127.0.0.1:11435";
pub const DEFAULT_BRIDGE_PORT: u16 = 8766;
pub const DEFAULT_BRIDGE_URL: &str = "http://127.0.0.1:8766";

/// Relative paths inside `<modelsRoot>` for ASR and TTS defaults.
pub const DEFAULT_PIPER_REL_PATH: &str = "tts/piper-huayan/zh_CN-huayan-medium.onnx";
pub const DEFAULT_WHISPER_REL_PATH: &str = "asr/faster-whisper-small";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelFileInfo {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub size_bytes: u64,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub exists: Option<bool>,
    #[serde(default)]
    pub downloaded: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelItem {
    pub id: String,
    pub role: String, // "vlm" | "llm" | "asr" | "tts"
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub license: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub total_bytes: u64,
    #[serde(default)]
    pub installed: bool,
    #[serde(default)]
    pub status: String, // "missing" | "partial" | "installed" | "invalid" | "downloading"
    #[serde(default)]
    pub installed_bytes: u64,
    #[serde(default)]
    pub files: Vec<ModelFileInfo>,
    #[serde(default)]
    pub ollama_model: Option<String>,
    #[serde(default)]
    pub ollama_imported: Option<bool>,
    #[serde(default)]
    pub missing_files: Vec<String>,
    #[serde(default)]
    pub invalid_files: Vec<String>,
    #[serde(default)]
    pub sha256_verified: Option<bool>,
    #[serde(default)]
    pub error_message: Option<String>,
    #[serde(default)]
    pub progress: Option<i32>,
    #[serde(default)]
    pub stage: Option<String>,
    #[serde(default)]
    pub task_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsListResponse {
    pub models_root: String,
    pub disk_free_bytes: u64,
    pub total_installed_bytes: u64,
    #[serde(default)]
    pub sidecar_available: bool,
    #[serde(default)]
    pub subdirs: Vec<String>,
    #[serde(default)]
    pub message: Option<String>,
    pub models: Vec<ModelItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsDirInfo {
    pub models_root: String,
    pub default_models_root: String,
    pub is_default: bool,
    pub subdirs: Vec<String>,
    pub disk_free_bytes: u64,
    pub total_installed_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatusSummary {
    pub models_root: String,
    pub sidecar_available: bool,
    pub required_total: usize,
    pub required_installed: usize,
    pub missing_required_ids: Vec<String>,
    pub missing_required_names: Vec<String>,
    pub all_required_ready: bool,
    pub total_installed_bytes: u64,
    pub disk_free_bytes: u64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelProgressEvent {
    pub model_id: String,
    pub task_id: String,
    pub stage: String,
    pub progress: i32,
    pub status: String, // "missing" | "partial" | "installed" | "invalid" | "downloading" | "cancelled" | "failed"
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelActionResult {
    pub model_id: String,
    pub task_id: String,
    pub status: String,
    pub message: String,
}

/// Sink for forwarding model progress events (Tauri event or in-memory test collector).
pub trait ModelProgressEmitter: Send + Sync {
    fn emit(&self, event: &ModelProgressEvent);
}

pub struct TauriModelProgressEmitter {
    app: tauri::AppHandle,
}

impl TauriModelProgressEmitter {
    pub fn new(app: tauri::AppHandle) -> Self {
        Self { app }
    }
}

impl ModelProgressEmitter for TauriModelProgressEmitter {
    fn emit(&self, event: &ModelProgressEvent) {
        let _ = self.app.emit(EVENT_MODEL_PROGRESS, event);
    }
}

#[derive(Clone, Default)]
pub struct RecordingModelProgressEmitter {
    events: Arc<Mutex<Vec<ModelProgressEvent>>>,
}

impl RecordingModelProgressEmitter {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn snapshot(&self) -> Vec<ModelProgressEvent> {
        self.events.lock().map(|g| g.clone()).unwrap_or_default()
    }
}

impl ModelProgressEmitter for RecordingModelProgressEmitter {
    fn emit(&self, event: &ModelProgressEvent) {
        if let Ok(mut guard) = self.events.lock() {
            guard.push(event.clone());
        }
    }
}

/// Resolves the default unified model root directory (`<app_data>/models`).
pub fn default_models_root(data_dir: &Path) -> PathBuf {
    data_dir.join("models")
}

/// Resolves the effective models root from SQLite settings or falls back to `<app_data>/models`.
pub fn resolve_models_root(data_dir: &Path, settings: &AppSettings) -> PathBuf {
    if let Some(ref raw) = settings.models_root {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            if let Some(expanded) = expand_home_path(trimmed) {
                return expanded;
            }
            return PathBuf::from(trimmed);
        }
    }
    default_models_root(data_dir)
}

/// Ensures the unified models root and all required subdirectories (`vlm`, `llm`, `asr`, `tts`, `ollama`) exist.
pub fn ensure_model_dirs(models_root: &Path) -> AppResult<()> {
    std::fs::create_dir_all(models_root).map_err(|e| {
        AppError::io(format!(
            "Failed to create models root directory '{}': {e}",
            models_root.display()
        ))
    })?;
    for sub in MODEL_SUBDIRS {
        let sub_path = models_root.join(sub);
        std::fs::create_dir_all(&sub_path).map_err(|e| {
            AppError::io(format!(
                "Failed to create model subdirectory '{}': {e}",
                sub_path.display()
            ))
        })?;
    }
    Ok(())
}

/// Validates a user-provided models root path, ensures subdirectories exist, and verifies writability.
pub fn validate_and_prepare_models_dir(raw_path: &str) -> AppResult<PathBuf> {
    validate_settings_path(raw_path, "modelsRoot", false)?;
    let expanded = expand_home_path(raw_path.trim()).ok_or_else(|| {
        AppError::validation("modelsRoot must be a valid absolute path or start with '~/'")
    })?;
    ensure_model_dirs(&expanded)?;

    // Probe write access without leaving garbage behind.
    let probe = expanded.join(format!(".docuvideo_write_test_{}", Uuid::new_v4().simple()));
    std::fs::write(&probe, b"ok").map_err(|e| {
        AppError::validation(format!(
            "模型目录 '{}' 不可写：{e}",
            expanded.display()
        ))
    })?;
    let _ = std::fs::remove_file(&probe);

    Ok(expanded)
}

/// Extracts the loopback bridge base URL (`http://127.0.0.1:PORT`) and port from settings.
pub fn resolve_bridge_endpoint(settings: &AppSettings) -> (String, u16) {
    let raw = settings
        .local_inference_url
        .trim()
        .trim_end_matches('/')
        .trim_end_matches("/infer")
        .trim_end_matches('/');
    if let Some(after_scheme) = raw
        .strip_prefix("http://")
        .or_else(|| raw.strip_prefix("https://"))
    {
        if let Some(port_part) = after_scheme.rsplit(':').next() {
            if let Ok(port) = port_part.parse::<u16>() {
                if port > 0 {
                    return (format!("http://127.0.0.1:{port}"), port);
                }
            }
        }
    }
    (DEFAULT_BRIDGE_URL.to_string(), DEFAULT_BRIDGE_PORT)
}

/// Builds environment variables for the managed `ollama serve` subprocess.
/// Keeps ALL Ollama blobs/manifests and home config strictly under `<modelsRoot>` so nothing
/// leaks into `~/.ollama`.
pub fn build_ollama_env_vars(
    data_dir: &Path,
    models_root: &Path,
    ollama_host: &str,
) -> Vec<(String, String)> {
    let ollama_dir = models_root.join("ollama");
    let ollama_home = models_root.join("ollama-home");
    let work_dir = data_dir.join("tmp");
    let _ = std::fs::create_dir_all(&ollama_dir);
    let _ = std::fs::create_dir_all(&ollama_home);
    let _ = std::fs::create_dir_all(&work_dir);

    vec![
        ("OLLAMA_HOST".to_string(), ollama_host.to_string()),
        (
            "OLLAMA_MODELS".to_string(),
            ollama_dir.display().to_string(),
        ),
        ("HOME".to_string(), ollama_home.display().to_string()),
        ("TMPDIR".to_string(), work_dir.display().to_string()),
        ("OLLAMA_NO_CLOUD".to_string(), "1".to_string()),
        // Keep up to 2 models resident (e.g. Qwen3-VL + Qwen3 LLM) on 24GB Apple Silicon
        // to avoid ~7.6s cold reload thrashing when alternating segmentation and script tasks.
        // Memory trade-off: higher steady RSS (~5-8GB combined); lower-RAM hosts may override
        // via external env or reduce this value.
        ("OLLAMA_MAX_LOADED_MODELS".to_string(), "2".to_string()),
    ]
}

/// Builds environment variables for the managed `docuvideo-engine bridge --port <port>` process.
pub fn build_bridge_env_vars(
    data_dir: &Path,
    settings: &AppSettings,
    ollama_url: &str,
    cb_info: Option<&CallbackEndpointInfo>,
) -> Vec<(String, String)> {
    let models_root = resolve_models_root(data_dir, settings);
    let _ = ensure_model_dirs(&models_root);
    let ollama_dir = models_root.join("ollama");
    let work_dir = data_dir.join("tmp");
    let _ = std::fs::create_dir_all(&work_dir);

    let mut envs = vec![
        (
            "DOCUVIDEO_MODELS_DIR".to_string(),
            models_root.display().to_string(),
        ),
        (
            "DOCUVIDEO_OLLAMA_MODELS".to_string(),
            ollama_dir.display().to_string(),
        ),
        (
            "OLLAMA_MODELS".to_string(),
            ollama_dir.display().to_string(),
        ),
        ("DOCUVIDEO_OLLAMA_URL".to_string(), ollama_url.to_string()),
        (
            "DOCUVIDEO_WORK_DIR".to_string(),
            work_dir.display().to_string(),
        ),
        ("TMPDIR".to_string(), work_dir.display().to_string()),
        (
            "DOCUVIDEO_VLM_MODEL".to_string(),
            DEFAULT_VLM_MODEL_TAG.to_string(),
        ),
        (
            "DOCUVIDEO_LLM_MODEL".to_string(),
            DEFAULT_LLM_MODEL_TAG.to_string(),
        ),
    ];
    if let Some(info) = cb_info {
        envs.push(("DOCUVIDEO_TOKEN".to_string(), info.token.clone()));
    }
    envs
}

/// Builds the full environment variable list injected when launching the trusted Python sidecar.
pub fn build_sidecar_env_vars(
    data_dir: &Path,
    settings: &AppSettings,
    cb_info: Option<&CallbackEndpointInfo>,
) -> Vec<(String, String)> {
    let models_root = resolve_models_root(data_dir, settings);
    let _ = ensure_model_dirs(&models_root);

    let piper_path = settings
        .piper_model_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(expand_home_path)
        .unwrap_or_else(|| models_root.join(DEFAULT_PIPER_REL_PATH));

    let whisper_path = settings
        .whisper_model_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(expand_home_path)
        .unwrap_or_else(|| models_root.join(DEFAULT_WHISPER_REL_PATH));

    let ollama_dir = models_root.join("ollama");
    let work_dir = data_dir.join("tmp");
    let _ = std::fs::create_dir_all(&work_dir);
    let (bridge_base, _) = resolve_bridge_endpoint(settings);
    let inference_url = format!("{bridge_base}/infer");

    // Build deduplicated DOCUVIDEO_ALLOWED_ROOTS colon-separated list.
    let mut allowed: BTreeSet<String> = BTreeSet::new();
    allowed.insert(data_dir.display().to_string());
    allowed.insert(models_root.display().to_string());
    if let Some(out_dir) = expand_home_path(&settings.output_dir) {
        allowed.insert(out_dir.display().to_string());
    }
    if let Some(cache_dir) = expand_home_path(&settings.cache_dir) {
        allowed.insert(cache_dir.display().to_string());
    }
    if let Some(parent) = whisper_path.parent() {
        allowed.insert(parent.display().to_string());
    }
    if let Some(parent) = piper_path.parent() {
        allowed.insert(parent.display().to_string());
    }
    let allowed_roots = allowed.into_iter().collect::<Vec<_>>().join(":");

    let mut envs = Vec::new();
    if let Some(info) = cb_info {
        envs.push(("DOCUVIDEO_CALLBACK_URL".to_string(), info.base_url.clone()));
        envs.push(("DOCUVIDEO_CALLBACK_TOKEN".to_string(), info.token.clone()));
        envs.push(("DOCUVIDEO_TOKEN".to_string(), info.token.clone()));
    }
    envs.push((
        "DOCUVIDEO_SERVICE_PORT".to_string(),
        settings.local_service_port.to_string(),
    ));
    envs.push((
        "DOCUVIDEO_PORT".to_string(),
        settings.local_service_port.to_string(),
    ));
    envs.push((
        "DOCUVIDEO_INFERENCE_URL".to_string(),
        inference_url,
    ));
    envs.push((
        "DOCUVIDEO_OLLAMA_URL".to_string(),
        DEFAULT_OLLAMA_URL.to_string(),
    ));
    envs.push((
        "DOCUVIDEO_MODELS_DIR".to_string(),
        models_root.display().to_string(),
    ));
    envs.push((
        "DOCUVIDEO_OLLAMA_MODELS".to_string(),
        ollama_dir.display().to_string(),
    ));
    envs.push((
        "DOCUVIDEO_WORK_DIR".to_string(),
        work_dir.display().to_string(),
    ));
    envs.push(("TMPDIR".to_string(), work_dir.display().to_string()));
    envs.push((
        "DOCUVIDEO_PIPER_MODEL".to_string(),
        piper_path.display().to_string(),
    ));
    envs.push((
        "DOCUVIDEO_WHISPER_PATH".to_string(),
        whisper_path.display().to_string(),
    ));
    envs.push(("OLLAMA_MODELS".to_string(), ollama_dir.display().to_string()));
    envs.push((
        "DOCUVIDEO_VLM_MODEL".to_string(),
        DEFAULT_VLM_MODEL_TAG.to_string(),
    ));
    envs.push((
        "DOCUVIDEO_LLM_MODEL".to_string(),
        DEFAULT_LLM_MODEL_TAG.to_string(),
    ));
    envs.push(("DOCUVIDEO_ALLOWED_ROOTS".to_string(), allowed_roots));
    envs
}

/// Computes total size in bytes of files inside a directory recursively using `walkdir`.
pub fn dir_size_bytes(path: &Path) -> u64 {
    if !path.exists() {
        return 0;
    }
    if path.is_file() {
        return std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    }
    WalkDir::new(path)
        .follow_links(false)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_file())
        .map(|entry| entry.metadata().map(|m| m.len()).unwrap_or(0))
        .fold(0u64, u64::saturating_add)
}

/// Returns free disk bytes on the filesystem hosting `path` using the cross-platform `fs4` crate.
pub fn disk_free_bytes(path: &Path) -> u64 {
    let target = if path.exists() {
        path
    } else if let Some(parent) = path.parent() {
        parent
    } else {
        Path::new("/")
    };
    available_space(target).unwrap_or(0)
}

struct FallbackModelSpec {
    id: &'static str,
    role: &'static str,
    name: &'static str,
    description: &'static str,
    required: bool,
    license: &'static str,
    source: &'static str,
    version: &'static str,
    total_bytes: u64,
    subdir: &'static str,
    match_hints: &'static [&'static str],
    ollama_model: Option<&'static str>,
}

/// Local fallback catalog aligned exactly with `sidecar/docuvideo_sidecar/models_manifest.json`.
const FALLBACK_CATALOG: &[FallbackModelSpec] = &[
    FallbackModelSpec {
        id: "qwen3-vl-2b",
        role: "vlm",
        name: "Qwen3-VL 2B 画面理解",
        description: "分析画面并生成分段建议（含 Q4_K_M 主权重与 F16 mmproj 视觉投影）。",
        required: true,
        license: "Apache-2.0",
        source: "unsloth/Qwen3-VL-2B-Instruct-GGUF",
        version: "8dcb98e52a1d1d02dce9249e5ab15bae8121c666",
        total_bytes: 1_926_805_856,
        subdir: "vlm",
        match_hints: &["Qwen3-VL-2B-Instruct-Q4_K_M.gguf", "mmproj-F16.gguf", "qwen3-vl-2b"],
        ollama_model: Some(DEFAULT_VLM_MODEL_TAG),
    },
    FallbackModelSpec {
        id: "qwen3-1.7b",
        role: "llm",
        name: "Qwen3 1.7B 文案润色",
        description: "生成和润色中文口播文案（Q8_0 GGUF）。",
        required: true,
        license: "Apache-2.0",
        source: "Qwen/Qwen3-1.7B-GGUF",
        version: "90862c4b9d2787eaed51d12237eafdfe7c5f6077",
        total_bytes: 1_834_426_016,
        subdir: "llm",
        match_hints: &["Qwen3-1.7B-Q8_0.gguf", "qwen3-1.7b"],
        ollama_model: Some(DEFAULT_LLM_MODEL_TAG),
    },
    FallbackModelSpec {
        id: "faster-whisper-small",
        role: "asr",
        name: "Faster Whisper Small 语音识别",
        description: "识别解说语音并校对字幕时间（CTranslate2 INT8）。",
        required: true,
        license: "MIT",
        source: "Systran/faster-whisper-small",
        version: "536b0662742c02347bc0e980a01041f333bce120",
        total_bytes: 486_212_372,
        subdir: "asr/faster-whisper-small",
        match_hints: &["model.bin", "config.json", "tokenizer.json", "vocabulary.txt"],
        ollama_model: None,
    },
    FallbackModelSpec {
        id: "piper-huayan",
        role: "tts",
        name: "Piper Huayan 语音合成",
        description: "普通话预置声线及 g2pW 发音资源。",
        required: true,
        license: "需核实（Huayan 模型卡将数据集许可标为 Unknown）",
        source: "rhasspy/piper-voices",
        version: "b35e8d70c72a6e090b48d2886a80bce91d8a9593",
        total_bytes: 176_612_094,
        subdir: "tts/piper-huayan",
        match_hints: &["zh_CN-huayan-medium.onnx", "g2pW"],
        ollama_model: None,
    },
    FallbackModelSpec {
        id: "kokoro-zh",
        role: "tts",
        name: "Kokoro 1.1 中文预置",
        description: "Sherpa-ONNX INT8 中文与英语预置声线",
        required: false,
        license: "Apache-2.0",
        source: "https://huggingface.co/csukuangfj/kokoro-int8-multi-lang-v1_1",
        version: "155831f1b4ba23b1f5c058be6a61df90cefb2a37",
        total_bytes: 176_390_815,
        subdir: "tts/kokoro-zh",
        match_hints: &["model.int8.onnx", "voices.bin", "lexicon-zh.txt"],
        ollama_model: None,
    },
];

/// Scans the local `<modelsRoot>` subdirectories when the Python sidecar is unavailable.
pub fn scan_local_models(
    models_root: &Path,
    active_task_ids: &HashMap<String, String>,
    message: Option<String>,
) -> ModelsListResponse {
    let _ = ensure_model_dirs(models_root);
    let mut total_installed_bytes = 0u64;
    let mut models = Vec::with_capacity(FALLBACK_CATALOG.len());

    for spec in FALLBACK_CATALOG {
        let base_dir = models_root.join(spec.subdir);
        let (found_bytes, files) = match_files_in_dir(&base_dir, spec.match_hints);
        let installed = !files.is_empty() && found_bytes >= (spec.total_bytes / 10).max(1);
        let status = if let Some(tid) = active_task_ids.get(spec.id) {
            let _ = tid;
            "downloading".to_string()
        } else if installed {
            "installed".to_string()
        } else if found_bytes > 0 {
            "partial".to_string()
        } else {
            "missing".to_string()
        };

        if installed {
            total_installed_bytes = total_installed_bytes.saturating_add(found_bytes);
        }

        models.push(ModelItem {
            id: spec.id.to_string(),
            role: spec.role.to_string(),
            name: spec.name.to_string(),
            description: spec.description.to_string(),
            required: spec.required,
            license: spec.license.to_string(),
            source: spec.source.to_string(),
            version: spec.version.to_string(),
            total_bytes: spec.total_bytes,
            installed,
            status,
            installed_bytes: found_bytes,
            files,
            ollama_model: spec.ollama_model.map(|s| s.to_string()),
            ollama_imported: None,
            missing_files: Vec::new(),
            invalid_files: Vec::new(),
            sha256_verified: None,
            error_message: None,
            progress: active_task_ids.get(spec.id).map(|_| 0),
            stage: active_task_ids.get(spec.id).map(|_| "queued".to_string()),
            task_id: active_task_ids.get(spec.id).cloned(),
        });
    }

    let disk_free = disk_free_bytes(models_root);
    // Include ollama blob bytes if any exist outside matched files
    let ollama_bytes = dir_size_bytes(&models_root.join("ollama"));
    let total_bytes = total_installed_bytes.saturating_add(ollama_bytes);

    ModelsListResponse {
        models_root: models_root.display().to_string(),
        disk_free_bytes: disk_free,
        total_installed_bytes: total_bytes,
        sidecar_available: false,
        subdirs: MODEL_SUBDIRS.iter().map(|s| s.to_string()).collect(),
        message: message
            .or_else(|| Some("本地推理服务未启动，已显示本地目录扫描状态。点击「启动并检查」以同步完整清单与下载。".to_string())),
        models,
    }
}

fn match_files_in_dir(dir: &Path, hints: &[&str]) -> (u64, Vec<ModelFileInfo>) {
    if !dir.exists() {
        return (0, Vec::new());
    }
    let mut matched = Vec::new();
    let mut total = 0u64;
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            let fname = entry.file_name().to_string_lossy().to_string();
            let lower = fname.to_lowercase();
            let hit = hints.iter().any(|h| lower.contains(&h.to_lowercase()));
            if hit {
                let sz = dir_size_bytes(&p);
                total = total.saturating_add(sz);
                matched.push(ModelFileInfo {
                    name: fname,
                    path: Some(p.display().to_string()),
                    size_bytes: sz,
                    sha256: None,
                    exists: Some(true),
                    downloaded: Some(true),
                });
            }
        }
    }
    (total, matched)
}

/// Summarizes required model readiness from a `ModelsListResponse`.
pub fn summarize_models(resp: &ModelsListResponse) -> ModelStatusSummary {
    let required: Vec<&ModelItem> = resp.models.iter().filter(|m| m.required).collect();
    let required_total = required.len();
    let required_installed = required.iter().filter(|m| m.installed).count();
    let missing_required_ids: Vec<String> = required
        .iter()
        .filter(|m| !m.installed)
        .map(|m| m.id.clone())
        .collect();
    let missing_required_names: Vec<String> = required
        .iter()
        .filter(|m| !m.installed)
        .map(|m| m.name.clone())
        .collect();
    let all_required_ready = missing_required_ids.is_empty();
    let message = if all_required_ready {
        format!("全部 {required_total} 个必需模型已就绪")
    } else {
        format!(
            "还缺 {} 个必需模型（{}），请前往「设置 → 模型与推理」下载",
            missing_required_ids.len(),
            missing_required_names.join("、")
        )
    };
    ModelStatusSummary {
        models_root: resp.models_root.clone(),
        sidecar_available: resp.sidecar_available,
        required_total,
        required_installed,
        missing_required_ids,
        missing_required_names,
        all_required_ready,
        total_installed_bytes: resp.total_installed_bytes,
        disk_free_bytes: resp.disk_free_bytes,
        message,
    }
}

/// Maps a task kind to the model roles required before starting it.
pub fn required_roles_for_task_kind(kind: TaskKind) -> &'static [&'static str] {
    match kind {
        TaskKind::Analyze | TaskKind::Suggest | TaskKind::Prune => &["vlm"],
        TaskKind::Script => &["llm"],
        TaskKind::Voice => &["tts"],
        TaskKind::Subtitle => &["asr"],
        TaskKind::Export | TaskKind::Render => &["vlm", "llm", "asr", "tts"],
        TaskKind::Crawl => &[],
    }
}

/// Checks whether required models for the specified roles are installed; returns `MODEL_MISSING` error with model names and download guidance.
pub fn check_required_models_for_roles(
    list: &ModelsListResponse,
    roles: &[&str],
    action_label: &str,
) -> AppResult<()> {
    if roles.is_empty() {
        return Ok(());
    }
    let missing: Vec<&ModelItem> = list
        .models
        .iter()
        .filter(|m| {
            m.required
                && !m.installed
                && roles.iter().any(|r| m.role.eq_ignore_ascii_case(r))
        })
        .collect();
    if missing.is_empty() {
        return Ok(());
    }
    let names: Vec<String> = missing.iter().map(|m| m.name.clone()).collect();
    let ids: Vec<String> = missing.iter().map(|m| m.id.clone()).collect();
    let msg = format!(
        "无法执行「{action_label}」：缺少必需模型 {}。请前往「设置 → 模型与推理」下载后再试。",
        names.join("、")
    );
    Err(AppError::model_missing(msg).with_details(serde_json::json!({
        "missingModelIds": ids,
        "missingModelNames": names,
        "modelsRoot": list.models_root,
        "action": action_label,
    })))
}

/// Maps a sidecar NDJSON event for `models.download` / `models.verify` / `models.delete`
/// into a frontend `model://progress` event payload.
pub fn map_task_event_to_model_progress(
    model_id: &str,
    operation: &str,
    evt: &SidecarTaskEvent,
) -> ModelProgressEvent {
    let status = match evt.status.as_str() {
        "completed" => {
            if operation == "delete" {
                "missing"
            } else if operation == "verify" {
                evt.result
                    .as_ref()
                    .and_then(|r| r.get("status"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("installed")
            } else {
                "installed"
            }
        }
        "cancelled" => "cancelled",
        "failed" => {
            if operation == "verify" {
                "invalid"
            } else {
                "failed"
            }
        }
        _ => {
            if operation == "verify" {
                "verifying"
            } else if operation == "delete" {
                "deleting"
            } else {
                "downloading"
            }
        }
    };
    let stage = if evt.stage.trim().is_empty() {
        operation.to_string()
    } else {
        evt.stage.clone()
    };
    let error = evt
        .error
        .as_ref()
        .map(|e| format!("{}: {}", e.code, e.message));
    let message = evt
        .message
        .clone()
        .or_else(|| evt.error.as_ref().map(|e| e.message.clone()))
        .unwrap_or_else(|| match evt.status.as_str() {
            "completed" => match operation {
                "delete" => "模型已删除".to_string(),
                "verify" => "模型校验通过".to_string(),
                _ => "模型下载并校验完成".to_string(),
            },
            "cancelled" => "已取消操作".to_string(),
            "failed" => "模型操作失败".to_string(),
            _ => "正在处理模型…".to_string(),
        });

    ModelProgressEvent {
        model_id: model_id.to_string(),
        task_id: evt.task_id.clone(),
        stage,
        progress: evt.progress.clamp(0, 100),
        status: status.to_string(),
        message,
        error,
    }
}

/// Manages unified model directory state, sidecar `/models` queries, and active model tasks.
#[derive(Clone)]
pub struct ModelManager {
    data_dir: PathBuf,
    resource_dir: Option<PathBuf>,
    repo: Repository,
    sidecar: SidecarManager,
    log_forwarder: Option<Arc<dyn LogForwarder>>,
    emitter: Arc<dyn ModelProgressEmitter>,
    active_tasks: Arc<Mutex<HashMap<String, String>>>, // modelId -> sidecarTaskId
}

impl ModelManager {
    pub fn new(
        data_dir: PathBuf,
        resource_dir: Option<PathBuf>,
        repo: Repository,
        sidecar: SidecarManager,
        log_forwarder: Option<Arc<dyn LogForwarder>>,
        emitter: Arc<dyn ModelProgressEmitter>,
    ) -> Self {
        let _ = ensure_model_dirs(&default_models_root(&data_dir));
        Self {
            data_dir,
            resource_dir,
            repo,
            sidecar,
            log_forwarder,
            emitter,
            active_tasks: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn get_models_dir_info(&self) -> AppResult<ModelsDirInfo> {
        let settings = self.repo.get_settings().unwrap_or_default();
        let default_root = default_models_root(&self.data_dir);
        let root = resolve_models_root(&self.data_dir, &settings);
        ensure_model_dirs(&root)?;
        let is_default = root == default_root;
        Ok(ModelsDirInfo {
            models_root: root.display().to_string(),
            default_models_root: default_root.display().to_string(),
            is_default,
            subdirs: MODEL_SUBDIRS.iter().map(|s| s.to_string()).collect(),
            disk_free_bytes: disk_free_bytes(&root),
            total_installed_bytes: dir_size_bytes(&root),
        })
    }

    pub fn set_models_dir(
        &self,
        new_path: &str,
        cb_info: Option<&CallbackEndpointInfo>,
    ) -> AppResult<ModelsDirInfo> {
        let validated = validate_and_prepare_models_dir(new_path)?;
        let mut settings = self.repo.get_settings().unwrap_or_default();
        let default_root = default_models_root(&self.data_dir);
        let canonical_str = validated.display().to_string();
        settings.models_root = if validated == default_root {
            None
        } else {
            Some(canonical_str.clone())
        };
        let saved = self.repo.update_settings(settings)?;

        // Restart managed sidecar if currently running so it picks up the new env vars.
        if let Ok(st) = self.sidecar.status(crate::sidecar::TRUSTED_SIDECAR_NAME) {
            if st.state == crate::sidecar::SidecarState::Running {
                let _ = self.sidecar.stop(crate::sidecar::TRUSTED_SIDECAR_NAME);
                let env_pairs = build_sidecar_env_vars(&self.data_dir, &saved, cb_info);
                let env_refs: Vec<(&str, &str)> = env_pairs
                    .iter()
                    .map(|(k, v)| (k.as_str(), v.as_str()))
                    .collect();
                let _ = self.sidecar.start_trusted(
                    saved.sidecar_binary_path.as_deref(),
                    self.resource_dir.as_deref(),
                    saved.local_service_port,
                    &env_refs,
                    self.log_forwarder.clone(),
                );
            }
        }

        self.get_models_dir_info()
    }

    pub fn active_tasks_snapshot(&self) -> HashMap<String, String> {
        self.active_tasks
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    /// Queries `GET /models` from the running sidecar; degrades gracefully to local directory scan if unavailable.
    pub async fn list_models(&self, client: &SidecarClient) -> AppResult<ModelsListResponse> {
        let settings = self.repo.get_settings().unwrap_or_default();
        let root = resolve_models_root(&self.data_dir, &settings);
        ensure_model_dirs(&root)?;
        let active = self.active_tasks_snapshot();

        match client.list_models().await {
            Ok(mut resp) => {
                resp.sidecar_available = true;
                if resp.models_root.trim().is_empty() {
                    resp.models_root = root.display().to_string();
                }
                if resp.subdirs.is_empty() {
                    resp.subdirs = MODEL_SUBDIRS.iter().map(|s| s.to_string()).collect();
                }
                if resp.disk_free_bytes == 0 {
                    resp.disk_free_bytes = disk_free_bytes(&root);
                }
                for m in &mut resp.models {
                    if let Some(tid) = active.get(&m.id) {
                        m.task_id = Some(tid.clone());
                        if m.status != "installed" {
                            m.status = "downloading".to_string();
                        }
                    }
                }
                Ok(resp)
            }
            Err(err) => Ok(scan_local_models(
                &root,
                &active,
                Some(format!(
                    "本地推理服务未就绪（{}），已显示本地目录扫描状态",
                    err.message
                )),
            )),
        }
    }

    pub async fn get_model_status(&self, client: &SidecarClient) -> AppResult<ModelStatusSummary> {
        let list = self.list_models(client).await?;
        Ok(summarize_models(&list))
    }

    pub async fn ensure_roles_ready(
        &self,
        client: &SidecarClient,
        roles: &[&str],
        action_label: &str,
    ) -> AppResult<()> {
        let list = self.list_models(client).await?;
        check_required_models_for_roles(&list, roles, action_label)
    }

    /// Ensures the sidecar is reachable (attempts auto-start of the sole trusted binary if stopped).
    async fn ensure_sidecar_running(
        &self,
        client: &SidecarClient,
        cb_info: Option<&CallbackEndpointInfo>,
    ) -> AppResult<()> {
        if client.health(1200).await.is_ok() {
            return Ok(());
        }
        let settings = self.repo.get_settings().unwrap_or_default();
        let env_pairs = build_sidecar_env_vars(&self.data_dir, &settings, cb_info);
        let env_refs: Vec<(&str, &str)> = env_pairs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        self.sidecar.start_trusted(
            settings.sidecar_binary_path.as_deref(),
            self.resource_dir.as_deref(),
            settings.local_service_port,
            &env_refs,
            self.log_forwarder.clone(),
        )?;

        for _ in 0..20 {
            tokio::time::sleep(Duration::from_millis(250)).await;
            if client.health(1000).await.is_ok() {
                return Ok(());
            }
        }
        Err(AppError::sidecar_unavailable(
            "已尝试启动本地推理服务，但未能在超时内通过健康检查",
        ))
    }

    /// Submits a `models.download` / `models.verify` / `models.delete` task and streams NDJSON events as `model://progress`.
    pub async fn start_model_operation(
        &self,
        client: &SidecarClient,
        model_id: &str,
        operation: &'static str, // "download" | "verify" | "delete"
        auto_start: bool,
        cb_info: Option<&CallbackEndpointInfo>,
    ) -> AppResult<ModelActionResult> {
        let model_id = model_id.trim();
        if model_id.is_empty() {
            return Err(AppError::validation("modelId cannot be empty"));
        }

        if operation == "download" {
            let guard = self
                .active_tasks
                .lock()
                .map_err(|_| AppError::internal("ModelManager mutex poisoned"))?;
            if let Some(existing) = guard.get(model_id) {
                return Ok(ModelActionResult {
                    model_id: model_id.to_string(),
                    task_id: existing.clone(),
                    status: "downloading".to_string(),
                    message: "该模型正在下载中".to_string(),
                });
            }
        }

        if auto_start {
            self.ensure_sidecar_running(client, cb_info).await?;
        }

        let kind = match operation {
            "download" => "models.download",
            "verify" => "models.verify",
            "delete" => "models.delete",
            other => {
                return Err(AppError::validation(format!(
                    "Unsupported model operation: {other}"
                )))
            }
        };

        let task_id = format!(
            "mdl-{}-{}-{}",
            operation,
            sanitize_id(model_id),
            &Uuid::new_v4().simple().to_string()[..8]
        );
        let payload = serde_json::json!({ "modelId": model_id });

        let snap = client.submit_task(&task_id, kind, payload).await?;
        if let Ok(mut guard) = self.active_tasks.lock() {
            guard.insert(model_id.to_string(), snap.task_id.clone());
        }

        let initial_evt = ModelProgressEvent {
            model_id: model_id.to_string(),
            task_id: snap.task_id.clone(),
            stage: if snap.stage.is_empty() {
                operation.to_string()
            } else {
                snap.stage.clone()
            },
            progress: snap.progress.clamp(0, 100),
            status: match operation {
                "verify" => "verifying".to_string(),
                "delete" => "deleting".to_string(),
                _ => "downloading".to_string(),
            },
            message: snap
                .message
                .clone()
                .unwrap_or_else(|| "已提交模型任务…".to_string()),
            error: None,
        };
        self.emitter.emit(&initial_evt);

        let stream_client = client.clone();
        let emitter = self.emitter.clone();
        let active_tasks = self.active_tasks.clone();
        let model_id_owned = model_id.to_string();
        let task_id_owned = snap.task_id.clone();

        tokio::spawn(async move {
            let res = stream_client
                .stream_events(&task_id_owned, 0, |evt| {
                    let mapped = map_task_event_to_model_progress(&model_id_owned, operation, evt);
                    emitter.emit(&mapped);
                })
                .await;

            if let Err(err) = res {
                emitter.emit(&ModelProgressEvent {
                    model_id: model_id_owned.clone(),
                    task_id: task_id_owned.clone(),
                    stage: operation.to_string(),
                    progress: 0,
                    status: "failed".to_string(),
                    message: format!("模型任务进度流中断：{}", err.message),
                    error: Some(err.message),
                });
            }

            if let Ok(mut guard) = active_tasks.lock() {
                if guard.get(&model_id_owned).map(String::as_str) == Some(task_id_owned.as_str()) {
                    guard.remove(&model_id_owned);
                }
            }
        });

        Ok(ModelActionResult {
            model_id: model_id.to_string(),
            task_id: snap.task_id,
            status: initial_evt.status,
            message: initial_evt.message,
        })
    }

    /// Cancels an active model download/operation task.
    pub async fn cancel_model_operation(
        &self,
        client: &SidecarClient,
        model_id: &str,
    ) -> AppResult<ModelActionResult> {
        let maybe_tid = self
            .active_tasks
            .lock()
            .ok()
            .and_then(|g| g.get(model_id).cloned());
        let Some(task_id) = maybe_tid else {
            return Err(AppError::not_found("Active model task", model_id));
        };
        let _ = client.cancel_task(&task_id).await?;
        let evt = ModelProgressEvent {
            model_id: model_id.to_string(),
            task_id: task_id.clone(),
            stage: "cancel".to_string(),
            progress: 0,
            status: "cancelled".to_string(),
            message: "已请求取消模型操作".to_string(),
            error: None,
        };
        self.emitter.emit(&evt);
        Ok(ModelActionResult {
            model_id: model_id.to_string(),
            task_id,
            status: "cancelled".to_string(),
            message: evt.message,
        })
    }

    /// Opens the unified models directory in the OS file manager via the `open` crate.
    pub fn open_models_dir(&self) -> AppResult<String> {
        let settings = self.repo.get_settings().unwrap_or_default();
        let root = resolve_models_root(&self.data_dir, &settings);
        ensure_model_dirs(&root)?;
        let path_str = root.display().to_string();

        open::that(&root)
            .map_err(|e| AppError::io(format!("无法打开模型目录 '{path_str}': {e}")))?;

        Ok(path_str)
    }
}

fn sanitize_id(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(32)
        .collect()
}

/// Real disk usage breakdown returned to Settings storage card.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageSummary {
    pub models_root: String,
    pub models_bytes: u64,
    pub installed_model_count: usize,
    pub temp_cache_bytes: u64,
    pub temp_cache_paths: Vec<String>,
    pub total_bytes: u64,
    pub disk_free_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearTempCacheResult {
    pub freed_bytes: u64,
    pub removed_entries: usize,
    pub storage: StorageSummary,
}

/// Computes actual filesystem bytes for temp caches (`<data_dir>/tmp`, `<data_dir>/cache`)
/// and unified `models_root` (plus installed model count from local scan or sidecar list).
pub fn compute_storage_summary(
    data_dir: &Path,
    settings: &AppSettings,
    sidecar_models: Option<&[ModelItem]>,
) -> StorageSummary {
    let models_root = resolve_models_root(data_dir, settings);
    let tmp_dir = data_dir.join("tmp");
    let cache_dir = data_dir.join("cache");
    let temp_cache_bytes = dir_size_bytes(&tmp_dir).saturating_add(dir_size_bytes(&cache_dir));

    let (models_bytes, installed_model_count) = if let Some(items) = sidecar_models {
        let count = items
            .iter()
            .filter(|m| m.installed || m.status == "installed" || m.status == "ready")
            .count();
        let disk_bytes = dir_size_bytes(&models_root);
        let reported_bytes: u64 = items
            .iter()
            .filter(|m| m.installed || m.status == "installed" || m.status == "ready")
            .map(|m| m.installed_bytes)
            .fold(0u64, u64::saturating_add);
        (disk_bytes.max(reported_bytes), count)
    } else {
        let empty = HashMap::new();
        let scanned = scan_local_models(&models_root, &empty, None);
        let count = scanned
            .models
            .iter()
            .filter(|m| m.installed || m.status == "installed")
            .count();
        let disk_bytes = dir_size_bytes(&models_root);
        (disk_bytes.max(scanned.total_installed_bytes), count)
    };

    StorageSummary {
        models_root: models_root.display().to_string(),
        models_bytes,
        installed_model_count,
        temp_cache_bytes,
        temp_cache_paths: vec![
            tmp_dir.display().to_string(),
            cache_dir.display().to_string(),
        ],
        total_bytes: models_bytes.saturating_add(temp_cache_bytes),
        disk_free_bytes: disk_free_bytes(&models_root),
    }
}

/// Deletes ONLY contents inside `<data_dir>/tmp` and `<data_dir>/cache`.
/// Never touches `models/`, `exports/`, `backups/`, `projects/`, `imports/`, or rights evidence.
pub fn clear_temp_cache_dirs(
    data_dir: &Path,
    settings: &AppSettings,
    sidecar_models: Option<&[ModelItem]>,
) -> AppResult<ClearTempCacheResult> {
    let mut freed_bytes = 0u64;
    let mut removed_entries = 0usize;

    for sub in ["tmp", "cache"] {
        let dir = data_dir.join(sub);
        if !dir.exists() {
            continue;
        }
        let entries = match std::fs::read_dir(&dir) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            // Refuse to follow symlinks outside tmp/cache.
            if meta.file_type().is_symlink() {
                if std::fs::remove_file(&path).is_ok() {
                    removed_entries += 1;
                }
                continue;
            }
            if meta.is_dir() {
                let sz = dir_size_bytes(&path);
                if std::fs::remove_dir_all(&path).is_ok() {
                    freed_bytes = freed_bytes.saturating_add(sz);
                    removed_entries += 1;
                }
            } else if meta.is_file() {
                let sz = meta.len();
                if std::fs::remove_file(&path).is_ok() {
                    freed_bytes = freed_bytes.saturating_add(sz);
                    removed_entries += 1;
                }
            }
        }
        let _ = std::fs::create_dir_all(&dir);
    }

    let storage = compute_storage_summary(data_dir, settings, sidecar_models);
    Ok(ClearTempCacheResult {
        freed_bytes,
        removed_entries,
        storage,
    })
}
