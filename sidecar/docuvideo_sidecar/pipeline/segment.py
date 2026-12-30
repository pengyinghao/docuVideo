import base64
from collections import Counter
from contextlib import nullcontext
import hashlib
import os
from uuid import uuid4

from ..contracts import number
from ..errors import SidecarError, require
from ..runner import check_cancel
from .ingest import fingerprint
from .parallel import concurrency, ordered_analysis
from .providers import CloudProvider, RoutedProvider, infer_with_cancel, token_usage


def _difference(first, second):
    return sum(abs(a - b) for a, b in zip(first, second)) / (255 * len(first))


def group_scenes(samples, duration):
    """Split on scene change, transition into a static sequence or bounded length."""
    groups = []
    current = []
    static = None
    for sample in samples:
        time, frame = sample
        if time >= duration:
            break
        if current:
            difference = _difference(current[-1][1], frame)
            new_static = difference < 0.015
            if (difference > 0.20 or time - current[0][0] >= 12
                    or (static is not None and static != new_static
                        and time - current[0][0] >= 3)):
                groups.append((current[0][0], time, current))
                current = []
                static = None
            else:
                static = new_static
        current.append(sample)
    if current:
        groups.append((current[0][0], duration, current))
    return groups


DEFAULT_MAX_MODEL_SEGMENTS = 8


def segment_video(media, path, provider=None, *, material_id=None, sample_interval=1,
                  max_model_segments=DEFAULT_MAX_MODEL_SEGMENTS, allow_fallback=True,
                  progress=None, cancel_event=None):
    require(type(max_model_segments) is int and 0 <= max_model_segments <= 100,
            "maxModelSegments must be an integer between 0 and 100")
    number(sample_interval, 0.25, 10, "sampleInterval")
    if progress:
        progress("segment", 0, "Sampling source video")
    edge = os.environ.get("DOCUVIDEO_VLM_FRAME_EDGE", "320") if provider else "320"
    require(edge.isascii() and edge.isdecimal() and len(edge) <= 3 and 64 <= int(edge) <= 960,
            "DOCUVIDEO_VLM_FRAME_EDGE must be between 64 and 960")
    edge = int(edge)
    if provider and hasattr(media, "visual_evidence"):
        scan = media.visual_evidence(path, sample_interval, cancel_event, max_edge=edge)
    else:
        extract = None
        if provider and hasattr(media, "jpegs_at"):
            def extract(times):
                return media.jpegs_at(path, times, cancel_event, max_edge=edge)
        scan = nullcontext((*media.visual_samples(path, sample_interval, cancel_event), extract))
    with scan as (duration, samples, extract):
        return _segment_scan(
            media, path, provider, duration, samples, extract, edge, material_id, max_model_segments,
            allow_fallback, progress, cancel_event,
        )


