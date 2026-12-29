use std::fs::{self, File};
use std::path::{Component, Path, PathBuf};

use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::migrations::{get_schema_version, LATEST_SCHEMA_VERSION};
use crate::time_util::now_iso8601;

/// Metadata record for a verified SQLite WAL checkpoint backup.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupRecord {
    pub id: String,
    pub file_name: String,
    pub file_path: String,
    pub schema_version: i64,
    pub size_bytes: u64,
    pub integrity_status: String,
    pub note: String,
    #[serde(default)]
    pub media_manifest_count: usize,
    #[serde(default)]
    pub media_archive_included: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreBackupResult {
    pub restored_backup: BackupRecord,
    pub rollback_backup: BackupRecord,
    pub schema_version: i64,
    pub message: String,
}

#[derive(Clone)]
pub struct BackupService {
    db: Database,
    backups_dir: PathBuf,
}

impl BackupService {
    pub fn new(db: Database, data_dir: &Path) -> Self {
        Self {
            db,
            backups_dir: data_dir.join("backups"),
        }
    }

    pub fn backups_dir(&self) -> &Path {
        &self.backups_dir
    }

    /// Creates a consistent SQLite backup using `PRAGMA wal_checkpoint(TRUNCATE)`,
    /// checks `PRAGMA integrity_check`, writes a manifest, and atomically publishes both files.
    ///
    /// If `dest_dir` is omitted, stores the backup inside the app-managed `<app_data_dir>/backups/`.
    /// Custom `dest_dir` values must be validated absolute paths with no traversal components
    /// and outside system-sensitive directories.
    pub fn create_backup(
        &self,
        note: Option<String>,
        dest_dir: Option<&str>,
    ) -> AppResult<BackupRecord> {
        let target_dir = match dest_dir {
            Some(raw) if !raw.trim().is_empty() => validate_custom_dest_dir(raw)?,
            _ => self.backups_dir.clone(),
        };
        fs::create_dir_all(&target_dir)?;

        let id = format!(
            "bkp-{}-{}",
            compact_timestamp(),
            &Uuid::new_v4().simple().to_string()[..6]
        );
        let note_text = note
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "手动备份".to_string());

        let record = self.snapshot_to_dir(&target_dir, &id, &note_text)?;

