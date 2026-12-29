from ..contracts import US, seconds_to_us
from ..errors import require


def interval_union(intervals):
    merged = []
    for start, end in sorted(intervals):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else:
            merged.append((start, end))
    return merged


def build_edl(source_duration, segments, full_fidelity=False):
    duration = seconds_to_us(source_duration)
    require(duration > 0, "Source duration must be positive")
    require(type(full_fidelity) is bool, "fullFidelity must be a boolean")
    require(isinstance(segments, list), "segments must be an array")
    ids, orders = set(), set()
    normalized = []
    for item in segments:
        start = seconds_to_us(item["srcIn"])
        end = seconds_to_us(item["srcOut"])
        identifier, order = item["id"], item["order"]
        require(0 <= start < end <= duration, "Invalid source interval")
        require(isinstance(identifier, str) and identifier and identifier not in ids,
                "Segment ids must be unique")
        require(type(order) is int and order >= 0 and order not in orders,
                "Segment orders must be unique nonnegative integers")
        require(item["status"] in ("keep", "removed", "delete", "deleted", "pending"),
                "Invalid segment status")
        ids.add(identifier)
        orders.add(order)
        normalized.append((order, start, end, identifier, item["status"]))

    cursor = 0
    keep = []
    previous_end = 0
    for _, start, end, identifier, status in sorted(normalized):
        require(start >= previous_end, "Segments overlap or are out of source order")
        previous_end = end
        if status in ("keep", "pending"):
            keep.append((start, end, identifier))
    if full_fidelity:
        keep = [(0, duration, "full-source")]

    clips = []
    for order, (start, end, identifier) in enumerate(keep, 1):
        out = cursor + end - start
        clips.append({
            "id": identifier, "order": order, "srcIn": start / US, "srcOut": end / US,
            "outputIn": cursor / US, "outputOut": out / US,
        })
        cursor = out
    removed = []
    boundary = 0
    for start, end in interval_union([(a, b) for a, b, _ in keep]) + [(duration, duration)]:
        if start > boundary:
            removed.append({"srcIn": boundary / US, "srcOut": start / US})
        boundary = end
    return {
        "sourceDuration": duration / US, "outputDuration": cursor / US,
        "removedDuration": (duration - cursor) / US, "removedSegments": removed,
        "compressionRatio": (duration - cursor) / duration, "fullFidelity": full_fidelity,
        "clips": clips,
    }


def from_request(payload, source_duration=None):
    """Accept the native segments and the current Rust EdlDocument clip envelope."""
    if "segments" in payload:
        segments = payload["segments"]
    else:
        segments = [
            {"id": clip["segmentId"], "order": clip["order"], "status": "keep",
             "srcIn": clip["srcInSec"], "srcOut": clip["srcOutSec"]}
            for clip in payload["clips"]
        ]
    duration = source_duration
    if duration is None:
        duration = payload.get("sourceDuration", payload.get("originalDurationSec"))
    return build_edl(duration, segments, payload.get("fullFidelity", False))


def _translate(edl, timestamp, start_field, end_field, target_field):
    value = seconds_to_us(timestamp)
    for clip in edl["clips"]:
        start, end = (seconds_to_us(clip[field]) for field in (start_field, end_field))
        if start <= value < end:
            return (seconds_to_us(clip[target_field]) + value - start) / US
    return None


def source_to_output(edl, timestamp):
    return _translate(edl, timestamp, "srcIn", "srcOut", "outputIn")


def output_to_source(edl, timestamp):
    return _translate(edl, timestamp, "outputIn", "outputOut", "srcIn")


def map_interval(edl, start, end):
    """Intersect each kept clip before mapping, including cues that cross a cut."""
    mapped = []
    for clip in edl["clips"]:
        left, right = max(start, clip["srcIn"]), min(end, clip["srcOut"])
        if left < right:
            offset = seconds_to_us(clip["outputIn"]) - seconds_to_us(clip["srcIn"])
            mapped.append(((seconds_to_us(left) + offset) / US,
                           (seconds_to_us(right) + offset) / US))
    return mapped
