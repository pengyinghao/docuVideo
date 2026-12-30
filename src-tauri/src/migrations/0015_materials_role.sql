-- 0015_materials_role.sql
-- Strictly separate uploaded/local training reference videos (`role = 'reference'`)
-- from YouTube discovered/crawled editable source videos (`role = 'source'`).

ALTER TABLE materials ADD COLUMN role TEXT NOT NULL DEFAULT 'source' CHECK(role IN ('reference', 'source'));

CREATE INDEX IF NOT EXISTS idx_materials_project_role ON materials(project_id, role);

-- Backfill uploaded, local, legacy style-reference, and demo materials as `reference`.
-- YouTube http(s) materials (including manual upload fallbacks attached to a YouTube source) stay `source`,
-- except legacy demo material `mat-batie-27` and `/demo/...` paths.
UPDATE materials
SET role = 'reference'
WHERE id = 'mat-batie-27'
   OR file_path LIKE '/demo/%'
   OR file_path LIKE '%/imports/references/%'
   OR source_url LIKE 'local://%'
   OR TRIM(COALESCE(source_url, '')) = ''
   OR json_extract(CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END, '$.isDemo') = 1
   OR (
        LOWER(TRIM(COALESCE(source_url, ''))) NOT LIKE 'http://%'
        AND LOWER(TRIM(COALESCE(source_url, ''))) NOT LIKE 'https://%'
        AND (
            json_extract(CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END, '$.source')
                IN ('seed-upload', 'local-seed-upload', 'local-manual-upload', 'style-reference', 'manual-upload')
            OR json_extract(CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END, '$.evidenceRef')
                IN ('local-seed-upload', 'local-manual-upload')
        )
   );

-- Clean up any workbench scripts/segments that previously got created for reference-only videos.
DELETE FROM scripts
WHERE segment_id IN (
    SELECT ws.id
    FROM workbench_segments ws
    INNER JOIN materials m ON m.id = ws.material_id
    WHERE m.role = 'reference'
);

DELETE FROM workbench_segments
WHERE material_id IN (
    SELECT id FROM materials WHERE role = 'reference'
);

-- Reference videos are for training/discovery only, never counted as "created" history.
DELETE FROM creation_history
WHERE last_material_id IN (
    SELECT id FROM materials WHERE role = 'reference'
);

-- Reset any reference material mistakenly marked `used` back to `ready`.
UPDATE materials
SET status = 'ready'
WHERE role = 'reference' AND status = 'used';