        // Audit metadata in live SQLite when backup is in the managed directory.
        // Failures to record audit metadata never invalidate the published backup file.
        let _ = self.insert_backup_audit_row(&record);
        Ok(record)
    }

    /// Lists all backups stored inside the app-managed `<app_data_dir>/backups/` directory,
    /// sorted newest first.
    pub fn list_backups(&self) -> AppResult<Vec<BackupRecord>> {
        if !self.backups_dir.exists() {
            return Ok(Vec::new());
        }
        let canonical_dir = fs::canonicalize(&self.backups_dir)?;
        let mut records = Vec::new();

        for entry in fs::read_dir(&canonical_dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Ok(raw) = fs::read_to_string(&path) else {
                continue;
            };
            let Ok(mut rec) = serde_json::from_str::<BackupRecord>(&raw) else {
                continue;
            };
            if validate_backup_id(&rec.id).is_err() {
                continue;
            }
            let db_file = canonical_dir.join(&rec.file_name);
            if !db_file.is_file() {
                continue;
            }
            if let Ok(canonical_file) = fs::canonicalize(&db_file) {
                if !canonical_file.starts_with(&canonical_dir) {
                    continue;
                }
                rec.file_path = canonical_file.display().to_string();
                if let Ok(meta) = fs::metadata(&canonical_file) {
                    rec.size_bytes = meta.len();
                }
                records.push(rec);
            }
        }

        records.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| b.id.cmp(&a.id)));
        Ok(records)
    }

    /// Validates a backup inside the managed directory, creates a pre-restore rollback snapshot
    /// of the current live database, then atomically switches the live database to the backup.
    /// If validation fails, the live database is left completely untouched.
    pub fn restore_backup(&self, backup_id: &str) -> AppResult<RestoreBackupResult> {
        validate_backup_id(backup_id)?;
        let (canonical_dir, manifest, backup_db_path) = self.resolve_managed_backup(backup_id)?;

        // Step 1: Strictly validate candidate backup BEFORE touching the live database.
        let (verified_schema, verified_size) = verify_backup_sqlite_file(&backup_db_path)?;
        let mut restored_backup = manifest;
        restored_backup.file_path = backup_db_path.display().to_string();
        restored_backup.schema_version = verified_schema;
        restored_backup.size_bytes = verified_size;
        restored_backup.integrity_status = "ok".to_string();

        // Step 2 & 3 & 4: Hold the exclusive SQLite write lock across rollback snapshot,
        // staging verification, and atomic live DB replacement so no write slips between
        // rollback point creation and swap (RV-04 / D07).
        let live_parent = self.db.data_dir().to_path_buf();
        fs::create_dir_all(&live_parent)?;
        let staged_path = live_parent.join(format!(
            "docuvideo.db.restore.{}.tmp",
            &Uuid::new_v4().simple().to_string()[..8]
        ));
        if let Err(err) = fs::copy(&backup_db_path, &staged_path) {
            let _ = fs::remove_file(&staged_path);
            return Err(AppError::io(format!("Failed to stage backup file: {err}")));
        }
        sync_file_best_effort(&staged_path);
        if let Err(err) = verify_backup_sqlite_file(&staged_path) {
            let _ = fs::remove_file(&staged_path);
            return Err(err);
        }

        let rollback_id = format!(
            "pre-restore-{}-{}",
            compact_timestamp(),
            &Uuid::new_v4().simple().to_string()[..6]
        );
        let rollback_backup;
        let final_schema;
        {
            let mut conn_guard = self.db.lock()?;
            rollback_backup = self.snapshot_to_dir_locked(
                &conn_guard,
                &canonical_dir,
                &rollback_id,
                &format!("恢复 {backup_id} 前自动回滚点"),
            )?;
            let rollback_path = PathBuf::from(&rollback_backup.file_path);

            final_schema = match self.db.replace_from_staged_file_locked(
                &mut conn_guard,
                &staged_path,
                Some(&rollback_path),
            ) {
                Ok(v) => v,
                Err(err) => {
                    let _ = fs::remove_file(&staged_path);
                    return Err(err);
                }
            };
        }

        // Ensure rollback snapshot is recorded in the restored DB audit table too.
        let _ = self.insert_backup_audit_row(&rollback_backup);

        Ok(RestoreBackupResult {
            restored_backup,
            rollback_backup,
            schema_version: final_schema,
            message: format!(
                "已从备份 {backup_id} 恢复（schema v{final_schema}），已保留回滚点 {rollback_id}"
            ),
        })
    }

    /// Deletes a backup file and manifest inside the app-managed `<app_data_dir>/backups/` directory.
    pub fn delete_backup(&self, backup_id: &str) -> AppResult<()> {
        validate_backup_id(backup_id)?;
        let (canonical_dir, manifest, backup_db_path) = self.resolve_managed_backup(backup_id)?;
        let manifest_path = canonical_dir.join(format!("{}.json", manifest.id));

        if backup_db_path.exists() {
            fs::remove_file(&backup_db_path)?;
        }
        if manifest_path.exists() {
            let canonical_manifest = fs::canonicalize(&manifest_path)?;
            if canonical_manifest.starts_with(&canonical_dir) {
                fs::remove_file(&canonical_manifest)?;
            }
        }

        if let Ok(conn) = self.db.lock() {
            let _ = conn.execute("DELETE FROM backups WHERE id = ?1", params![backup_id]);
        }
        Ok(())
    }

    fn snapshot_to_dir(&self, target_dir: &Path, id: &str, note: &str) -> AppResult<BackupRecord> {
        let conn = self.db.lock()?;
        self.snapshot_to_dir_locked(&conn, target_dir, id, note)
    }

    fn snapshot_to_dir_locked(
        &self,
        conn: &Connection,
        target_dir: &Path,
        id: &str,
        note: &str,
    ) -> AppResult<BackupRecord> {
        fs::create_dir_all(target_dir)?;
        let canonical_dir = fs::canonicalize(target_dir)?;
        let file_name = format!("{id}.db");
        let final_db_path = canonical_dir.join(&file_name);
        let temp_db_path = canonical_dir.join(format!(".{id}.db.tmp"));
        let manifest_path = canonical_dir.join(format!("{id}.json"));
        let temp_manifest_path = canonical_dir.join(format!(".{id}.json.tmp"));

        // Hold the sole Rust SQLite mutex across checkpoint + file copy + media/rights inventory.
        let (busy, _log, _checkpointed): (i64, i64, i64) = conn
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .map_err(|e| AppError::db(format!("WAL checkpoint failed: {e}")))?;

        if busy != 0 {
            return Err(AppError::conflict(
                "WAL checkpoint is blocked by another active reader/writer; backup deferred",
            ));
        }

        if let Err(err) = fs::copy(self.db.path(), &temp_db_path) {
            let _ = fs::remove_file(&temp_db_path);
            return Err(AppError::io(format!("Failed to copy SQLite database: {err}")));
        }

        let media_manifest = collect_media_rights_manifest(conn);
        let media_manifest_count = media_manifest.len();

        sync_file_best_effort(&temp_db_path);

        // Verify copied snapshot independently before publishing.
        let (schema_version, size_bytes) = match verify_backup_sqlite_file(&temp_db_path) {
            Ok(info) => info,
            Err(err) => {
                let _ = fs::remove_file(&temp_db_path);
                return Err(err);
            }
        };

        let record = BackupRecord {
            id: id.to_string(),
            file_name,
            file_path: final_db_path.display().to_string(),
            schema_version,
            size_bytes,
            integrity_status: "ok".to_string(),
            note: note.to_string(),
            media_manifest_count,
            media_archive_included: false,
            created_at: now_iso8601(),
        };

        let mut manifest_value = serde_json::to_value(&record)?;
        if let Some(obj) = manifest_value.as_object_mut() {
            obj.insert(
                "mediaRightsManifest".to_string(),
                serde_json::Value::Array(media_manifest),
            );
            obj.insert(
                "scopeNote".to_string(),
                serde_json::Value::String(
                    "包含完整 SQLite 数据库与项目媒体/权利证据清单（大体积源视频按引用路径记录，未内嵌二进制拷贝）。".to_string(),
                ),
            );
        }
        let manifest_json = serde_json::to_string_pretty(&manifest_value)?;
        if let Err(err) = fs::write(&temp_manifest_path, manifest_json.as_bytes()) {
            let _ = fs::remove_file(&temp_db_path);
            let _ = fs::remove_file(&temp_manifest_path);
            return Err(AppError::io(format!("Failed to write backup manifest: {err}")));
        }
        sync_file_best_effort(&temp_manifest_path);

        // Atomic publish inside target directory.
        fs::rename(&temp_db_path, &final_db_path)?;
        if let Err(err) = fs::rename(&temp_manifest_path, &manifest_path) {
            let _ = fs::remove_file(&final_db_path);
            let _ = fs::remove_file(&temp_manifest_path);
            return Err(AppError::io(format!(
                "Failed to publish backup manifest: {err}"
            )));
        }
        sync_dir_best_effort(&canonical_dir);

        Ok(record)
    }

    fn resolve_managed_backup(&self, backup_id: &str) -> AppResult<(PathBuf, BackupRecord, PathBuf)> {
        if !self.backups_dir.exists() {
            return Err(AppError::not_found("backup", backup_id));
        }
        let canonical_dir = fs::canonicalize(&self.backups_dir)?;
        let manifest_path = canonical_dir.join(format!("{backup_id}.json"));
        if !manifest_path.is_file() {
            return Err(AppError::not_found("backup", backup_id));
        }
        let canonical_manifest = fs::canonicalize(&manifest_path)?;
        if !canonical_manifest.starts_with(&canonical_dir) {
            return Err(AppError::validation(
                "Backup manifest path escapes managed backups directory",
            ));
        }

        let raw = fs::read_to_string(&canonical_manifest)?;
        let manifest: BackupRecord = serde_json::from_str(&raw)
            .map_err(|e| AppError::validation(format!("Corrupt backup manifest: {e}")))?;

        if manifest.file_name.contains('/')
            || manifest.file_name.contains('\\')
            || manifest.file_name.contains("..")
        {
            return Err(AppError::validation("Invalid backup file name in manifest"));
        }

        let db_path = canonical_dir.join(&manifest.file_name);
        if !db_path.is_file() {
            return Err(AppError::not_found("backup_file", &manifest.file_name));
        }
        let canonical_db = fs::canonicalize(&db_path)?;
        if !canonical_db.starts_with(&canonical_dir) {
            return Err(AppError::validation(
                "Backup database path escapes managed backups directory",
            ));
        }

        Ok((canonical_dir, manifest, canonical_db))
    }

    fn insert_backup_audit_row(&self, record: &BackupRecord) -> AppResult<()> {
        let conn = self.db.lock()?;
        conn.execute(
            "INSERT OR REPLACE INTO backups
             (id, file_name, file_path, schema_version, size_bytes, integrity_status, note, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                record.id,
                record.file_name,
                record.file_path,
                record.schema_version,
                record.size_bytes as i64,
                record.integrity_status,
                record.note,
                record.created_at
            ],
        )?;
        Ok(())
    }
}

