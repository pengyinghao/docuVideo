-- 0006_acceptance_fixes.sql: Callback seq dedup, sidecar reconciliation cursor,
-- split raw/published fingerprints, voice availability & rights metadata, export task ownership.

-- Task sidecar correlation & callback sequence tracking
ALTER TABLE tasks ADD COLUMN sidecar_task_id TEXT;
ALTER TABLE tasks ADD COLUMN last_callback_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN sidecar_cursor_seq INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_tasks_sidecar_task_id
    ON tasks(sidecar_task_id);

-- Idempotent callback deduplication log (persisted across restarts)
CREATE TABLE IF NOT EXISTS task_callback_events (
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    event_kind TEXT NOT NULL DEFAULT 'progress',
    received_at TEXT NOT NULL,
    PRIMARY KEY (task_id, seq)
);

-- Separate raw download fingerprint and published video-only fingerprint (RV-03)
ALTER TABLE materials ADD COLUMN raw_fingerprint TEXT;
ALTER TABLE materials ADD COLUMN published_fingerprint TEXT;

UPDATE materials
SET published_fingerprint = fingerprint
WHERE published_fingerprint IS NULL AND fingerprint IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_materials_project_published_fp
    ON materials(project_id, published_fingerprint);

-- Export task ownership for callback validation (RV-01 / RV-02)
ALTER TABLE exports ADD COLUMN task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_exports_task_id ON exports(task_id);

-- Voice preset availability and rights verification state (RV-03)
ALTER TABLE voice_presets ADD COLUMN available INTEGER NOT NULL DEFAULT 0;
ALTER TABLE voice_presets ADD COLUMN rights_verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE voice_presets ADD COLUMN license_status TEXT NOT NULL DEFAULT 'unverified';
