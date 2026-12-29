from ..contracts import US, number, seconds_to_us
from ..errors import require


def interval_union(intervals):
    merged = []
    for start, end in sorted(intervals):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else:
            merged.append((start, end))
    return merged


def build_edl(source_duration, segments, full_fidelity=False, speed=1):
    speed = number(speed, 0.5, 2, "speed")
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
        normalized.append((order, start, end, identifier, item["status"],
                           number(item.get("speed", speed), 0.5, 2, "segment speed")))

    previous_end = 0
    for _, start, end, _, _, _ in sorted(normalized, key=lambda item: item[1]):
        require(start >= previous_end, "Source segments overlap")
        previous_end = end
    cursor = 0
    keep = [(start, end, identifier, rate) for _, start, end, identifier, status, rate in sorted(normalized)
            if status in ("keep", "pending")]
    if full_fidelity:
        keep = [(0, duration, "full-source", speed)]

    clips = []
    for order, (start, end, identifier, rate) in enumerate(keep, 1):
        out = cursor + max(1, round((end - start) / rate))
        clips.append({
            "id": identifier, "order": order, "srcIn": start / US, "srcOut": end / US,
            "outputIn": cursor / US, "outputOut": out / US,
            "timelineIn": cursor / US, "timelineOut": out / US, "speed": rate,
        })
        cursor = out
    removed = []
    boundary = 0
    removed_duration = duration - sum(end - start for start, end, _, _ in keep)
    for start, end in interval_union([(a, b) for a, b, _, _ in keep]) + [(duration, duration)]:
        if start > boundary:
            removed.append({"srcIn": boundary / US, "srcOut": start / US})
        boundary = end
    return {
        "sourceDuration": duration / US, "outputDuration": cursor / US,
        "removedDuration": removed_duration / US, "removedSegments": removed,
        "compressionRatio": removed_duration / duration, "fullFidelity": full_fidelity,
        "clips": clips,
    }


def from_request(payload, source_duration=None, *, default_speed=1):
    """Accept the native segments and the current Rust EdlDocument clip envelope."""
    if "segments" in payload:
        segments = payload["segments"]
    else:
        clips = payload["clips"]
        require(isinstance(clips, list) and all(isinstance(clip, dict) for clip in clips),
                "clips must be an array of objects")
        require(not any("order" in clip for clip in clips) or all("order" in clip for clip in clips),
                "Use explicit order on all clips or rely on array order")
        segments = [
            {"id": clip.get("segmentId", clip.get("id", f"clip-{index}")),
             "order": clip.get("order", index), "status": "keep",
             "srcIn": clip.get("srcInSec", clip.get("srcIn")),
             "srcOut": clip.get("srcOutSec", clip.get("srcOut")),
             **({"speed": clip["speed"]} if "speed" in clip else {})}
            for index, clip in enumerate(clips, 1)
        ]
    duration = source_duration
    if duration is None:
        duration = payload.get("sourceDuration", payload.get("originalDurationSec"))
    return build_edl(duration, segments, payload.get("fullFidelity", False),
                     payload.get("speed", default_speed))


def _translate(edl, timestamp, start_field, end_field, target_start, target_end, *, inverse=False):
    value = seconds_to_us(timestamp)
    for clip in edl["clips"]:
        start, end = (seconds_to_us(clip[field]) for field in (start_field, end_field))
        if start <= value < end:
            rate = clip.get("speed", 1)
            delta = (value - start) * rate if inverse else (value - start) / rate
            translated = seconds_to_us(clip[target_start]) + round(delta)
            return min(translated, seconds_to_us(clip[target_end]) - 1) / US
    return None


def source_to_output(edl, timestamp):
    return _translate(edl, timestamp, "srcIn", "srcOut", "outputIn", "outputOut")


def output_to_source(edl, timestamp):
    return _translate(edl, timestamp, "outputIn", "outputOut", "srcIn", "srcOut", inverse=True)


def map_interval(edl, start, end):
    """Intersect each kept clip before mapping, including cues that cross a cut."""
    mapped = []
    for clip in edl["clips"]:
        left, right = max(start, clip["srcIn"]), min(end, clip["srcOut"])
        if left < right:
            origin = seconds_to_us(clip["srcIn"])
            offset = seconds_to_us(clip["outputIn"])
            rate = clip.get("speed", 1)
            mapped_left = (offset + round((seconds_to_us(left) - origin) / rate)) / US
            mapped_right = (offset + round((seconds_to_us(right) - origin) / rate)) / US
            if right == clip["srcOut"]:
                mapped_right = clip["outputOut"]
            if mapped_left < mapped_right:
                mapped.append((mapped_left, mapped_right))
    return mapped