/// Validates a backup identifier contains only safe filename characters.
pub fn validate_backup_id(backup_id: &str) -> AppResult<()> {
    if backup_id.is_empty() || backup_id.len() > 128 {
        return Err(AppError::validation("Invalid backupId length"));
    }
    if backup_id.contains("..") || backup_id.contains('/') || backup_id.contains('\\') {
        return Err(AppError::validation(
            "backupId must not contain path separators or traversal segments",
        ));
    }
    if !backup_id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    {
        return Err(AppError::validation(
            "backupId contains disallowed characters",
        ));
    }
    Ok(())
}

/// Validates an optional user-specified absolute backup destination directory.
/// Resolves/canonicalizes the deepest existing ancestor to defeat symlink escapes into protected directories.
pub fn validate_custom_dest_dir(raw: &str) -> AppResult<PathBuf> {
    let path = Path::new(raw.trim());
    if !path.is_absolute() {
        return Err(AppError::validation(
            "Custom backup destination must be an absolute path",
        ));
    }
    for comp in path.components() {
        if matches!(comp, Component::ParentDir) {
            return Err(AppError::validation(
                "Custom backup destination must not contain '..' traversal segments",
            ));
        }
    }

    // Canonicalize the deepest existing ancestor and re-append any non-existent tail components.
    let canonical = canonicalize_best_effort(path)?;

    const BLOCKED_PREFIXES: &[&str] = &[
        "/System",
        "/etc",
        "/private/etc",
        "/usr",
        "/bin",
        "/sbin",
        "/dev",
        "/Library/SystemExtensions",
        "/var/root",
        "/private/var/root",
    ];
    for candidate in [path, canonical.as_path()] {
        let path_str = candidate.to_string_lossy();
        if BLOCKED_PREFIXES
            .iter()
            .any(|prefix| path_str == *prefix || path_str.starts_with(&format!("{prefix}/")))
        {
            return Err(AppError::validation(
                "Custom backup destination cannot point to a protected system directory",
            ));
        }
    }
    Ok(canonical)
}

