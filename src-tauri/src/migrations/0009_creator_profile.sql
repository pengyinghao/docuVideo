-- 0009_creator_profile.sql: Persisted local creator profile (replaces hardcoded UID-802941 / 186 days / weekly mock stats)

CREATE TABLE IF NOT EXISTS creator_profile (
    id TEXT PRIMARY KEY CHECK (id = 'local'),
    nickname TEXT NOT NULL,
    role_title TEXT NOT NULL DEFAULT '',
    bio TEXT NOT NULL DEFAULT '',
    avatar TEXT NOT NULL DEFAULT '/images/cat-docu.webp',
    location TEXT NOT NULL DEFAULT '',
    default_landing_page TEXT NOT NULL DEFAULT 'categories',
    timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
