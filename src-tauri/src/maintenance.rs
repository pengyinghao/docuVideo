use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, TransactionBehavior};
use serde::{Deserialize, Serialize};

use crate::db::Database;
use crate::error::AppResult;
use crate::executor::{prune_peaks_cache_dir, PEAKS_CACHE_MAX_BYTES, PEAKS_CACHE_MAX_FILES};
use crate::time_util::{format_unix_seconds_utc, now_iso8601};

/// Maximum number of cached voice preview WAV files retained under `<data_dir>/cache/voice-previews`.
pub const VOICE_PREVIEW_CACHE_MAX_FILES: usize = 100;
/// Maximum total bytes retained under `<data_dir>/cache/voice-previews` (50 MiB).
pub const VOICE_PREVIEW_CACHE_MAX_BYTES: u64 = 50 * 1024 * 1024;

/// Maximum number of cached segment thumbnail files retained across `<data_dir>/cache/thumbs/*`.
pub const THUMBS_CACHE_MAX_FILES: usize = 100;
/// Maximum total bytes retained across `<data_dir>/cache/thumbs/*` (50 MiB).
pub const THUMBS_CACHE_MAX_BYTES: u64 = 50 * 1024 * 1024;

/// Default retention window (days) for terminal callback events and unreferenced terminal tasks.
pub const DEFAULT_DATA_RETENTION_DAYS: u32 = 30;
/// Upper validation bound for user-configured retention days (10 years).
pub const MAX_DATA_RETENTION_DAYS: u32 = 3650;

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MaintenanceReport {
    pub retention_days: u32,
    pub cutoff_iso: Option<String>,
    pub removed_callback_events: usize,
    pub removed_tasks: usize,
    pub removed_voice_preview_files: usize,
    pub removed_thumb_files: usize,
    pub removed_thumb_dirs: usize,
    pub removed_peak_files: usize,
    pub freed_cache_bytes: u64,
}

fn is_protected(path: &Path, protected: &[PathBuf]) -> bool {
    protected.iter().any(|p| p == path)
}

/// Prunes `<data_dir>/cache/voice-previews` using mtime-based LRU.
/// Skips symlinks, `.tmp-*` partial files, non-`.wav` files, and any `protected_files`.
/// Returns `(removed_files, freed_bytes)`.
pub fn prune_voice_previews_cache_dir(
    dir: &Path,
    max_files: usize,
    max_bytes: u64,
    protected_files: &[PathBuf],
) -> (usize, u64) {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return (0, 0);
    };

    let mut entries: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total_bytes: u64 = 0;

    for entry in read_dir.flatten() {
        let path = entry.path();
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if name.starts_with(".tmp-") || !name.to_ascii_lowercase().ends_with(".wav") {
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            continue;
        }
        let len = meta.len();
        let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
        total_bytes = total_bytes.saturating_add(len);
        entries.push((path, len, mtime));
    }

    if entries.len() <= max_files && total_bytes <= max_bytes {
        return (0, 0);
    }

    entries.sort_by_key(|(_, _, mtime)| *mtime);
    let mut remaining_files = entries.len();
    let mut removed = 0usize;
    let mut freed = 0u64;

    for (path, len, _) in entries {
        if remaining_files <= max_files && total_bytes <= max_bytes {
            break;
        }
        if is_protected(&path, protected_files) {
            continue;
        }
        if std::fs::remove_file(&path).is_ok() {
            remaining_files = remaining_files.saturating_sub(1);
            total_bytes = total_bytes.saturating_sub(len);
            removed += 1;
            freed = freed.saturating_add(len);
        }
    }

    (removed, freed)
}

