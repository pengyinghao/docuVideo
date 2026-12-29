import json
import math
import os
import sys
from difflib import SequenceMatcher
from importlib.util import find_spec
import re
from pathlib import Path
from typing import Protocol

from ..contracts import US, local_file, seconds_to_us
from ..errors import SidecarError, require
from ..models import models_root
from ..media.edl import map_interval, source_to_output
from ..runner import CommandFailed, ProcessRunner
from .providers import provider_error
from .script import speech_char_count


class SubtitleProvider(Protocol):
    def transcribe(self, path: Path, cancel_event=None) -> list[dict]: ...


ASR_FILES = ("model.bin", "config.json", "tokenizer.json", "vocabulary.txt")


def whisper_model_path(path, model):
    preferred = Path(path).expanduser() if path else None
    if whisper_files_present(preferred) or not re.fullmatch(r"[\w.-]+/[\w.-]+", model):
        return preferred
    hub = Path.home() / ".cache/huggingface/hub"
    repo = hub / ("models--" + model.replace("/", "--"))
    ref = repo / "refs/main"
    if ref.is_file():
        revision = ref.read_text().strip()
        if re.fullmatch(r"[a-f0-9]{40}", revision):
            snapshot = repo / "snapshots" / revision
            if whisper_files_present(snapshot):
                return snapshot
    snapshots = sorted((repo / "snapshots").glob("*"))
    return next((p for p in snapshots if whisper_files_present(p)), preferred)


def whisper_files_present(model):
    return bool(model and all((model / name).is_file() for name in ASR_FILES))


class FasterWhisperProvider:
    def __init__(self, model_path, model="", python=""):
        self.path = model_path
        self.model = model
        self.python = python or sys.executable

    @property
    def model_path(self):
        return whisper_model_path(self.path, self.model)

    def ready(self):
        if not whisper_files_present(self.model_path):
            return False
        if self.python == sys.executable:
            return not getattr(sys, "frozen", False) and find_spec("faster_whisper") is not None
        try:
            ProcessRunner()([
                self.python, "-B", "-c",
                "from importlib.util import find_spec; "
                "raise SystemExit(find_spec('faster_whisper') is None "
                "or find_spec('docuvideo_sidecar') is None)",
            ], missing_code="MODEL_MISSING", timeout=2)
        except (SidecarError, OSError):
            return False
        return True

    def transcribe(self, path, cancel_event=None):
        require(self.ready(), "Download the faster-whisper model and install the local ASR runtime", "MODEL_MISSING")
        try:
            data = ProcessRunner()([self.python, "-m", "docuvideo_sidecar.asr_worker", str(self.model_path.resolve()),
                                    str(local_file(path))], timeout=180, cancel_event=cancel_event,
                                   missing_code="MODEL_MISSING",
                                   env=os.environ | {"HF_HUB_OFFLINE": "1", "HF_HOME": str(
                                       models_root() / "asr/.hf")})
            return json.loads(data)
        except CommandFailed as exc:
            raise provider_error(exc.stderr) from exc
        except (ValueError, OSError, MemoryError) as exc:
            raise provider_error(exc) from exc
        except SidecarError as exc:
            if exc.code == "PROCESS_TIMEOUT":
                raise SidecarError("INFERENCE_UNAVAILABLE", "ASR timed out") from exc
            raise


def align_fallback(text, duration, *, output_start=0, max_duration=None):
    require(isinstance(text, str), "Finalized script text required")
    size = seconds_to_us(duration)
    offset = seconds_to_us(output_start)
    require(size > 0, "Audio duration must be positive")
    if max_duration is not None:
        require(size <= seconds_to_us(max_duration), "Voice audio exceeds its clip", "QUALITY_BLOCKED")
    lines = []
    for clause in re.findall(r"[^\n。！？!?；;，,]+[。！？!?；;，,]*", text):
        clause = clause.strip()
        lines.extend(clause[i:i + 25] for i in range(0, len(clause), 25))
    lines = [line for line in lines if speech_char_count(line)]
    weights = [speech_char_count(line) for line in lines]
    total = sum(weights)
    result, elapsed, start = [], 0, offset
    for line, weight in zip(lines, weights):
        elapsed += weight
        end = offset + size * elapsed // total
        require(end > start, "Audio duration cannot accommodate subtitle cues", "QUALITY_BLOCKED")
        result.append({"start": start / US, "end": end / US, "text": line,
                       "confidence": 0.35, "needsReview": True, "timingSource": "durationWeighted"})
        start = end
    return result



