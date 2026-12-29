-- 0003_segment_audio_src.sql: Add audio_src column to workbench_segments for per-clip narration alignment

ALTER TABLE workbench_segments ADD COLUMN audio_src TEXT NOT NULL DEFAULT '';
