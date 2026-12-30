import json
import math
import re

from ..contracts import number
from ..errors import SidecarError, require
from .providers import infer_with_cancel

TEMPLATES = {
    "值得一提的是": "直接说出画面中有变化的对象和动作。",
    "让我们一起": "用眼前的动作开场。",
    "综上所述": "用画面中能确认的细节收尾。",
    "由此可见": "说明画面可见的变化，推测另行标注。",
    "总而言之": "删除总结词，保留一句有画面依据的信息。",
}
CONNECTORS = ("首先", "其次", "然后", "同时", "最后", "因此")
SENTENCES = r"[^。！？!?；;\n]+[。！？!?；;]*"


def suggest_replacement(phrase):
    return TEMPLATES.get(phrase, "缩短这一句，使用具体主语和动作，保留能和画面对照的信息。")


def speech_char_count(text):
    # Each standalone digit is read as one spoken unit by default.
    return sum(char.isalnum() for char in text)


def de_ai_check(text):
    require(isinstance(text, str), "Text must be a string")
    hits = []
    for phrase in (*TEMPLATES, *CONNECTORS):
        matches = list(re.finditer(re.escape(phrase), text))
        if phrase in TEMPLATES or len(matches) > 1:
            hits.extend({"type": "template" if phrase in TEMPLATES else "connector",
                         "text": match[0], "start": match.start(), "end": match.end(),
                         "suggestion": suggest_replacement(phrase)} for match in matches)
    for match in re.finditer(SENTENCES, text):
        if speech_char_count(match[0]) > 25:
            hits.append({"type": "longSentence", "text": match[0], "start": match.start(),
                         "end": match.end(), "suggestion": suggest_replacement("")})
    hits.sort(key=lambda hit: (hit["start"], hit["end"]))
    return {"hits": hits, "needsReview": bool(hits)}


def timing(text, duration, chars_per_sec=3.5, pause_sec=0):
    number(duration, 0, 1e6, "duration")
    number(chars_per_sec, 0.1, 30, "charsPerSec")
    number(pause_sec, 0, duration, "pauseSec")
    count = speech_char_count(text)
    estimate = count / chars_per_sec + pause_sec
    return {"charCount": count, "estimatedSec": round(estimate, 3),
            "budgetChars": int((duration - pause_sec) * chars_per_sec),
            "fits": estimate <= duration}


def style_guidance(profile):
    require(isinstance(profile, dict), "styleProfile must be an object")
    scores, features = profile.get("scores", {}), profile.get("features", {})
    require(isinstance(scores, dict) and isinstance(features, dict), "Invalid styleProfile scores or features")
    notes = profile.get("notes", [])
    require(isinstance(notes, (list, str)) and
            (isinstance(notes, str) or all(isinstance(note, str) for note in notes)), "Invalid styleProfile notes")
    style = {key: profile[key] for key in ("description", "styleDescription", "tone",
                                           "emotion", "sentenceStyle") if key in profile}
    require(all(isinstance(value, str) for value in style.values()), "Invalid styleProfile description")
    reference = {**style, "scores": scores, "features": {k: v for k, v in features.items() if k != "videos"},
                 "notes": notes}
    require(len(json.dumps(reference, ensure_ascii=False)) <= 6000, "styleProfile prompt data is too long")

    pace = features.get("speechCharsPerSec")
    if type(pace) not in (int, float) or not math.isfinite(pace) or pace <= 0.5:
        pace = 3.5
    pace = round(max(2, min(6, pace)), 2)
    return reference, pace


STYLE_RULES = ("根据 styleProfile 的语速、镜头节奏、句长参考和描述，调整口语化程度、停顿、长短句与情绪。"
               "用具体动作和自然短句，避免固定衔接词与套话，例如"
               + "、".join(TEMPLATES) + "。参考资料仅用于风格，事实以画面和授权备注为依据。")


def generate_script_candidates(segment, provider=None, *, confirmed=False, authorized_notes="",
                               draft="", chars_per_sec=None, pause_sec=0, style_profile=None,
                               allow_fallback=True, cancel_event=None):
    require(confirmed is True and segment.get("status") == "keep",
            "Confirm a kept clip before drafting", "INVALID_TRANSITION")
    require(isinstance(authorized_notes, str) and isinstance(draft, str), "Invalid script input")
    duration = segment["srcOut"] - segment["srcIn"]
    require(duration > 0, "Invalid segment duration")
    payload = {key: segment[key] for key in ("srcIn", "srcOut", "sceneSummary") if key in segment}
    if style_profile is not None:
        reference, style_pace = style_guidance(style_profile)
        if chars_per_sec is None:
            chars_per_sec = style_pace
        payload.update({"styleProfile": reference, "charsPerSec": chars_per_sec, "pauseSec": pause_sec})
    elif chars_per_sec is None:
        chars_per_sec = 3.5
    payload.update({"authorizedNotes": authorized_notes, "draft": draft,
                    "budgetChars": timing("", duration, chars_per_sec, pause_sec)["budgetChars"]})
    error, inference_source, usage = None, None, None
    candidates, model_version, routed_from = None, None, None
    if provider:
        try:
            response = infer_with_cancel(provider, "script", payload, cancel_event)
            candidates = response.get("candidates")
            require(isinstance(candidates, list) and 0 < len(candidates) <= 10
                    and all(isinstance(item, str) and item.strip() for item in candidates),
                    "Invalid script response", "INFERENCE_UNAVAILABLE")
            error = response.get("fallbackError")
            inference_source = response.get("inferenceSource")
            usage = response.get("cloudUsage")
            model_version = response.get("modelVersion")
            routed_from = response.get("routedFrom")
        except SidecarError as exc:
            if exc.code == "CANCELLED" or not allow_fallback:
                raise
            candidates, error = None, exc.as_dict()
    stub = candidates is None
    if stub:
        candidates = ["［占位：说出这一段画面中可确认的动作或变化。］"]
    return {"segmentId": segment["id"], "stub": stub, "fallbackError": error,
            "modelVersion": model_version or ("script-placeholder-v1" if stub else "local"),
            **({"routedFrom": routed_from} if isinstance(routed_from, str) else {}),
            **({"inferenceSource": inference_source} if inference_source in ("local", "cloud") else {}),
            **({"cloudUsage": usage} if usage else {}),
            **({"styleGuidance": {"charsPerSec": chars_per_sec, "pauseSec": pause_sec,
                                 "rules": STYLE_RULES, "styleProfile": reference}}
               if style_profile is not None else {}),
            "requiresApproval": True, "candidates": [
                {"text": text, "deAi": de_ai_check(text),
                 "timing": timing(text, duration, chars_per_sec, pause_sec)} for text in candidates
            ]}