/// Prunes `<data_dir>/cache/thumbs/<materialId>/` across all materials using mtime-based LRU.
/// Skips symlinks, in-progress `batch-*` directories, `.tmp-*` files, and `protected_dirs`.
/// Also deletes empty `<materialId>` directories after eviction.
/// Returns `(removed_files, removed_dirs, freed_bytes)`.
pub fn prune_thumbs_cache_dir(
    thumbs_root: &Path,
    max_files: usize,
    max_bytes: u64,
    protected_dirs: &[PathBuf],
) -> (usize, usize, u64) {
    let Ok(root_meta) = std::fs::symlink_metadata(thumbs_root) else {
        return (0, 0, 0);
    };
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return (0, 0, 0);
    }
    let Ok(material_dirs) = std::fs::read_dir(thumbs_root) else {
        return (0, 0, 0);
    };

    let mut subdirs: Vec<PathBuf> = Vec::new();
    let mut entries: Vec<(PathBuf, PathBuf, u64, SystemTime)> = Vec::new();
    let mut total_bytes: u64 = 0;

    for entry in material_dirs.flatten() {
        let dir_path = entry.path();
        let dir_name = dir_path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if dir_name.starts_with("batch-") || dir_name.starts_with(".tmp-") {
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(&dir_path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            continue;
        }
        subdirs.push(dir_path.clone());

        let Ok(files) = std::fs::read_dir(&dir_path) else {
            continue;
        };
        for file_entry in files.flatten() {
            let file_path = file_entry.path();
            let file_name = file_path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if file_name.starts_with(".tmp-") || file_name.starts_with("batch-") {
                continue;
            }
            let Ok(fmeta) = std::fs::symlink_metadata(&file_path) else {
                continue;
            };
            if fmeta.file_type().is_symlink() || !fmeta.is_file() {
                continue;
            }
            let len = fmeta.len();
            let mtime = fmeta.modified().unwrap_or(UNIX_EPOCH);
            total_bytes = total_bytes.saturating_add(len);
            entries.push((file_path, dir_path.clone(), len, mtime));
        }
    }

    let mut removed_files = 0usize;
    let mut freed_bytes = 0u64;

    if entries.len() > max_files || total_bytes > max_bytes {
        entries.sort_by_key(|(_, _, _, mtime)| *mtime);
        let mut remaining_files = entries.len();
        for (file_path, parent_dir, len, _) in entries {
            if remaining_files <= max_files && total_bytes <= max_bytes {
                break;
            }
            if is_protected(&parent_dir, protected_dirs) {
                continue;
            }
            if std::fs::remove_file(&file_path).is_ok() {
                remaining_files = remaining_files.saturating_sub(1);
                total_bytes = total_bytes.saturating_sub(len);
                removed_files += 1;
                freed_bytes = freed_bytes.saturating_add(len);
            }
        }
    }

    // Remove empty material thumbnail directories (never protected dirs or symlinks).
    let mut removed_dirs = 0usize;
    for dir_path in subdirs {
        if is_protected(&dir_path, protected_dirs) {
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(&dir_path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            continue;
        }
        let is_empty = std::fs::read_dir(&dir_path)
            .map(|mut it| it.next().is_none())
            .unwrap_or(false);
        if is_empty && std::fs::remove_dir(&dir_path).is_ok() {
            removed_dirs += 1;
        }
    }

    (removed_files, removed_dirs, freed_bytes)
}

/// Safely removes `<data_dir>/cache/thumbs/<sanitized_material_id>` without following symlinks.
/// Returns `(removed_files, freed_bytes)`.
pub fn remove_material_thumb_cache_dir(data_dir: &Path, sanitized_material_id: &str) -> (usize, u64) {
    let trimmed = sanitized_material_id.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
    {
        return (0, 0);
    }
    let thumbs_root = data_dir.join("cache").join("thumbs");
    let Ok(root_meta) = std::fs::symlink_metadata(&thumbs_root) else {
        return (0, 0);
    };
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return (0, 0);
    }
    let target = thumbs_root.join(trimmed);
    let Ok(meta) = std::fs::symlink_metadata(&target) else {
        return (0, 0);
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return (0, 0);
    }

    let (files, bytes) = count_regular_files_recursive(&target);
    if std::fs::remove_dir_all(&target).is_ok() {
        (files, bytes)
    } else {
        (0, 0)
    }
}

fn count_regular_files_recursive(dir: &Path) -> (usize, u64) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return (0, 0);
    };
    let mut files = 0usize;
    let mut bytes = 0u64;
    for entry in rd.flatten() {
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            let (f, b) = count_regular_files_recursive(&path);
            files = files.saturating_add(f);
            bytes = bytes.saturating_add(b);
        } else if meta.is_file() {
            files = files.saturating_add(1);
            bytes = bytes.saturating_add(meta.len());
        }
    }
    (files, bytes)
}

