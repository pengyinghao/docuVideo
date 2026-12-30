-- 0011_batch_items.sql: Episode-level batch production orchestration & cross-episode task cache keys (docs/09)

CREATE TABLE IF NOT EXISTS batch_items (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
    episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    material_id TEXT REFERENCES materials(id) ON DELETE SET NULL,
    current_stage TEXT NOT NULL DEFAULT 'analyze' CHECK (current_stage IN (
        'analyze', 'awaiting-cut-approval', 'script', 'awaiting-script-approval',
        'voice', 'subtitle', 'export', 'done', 'blocked', 'failed'
    )),
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN (
        'queued', 'running', 'awaiting_approval', 'paused', 'skipped',
        'cancelled', 'blocked', 'failed', 'completed'
    )),
    last_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
    cache_key TEXT,
    cache_hit INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    cut_approved_at TEXT,
    script_approved_at TEXT,
    requires_script_approval INTEGER NOT NULL DEFAULT 1,
    estimated_cost REAL NOT NULL DEFAULT 0.0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_batch_items_project ON batch_items(project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_batch_items_category ON batch_items(category_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_batch_items_episode ON batch_items(episode_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_batch_items_task ON batch_items(last_task_id);
CREATE INDEX IF NOT EXISTS idx_batch_items_batch_id ON batch_items(batch_id);

ALTER TABLE tasks ADD COLUMN cache_key TEXT;
CREATE INDEX IF NOT EXISTS idx_tasks_project_kind_cache_key
    ON tasks(project_id, kind, cache_key, status);
