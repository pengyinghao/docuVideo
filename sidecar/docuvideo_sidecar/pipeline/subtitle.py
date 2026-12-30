from hashlib import sha256
import json
import math
import os
import shutil
import sys
import wave
from importlib.util import find_spec
import re
from pathlib import Path
from typing import Protocol

from .. import models
from ..contracts import US, local_file, seconds_to_us
from ..errors import SidecarError, require
from ..model_worker import asr_worker
from ..media.edl import from_request, map_interval, source_to_output
from ..runner import CommandFailed, ProcessRunner, check_cancel
from .cache import ByteCache, file_revision, runtime_revision
from .ingest import fingerprint
from .providers import provider_error
from .script import speech_char_count
from .subtitle_layout import cue_texts, recover_boundaries, refine_boundaries, silence_intervals, subtitle_lines
from .subtitle_match import align_tokens, match_text, word_bounds


class SubtitleProvider(Protocol):
    def transcribe(self, path: Path, cancel_event=None) -> list[dict]: ...


ASR_CORE_FILES = ("model.bin", "config.json", "tokenizer.json")
ASR_FILES = (*ASR_CORE_FILES, "vocabulary.txt")
ASR_VOCABULARIES = ("vocabulary.txt", "vocabulary.json")
ASR_PREPROCESSOR = "preprocessor_config.json"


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
    return bool(model and all((model / name).is_file() for name in ASR_CORE_FILES)
                and any((model / name).is_file() for name in ASR_VOCABULARIES))


def whisper_revisions(model):
    optional = (*ASR_VOCABULARIES, ASR_PREPROCESSOR)
    return tuple(file_revision(model / name) for name in (
        *ASR_CORE_FILES, *(name for name in optional if (model / name).is_file()),
    ))


def asr_timeout(audio):
    try:
        with wave.open(str(audio), "rb") as pcm:
            duration = pcm.getnframes() / pcm.getframerate()
    except (wave.Error, EOFError, OSError):
        duration = 0
    return max(240, duration * 1.5)


class FasterWhisperProvider:
    def __init__(self, model_path, model="", python="", *, reset_context=False, cache=None,
                 models_dir=None):
        self.path = model_path
        self.model = model
        self.python = python or sys.executable
        self.reset_context = reset_context
        self.cache = cache if cache is not None else ByteCache(8 * 1024 * 1024)
        self.models_dir = models.models_root(models_dir)

    @property
    def model_path(self):
        return whisper_model_path(self.path, self.model)

    def managed_model(self, path):
        if path is None:
            return None
        return next((entry for entry in models.manifest() if entry["role"] == "asr"
                     and path.absolute() == (self.models_dir / entry["files"][0]["path"]).parent),
                    None)

    def files_present(self, path):
        if not whisper_files_present(path):
            return False
        entry = self.managed_model(path)
        return entry is None or all((self.models_dir / asset["path"]).is_file()
                                    for asset in models.all_files(entry))

    def ready(self):
        if not self.files_present(self.model_path):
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
        check_cancel(cancel_event)
        model, audio = self.model_path, local_file(path)
        require(self.files_present(model), "Download the faster-whisper model and install the local ASR runtime",
                "MODEL_MISSING")
        interpreter = shutil.which(self.python)
        require(interpreter, "ASR runtime unavailable", "MODEL_MISSING")
        try:
            revisions = whisper_revisions(model)
            audio_revision = file_revision(audio)
            runtime = runtime_revision(interpreter, "faster_whisper")
            key = (fingerprint(audio, cancel_event), revisions, runtime, self.reset_context)
            data = self.cache.get(key)
            if data is not None and file_revision(audio) == audio_revision:
                check_cancel(cancel_event)
                return json.loads(data)
            require(self.ready(), "Download the faster-whisper model and install the local ASR runtime",
                    "MODEL_MISSING")
            command = [self.python, "-B", "-m", "docuvideo_sidecar.asr_worker", str(model.resolve()), str(audio)]
            env = os.environ | {"HF_HUB_OFFLINE": "1", "HF_HOME": str(self.models_dir / "asr/.hf")}
            timeout = asr_timeout(audio)
            if os.environ.get("DOCUVIDEO_ASR_PERSISTENT", "1") != "0":
                result = asr_worker.request(
                    [*command[:-1], "--serve"], (revisions, runtime, env["HF_HOME"]),
                    [str(audio), self.reset_context], timeout=timeout, cancel_event=cancel_event, env=env,
                )
                data = json.dumps(result, ensure_ascii=False).encode()
            else:
                if self.reset_context:
                    command.append("--reset-context")
                data = ProcessRunner()(command, timeout=timeout, cancel_event=cancel_event,
                                       missing_code="MODEL_MISSING", env=env)
                result = json.loads(data)
            if file_revision(audio) == audio_revision and revisions == whisper_revisions(model):
                self.cache.put(key, data, cancel_event)
            return result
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
    for line, line_break in cue_texts(text):
        if speech_char_count(line):
            lines.append((line, line_break))
        elif lines:
            previous, line_break = lines[-1]
            lines[-1] = (previous + line, line_break)
    weights = [speech_char_count(line) for line, _ in lines]
    total = sum(weights)
    require(size >= len(lines) * 1000, "Audio duration cannot accommodate subtitle cues", "QUALITY_BLOCKED")
    result, elapsed, start = [], 0, offset
    for (line, line_break), weight in zip(lines, weights):
        elapsed += weight
        end = offset + size * elapsed // total
        require(_milliseconds(end / US) > _milliseconds(start / US),
                "Audio duration cannot accommodate subtitle cues", "QUALITY_BLOCKED")
        result.append({"start": start / US, "end": end / US, "text": line,
                       "confidence": 0.35, "needsReview": True, "timingSource": "durationWeighted",
                       **({"lineBreak": line_break} if line_break is not None else {})})
        start = end
    return result