def _segment_scan(media, path, provider, duration, samples, extract, edge, material_id,
                  max_model_segments, allow_fallback, progress, cancel_event):
    require(samples, "No visual samples available", "INVALID_MEDIA")
    digest = fingerprint(path, cancel_event)
    groups = group_scenes(samples, duration)
    model_indices = set()
    if provider:
        count = min(len(groups), max_model_segments or len(groups))
        # Pick one candidate from each consecutive group of scenes across the clip.
        # Prefer longer scenes for visual context and break ties in favor of the center.
        for window in range(count):
            first = window * len(groups) // count
            end = (window + 1) * len(groups) // count
            center = (first + end - 1) / 2
            model_indices.add(max(range(first, end), key=lambda i: (
                groups[i][1] - groups[i][0], -abs(i - center),
            )))

    def keyframes(frames):
        if len(frames) > 2:
            return [frames[0], frames[len(frames) // 2], frames[-1]]
        return [frames[0]]

    suggestions = {}
    if model_indices:
        indices = sorted(model_indices)
        workers = concurrency("DOCUVIDEO_VLM_CONCURRENCY", 1)
        if isinstance(provider, (CloudProvider, RoutedProvider)):
            workers = 1
        if progress:
            progress("segment", 5, "Sampled source video")

        def analyze(index, cancel, advance):
            start, end, frames = groups[index]
            try:
                visual = infer_with_cancel(provider, "segment", {
                    "materialId": material_id, "srcIn": start, "srcOut": end,
                    "frames": [{"time": t, "jpegBase64": base64.b64encode(
                        images[t] if images is not None else (
                            media.jpeg_at(path, t, cancel) if edge == 320
                            else media.jpeg_at(path, t, cancel, max_edge=edge)
                        )
                    ).decode()} for t, _ in keyframes(frames)],
                }, cancel)
                suggestion = _model_suggestion(provider, visual)
            except SidecarError as exc:
                if exc.code == "CANCELLED" or not allow_fallback:
                    raise
                suggestion = {"fallbackError": exc.as_dict()}
            advance(1, "Analyzed visual window")
            return suggestion

        # Bound transient JPEG memory even when the caller requests every scene.
        for offset in range(0, len(indices), 32):
            batch = indices[offset:offset + 32]
            images = None
            if extract is not None:
                try:
                    images = extract([t for index in batch for t, _ in keyframes(groups[index][2])])
                except SidecarError as exc:
                    if exc.code not in ("PROCESS_FAILED", "INVALID_MEDIA"):
                        raise

            def report(fraction, message):
                progress("segment", 5 + 90 * (offset + len(batch) * fraction) / len(indices), message)

            values = ordered_analysis(batch, workers, analyze, cancel_event=cancel_event,
                                      report=report if progress else None)
            suggestions.update(zip(batch, values))

    revision = uuid4().hex
    result = []
    cloud_usage = Counter()
    complete_usage_fields = {"prompt_tokens", "completion_tokens", "total_tokens"}
    seen = set()
    for index, (start, end, frames) in enumerate(groups):
        check_cancel(cancel_event)
        selected = keyframes(frames)
        evidence = [{"time": round(t, 6), "frameSha256": hashlib.sha256(f).hexdigest()}
                    for t, f in selected]
        signatures = {frame["frameSha256"] for frame in evidence}
        length = end - start
        low_luma = all(sum(frame) / len(frame) < 24 for _, frame in selected)
        motion = [_difference(a[1], b[1]) for a, b in zip(frames, frames[1:])]
        reason_type, confidence, reason = "keep", 0.55, "样本暂无明显视觉冗余"
        if low_luma and length >= 2:
            reason_type, confidence, reason = "no_info", 0.72, "关键帧整体偏暗，需复核画面信息"
        elif length >= 3 and signatures <= seen:
            reason_type, confidence, reason = "repeat", 0.68, "关键帧与较早画面相同"
        elif length >= 4 and motion and max(motion) < 0.015:
            reason_type, confidence, reason = "slow", 0.62, "抽样画面连续变化较小"
        seen.update(signatures)
        suggestion = {
            "reasonType": reason_type, "reason": reason, "confidence": confidence,
            "sceneSummary": "待人工核对关键帧及画面简述", "modelVersion": "visual-heuristic-v1",
        }
        suggestion.update(suggestions.get(index, {}))
        if suggestion.get("inferenceSource") == "cloud":
            usage = suggestion.get("cloudUsage", {})
            cloud_usage.update(usage)
            complete_usage_fields.intersection_update(usage)
        result.append({
            **suggestion, "id": f"{revision}-{index + 1}", "order": index + 1,
            "srcIn": round(start, 6), "srcOut": round(end, 6), "status": "keep",
            "evidence": evidence, "materialFingerprint": digest,
            "estimatedSavedSec": round(length, 6) if suggestion["reasonType"] != "keep" else 0,
            "needsReview": suggestion["confidence"] < 0.8 or suggestion["reasonType"] != "keep",
        })
        if progress:
            initial = 95 if model_indices else 0
            progress("segment", initial + (index + 1) / len(groups) * (99 - initial),
                     "Analyzed visual segment")
    totals = {key: value for key, value in cloud_usage.items() if key in complete_usage_fields}
    return {"revisionId": revision, "sourceDuration": duration, "segments": result,
            **({"cloudUsage": totals} if totals else {})}


def _model_suggestion(provider, visual):
    require(visual.get("reasonType") in ("keep", "filler", "repeat", "no_info", "slow")
            and isinstance(visual.get("reason"), str)
            and isinstance(visual.get("sceneSummary"), str),
            "Invalid VLM response", "INFERENCE_UNAVAILABLE")
    confidence = visual.get("confidence")
    require(type(confidence) in (float, int) and 0 <= confidence <= 1,
            "Invalid VLM confidence", "INFERENCE_UNAVAILABLE")
    suggestion = {key: visual[key] for key in ("reasonType", "reason", "sceneSummary", "confidence")}
    suggestion["modelVersion"] = str(visual.get("modelVersion", getattr(provider, "model", "local")))
    for key in ("inferenceSource", "fallbackError"):
        if key in visual:
            suggestion[key] = visual[key]
    if visual.get("inferenceSource") == "cloud":
        usage = token_usage({"usage": visual.get("cloudUsage")})
        if usage:
            suggestion["cloudUsage"] = usage
    if isinstance(visual.get("routedFrom"), str):
        suggestion["routedFrom"] = visual["routedFrom"]
    return suggestion
