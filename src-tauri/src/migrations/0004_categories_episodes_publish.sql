-- 0004_categories_episodes_publish.sql: Episodes table, material category/episode linkage, and publish/cover metadata on exports

CREATE TABLE IF NOT EXISTS episodes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
    episode_number INTEGER NOT NULL DEFAULT 1,
    number_label TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
        'crawling', 'exported', 'published', 'pending'
    )),
    duration TEXT NOT NULL DEFAULT '00:00',
    published_at TEXT NOT NULL DEFAULT '--',
    metric_label TEXT NOT NULL DEFAULT '--',
    metric_trend TEXT NOT NULL DEFAULT 'flat' CHECK (metric_trend IN ('up', 'flat')),
    sparkline_json TEXT NOT NULL DEFAULT '[20,22,24,24,25,26,26]',
    thumbnail TEXT NOT NULL DEFAULT '',
    material_id TEXT REFERENCES materials(id) ON DELETE SET NULL,
    cover_path TEXT NOT NULL DEFAULT '',
    publish_title TEXT NOT NULL DEFAULT '',
    publish_tags_json TEXT NOT NULL DEFAULT '[]',
    ai_disclosure INTEGER NOT NULL DEFAULT 1,
    ai_disclosure_text TEXT NOT NULL DEFAULT '本视频包含 AI 辅助生成的解说配音与文案',
    publish_status TEXT NOT NULL DEFAULT 'draft' CHECK (publish_status IN (
        'draft', 'ready', 'exported', 'published'
    )),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_episodes_project_category
    ON episodes(project_id, category_id);
CREATE INDEX IF NOT EXISTS idx_episodes_category_number
    ON episodes(category_id, episode_number);

-- Link materials to category/episode for persistent pool organization
ALTER TABLE materials ADD COLUMN category_id TEXT REFERENCES categories(id) ON DELETE SET NULL;
ALTER TABLE materials ADD COLUMN episode_id TEXT REFERENCES episodes(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_materials_category_id ON materials(category_id);
CREATE INDEX IF NOT EXISTS idx_materials_episode_id ON materials(episode_id);

-- Publish & cover metadata fields on exports
ALTER TABLE exports ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE exports ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE exports ADD COLUMN cover_path TEXT NOT NULL DEFAULT '';
ALTER TABLE exports ADD COLUMN ai_disclosure INTEGER NOT NULL DEFAULT 1;
ALTER TABLE exports ADD COLUMN ai_disclosure_text TEXT NOT NULL DEFAULT '本视频包含 AI 辅助生成的解说配音与文案';
ALTER TABLE exports ADD COLUMN publish_status TEXT NOT NULL DEFAULT 'draft';