def normalized(text):
    return "".join(char.lower() for char in text if char.isalnum())


def sync_review(cues, asr_cues, output_start, anchored_cues=None):
    """Measure the coarse timeline against exact ASR anchors or segment matches."""
    remaining = iter(asr_cues)
    errors = []
    matched = 0
    for index, cue in enumerate(cues):
        asr = next(remaining, None)
        anchored = anchored_cues[index] if anchored_cues else cue
        if anchored.get("timingSource") in ("asrAnchor", "forcedAsr"):
            reference = anchored
        elif asr is not None and normalized(cue["text"]) == normalized(asr["text"]):
            reference = {key: asr[key] + output_start for key in ("start", "end")}
        else:
            continue
        matched += 1
        boundaries = [round(abs(cue[key] - reference[key]) * 1000, 3) for key in ("start", "end")]
        errors.extend(boundaries)
        target = anchored_cues if anchored_cues is not None else cues
        target[index] = anchored | {"asrBoundaryErrorsMs": boundaries}
    errors.sort()
    return {
        "matchedCueCount": matched, "unmatchedCueCount": len(cues) - matched,
        "p95Ms": errors[math.ceil(len(errors) * 0.95) - 1] if errors else None,
        "maxErrorMs": errors[-1] if errors else None,
        "hardThresholdExceeded": bool(errors and errors[-1] > 300),
        "requiresManualReview": True, "reference": "durationWeightedBaseline",
    }


def forced_sync_review(review, cues, transcription, offset, anchored):
    baseline_max = review["maxErrorMs"]
    baseline_p95 = review["p95Ms"]
    fully_anchored = bool(cues) and anchored == len(cues)
    errors = []
    if fully_anchored:
        # Word-derived anchors agree by construction. Cross-check exact,
        # unambiguous ASR segment matches when their boundaries are available.
        asr_by_text = {}
        for segment in transcription:
            asr_by_text.setdefault(normalized(segment["text"]), []).append(segment)
        for cue in cues:
            matches = asr_by_text.get(normalized(cue["text"]), [])
            if len(matches) == 1:
                errors.extend(round(abs(cue[key] - (matches[0][key] + offset)) * 1000, 3)
                              for key in ("start", "end"))
    errors.sort()
    max_error = max(errors, default=0) if fully_anchored else None
    return review | {
        "baselineMaxErrorMs": baseline_max,
        "baselineP95Ms": baseline_p95,
        "baselineWarning": baseline_max is not None and baseline_max > 300,
        "maxErrorMs": max_error,
        "p95Ms": errors[math.ceil(len(errors) * 0.95) - 1] if errors else max_error,
        "hardThresholdExceeded": (not fully_anchored or max_error > 300),
        "reference": "asrAnchors",
    }