/// Canonicalizes `path` if it exists; otherwise canonicalizes its deepest existing ancestor
/// and appends the remaining relative components.
pub fn canonicalize_best_effort(path: &Path) -> AppResult<PathBuf> {
    let mut existing = path;
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    while !existing.exists() {
        match existing.file_name() {
            Some(name) => {
                tail.push(name.to_os_string());
                match existing.parent() {
                    Some(parent) => existing = parent,
                    None => break,
                }
            }
            None => break,
        }
    }
    let mut resolved = if existing.exists() {
        fs::canonicalize(existing)?
    } else {
        existing.to_path_buf()
    };
    for comp in tail.into_iter().rev() {
        resolved.push(comp);
    }
    Ok(resolved)
}

fn collect_media_rights_manifest(conn: &Connection) -> Vec<serde_json::Value> {
    let mut out = Vec::new();
    let Ok(mut stmt) = conn.prepare(
        "SELECT id, project_id, title, rights_status, file_path, fingerprint, metadata_json
         FROM materials
         ORDER BY project_id ASC, created_at ASC",
    ) else {
        return out;
    };
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, Option<String>>(4)?,
            row.get::<_, Option<String>>(5)?,
            row.get::<_, String>(6)?,
        ))
    });
    if let Ok(iter) = rows {
        for item in iter.flatten() {
            let (id, project_id, title, rights_status, file_path, fingerprint, meta_json) = item;
            let meta: serde_json::Value =
                serde_json::from_str(&meta_json).unwrap_or_else(|_| serde_json::json!({}));
            let exists = file_path
                .as_deref()
                .map(|p| Path::new(p).is_file())
                .unwrap_or(false);
            out.push(serde_json::json!({
                "materialId": id,
                "projectId": project_id,
                "title": title,
                "rightsStatus": rights_status,
                "evidenceRef": meta.get("evidenceRef").cloned().unwrap_or(serde_json::Value::Null),
                "filePath": file_path,
                "fileExists": exists,
                "fingerprint": fingerprint,
                "rawFingerprint": meta.get("rawFingerprint").cloned().unwrap_or(serde_json::Value::Null),
            }));
        }
    }
    out
}

