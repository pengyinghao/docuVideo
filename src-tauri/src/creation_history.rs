use rusqlite::{params, Connection, OptionalExtension};
use uuid::Uuid;

use crate::error::AppResult;
use crate::time_util::now_iso8601;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NormalizedSourceIdentity {
    pub source_kind: &'static str, // "youtube" | "local" | "other"
    pub video_id: Option<String>,
    pub canonical_url: String,
}

/// Validates an 11-character YouTube video ID (`[A-Za-z0-9_-]{11}`).
pub fn is_valid_youtube_id(raw: &str) -> bool {
    raw.len() == 11
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Extracts an 11-character YouTube video ID from common YouTube URL shapes.
pub fn extract_youtube_video_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if is_valid_youtube_id(trimmed) {
        return Some(trimmed.to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    let without_scheme = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))?;
    let orig_without_scheme = if lower.starts_with("https://") {
        &trimmed[8..]
    } else {
        &trimmed[7..]
    };

    let (host_part, path_and_query) = match orig_without_scheme.find('/') {
        Some(idx) => (&without_scheme[..idx], &orig_without_scheme[idx..]),
        None => (without_scheme, ""),
    };
    let host = host_part.split(':').next().unwrap_or("");
    let is_youtube_host = host == "youtube.com"
        || host == "www.youtube.com"
        || host == "m.youtube.com"
        || host == "music.youtube.com"
        || host == "youtu.be"
        || host == "www.youtu.be";
    if !is_youtube_host {
        return None;
    }

    let path_no_frag = path_and_query.split('#').next().unwrap_or("");
    let (path, query) = match path_no_frag.find('?') {
        Some(idx) => (&path_no_frag[..idx], &path_no_frag[idx + 1..]),
        None => (path_no_frag, ""),
    };

    if host == "youtu.be" || host == "www.youtu.be" {
        let seg = path.trim_start_matches('/').split('/').next().unwrap_or("");
        if is_valid_youtube_id(seg) {
            return Some(seg.to_string());
        }
    }

    for pair in query.split('&') {
        if let Some(val) = pair.strip_prefix("v=") {
            let clean = val.trim();
            if is_valid_youtube_id(clean) {
                return Some(clean.to_string());
            }
        }
    }

    for prefix in ["/shorts/", "/embed/", "/live/", "/v/"] {
        if let Some(rest) = path.strip_prefix(prefix) {
            let seg = rest.split('/').next().unwrap_or("");
            if is_valid_youtube_id(seg) {
                return Some(seg.to_string());
            }
        }
    }

    None
}

/// Normalizes a source URL or local file path into a stable identity for `creation_history`.
pub fn normalize_source_identity(
    source_url: &str,
    file_path: Option<&str>,
) -> NormalizedSourceIdentity {
    let trimmed_url = source_url.trim();
    if let Some(vid) = extract_youtube_video_id(trimmed_url) {
        return NormalizedSourceIdentity {
            source_kind: "youtube",
            canonical_url: format!("https://www.youtube.com/watch?v={vid}"),
            video_id: Some(vid),
        };
    }

    let lower = trimmed_url.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        let no_frag = trimmed_url.split('#').next().unwrap_or(trimmed_url);
        let cleaned = strip_tracking_params(no_frag);
        let canonical = cleaned.trim_end_matches('/').to_string();
        return NormalizedSourceIdentity {
            source_kind: "other",
            video_id: None,
            canonical_url: canonical,
        };
    }

    if lower.starts_with("file://") {
        let raw_path = trimmed_url[7..].trim();
        return NormalizedSourceIdentity {
            source_kind: "local",
            video_id: None,
            canonical_url: format!("file://{raw_path}"),
        };
    }

    if trimmed_url.starts_with('/') || looks_like_windows_abs(trimmed_url) {
        return NormalizedSourceIdentity {
            source_kind: "local",
            video_id: None,
            canonical_url: format!("file://{trimmed_url}"),
        };
    }

    if let Some(fp) = file_path.map(str::trim).filter(|s| !s.is_empty()) {
        if trimmed_url.is_empty() || lower.starts_with("local:") {
            let norm = fp.strip_prefix("file://").unwrap_or(fp);
            return NormalizedSourceIdentity {
                source_kind: "local",
                video_id: None,
                canonical_url: format!("file://{norm}"),
            };
        }
    }

    NormalizedSourceIdentity {
        source_kind: "other",
        video_id: None,
        canonical_url: trimmed_url.to_string(),
    }
}