def anchor_to_asr(cues, transcription, offset, duration, *, forced=False):
    """Map finalized text to monotonic ASR word boundaries."""
    chars, bounds, probabilities = [], [], []
    for segment in transcription:
        for word in segment.get("words") or [segment]:
            text = normalized(word["text"])
            if not text:
                continue
            start, end = word["start"], word["end"]
            if not 0 <= start < end <= duration or (bounds and start < bounds[-1][1]):
                continue
            chars.extend(text)
            probabilities.extend([word.get("probability", 0.8)] * len(text))
            bounds.extend((start + (end - start) * i / len(text),
                           start + (end - start) * (i + 1) / len(text)) for i in range(len(text)))
    texts = [normalized(cue["text"]) for cue in cues]
    matcher = SequenceMatcher(None, "".join(texts), "".join(chars), autojunk=False)
    mapping = {i + n: j + n for i, j, size in matcher.get_matching_blocks() for n in range(size)}
    replacements = {
        i + n: j + n
        for tag, i, end_i, j, end_j in matcher.get_opcodes()
        if forced and tag == "replace" and 0 < end_i - i == end_j - j <= 2
        for n in range(end_i - i)
    }
    anchors = {}
    cursor = 0
    for i, text in enumerate(texts):
        positions = range(cursor, cursor + len(text))
        indices = [mapping.get(n) for n in positions]
        cursor += len(text)
        matched = [index for index in indices if index is not None]
        if not matched:
            continue
        first, last = indices[0], indices[-1]
        coverage = len(matched) / len(indices)
        confidence = 0.8
        source = "asrAnchor"
        if forced:
            # Recover short edge substitutions only when adjacent ASR words
            # give a local boundary for the otherwise well-matched cue.
            first = replacements.get(positions.start) if first is None else first
            last = replacements.get(positions.stop - 1) if last is None else last
            if first is None or last is None:
                continue
            if (bounds[matched[0]][0] - bounds[first][0] > 0.6
                    or bounds[last][1] - bounds[matched[-1]][1] > 0.6):
                continue
            coverage = min(coverage, len(matched) / (last - first + 1))
            confidence = min(0.9, sum(probabilities[j] for j in matched) / len(matched)) * coverage
            if confidence < 0.5 or coverage < 2 / 3 or (coverage < 1 and len(matched) < 3):
                continue
            source = "forcedAsr"
        elif first is None or last is None or coverage != 1 or last - first + 1 != len(indices):
            continue
        start = round(bounds[first][0] + offset, 6)
        end = round(bounds[last][1] + offset, 6)
        if end - start >= 0.001:
            anchors[i] = cues[i] | {"start": start, "end": end, "confidence": round(confidence, 3),
                                    "timingSource": source}

    # Leave enough room for any unrecognized finalized lines between anchors.
    # If that is not possible, retain the original timeline for review.
    fitted, previous, left = [], -1, offset
    for index, anchor in [*anchors.items(), (len(cues), None)]:
        right = anchor["start"] if anchor else offset + duration
        gap = cues[previous + 1:index]
        if right < left or right - left + 1e-9 < len(gap) * 0.002:
            return 0
        if gap:
            weights = [speech_char_count(cue["text"]) for cue in gap]
            available = right - left - len(gap) * 0.002
            total = sum(weights)
            for cue, weight in zip(gap, weights):
                end = left + 0.002 + available * weight / total
                fitted.append(cue | {"start": round(left, 6), "end": round(end, 6)})
                left = end
        if anchor:
            fitted.append(anchor)
            left = anchor["end"]
        previous = index
    if anchors:
        cues[:] = fitted
    return len(anchors)



