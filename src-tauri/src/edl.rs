use crate::error::{AppError, AppResult};
use crate::models::{EdlClip, EdlDocument, Material, SegmentStatus, WorkbenchSegment};
use crate::repo::{build_edit_summary, intervals_overlap, Repository};
use crate::time_util::now_iso8601;

/// Validates segments and builds a pure EDL JSON document for `material_id`.
///
/// Rust owns EDL data storage and invariant checks; Python sidecar consumes this EDL
/// to perform actual FFmpeg cutting/rendering/subtitle burn-in.
///
/// Enforces:
/// - At least one kept clip exists
/// - Every kept clip satisfies `0.0 <= src_in_sec < src_out_sec <= material.duration_sec`
/// - No overlapping source intervals among kept clips on the same track
pub fn build_edl_for_material(repo: &Repository, material_id: &str) -> AppResult<EdlDocument> {
    let material = repo.get_material(material_id)?;
    let segments = repo.list_workbench_segments(material_id)?;
    validate_and_build_edl(&material, &segments)
}

/// Pure EDL validator & builder.
pub fn validate_and_build_edl(
    material: &Material,
    segments: &[WorkbenchSegment],
) -> AppResult<EdlDocument> {
    let mut kept: Vec<&WorkbenchSegment> = segments
        .iter()
        .filter(|s| s.is_kept && s.status == SegmentStatus::Keep)
        .collect();

    if kept.is_empty() {
        return Err(AppError::validation(format!(
            "Material '{}' has no kept segments to build EDL",
            material.id
        )));
    }

    // Sort by explicit timeline_order ASC, then idx ASC
    kept.sort_by_key(|s| (s.timeline_order, s.idx));

    // Validate bounds for each kept clip
    for seg in &kept {
        if !seg.src_in_sec.is_finite() || !seg.src_out_sec.is_finite() {
            return Err(AppError::validation(format!(
                "Segment '{}' has non-finite trim boundaries",
                seg.id
            )));
        }
        if seg.src_in_sec < 0.0 {
            return Err(AppError::validation(format!(
                "Segment '{}' has negative srcInSec ({})",
                seg.id, seg.src_in_sec
            )));
        }
        if seg.src_in_sec >= seg.src_out_sec {
            return Err(AppError::validation(format!(
                "Segment '{}' has invalid range: srcInSec ({}) >= srcOutSec ({})",
                seg.id, seg.src_in_sec, seg.src_out_sec
            )));
        }
        if material.duration_sec > 0.0 && seg.src_out_sec > material.duration_sec + 1e-6 {
            return Err(AppError::validation(format!(
                "Segment '{}' srcOutSec ({}) exceeds material duration ({})",
                seg.id, seg.src_out_sec, material.duration_sec
            )));
        }
        if !seg.speed.is_finite() || !(0.5..=2.0).contains(&seg.speed) {
            return Err(AppError::validation(format!(
                "Segment '{}' has invalid speed ({}); allowed range is 0.5–2.0",
                seg.id, seg.speed
            )));
        }
    }

    // Validate no overlapping source ranges on the same track
    for i in 0..kept.len() {
        for j in (i + 1)..kept.len() {
            let a = kept[i];
            let b = kept[j];
            if a.track == b.track
                && intervals_overlap(a.src_in_sec, a.src_out_sec, b.src_in_sec, b.src_out_sec)
            {
                return Err(AppError::validation(format!(
                    "Kept segments '{}' [{:.3}, {:.3}) and '{}' [{:.3}, {:.3}) overlap on track '{}'",
                    a.id, a.src_in_sec, a.src_out_sec, b.id, b.src_in_sec, b.src_out_sec, a.track
                )));
            }
        }
    }

    let summary = build_edit_summary(&material.id, material.duration_sec, segments);

    let mut cursor = 0.0_f64;
    let mut clips = Vec::with_capacity(kept.len());
    for (i, seg) in kept.iter().enumerate() {
        let raw_dur = seg.src_out_sec - seg.src_in_sec;
        let speed = if seg.speed.is_finite() && (0.5..=2.0).contains(&seg.speed) {
            seg.speed
        } else {
            1.0
        };
        let dur = raw_dur / speed;
        let timeline_in = round_ms(cursor);
        let timeline_out = round_ms(cursor + dur);
        cursor += dur;

        clips.push(EdlClip {
            segment_id: seg.id.clone(),
            order: (i as i32) + 1,
            track: seg.track.clone(),
            title: seg.title.clone(),
            src_in_sec: seg.src_in_sec,
            src_out_sec: seg.src_out_sec,
            duration_sec: round_ms(dur),
            timeline_in_sec: timeline_in,
            timeline_out_sec: timeline_out,
            speed,
        });
    }

    Ok(EdlDocument {
        version: "1.0".to_string(),
        project_id: material.project_id.clone(),
        material_id: material.id.clone(),
        source_path: material.file_path.clone(),
        original_duration_sec: summary.original_duration_sec,
        edited_duration_sec: summary.edited_duration_sec,
        deleted_duration_sec: summary.deleted_duration_sec,
        compression_ratio: summary.compression_ratio,
        clips,
        generated_at: now_iso8601(),
    })
}

/// Builds the JSON payload expected by the Python sidecar (`media.edl.from_request`),
/// explicitly preserving the user's timeline `order` even when clips are reordered out of source order
/// (e.g., `[4, 8)` with `order: 1` followed by `[0, 4)` with `order: 2`).
///
/// Only emits per-segment `"speed"` when customized away from `1.0` so a global export speed
/// option still applies uniformly to segments left at default speed.
pub fn build_sidecar_edl_payload(edl: &EdlDocument, full_fidelity: bool) -> serde_json::Value {
    let segments: Vec<serde_json::Value> = edl
        .clips
        .iter()
        .map(|clip| {
            let mut obj = serde_json::json!({
                "id": clip.segment_id,
                "order": clip.order,
                "srcIn": clip.src_in_sec,
                "srcOut": clip.src_out_sec,
                "status": "keep",
            });
            if (clip.speed - 1.0).abs() > 1e-4 {
                if let Some(m) = obj.as_object_mut() {
                    m.insert("speed".to_string(), serde_json::json!(clip.speed));
                }
            }
            obj
        })
        .collect();
    serde_json::json!({
        "sourceDuration": edl.original_duration_sec,
        "originalDurationSec": edl.original_duration_sec,
        "fullFidelity": full_fidelity,
        "segments": segments,
        "clips": edl.clips,
    })
}

fn round_ms(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}