fn looks_like_windows_abs(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && (bytes[2] == b'\\' || bytes[2] == b'/')
}

fn strip_tracking_params(url: &str) -> String {
    let Some(idx) = url.find('?') else {
        return url.to_string();
    };
    let (base, query) = (&url[..idx], &url[idx + 1..]);
    let kept: Vec<&str> = query
        .split('&')
        .filter(|pair| {
            let key = pair.split('=').next().unwrap_or("").to_ascii_lowercase();
            !key.is_empty()
                && !key.starts_with("utm_")
                && !matches!(key.as_str(), "si" | "pp" | "feature" | "fbclid" | "gclid")
        })
        .collect();
    if kept.is_empty() {
        base.to_string()
    } else {
        format!("{base}?{}", kept.join("&"))
    }
}

pub struct UpsertHistoryArgs<'a> {
    pub source_url: &'a str,
    pub file_path: Option<&'a str>,
    pub title: &'a str,
    pub duration_sec: f64,
    pub thumbnail: &'a str,
    pub raw_fingerprint: Option<&'a str>,
    pub published_fingerprint: Option<&'a str>,
    pub project_id: Option<&'a str>,
    pub episode_id: Option<&'a str>,
    pub material_id: Option<&'a str>,
    pub used_at: &'a str,
    pub status: &'a str, // "used" | "exported" | "discarded"
    pub export_id: Option<&'a str>,
    pub export_path: Option<&'a str>,
    pub increment_export: bool,
    pub notes: Option<&'a str>,
}