/// Cleans expired terminal callback events and expired unreferenced terminal tasks from SQLite.
///
/// Safety guarantees:
/// - `retention_days == 0` disables database retention pruning entirely.
/// - Never touches `queued`, `running`, or `paused` tasks or their callback events.
/// - Never deletes `exports` rows, `materials`, `projects`, `categories`, `episodes`, or `style_profiles`.
/// - Never deletes any task referenced by `exports.task_id`.
/// - Never deletes any task that still has recent (`>= cutoff`) callback events.
/// - Protects current-month `budget_state = 'settled'` tasks so monthly budget summary remains exact.
pub fn run_db_retention_cleanup(
    db: &Database,
    retention_days: u32,
) -> AppResult<(Option<String>, usize, usize)> {
    if retention_days == 0 {
        return Ok((None, 0, 0));
    }
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let cutoff_secs = now_secs.saturating_sub((retention_days as i64) * 86_400);
    let cutoff_iso = format_unix_seconds_utc(cutoff_secs);
    let now_iso = now_iso8601();
    let current_month_prefix = now_iso.get(..7).unwrap_or("9999-12").to_string();

    let mut conn = db.lock()?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

    let removed_events = tx.execute(
        "DELETE FROM task_callback_events
         WHERE received_at < ?1
           AND task_id IN (
               SELECT id FROM tasks
               WHERE status IN ('completed', 'failed', 'cancelled')
           )",
        params![cutoff_iso],
    )?;

    let removed_tasks = tx.execute(
        "DELETE FROM tasks
         WHERE status IN ('completed', 'failed', 'cancelled')
           AND COALESCE(finished_at, updated_at) < ?1
           AND id NOT IN (SELECT task_id FROM exports WHERE task_id IS NOT NULL)
           AND NOT EXISTS (
               SELECT 1 FROM task_callback_events e WHERE e.task_id = tasks.id
           )
           AND NOT (budget_state = 'settled' AND created_at >= ?2)",
        params![cutoff_iso, current_month_prefix],
    )?;

    tx.commit()?;
    Ok((Some(cutoff_iso), removed_events, removed_tasks))
}

/// Runs both SQLite history retention cleanup (when `retention_days > 0`) and LRU cache pruning
/// for `cache/voice-previews`, `cache/thumbs`, and `cache/peaks`.
/// Never deletes models, rights evidence, backups, imports, or formal exports.
pub fn run_maintenance(
    db: &Database,
    data_dir: &Path,
    retention_days: u32,
) -> AppResult<MaintenanceReport> {
    let (cutoff_iso, removed_callback_events, removed_tasks) =
        run_db_retention_cleanup(db, retention_days)?;

    let cache_dir = data_dir.join("cache");
    let (removed_voice_preview_files, voice_freed) = prune_voice_previews_cache_dir(
        &cache_dir.join("voice-previews"),
        VOICE_PREVIEW_CACHE_MAX_FILES,
        VOICE_PREVIEW_CACHE_MAX_BYTES,
        &[],
    );
    let (removed_thumb_files, removed_thumb_dirs, thumb_freed) = prune_thumbs_cache_dir(
        &cache_dir.join("thumbs"),
        THUMBS_CACHE_MAX_FILES,
        THUMBS_CACHE_MAX_BYTES,
        &[],
    );
    let removed_peak_files = prune_peaks_cache_dir(
        &cache_dir.join("peaks"),
        PEAKS_CACHE_MAX_FILES,
        PEAKS_CACHE_MAX_BYTES,
    );

    let report = MaintenanceReport {
        retention_days,
        cutoff_iso,
        removed_callback_events,
        removed_tasks,
        removed_voice_preview_files,
        removed_thumb_files,
        removed_thumb_dirs,
        removed_peak_files,
        freed_cache_bytes: voice_freed.saturating_add(thumb_freed),
    };

    if report.removed_callback_events > 0
        || report.removed_tasks > 0
        || report.removed_voice_preview_files > 0
        || report.removed_thumb_files > 0
        || report.removed_thumb_dirs > 0
        || report.removed_peak_files > 0
    {
        tracing::info!(
            removed_callback_events = report.removed_callback_events,
            removed_tasks = report.removed_tasks,
            removed_voice_preview_files = report.removed_voice_preview_files,
            removed_thumb_files = report.removed_thumb_files,
            removed_thumb_dirs = report.removed_thumb_dirs,
            removed_peak_files = report.removed_peak_files,
            freed_cache_bytes = report.freed_cache_bytes,
            "Startup/manual maintenance cleaned expired history and cache"
        );
    }

    Ok(report)
}
