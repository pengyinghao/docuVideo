-- 0007_style_and_export_options.sql: Style training profiles (NEW-03) and advanced export options (ED-03)

CREATE TABLE IF NOT EXISTS style_profiles (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    scores_json TEXT NOT NULL DEFAULT '{}',
    features_json TEXT NOT NULL DEFAULT '{}',
    confidence REAL NOT NULL DEFAULT 0.0,
    engine TEXT NOT NULL DEFAULT '',
    notes_json TEXT NOT NULL DEFAULT '[]',
    fallback_codes_json TEXT NOT NULL DEFAULT '[]',
    source_videos_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_style_profiles_project_version
    ON style_profiles(project_id, version);
CREATE INDEX IF NOT EXISTS idx_style_profiles_project_id
    ON style_profiles(project_id);

-- Track latest applied/trained style version on each project
ALTER TABLE projects ADD COLUMN style_version INTEGER NOT NULL DEFAULT 0;

-- Persist advanced export parameters (ED-03) on export records
ALTER TABLE exports ADD COLUMN speed REAL NOT NULL DEFAULT 1.0;
ALTER TABLE exports ADD COLUMN vertical INTEGER NOT NULL DEFAULT 0;
ALTER TABLE exports ADD COLUMN bgm_path TEXT;
ALTER TABLE exports ADD COLUMN bgm_volume REAL NOT NULL DEFAULT 0.15;
ALTER TABLE exports ADD COLUMN bgm_fade_sec REAL NOT NULL DEFAULT 0.0;
ALTER TABLE exports ADD COLUMN bgm_approved INTEGER NOT NULL DEFAULT 0;