def normalized(text):
    return "".join(char.lower() for char in text if char.isalnum())


def sync_review(baseline, cues, transcription, offset, anchored):
    coarse_errors = []
    for nominal, cue in zip(baseline, cues):
        if cue["timingSource"] == "durationWeighted":
            continue
        boundaries = [round(abs(nominal[key] - cue[key]) * 1000, 3) for key in ("start", "end")]
        cue["asrBoundaryErrorsMs"] = boundaries
        coarse_errors.extend(boundaries)
    coarse_errors.sort()
    baseline_max = coarse_errors[-1] if coarse_errors else None
    baseline_p95 = coarse_errors[math.ceil(len(coarse_errors) * .95) - 1] if coarse_errors else None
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
    trusted = fully_anchored and all(cue["confidence"] >= .6 and not cue.get("partialAnchor") for cue in cues)
    max_error = max(errors, default=0) if trusted else None
    return {
        "matchedCueCount": anchored,
        "unmatchedCueCount": len(cues) - anchored,
        "anchoredCueCount": anchored,
        "segmentComparisonCount": len(errors) // 2,
        "requiresManualReview": True,
        "crossSegment": False,
        "overlap": False,
        "baselineMaxErrorMs": baseline_max,
        "baselineP95Ms": baseline_p95,
        "baselineWarning": baseline_max is not None and baseline_max > 300,
        "maxErrorMs": max_error,
        "p95Ms": errors[math.ceil(len(errors) * 0.95) - 1] if errors and trusted else max_error,
        "hardThresholdExceeded": not trusted or max_error > 300,
        "reference": "asrAnchors",
    }


def anchor_to_asr(cues, transcription, offset, duration, *, forced=False, cancel_event=None, partial=None):
    """Map finalized text to monotonic ASR word boundaries."""
    chars, bounds, probabilities = word_bounds(transcription, duration)
    texts = [match_text(cue["text"]) for cue in cues]
    mapping = align_tokens("".join(texts), chars, probabilities, cancel_event)
    anchors = {}
    cursor = 0
    for i, text in enumerate(texts):
        pairs = [mapping.get(n) for n in range(cursor, cursor + len(text))]
        cursor += len(text)
        evidence = [pair for pair in pairs if pair is not None and pair[1] != 5]
        if partial is not None and len(evidence) >= min(3, len(text)):
            evidence_start, evidence_end = evidence[0][0], evidence[-1][0]
            if (len(evidence) >= max(3, len(text) * .35)
                    and evidence_end - evidence_start <= len(text) + 2
                    and sum(probabilities[j] for j, _ in evidence) >= .65 * len(evidence)):
                mapped = [pair[0] for pair in pairs if pair is not None]
                partial[i] = (bounds[mapped[0]][0] + offset, bounds[mapped[-1]][1] + offset,
                              bounds[evidence_start][0] + offset, bounds[evidence_end][1] + offset)
        if not evidence or not pairs[0] or not pairs[-1]:
            continue
        first, last = pairs[0][0], pairs[-1][0]
        coverage = len(evidence) / max(len(text), last - first + 1)
        confidence = min(.96, sum(probabilities[j] * (1 if kind == 3 else .88)
                                  for j, kind in evidence) / len(evidence)) * coverage
        if coverage < 2 / 3 or confidence < .5 or (coverage < 1 and len(evidence) < 2):
            continue
        if (bounds[evidence[0][0]][0] - bounds[first][0] > .55
                or bounds[last][1] - bounds[evidence[-1][0]][1] > .55):
            continue
        start = round(bounds[first][0] + offset, 6)
        end = round(bounds[last][1] + offset, 6)
        if end - start >= .001 and end - start <= max(1.5, len(text) * .75):
            anchors[i] = cues[i] | {"start": start, "end": end, "confidence": round(confidence, 3),
                                    "needsReview": confidence < .7,
                                    "timingSource": "forcedAsr" if forced else "asrAnchor"}

    # Discard the weaker adjacent anchor when there is no display space for
    # intervening unrecognized text. Keep the independently supported regions.
    accepted = []
    for index, anchor in [*anchors.items(), (len(cues), None)]:
        right = anchor["start"] if anchor else offset + duration
        while accepted:
            prev_index, prev_anchor = accepted[-1]
            required = .002 * (index - prev_index - 1)
            if right >= prev_anchor["end"] + required:
                break
            if anchor and anchor["confidence"] <= prev_anchor["confidence"]:
                break
            accepted.pop()
        prev_index, prev_anchor = accepted[-1] if accepted else (-1, {"end": offset})
        if anchor and right >= prev_anchor["end"] + .002 * (index - prev_index - 1):
            accepted.append((index, anchor))
    anchors = dict(accepted)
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



