-- 0014_exports_nullable_material.sql
-- Make exports.material_id nullable with ON DELETE SET NULL so deleting a material
-- (with explicit user confirmation) preserves historical export records and output files.
-- Executed with foreign_keys temporarily disabled by migrations.rs.

CREATE TABLE exports_new (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    material_id TEXT REFERENCES materials(id) ON DELETE SET NULL,
    task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
    format TEXT NOT NULL DEFAULT 'mp4+srt+meta',
    package_path TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    title TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]',
    cover_path TEXT NOT NULL DEFAULT '',
    ai_disclosure INTEGER NOT NULL DEFAULT 1,
    ai_disclosure_text TEXT NOT NULL DEFAULT '本视频包含 AI 辅助生成的解说配音与文案',
    publish_status TEXT NOT NULL DEFAULT 'draft',
    speed REAL NOT NULL DEFAULT 1.0,
    vertical INTEGER NOT NULL DEFAULT 0,
    bgm_path TEXT,
    bgm_volume REAL NOT NULL DEFAULT 0.15,
    bgm_fade_sec REAL NOT NULL DEFAULT 0.0,
    bgm_approved INTEGER NOT NULL DEFAULT 0,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

INSERT INTO exports_new (
    id, project_id, material_id, task_id, format, package_path, status,
    title, tags_json, cover_path, ai_disclosure, ai_disclosure_text, publish_status,
    speed, vertical, bgm_path, bgm_volume, bgm_fade_sec, bgm_approved,
    metadata_json, created_at
)
SELECT
    id, project_id, material_id, task_id, format, package_path, status,
    title, tags_json, cover_path, ai_disclosure, ai_disclosure_text, publish_status,
    speed, vertical, bgm_path, bgm_volume, bgm_fade_sec, bgm_approved,
    metadata_json, created_at
FROM exports;

DROP TABLE exports;
ALTER TABLE exports_new RENAME TO exports;

CREATE INDEX IF NOT EXISTS idx_exports_project_id ON exports(project_id);
CREATE INDEX IF NOT EXISTS idx_exports_task_id ON exports(task_id);
CREATE INDEX IF NOT EXISTS idx_exports_material_id ON exports(material_id);
