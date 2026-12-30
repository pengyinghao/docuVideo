"""Evidence summaries for reference style cards."""

from collections import Counter
from statistics import fmean, median, pstdev

from ..errors import require

VISUAL_VALUES = {
    "position": ("lower", "middle", "upper", "variable"),
    "lines": (1, 2, 3),
    "contrast": ("high", "medium", "low"),
    "emphasis": ("color", "size", "weight", "animation", "none", "mixed"),
    "textDensity": ("none", "low", "medium", "high"),
    "composition": ("centered", "off-center", "full-frame"),
}
VISUAL_SCHEMA = {
    key: {"enum": [*values, None]} for key, values in VISUAL_VALUES.items()
} | {"confidence": {"type": "number", "minimum": 0, "maximum": 1}}


def validate_visual(result):
    require(
        isinstance(result, dict)
        and all(key in result and (result[key] is None or
                (type(result[key]) is type(values[0]) and result[key] in values))
                for key, values in VISUAL_VALUES.items())
        and type(result.get("confidence")) in (int, float)
        and 0 <= result["confidence"] <= 1,
        "Invalid visual style response", "INFERENCE_UNAVAILABLE",
    )
    return {key: result[key] for key in VISUAL_SCHEMA}


def evidence(engine, source, confidence):
    return {"engine": engine, "source": source, "confidence": confidence}


def distribution(values):
    return {
        "count": len(values), "min": min(values, default=None),
        "max": max(values, default=None), "mean": fmean(values) if values else None,
        "median": median(values) if values else None,
    }


def edge_fade(samples, *, reverse=False):
    """Flag sustained luma ramps from near black within a bounded edge window."""
    candidates = samples[::-1] if reverse else samples
    if len(candidates) < 4:
        return None
    origin, black = candidates[0]
    if black > 30:
        return False
    ramp = [(abs(t - origin), value) for t, value in candidates if abs(t - origin) <= 2]
    for index, (elapsed, final) in enumerate(ramp):
        if elapsed < 0.24 or index < 3 or final - black < 30:
            continue
        levels = [value for _, value in ramp[:index + 1]]
        if levels[1] < final - 10 and all(b >= a - 3 for a, b in zip(levels, levels[1:])):
            return True
    return False


def editing(shots, fades_in, fades_out):
    def combined(values):
        if any(value is True for value in values):
            return True
        return False if values and all(value is False for value in values) else None

    return evidence("ffmpeg-heuristic", "scene-score-and-edge-luma", 0.55) | {
        "shotDurationsSec": distribution(shots),
        "shotDurationHistogram": {
            "lt1Sec": sum(s < 1 for s in shots),
            "1To3Sec": sum(1 <= s < 3 for s in shots),
            "3To10Sec": sum(3 <= s < 10 for s in shots),
            "gte10Sec": sum(s >= 10 for s in shots),
        },
        "fastCutRatio": sum(s < 1 for s in shots) / len(shots) if shots else None,
        "fadeInDetected": combined(fades_in), "fadeOutDetected": combined(fades_out),
        "fadeConfidence": 0.4 if any(value is not None for value in [*fades_in, *fades_out]) else 0,
    }


def narration(lengths, rates, pauses):
    engine = "faster-whisper" if rates else "unavailable"
    return evidence(engine, "asr-cues-within-sample-windows" if rates else "no-usable-asr-cues",
                    0.60 if rates else 0) | {
        "sentenceLengthsChars": distribution(lengths), "cueSpeechCharsPerSec": distribution(rates),
        "speechRateStdDev": pstdev(rates) if len(rates) > 1 else None,
        "pausesSec": distribution([pause["durationSec"] for pause in pauses]) if rates else None,
        "emotion": None, "perspective": None,
        "interpretation": evidence("unavailable", "requires-reliable-narration-model-or-review", 0),
    }


def cover_pixels(raw):
    if len(raw) != 32 * 32 * 3:
        return None
    pixels = list(zip(raw[::3], raw[1::3], raw[2::3]))
    rgb = [round(fmean(raw[channel::3]), 2) for channel in range(3)]
    luma = [0.2126 * r + 0.7152 * g + 0.0722 * b for r, g, b in pixels]
    return {
        "meanRgb": rgb, "brightness": round(fmean(luma) / 255, 4),
        "lumaStdDev": round(pstdev(luma) / 255, 4),
        "meanSaturation": round(fmean((max(p) - min(p)) / max(p) if max(p) else 0
                                     for p in pixels), 4),
    }


def visual_styles(observations, covers):
    def semantics(keys):
        result = {}
        confidence = []
        for key in keys:
            values = Counter(obs[key] for obs in observations if obs and obs["confidence"] > 0 and obs[key] is not None)
            best = values.most_common(1)
            if best and best[0][1] * 2 > len(observations):
                value, _ = best[0]
                result[key] = value
                confidence.append(sum(obs["confidence"] for obs in observations
                                      if obs and obs[key] == value) / len(observations))
            else:
                result[key] = None
        return result, min(min(confidence, default=0), 0.75)

    subtitles, sub_conf = semantics(("position", "lines", "contrast", "emphasis"))
    cover, cover_conf = semantics(("textDensity", "composition"))
    pixels = [item for item in covers if item is not None]
    color_tone = None
    if pixels:
        color_tone = {key: round(fmean(p[key] for p in pixels), 4)
                      for key in ("brightness", "lumaStdDev", "meanSaturation")}
        color_tone["meanRgb"] = [round(fmean(p["meanRgb"][i] for p in pixels), 2) for i in range(3)]
        color_tone.update(evidence("ffmpeg-heuristic", "first-decoded-video-frame-rgb", 0.55))
    return (
        subtitles | evidence("local-vlm" if sub_conf else "unavailable",
                             "sampled-reference-frames" if any(observations) else "requires-visual-review",
                             sub_conf),
        cover | {"colorTone": color_tone, "semanticConfidence": cover_conf} |
        evidence("local-vlm+ffmpeg" if cover_conf and pixels else
                 "local-vlm" if cover_conf else "ffmpeg-heuristic" if pixels else "unavailable",
                 "first-decoded-video-frame", max(cover_conf, 0.55 if pixels else 0)),
    )
