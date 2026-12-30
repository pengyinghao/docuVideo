-- 0013_creation_history.sql: Persistent cross-project history of used/exported/discarded source videos

CREATE TABLE IF NOT EXISTS creation_history (
    id TEXT PRIMARY KEY,
    source_kind TEXT NOT NULL CHECK (source_kind IN ('youtube', 'local', 'other')),
    video_id TEXT,
    canonical_url TEXT NOT NULL,
    title TEXT NOT NULL,
    duration_sec REAL NOT NULL DEFAULT 0,
    thumbnail TEXT NOT NULL DEFAULT '',
    raw_fingerprint TEXT,
    published_fingerprint TEXT,
    first_project_id TEXT,
    last_project_id TEXT,
    last_episode_id TEXT,
    last_material_id TEXT,
    first_used_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL,
    export_count INTEGER NOT NULL DEFAULT 0,
    last_export_id TEXT,
    last_export_path TEXT,
    status TEXT NOT NULL DEFAULT 'used' CHECK (status IN ('used', 'exported', 'discarded')),
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_creation_history_source_video
    ON creation_history(source_kind, video_id)
    WHERE video_id IS NOT NULL AND video_id != '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_creation_history_canonical_url
    ON creation_history(canonical_url)
    WHERE (video_id IS NULL OR video_id = '') AND canonical_url != '';

CREATE INDEX IF NOT EXISTS idx_creation_history_published_fp
    ON creation_history(published_fingerprint)
    WHERE published_fingerprint IS NOT NULL AND published_fingerprint != '';

CREATE INDEX IF NOT EXISTS idx_creation_history_raw_fp
    ON creation_history(raw_fingerprint)
    WHERE raw_fingerprint IS NOT NULL AND raw_fingerprint != '';

CREATE INDEX IF NOT EXISTS idx_creation_history_last_used
    ON creation_history(last_used_at DESC);
