use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use uuid::Uuid;

use crate::error::{AppError, AppResult};

pub const MAX_AUDIO_IMPORT_BYTES: u64 = 200 * 1024 * 1024; // 200 MiB
pub const MAX_VIDEO_IMPORT_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB
pub const MAX_IMAGE_IMPORT_BYTES: u64 = 50 * 1024 * 1024; // 50 MiB

pub const AUDIO_EXTENSIONS: &[&str] = &["mp3", "wav", "m4a", "aac", "flac", "ogg"];
pub const VIDEO_EXTENSIONS: &[&str] = &["mp4", "mkv", "mov", "webm", "m4v", "avi"];
pub const IMAGE_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FilePickKind {
    Video,
    Audio,
    Image,
    Executable,
    Directory,
}

impl FilePickKind {
    pub fn parse(raw: &str) -> AppResult<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "video" => Ok(Self::Video),
            "audio" => Ok(Self::Audio),
            "image" => Ok(Self::Image),
            "executable" | "binary" | "bin" => Ok(Self::Executable),
            "directory" | "dir" | "folder" => Ok(Self::Directory),
            other => Err(AppError::validation(format!(
                "Unsupported file pick kind '{other}' (expected 'video', 'audio', 'image', 'executable', or 'directory')"
            ))),
        }
    }

    pub fn extensions(&self) -> &'static [&'static str] {
        match self {
            Self::Video => VIDEO_EXTENSIONS,
            Self::Audio => AUDIO_EXTENSIONS,
            Self::Image => IMAGE_EXTENSIONS,
            Self::Executable | Self::Directory => &[],
        }
    }

    pub fn filter_label(&self) -> &'static str {
        match self {
            Self::Video => "视频文件",
            Self::Audio => "音频文件",
            Self::Image => "图片文件",
            Self::Executable => "可执行文件",
            Self::Directory => "目录",
        }
    }
}

/// Abstraction over native file dialogs so unit/integration tests can inject fake selections.
pub trait FilePicker: Send + Sync {
    fn pick_files(&self, kind: FilePickKind, multiple: bool) -> AppResult<Vec<String>>;
}

/// Native OS file picker backed by `rfd::FileDialog`.
#[derive(Default)]
pub struct NativeFilePicker;

impl NativeFilePicker {
    pub fn dialog_for(kind: FilePickKind) -> rfd::FileDialog {
        let dialog = rfd::FileDialog::new();
        let exts = kind.extensions();
        if exts.is_empty() {
            dialog
        } else {
            dialog.add_filter(kind.filter_label(), exts)
        }
    }

    pub fn pick_blocking(kind: FilePickKind, multiple: bool) -> Vec<String> {
        let dialog = Self::dialog_for(kind);
        if kind == FilePickKind::Directory {
            return dialog
                .pick_folder()
                .into_iter()
                .map(|p| p.display().to_string())
                .collect();
        }
        if multiple {
            dialog
                .pick_files()
                .unwrap_or_default()
                .into_iter()
                .map(|p| p.display().to_string())
                .collect()
        } else {
            dialog
                .pick_file()
                .into_iter()
                .map(|p| p.display().to_string())
                .collect()
        }
    }
}

impl FilePicker for NativeFilePicker {
    fn pick_files(&self, kind: FilePickKind, multiple: bool) -> AppResult<Vec<String>> {
        Ok(Self::pick_blocking(kind, multiple))
    }
}

/// Deterministic test double returning preconfigured file paths.
#[derive(Clone, Default)]
pub struct FakeFilePicker {
    paths: Arc<Mutex<Vec<String>>>,
}

impl FakeFilePicker {
    pub fn new(paths: Vec<String>) -> Self {
        Self {
            paths: Arc::new(Mutex::new(paths)),
        }
    }

    pub fn set_paths(&self, paths: Vec<String>) {
        if let Ok(mut guard) = self.paths.lock() {
            *guard = paths;
        }
    }
}

impl FilePicker for FakeFilePicker {
    fn pick_files(&self, _kind: FilePickKind, multiple: bool) -> AppResult<Vec<String>> {
        let list = self
            .paths
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        if multiple {
            Ok(list)
        } else {
            Ok(list.into_iter().take(1).collect())
        }
    }
}

