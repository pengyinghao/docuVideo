-- 0005_task_queue_and_budget.sql: Single-slot task queue priority/budget/checkpoint fields, backups audit table, and keychain secret metadata refs (NO plaintext secrets)

-- Task scheduling & budget tracking columns
ALTER TABLE tasks ADD COLUMN priority INTEGER NOT NULL DEFAULT 50;
ALTER TABLE tasks ADD COLUMN queue_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN reserved_budget REAL NOT NULL DEFAULT 0.0;
ALTER TABLE tasks ADD COLUMN actual_cost REAL NOT NULL DEFAULT 0.0;
ALTER TABLE tasks ADD COLUMN budget_state TEXT NOT NULL DEFAULT 'none' CHECK (
    budget_state IN ('none', 'reserved', 'settled', 'released')
);
ALTER TABLE tasks ADD COLUMN interrupted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN checkpoint_json TEXT NOT NULL DEFAULT '{}';

-- Backfill monotonic queue_seq for existing tasks so FIFO order is preserved
UPDATE tasks
SET queue_seq = rowid
WHERE queue_seq = 0;

CREATE INDEX IF NOT EXISTS idx_tasks_queue_order
    ON tasks(status, priority DESC, queue_seq ASC);

CREATE INDEX IF NOT EXISTS idx_tasks_budget_state
    ON tasks(project_id, budget_state, status);

-- Audit metadata for SQLite WAL checkpoint backups (actual files live under <app_data_dir>/backups/)
CREATE TABLE IF NOT EXISTS backups (
    id TEXT PRIMARY KEY,
    file_name TEXT NOT NULL,
    file_path TEXT NOT NULL,
    schema_version INTEGER NOT NULL,
    size_bytes INTEGER NOT NULL,
    integrity_status TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

-- Metadata-only references for secrets stored in the OS Keychain (NEVER store plaintext secret values in SQLite)
CREATE TABLE IF NOT EXISTS secret_refs (
    key TEXT PRIMARY KEY,
    service TEXT NOT NULL,
    masked_preview TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);
