-- 0001_initial.sql: Initial docuVideo SQLite schema (WAL + foreign keys enforced on open)

CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    group_name TEXT NOT NULL DEFAULT 'recent',
    avatar TEXT NOT NULL DEFAULT '',
    is_favorite INTEGER NOT NULL DEFAULT 0,
    budget_used REAL NOT NULL DEFAULT 0.0,
    budget_limit REAL NOT NULL DEFAULT 1.5,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    cover TEXT NOT NULL DEFAULT '',
    style_version TEXT NOT NULL DEFAULT 'v1.0',
    episode_count INTEGER NOT NULL DEFAULT 0,
    published_count INTEGER NOT NULL DEFAULT 0,
    latest_episode TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_categories_project_id ON categories(project_id);

CREATE TABLE IF NOT EXISTS materials (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    source_url TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    duration_sec REAL NOT NULL DEFAULT 0.0,
    thumbnail TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN (
        'candidate', 'queued', 'crawling', 'waiting_upload',
        'ready', 'used', 'discarded', 'failed'
    )),
    progress INTEGER NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 100),
    error_message TEXT,
    rights_status TEXT NOT NULL DEFAULT 'unknown' CHECK (rights_status IN (
        'unknown', 'cc', 'authorized', 'restricted'
    )),
    fingerprint TEXT,
    file_path TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_materials_project_status ON materials(project_id, status);

CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    material_id TEXT REFERENCES materials(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN (
        'crawl', 'analyze', 'suggest', 'prune', 'script',
        'voice', 'subtitle', 'render', 'export'
    )),
    status TEXT NOT NULL CHECK (status IN (
        'queued', 'running', 'paused', 'completed', 'failed', 'cancelled'
    )),
    stage TEXT NOT NULL DEFAULT '',
    progress INTEGER NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 100),
    model_used TEXT,
    error_code TEXT,
    error_message TEXT,
    attempt INTEGER NOT NULL DEFAULT 1,
    idempotency_key TEXT,
    started_at TEXT,
    finished_at TEXT,
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_project_status ON tasks(project_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_material_id ON tasks(material_id);

CREATE TABLE IF NOT EXISTS workbench_segments (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    material_id TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,
    title TEXT NOT NULL,
    start_sec REAL NOT NULL,
    end_sec REAL NOT NULL,
    thumbnail TEXT NOT NULL DEFAULT '',
    scene_summary TEXT NOT NULL DEFAULT '',
    reason_type TEXT NOT NULL DEFAULT 'keep' CHECK (reason_type IN (
        'keep', 'filler', 'repeat', 'no_info', 'slow'
    )),
    reason TEXT NOT NULL DEFAULT '',
    confidence INTEGER NOT NULL DEFAULT 100 CHECK (confidence >= 0 AND confidence <= 100),
    estimated_saved_sec REAL NOT NULL DEFAULT 0.0,
    ai_suggested_delete INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'keep' CHECK (status IN ('keep', 'delete')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_segments_material_idx ON workbench_segments(material_id, idx);

CREATE TABLE IF NOT EXISTS scripts (
    id TEXT PRIMARY KEY,
    segment_id TEXT NOT NULL REFERENCES workbench_segments(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,
    text TEXT NOT NULL,
    time_range TEXT NOT NULL DEFAULT '',
    char_count INTEGER NOT NULL DEFAULT 0,
    target_sec REAL NOT NULL DEFAULT 0.0,
    originality_score INTEGER NOT NULL DEFAULT 0,
    de_ai_flags_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scripts_segment_id ON scripts(segment_id);

-- Built-in and curated open-source real-human voice presets (strictly NO voice cloning fields)
CREATE TABLE IF NOT EXISTS voice_presets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    gender_label TEXT NOT NULL DEFAULT '',
    style_tag TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    sample_text TEXT NOT NULL DEFAULT '',
    source_model TEXT NOT NULL,
    is_builtin INTEGER NOT NULL DEFAULT 1,
    params_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exports (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    material_id TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
    format TEXT NOT NULL DEFAULT 'mp4+srt+meta',
    package_path TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exports_project_id ON exports(project_id);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
