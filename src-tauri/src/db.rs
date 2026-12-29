use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use rusqlite::Connection;

use crate::error::{AppError, AppResult};
use crate::migrations;
use crate::time_util::now_iso8601;

/// Current desktop bundle identifier (avoids `.app` suffix warning on macOS).
pub const APP_IDENTIFIER: &str = "com.docuvideo.desktop";
/// Legacy bundle identifier retained solely for non-destructive one-time data directory migration.
pub const LEGACY_APP_IDENTIFIER: &str = "com.docuvideo.app";

const MIGRATION_MARKER_FILE: &str = ".migrated_from_legacy";

/// Thread-safe handle to the single-file local SQLite database (WAL mode, FK enforced).
#[derive(Clone)]
pub struct Database {
    path: PathBuf,
    conn: Arc<Mutex<Connection>>,
}

impl Database {
    /// Opens or creates the SQLite file at `path`, enables WAL + foreign_keys, and runs migrations.
    pub fn open<P: AsRef<Path>>(path: P) -> AppResult<Self> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }

        let conn = open_configured_connection(&path)?;

        Ok(Self {
            path,
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    /// Opens the database inside the provided application data directory as `docuvideo.db`.
    pub fn open_in_dir<P: AsRef<Path>>(data_dir: P) -> AppResult<Self> {
        let db_path = data_dir.as_ref().join("docuvideo.db");
        Self::open(db_path)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn data_dir(&self) -> &Path {
        self.path.parent().unwrap_or_else(|| Path::new("."))
    }

    pub fn lock(&self) -> AppResult<MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| AppError::internal("SQLite connection mutex poisoned"))
    }

    /// Atomically replaces the live database file from a validated staged copy while holding
    /// the exclusive connection mutex, removes stale WAL/SHM sidecars, reopens with WAL + FK,
    /// and runs any pending forward migrations. If replacement fails, restores `rollback_path`.
    pub fn replace_from_staged_file(
        &self,
        staged_path: &Path,
        rollback_path: Option<&Path>,
    ) -> AppResult<i64> {
        let mut guard = self.lock()?;

        // Release OS handles to the current database file before renaming over it.
        *guard = Connection::open_in_memory()?;

        let wal_path = sidecar_db_path(&self.path, "-wal");
        let shm_path = sidecar_db_path(&self.path, "-shm");
        let _ = std::fs::remove_file(&wal_path);
        let _ = std::fs::remove_file(&shm_path);

        if let Err(rename_err) = std::fs::rename(staged_path, &self.path) {
            // Attempt to reopen the previous database or rollback snapshot so the mutex is never left pointing at memory.
            if let Some(rb) = rollback_path {
                if rb.exists() {
                    let _ = std::fs::copy(rb, &self.path);
                }
            }
            if let Ok(reopened) = open_configured_connection(&self.path) {
                *guard = reopened;
            }
            return Err(AppError::io(format!(
                "Failed to replace live database file: {rename_err}"
            )));
        }

        match open_configured_connection(&self.path) {
            Ok(new_conn) => {
                let version = migrations::get_schema_version(&new_conn)?;
                *guard = new_conn;
                Ok(version)
            }
            Err(open_err) => {
                // Attempt rollback copy before propagating error.
                if let Some(rb) = rollback_path {
                    if rb.exists() {
                        let _ = std::fs::remove_file(&wal_path);
                        let _ = std::fs::remove_file(&shm_path);
                        let _ = std::fs::copy(rb, &self.path);
                        if let Ok(reopened) = open_configured_connection(&self.path) {
                            *guard = reopened;
                        }
                    }
                }
                Err(open_err)
            }
        }
    }

    pub fn schema_version(&self) -> AppResult<i64> {
        let conn = self.lock()?;
        migrations::get_schema_version(&conn)
    }

    pub fn journal_mode(&self) -> AppResult<String> {
        let conn = self.lock()?;
        let mode: String = conn.pragma_query_value(None, "journal_mode", |row| row.get(0))?;
        Ok(mode)
    }

    pub fn foreign_keys_enabled(&self) -> AppResult<bool> {
        let conn = self.lock()?;
        let enabled: i64 = conn.pragma_query_value(None, "foreign_keys", |row| row.get(0))?;
        Ok(enabled != 0)
    }
}