/// Opens a native file dialog safely on the Tauri main thread (required by AppKit on macOS)
/// or delegates to an injected test picker.
pub async fn pick_files_with_tauri(
    app_handle: &tauri::AppHandle,
    override_picker: Option<Arc<dyn FilePicker>>,
    kind: FilePickKind,
    multiple: bool,
) -> AppResult<Vec<String>> {
    if let Some(picker) = override_picker {
        return picker.pick_files(kind, multiple);
    }

    let (tx, rx) = tokio::sync::oneshot::channel::<Vec<String>>();
    app_handle
        .run_on_main_thread(move || {
            let selected = NativeFilePicker::pick_blocking(kind, multiple);
            let _ = tx.send(selected);
        })
        .map_err(|e| AppError::internal(format!("Failed to dispatch file dialog to main thread: {e}")))?;

    rx.await
        .map_err(|_| AppError::internal("File dialog channel closed unexpectedly"))
}

/// Validates a user-selected local media file (absolute path, exists, regular file, allowed
/// extension, size cap) and copies it into `dest_dir` inside the app data directory so it sits
/// cleanly within `DOCUVIDEO_ALLOWED_ROOTS` and Tauri's `$APPDATA/**` asset scope.
///
/// If `src_path` is already located inside `dest_dir`, it is validated and returned directly
/// without making a redundant copy.
pub fn validate_and_import_media_file(
    src_raw: &str,
    dest_dir: &Path,
    kind: FilePickKind,
    max_bytes: u64,
) -> AppResult<PathBuf> {
    let trimmed = src_raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation("文件路径不能为空"));
    }
    let src = PathBuf::from(trimmed);
    if !src.is_absolute() {
        return Err(AppError::validation(format!(
            "仅支持本地绝对路径：'{trimmed}'"
        )));
    }
    if src
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(AppError::validation(format!(
            "文件路径不允许包含 '..'：'{trimmed}'"
        )));
    }

    let canonical_src = std::fs::canonicalize(&src).map_err(|_| {
        AppError::not_found("local_media", &src.display().to_string())
    })?;
    let meta = std::fs::metadata(&canonical_src).map_err(|e| {
        AppError::io(format!("无法读取文件信息 '{}': {e}", canonical_src.display()))
    })?;
    if !meta.is_file() {
        return Err(AppError::validation(format!(
            "所选路径不是普通文件：'{}'",
            canonical_src.display()
        )));
    }

    let ext = canonical_src
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !kind.extensions().contains(&ext.as_str()) {
        return Err(AppError::validation(format!(
            "不支持的{}后缀 '.{ext}'（支持：{}）",
            kind.filter_label(),
            kind.extensions().join(", ")
        )));
    }

    if meta.len() == 0 {
        return Err(AppError::validation(format!(
            "所选文件为空：'{}'",
            canonical_src.display()
        )));
    }
    if meta.len() > max_bytes {
        let max_mb = max_bytes / (1024 * 1024);
        return Err(AppError::validation(format!(
            "文件超出大小限制（最大 {max_mb} MiB）：'{}'",
            canonical_src.display()
        )));
    }

    std::fs::create_dir_all(dest_dir).map_err(|e| {
        AppError::io(format!(
            "无法创建导入目录 '{}': {e}",
            dest_dir.display()
        ))
    })?;
    let canonical_dest_dir = std::fs::canonicalize(dest_dir).unwrap_or_else(|_| dest_dir.to_path_buf());
    if canonical_src.starts_with(&canonical_dest_dir) {
        return Ok(canonical_src);
    }

    let stem = canonical_src
        .file_stem()
        .and_then(|s| s.to_str())
        .map(sanitize_import_stem)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "import".to_string());
    let short_id = &Uuid::new_v4().simple().to_string()[..8];
    let target = canonical_dest_dir.join(format!("{stem}-{short_id}.{ext}"));

    std::fs::copy(&canonical_src, &target).map_err(|e| {
        AppError::io(format!(
            "复制文件至应用导入目录失败 '{}' -> '{}': {e}",
            canonical_src.display(),
            target.display()
        ))
    })?;

    Ok(target)
}

fn sanitize_import_stem(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    cleaned.trim_matches('_').chars().take(48).collect()
}