/// Upserts a source video record into `creation_history` inside an existing connection/transaction.
/// Preserves `first_project_id` / `first_used_at` and never downgrades `exported` back to `used`/`discarded`.
pub fn upsert_history_conn(conn: &Connection, args: UpsertHistoryArgs<'_>) -> AppResult<Option<String>> {
    let ident = normalize_source_identity(args.source_url, args.file_path);
    if ident.canonical_url.trim().is_empty() && ident.video_id.is_none() {
        return Ok(None);
    }

    let existing: Option<(String, String, i64)> = if let Some(ref vid) = ident.video_id {
        conn.query_row(
            "SELECT id, status, export_count FROM creation_history
             WHERE source_kind = ?1 AND video_id = ?2",
            params![ident.source_kind, vid],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
    } else {
        let by_url = conn
            .query_row(
                "SELECT id, status, export_count FROM creation_history
                 WHERE (video_id IS NULL OR video_id = '') AND canonical_url = ?1",
                params![ident.canonical_url],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        if by_url.is_some() {
            by_url
        } else if let Some(fp) = args.published_fingerprint.map(str::trim).filter(|s| !s.is_empty()) {
            conn.query_row(
                "SELECT id, status, export_count FROM creation_history
                 WHERE published_fingerprint = ?1 LIMIT 1",
                params![fp],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?
        } else {
            None
        }
    };

    let now = now_iso8601();
    let used_at = if args.used_at.trim().is_empty() {
        now.as_str()
    } else {
        args.used_at
    };
    let clean_title = if args.title.trim().is_empty() {
        ident.canonical_url.as_str()
    } else {
        args.title.trim()
    };

    if let Some((id, prev_status, prev_count)) = existing {
        let next_status = if prev_status == "exported" || args.status == "exported" {
            "exported"
        } else if args.status == "discarded" {
            "discarded"
        } else {
            "used"
        };
        let next_export_count = if args.increment_export {
            prev_count + 1
        } else {
            prev_count
        };
        conn.execute(
            "UPDATE creation_history
             SET title = CASE WHEN ?1 != '' THEN ?1 ELSE title END,
                 duration_sec = CASE WHEN ?2 > 0 THEN ?2 ELSE duration_sec END,
                 thumbnail = CASE WHEN ?3 != '' THEN ?3 ELSE thumbnail END,
                 raw_fingerprint = COALESCE(NULLIF(?4, ''), raw_fingerprint),
                 published_fingerprint = COALESCE(NULLIF(?5, ''), published_fingerprint),
                 last_project_id = COALESCE(NULLIF(?6, ''), last_project_id),
                 last_episode_id = COALESCE(NULLIF(?7, ''), last_episode_id),
                 last_material_id = COALESCE(NULLIF(?8, ''), last_material_id),
                 last_used_at = CASE WHEN ?9 >= last_used_at THEN ?9 ELSE last_used_at END,
                 export_count = ?10,
                 last_export_id = COALESCE(NULLIF(?11, ''), last_export_id),
                 last_export_path = COALESCE(NULLIF(?12, ''), last_export_path),
                 status = ?13,
                 notes = CASE WHEN ?14 != '' THEN ?14 ELSE notes END,
                 updated_at = ?15
             WHERE id = ?16",
            params![
                clean_title,
                args.duration_sec.max(0.0),
                args.thumbnail.trim(),
                args.raw_fingerprint.unwrap_or(""),
                args.published_fingerprint.unwrap_or(""),
                args.project_id.unwrap_or(""),
                args.episode_id.unwrap_or(""),
                args.material_id.unwrap_or(""),
                used_at,
                next_export_count,
                args.export_id.unwrap_or(""),
                args.export_path.unwrap_or(""),
                next_status,
                args.notes.unwrap_or(""),
                now,
                id
            ],
        )?;
        Ok(Some(id))
    } else {
        let id = format!("hist-{}", &Uuid::new_v4().simple().to_string()[..12]);
        let initial_count = if args.increment_export { 1 } else { 0 };
        conn.execute(
            "INSERT INTO creation_history
             (id, source_kind, video_id, canonical_url, title, duration_sec, thumbnail,
              raw_fingerprint, published_fingerprint, first_project_id, last_project_id,
              last_episode_id, last_material_id, first_used_at, last_used_at, export_count,
              last_export_id, last_export_path, status, notes, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)",
            params![
                id,
                ident.source_kind,
                ident.video_id,
                ident.canonical_url,
                clean_title,
                args.duration_sec.max(0.0),
                args.thumbnail.trim(),
                args.raw_fingerprint.filter(|s| !s.trim().is_empty()),
                args.published_fingerprint.filter(|s| !s.trim().is_empty()),
                args.project_id.filter(|s| !s.trim().is_empty()),
                args.project_id.filter(|s| !s.trim().is_empty()),
                args.episode_id.filter(|s| !s.trim().is_empty()),
                args.material_id.filter(|s| !s.trim().is_empty()),
                used_at,
                used_at,
                initial_count,
                args.export_id.filter(|s| !s.trim().is_empty()),
                args.export_path.filter(|s| !s.trim().is_empty()),
                args.status,
                args.notes.unwrap_or(""),
                now,
                now
            ],
        )?;
        Ok(Some(id))
    }
}

/// Idempotently backfills `creation_history` from existing `used`/`discarded` materials and
/// completed (non-placeholder) `exports`. Intentionally ignores `style_profiles.source_videos_json`.
pub fn backfill_creation_history(conn: &Connection) -> AppResult<()> {
    // 1. Backfill materials already in used/discarded state
    struct BackfillMaterialRow {
        id: String,
        project_id: String,
        episode_id: Option<String>,
        source_url: String,
        title: String,
        duration_sec: f64,
        thumbnail: String,
        status: String,
        fingerprint: Option<String>,
        file_path: Option<String>,
        meta_json: String,
        updated_at: String,
    }
    let mut mat_rows: Vec<BackfillMaterialRow> = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT id, project_id, episode_id, source_url, title, duration_sec, thumbnail,
                    status, fingerprint, file_path, metadata_json, updated_at
             FROM materials
             WHERE status IN ('used', 'discarded')
             ORDER BY updated_at ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(BackfillMaterialRow {
                id: row.get(0)?,
                project_id: row.get(1)?,
                episode_id: row.get(2)?,
                source_url: row.get(3)?,
                title: row.get(4)?,
                duration_sec: row.get(5)?,
                thumbnail: row.get(6)?,
                status: row.get(7)?,
                fingerprint: row.get(8)?,
                file_path: row.get(9)?,
                meta_json: row.get(10)?,
                updated_at: row.get(11)?,
            })
        })?;
        for r in rows {
            mat_rows.push(r?);
        }
    }

    for row in mat_rows {
        let meta: serde_json::Value =
            serde_json::from_str(&row.meta_json).unwrap_or_else(|_| serde_json::json!({}));
        let raw_fp = meta.get("rawFingerprint").and_then(|v| v.as_str());
        let pub_fp = meta
            .get("publishedFingerprint")
            .and_then(|v| v.as_str())
            .or(row.fingerprint.as_deref());
        let _ = upsert_history_conn(
            conn,
            UpsertHistoryArgs {
                source_url: &row.source_url,
                file_path: row.file_path.as_deref(),
                title: &row.title,
                duration_sec: row.duration_sec,
                thumbnail: &row.thumbnail,
                raw_fingerprint: raw_fp,
                published_fingerprint: pub_fp,
                project_id: Some(&row.project_id),
                episode_id: row.episode_id.as_deref(),
                material_id: Some(&row.id),
                used_at: &row.updated_at,
                status: if row.status == "discarded" {
                    "discarded"
                } else {
                    "used"
                },
                export_id: None,
                export_path: None,
                increment_export: false,
                notes: Some("迁移回填自历史素材"),
            },
        )?;
    }

    // 2. Backfill completed non-placeholder exports joined with source materials
    struct BackfillExportRow {
        exp_id: String,
        project_id: String,
        material_id: String,
        pkg_path: String,
        exp_meta_json: String,
        created_at: String,
        episode_id: Option<String>,
        source_url: String,
        title: String,
        duration_sec: f64,
        thumbnail: String,
        fingerprint: Option<String>,
        file_path: Option<String>,
        mat_meta_json: String,
    }
    let mut exp_rows: Vec<BackfillExportRow> = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT e.id, e.project_id, e.material_id, e.package_path, e.metadata_json,
                    e.created_at, m.episode_id, m.source_url, m.title, m.duration_sec, m.thumbnail,
                    m.fingerprint, m.file_path, m.metadata_json
             FROM exports e
             JOIN materials m ON m.id = e.material_id
             WHERE e.status = 'completed'
             ORDER BY e.created_at ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(BackfillExportRow {
                exp_id: row.get(0)?,
                project_id: row.get(1)?,
                material_id: row.get(2)?,
                pkg_path: row.get(3)?,
                exp_meta_json: row.get(4)?,
                created_at: row.get(5)?,
                episode_id: row.get(6)?,
                source_url: row.get(7)?,
                title: row.get(8)?,
                duration_sec: row.get(9)?,
                thumbnail: row.get(10)?,
                fingerprint: row.get(11)?,
                file_path: row.get(12)?,
                mat_meta_json: row.get(13)?,
            })
        })?;
        for r in rows {
            exp_rows.push(r?);
        }
    }

    for row in exp_rows {
        let exp_meta: serde_json::Value =
            serde_json::from_str(&row.exp_meta_json).unwrap_or_else(|_| serde_json::json!({}));
        if exp_meta.get("isPlaceholder").and_then(|v| v.as_bool()) == Some(true) {
            continue;
        }
        let mat_meta: serde_json::Value =
            serde_json::from_str(&row.mat_meta_json).unwrap_or_else(|_| serde_json::json!({}));
        let raw_fp = mat_meta.get("rawFingerprint").and_then(|v| v.as_str());
        let pub_fp = mat_meta
            .get("publishedFingerprint")
            .and_then(|v| v.as_str())
            .or(row.fingerprint.as_deref());
        let _ = upsert_history_conn(
            conn,
            UpsertHistoryArgs {
                source_url: &row.source_url,
                file_path: row.file_path.as_deref(),
                title: &row.title,
                duration_sec: row.duration_sec,
                thumbnail: &row.thumbnail,
                raw_fingerprint: raw_fp,
                published_fingerprint: pub_fp,
                project_id: Some(&row.project_id),
                episode_id: row.episode_id.as_deref(),
                material_id: Some(&row.material_id),
                used_at: &row.created_at,
                status: "exported",
                export_id: Some(&row.exp_id),
                export_path: Some(&row.pkg_path),
                increment_export: true,
                notes: Some("迁移回填自已完成导出"),
            },
        )?;
    }

    Ok(())
}