fn open_configured_connection(path: &Path) -> AppResult<Connection> {
    let mut conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.pragma_update(None, "busy_timeout", 5000)?;
    migrations::run_migrations(&mut conn)?;
    Ok(conn)
}

pub fn sidecar_db_path(db_path: &Path, suffix: &str) -> PathBuf {
    let mut os = db_path.as_os_str().to_os_string();
    os.push(suffix);
    PathBuf::from(os)
}

/// Resolves default application data directory for the given bundle identifier.
pub fn app_data_dir_for_identifier(identifier: &str) -> PathBuf {
    if let Ok(home) = std::env::var("HOME") {
        #[cfg(target_os = "macos")]
        {
            return PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join(identifier);
        }
        #[cfg(not(target_os = "macos"))]
        {
            return PathBuf::from(home)
                .join(".local")
                .join("share")
                .join(identifier);
        }
    }
    std::env::temp_dir().join(identifier)
}

/// Resolves default application data directory when running outside Tauri's AppHandle path resolver.
pub fn default_app_data_dir() -> PathBuf {
    app_data_dir_for_identifier(APP_IDENTIFIER)
}

/// Resolves the legacy (`com.docuvideo.app`) application data directory.
pub fn legacy_app_data_dir() -> PathBuf {
    app_data_dir_for_identifier(LEGACY_APP_IDENTIFIER)
}

/// Non-destructively migrates data from `legacy_dir` (`com.docuvideo.app`) to `new_dir`
/// (`com.docuvideo.desktop`) if the new directory does not yet contain `docuvideo.db`.
/// The legacy directory is left intact as a rollback copy (per docs/20).
/// If migration fails, falls back to returning `legacy_dir` so existing data is never lost.
pub fn resolve_and_migrate_app_data_dir(new_dir: &Path, legacy_dir: &Path) -> PathBuf {
    if new_dir == legacy_dir {
        return new_dir.to_path_buf();
    }

    let new_db = new_dir.join("docuvideo.db");
    let legacy_db = legacy_dir.join("docuvideo.db");

    if new_db.exists() || !legacy_db.exists() {
        return new_dir.to_path_buf();
    }

    if let Err(err) = copy_legacy_data_dir(legacy_dir, new_dir) {
        tracing::warn!(
            "Failed to migrate legacy data dir {} -> {}: {}. Falling back to legacy dir.",
            legacy_dir.display(),
            new_dir.display(),
            err
        );
        return legacy_dir.to_path_buf();
    }

    new_dir.to_path_buf()
}

fn copy_legacy_data_dir(legacy_dir: &Path, new_dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(new_dir)?;

    // Copy main SQLite file plus WAL/SHM sidecars if present.
    for file_name in ["docuvideo.db", "docuvideo.db-wal", "docuvideo.db-shm"] {
        let src = legacy_dir.join(file_name);
        if src.is_file() {
            let dst = new_dir.join(file_name);
            std::fs::copy(&src, &dst)?;
        }
    }

    // Copy managed subdirectories without removing legacy originals.
    for sub in ["backups", "projects", "cache"] {
        let src_sub = legacy_dir.join(sub);
        if src_sub.is_dir() {
            copy_dir_recursive(&src_sub, &new_dir.join(sub))?;
        }
    }

    let marker = serde_json::json!({
        "from": legacy_dir.display().to_string(),
        "to": new_dir.display().to_string(),
        "legacyIdentifier": LEGACY_APP_IDENTIFIER,
        "newIdentifier": APP_IDENTIFIER,
        "migratedAt": now_iso8601(),
    });
    std::fs::write(
        new_dir.join(MIGRATION_MARKER_FILE),
        serde_json::to_string_pretty(&marker).unwrap_or_else(|_| "{}".to_string()),
    )?;
    Ok(())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else if file_type.is_file() {
            std::fs::copy(&src_path, &dst_path)?;
        }
    }
    Ok(())
}