def align_segment(media, payload, *, provider=None, cancel_event=None, cache=None):
    require(payload.get("confirmed") is True, "Confirmed original script required", "INVALID_TRANSITION")
    path = payload.get("audioPath")
    duration = payload.get("audioDuration")
    audio_revision = None
    if path:
        if cache is not None:
            audio_revision = file_revision(local_file(path))
        info = media.probe(path, cancel_event)
        require(info["hasAudio"] and not info["hasVideo"], "Narration audio required", "INVALID_MEDIA")
        duration = info["duration"]
    offset = payload.get("outputStart", 0)
    limit = payload.get("clipDuration")
    speed = 1
    source_duration = duration
    if "edl" in payload:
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
        key, cached = None, None
        if cache is not None and path:
            key = (fingerprint(path, cancel_event), sha256(payload["text"].encode()).hexdigest(),
                   sha256(json.dumps(transcription, ensure_ascii=False, sort_keys=True).encode()).hexdigest(),
                   speed, source_duration, duration, offset, limit, forced)
            if file_revision(local_file(path)) == audio_revision:
                cached = cache.get(key)
        if cached is not None:
            check_cancel(cancel_event)
            cues, anchored = json.loads(cached)
        else:
            partial = {}
            anchored = anchor_to_asr(cues, transcription, offset, duration, forced=forced,
                                     cancel_event=cancel_event, partial=partial)
            if anchored and path:
                intervals = silence_intervals(media, path, source_duration, cancel_event)
                refine_boundaries(cues, intervals, offset, duration, speed)
                anchored += recover_boundaries(cues, intervals, partial, offset, speed, forced)
            if key is not None and file_revision(local_file(path)) == audio_revision:
                cache.put(key, json.dumps([cues, anchored], ensure_ascii=False).encode(), cancel_event)
        review = sync_review(baseline, cues, transcription, offset, anchored)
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
    for index, cue in enumerate(cues):
        display = cue["end"] - cue["start"]
        window_end = cues[index + 1]["start"] if index + 1 < len(cues) else offset + duration
        # A small hold can reach the display minimum inside confirmed silence.
        # Larger extensions would mask synchronization errors or other speech.
        minimum_end = round(cue["start"] + .6, 6)
        if .56 <= display < .6 and minimum_end <= window_end and "end" in cue.get("acousticBoundaries", ()):
            cue["end"] = minimum_end
        cue.update({key + "Ms": _milliseconds(cue[key]) for key in ("start", "end")})
        if _display_issues(cue, cue["endMs"] - cue["startMs"]):
            cue["displayWarning"] = True
    if forced:
        result["forcedAlignment"] = {"anchoredCueCount": anchored,
                                     "fallbackCueCount": len(cues) - anchored}
    return result


def remap_cues(cues, edl):
    result = [{**cue, "start": start, "end": end,
               "startMs": _milliseconds(start), "endMs": _milliseconds(end), "needsReview":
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


def _caption_lines(cue):
    text = cue["text"]
    line_break = cue.get("lineBreak")
    if type(line_break) is int and 0 < line_break < len(text):
        text = text[:line_break] + "\n" + text[line_break:]
    return [part.strip() for line in text.splitlines()
            for part in subtitle_lines(line) if part.strip()]


def _display_issues(cue, duration_ms, lines=None):
    issues = []
    if duration_ms < 600:
        issues.append("SHORT_DISPLAY")
    if speech_char_count(cue["text"]) * 1000 > 12 * duration_ms:
        issues.append("HIGH_READING_RATE")
    if len(_caption_lines(cue) if lines is None else lines) > 2:
        issues.append("TOO_MANY_LINES")
    return issues


def srt(cues, *, max_duration=None, display_warnings=None):
    blocks = []
    last_end = 0
    for index, cue in enumerate(cues, 1):
        start, end = (_milliseconds(cue[key]) for key in ("start", "end"))
        require(last_end <= start < end, "Subtitle cues overlap or have no duration", "QUALITY_BLOCKED")
        if max_duration is not None:
            require(seconds_to_us(cue["end"]) <= seconds_to_us(max_duration),
                    "Subtitle exceeds output duration", "QUALITY_BLOCKED")
        lines = _caption_lines(cue)
        require(lines, "Subtitle text is empty")
        if display_warnings is not None and (issues := _display_issues(cue, end - start, lines)):
            display_warnings.append({"cueIndex": index - 1, "startMs": start, "endMs": end,
                                     "lineCount": len(lines), "codes": issues})
        text = "\n".join(lines)
        blocks.append(f"{index}\n{_timecode(start)} --> {_timecode(end)}\n{text}\n")
        last_end = end
    return "\n".join(blocks)
