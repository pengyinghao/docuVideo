-- 0008_external_agents.sql: External CLI agent configurations (Codex / AGY)
-- Note: Repository schema was at v7; this migration adds v8 sequentially.
-- OAuth/auth credentials are strictly managed by official CLIs themselves; NO tokens are stored here.

CREATE TABLE IF NOT EXISTS external_agents (
    id TEXT PRIMARY KEY CHECK (id IN ('codex', 'agy')),
    enabled INTEGER NOT NULL DEFAULT 0,
    executable_path TEXT,
    home_dir TEXT,
    model TEXT,
    extra_args_json TEXT NOT NULL DEFAULT '[]',
    detected_version TEXT,
    login_status TEXT NOT NULL DEFAULT 'unknown' CHECK (
        login_status IN ('logged_in', 'logged_out', 'unknown')
    ),
    login_identity TEXT,
    last_checked_at TEXT,
    last_message TEXT,
    updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO external_agents (id, enabled, extra_args_json, login_status, updated_at)
VALUES
    ('codex', 0, '[]', 'unknown', '2026-12-29T00:00:00Z'),
    ('agy', 0, '[]', 'unknown', '2026-12-29T00:00:00Z');