def align_segment(media, payload, *, provider=None, cancel_event=None):
    require(payload.get("confirmed") is True, "Confirmed original script required", "INVALID_TRANSITION")
    path = payload.get("audioPath")
    duration = payload.get("audioDuration")
    if path:
        info = media.probe(path, cancel_event)
        require(info["hasAudio"] and not info["hasVideo"], "Narration audio required", "INVALID_MEDIA")
        duration = info["duration"]
    offset = payload.get("outputStart", 0)
    limit = payload.get("clipDuration")
    speed = 1
    if "edl" in payload:
        from ..media.edl import from_request

        edl = from_request(payload["edl"])
        source_start = payload["sourceStart"]
        offset = source_to_output(edl, source_start)
        require(offset is not None, "Subtitle clip start is removed")
        clip = next(c for c in edl["clips"] if c["srcIn"] <= source_start < c["srcOut"])
        speed = clip["speed"]
        if duration is not None:
            duration = seconds_to_us(duration) / US / speed
        remaining = clip["outputOut"] - offset
        limit = remaining if limit is None else min(remaining, limit)
    cues = align_fallback(payload["text"], duration, output_start=offset, max_duration=limit)
    transcription = None
    review = None
    anchored = 0
    requested_asr = payload.get("checkAsr")
    forced = payload.get("alignment") == "forced"
    automatic_asr = (requested_asr is None and path and provider
                     and (forced or provider.ready()))
    fallback_code = None
    if requested_asr is True or automatic_asr:
        require(path and provider, "ASR requires local model and narration audio", "MODEL_MISSING")
        try:
            transcription = provider.transcribe(local_file(path), cancel_event)
        except SidecarError as exc:
            if requested_asr is True or exc.code not in (
                "MODEL_MISSING", "MEMORY_INSUFFICIENT", "INFERENCE_UNAVAILABLE",
            ):
                raise
            fallback_code = exc.code
    if transcription is not None:
        if speed != 1:
            transcription = [cue | {"start": cue["start"] / speed, "end": cue["end"] / speed,
                                    "words": [word | {"start": word["start"] / speed,
                                                      "end": word["end"] / speed}
                                              for word in cue.get("words", [])]}
                             for cue in transcription]
        baseline = cues.copy()
        anchored = anchor_to_asr(cues, transcription, offset, duration, forced=forced)
        review = sync_review(baseline, transcription, offset, anchored_cues=cues)
        if forced:
            review = forced_sync_review(review, cues, transcription, offset, anchored)
        review["anchoredCueCount"] = anchored
        transcription = [cue | {"start": round(cue["start"] + offset, 6),
                                "end": round(cue["end"] + offset, 6),
                                **({"words": [word | {
                                    "start": round(word["start"] + offset, 6),
                                    "end": round(word["end"] + offset, 6),
                                } for word in cue["words"]]} if "words" in cue else {})}
                         for cue in transcription]
    alignment = ("forced" if forced else "asrAnchored") if anchored else "durationWeighted"
    result = {"cues": cues, "alignment": alignment, "needsReview": True,
              "asrCues": transcription, "syncReview": review,
              **({"asrFallbackCode": fallback_code} if fallback_code else {})}
    if forced:
        for cue in cues:
            cue.update({key + "Ms": _milliseconds(cue[key]) for key in ("start", "end")})
        result["forcedAlignment"] = {"anchoredCueCount": anchored,
                                     "fallbackCueCount": len(cues) - anchored}
    return result


def remap_cues(cues, edl):
    result = [{**cue, "start": start, "end": end, "needsReview":
               cue.get("needsReview", False) or start != cue["start"] or end != cue["end"]}
              for cue in cues for start, end in map_interval(edl, cue["start"], cue["end"])]
    return sorted(result, key=lambda cue: cue["start"])


def _milliseconds(timestamp):
    return (seconds_to_us(timestamp) + 500) // 1000


def _timecode(milliseconds):
    secs, millis = divmod(milliseconds, 1000)
    mins, sec = divmod(secs, 60)
    hour, minute = divmod(mins, 60)
    return f"{hour:02}:{minute:02}:{sec:02},{millis:03}"


def srt(cues, *, max_duration=None):
    blocks = []
    last_end = 0
    for index, cue in enumerate(cues, 1):
        start, end = (_milliseconds(cue[key]) for key in ("start", "end"))
        require(last_end <= start < end, "Subtitle cues overlap or have no duration", "QUALITY_BLOCKED")
        if max_duration is not None:
            require(seconds_to_us(cue["end"]) <= seconds_to_us(max_duration),
                    "Subtitle exceeds output duration", "QUALITY_BLOCKED")
        text = "\n".join(line.strip() for line in cue["text"].splitlines() if line.strip())
        require(text, "Subtitle text is empty")
        blocks.append(f"{index}\n{_timecode(start)} --> {_timecode(end)}\n{text}\n")
        last_end = end
    return "\n".join(blocks)
