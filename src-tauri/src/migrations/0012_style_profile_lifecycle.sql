-- 0012_style_profile_lifecycle.sql: Style profile draft/review/publish lifecycle & manual 5-dim scoring (docs/04)

ALTER TABLE style_profiles ADD COLUMN status TEXT NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'published', 'archived')
);
ALTER TABLE style_profiles ADD COLUMN manual_scores_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE style_profiles ADD COLUMN reviewer TEXT NOT NULL DEFAULT '';
ALTER TABLE style_profiles ADD COLUMN review_notes TEXT NOT NULL DEFAULT '';
ALTER TABLE style_profiles ADD COLUMN reviewed_at TEXT;
ALTER TABLE style_profiles ADD COLUMN published_at TEXT;
ALTER TABLE style_profiles ADD COLUMN sample_count INTEGER NOT NULL DEFAULT 0;

-- Backfill sample_count from source_videos_json array length for existing rows
UPDATE style_profiles
SET sample_count = json_array_length(source_videos_json)
WHERE json_valid(source_videos_json) AND json_type(source_videos_json) = 'array';

-- Legacy compatibility: the version currently pointed to by projects.style_version becomes published;
-- older historical versions become archived so only one active published profile exists per project.
UPDATE style_profiles
SET status = 'published', published_at = created_at
WHERE id IN (
    SELECT sp.id
    FROM style_profiles sp
    JOIN projects p
      ON sp.project_id = p.id
     AND p.style_version > 0
     AND sp.version = p.style_version
);

UPDATE style_profiles
SET status = 'archived'
WHERE status = 'draft'
  AND project_id IN (
      SELECT DISTINCT project_id FROM style_profiles WHERE status = 'published'
  );

CREATE INDEX IF NOT EXISTS idx_style_profiles_project_status
    ON style_profiles(project_id, status, version DESC);
