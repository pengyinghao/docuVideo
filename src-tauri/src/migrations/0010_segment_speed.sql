-- 0010_segment_speed.sql: Add per-segment playback speed (0.5x - 2.0x) for ED-03

ALTER TABLE workbench_segments ADD COLUMN speed REAL NOT NULL DEFAULT 1.0;
