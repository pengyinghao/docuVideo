-- 0002_edl_editing.sql: Add dynamic EDL editing fields to workbench_segments

ALTER TABLE workbench_segments ADD COLUMN src_in_sec REAL NOT NULL DEFAULT 0.0;
ALTER TABLE workbench_segments ADD COLUMN src_out_sec REAL NOT NULL DEFAULT 0.0;
ALTER TABLE workbench_segments ADD COLUMN timeline_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE workbench_segments ADD COLUMN track TEXT NOT NULL DEFAULT 'video';
ALTER TABLE workbench_segments ADD COLUMN is_kept INTEGER NOT NULL DEFAULT 1;

-- Backfill existing rows cleanly from v1 columns
UPDATE workbench_segments
SET
    src_in_sec = start_sec,
    src_out_sec = end_sec,
    timeline_order = idx,
    track = 'video',
    is_kept = CASE WHEN status = 'keep' THEN 1 ELSE 0 END;

CREATE INDEX IF NOT EXISTS idx_segments_material_order
    ON workbench_segments(material_id, timeline_order, idx);
