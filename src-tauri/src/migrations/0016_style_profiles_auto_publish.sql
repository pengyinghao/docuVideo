-- 0016_style_profiles_auto_publish.sql
-- Style training now auto-publishes directly without manual 5D review or draft queues.
-- Keep at most ONE `published` profile (the latest version) per project; archive all older/draft rows.
-- Sync `projects.style_version` to the active published version.

UPDATE style_profiles
SET status = 'published',
    published_at = COALESCE(NULLIF(published_at, ''), created_at)
WHERE NOT EXISTS (
    SELECT 1
    FROM style_profiles sp2
    WHERE sp2.project_id = style_profiles.project_id
      AND (
          sp2.version > style_profiles.version
          OR (sp2.version = style_profiles.version AND sp2.id > style_profiles.id)
      )
);

UPDATE style_profiles
SET status = 'archived'
WHERE EXISTS (
    SELECT 1
    FROM style_profiles sp2
    WHERE sp2.project_id = style_profiles.project_id
      AND (
          sp2.version > style_profiles.version
          OR (sp2.version = style_profiles.version AND sp2.id > style_profiles.id)
      )
)
AND status != 'archived';

UPDATE projects
SET style_version = COALESCE(
    (
        SELECT sp.version
        FROM style_profiles sp
        WHERE sp.project_id = projects.id
          AND sp.status = 'published'
        ORDER BY sp.version DESC
        LIMIT 1
    ),
    0
)
WHERE EXISTS (
    SELECT 1 FROM style_profiles sp WHERE sp.project_id = projects.id
);