/// Independently opens a candidate SQLite database read-only and verifies:
/// 1) non-empty file
/// 2) `PRAGMA integrity_check` returns strictly `"ok"`
/// 3) `schema_migrations` exists and `1 <= version <= LATEST_SCHEMA_VERSION`
/// 4) core tables (`projects`, `tasks`, `settings`) are present
pub fn verify_backup_sqlite_file(path: &Path) -> AppResult<(i64, u64)> {
    let meta = fs::metadata(path)
        .map_err(|e| AppError::io(format!("Cannot stat backup file: {e}")))?;
    if meta.len() == 0 {
        return Err(AppError::validation("Backup database file is empty"));
    }

    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| AppError::validation(format!("Backup is not a readable SQLite file: {e}")))?;

    let integrity: String = conn
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(|e| AppError::validation(format!("SQLite integrity_check failed: {e}")))?;
    if integrity.to_lowercase() != "ok" {
        return Err(AppError::validation(format!(
            "SQLite integrity_check rejected backup: {integrity}"
        )));
    }

    let has_migrations: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);
    if has_migrations == 0 {
        return Err(AppError::validation(
            "Backup is missing schema_migrations table",
        ));
    }

    let schema_version = get_schema_version(&conn)?;
    if !(1..=LATEST_SCHEMA_VERSION).contains(&schema_version) {
        return Err(AppError::validation(format!(
            "Incompatible backup schema version v{schema_version} (supported: v1..=v{LATEST_SCHEMA_VERSION})"
        )));
    }

    for table in ["projects", "tasks", "settings"] {
        let present: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                params![table],
                |row| row.get(0),
            )
            .unwrap_or(0);
        if present == 0 {
            return Err(AppError::validation(format!(
                "Backup is missing required core table: {table}"
            )));
        }
    }

    Ok((schema_version, meta.len()))
}

fn compact_timestamp() -> String {
    now_iso8601()
        .chars()
        .filter(|c| c.is_ascii_digit() || *c == 'T')
        .collect()
}

fn sync_file_best_effort(path: &Path) {
    if let Ok(file) = File::open(path) {
        let _ = file.sync_all();
    }
}

fn sync_dir_best_effort(path: &Path) {
    if let Ok(dir) = File::open(path) {
        let _ = dir.sync_all();
    }
}
