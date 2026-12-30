"""Extract aggregate style statistics from local reference videos."""

import os
import re
from pathlib import Path

from ..contracts import number
from ..errors import SidecarError, require
from ..lifecycle import task_scratch
from ..media.edl import interval_union
from ..runner import check_cancel
from .parallel import concurrency, ordered_analysis
from .script import speech_char_count

SCENE_THRESHOLD = 0.30
FALLBACK_CODES = {"MODEL_MISSING", "INFERENCE_UNAVAILABLE", "MEMORY_INSUFFICIENT"}


def _video_stats(media, path, info, threshold, cancel):
    # Downscale for scene scoring, retaining the original frame cadence.
    cuts = 0

    def count_cut(line):
        nonlocal cuts
        if line.startswith("lavfi.scene_score="):
            cuts += 1

    media.ffmpeg([
        "-xerror", "-progress", "pipe:1", *media.local_input(path), "-map", f"0:{info['videoStreamIndex']}", "-an", "-vf",
        f"scale=160:-2,select='gt(scene,{threshold})',"
        "metadata=mode=print:key=lavfi.scene_score:file=-",
        "-f", "null", "-",
    ], on_line=count_cut, cancel_event=cancel)
    return cuts


def _active_audio(media, path, duration, silence_db, silence_sec, cancel):
    silence = 0
    start = None

    def accumulate_silence(line):
        nonlocal start, silence
        if line.startswith("lavfi.silence_start="):
            start = float(line.split("=", 1)[1])
        elif line.startswith("lavfi.silence_end=") and start is not None:
            end = min(duration, float(line.split("=", 1)[1]))
            silence += max(0, end - max(0, start))
            start = None

    media.ffmpeg([
        "-xerror", "-progress", "pipe:1", *media.local_input(path), "-map", "0:a:0", "-vn", "-af",
        f"aresample=16000:first_pts=0,apad=whole_dur={duration},atrim=duration={duration},"
        f"silencedetect=noise={silence_db}dB:duration={silence_sec},ametadata=mode=print:file=-",
        "-f", "null", "-",
    ], on_line=accumulate_silence, cancel_event=cancel)
    if start is not None:
        silence += max(0, duration - max(0, start))
    return max(0, duration - silence)


def _speech_stats(media, path, duration, provider, cancel):
    require(provider and provider.ready(), "Local ASR model or runtime is unavailable", "MODEL_MISSING")
    with task_scratch(media.config.work_dir) as work:
        audio = Path(work) / "reference.wav"
        media.ffmpeg([
            "-xerror", *media.local_input(path), "-map", "0:a:0", "-vn", "-ar", "16000", "-ac", "1",
            "-t", str(duration), str(audio),
        ], cancel_event=cancel)
        transcript = provider.transcribe(audio, cancel)
    chars = 0
    intervals = []
    for cue in transcript:
        count = speech_char_count(cue["text"])
        start, end = max(0, cue["start"]), min(duration, cue["end"])
        if count and start < end:
            chars += count
            intervals.append((start, end))
    return chars, sum(end - start for start, end in interval_union(intervals))


def _score(rate, ceiling):
    return round(min(100, 100 * rate / ceiling), 2)


def analyze_style(media, payload, *, provider=None, progress=None, cancel_event=None):
    paths = payload.get("videoPaths")
    require(isinstance(paths, list) and 1 <= len(paths) <= 10, "videoPaths must contain 1–10 paths")
    use_model = payload.get("useModel", True)
    allow_fallback = payload.get("allowFallback", True)
    require(type(use_model) is bool and type(allow_fallback) is bool,
            "useModel and allowFallback must be booleans")
    sample_text = payload.get("sampleText", "")
    require(isinstance(sample_text, str) and len(sample_text) <= 20000,
            "sampleText must contain at most 20000 characters")

    scene_threshold = number(payload.get("sceneThreshold", SCENE_THRESHOLD), 0, 1, "sceneThreshold")
    silence_db = number(payload.get("silenceDb", -40), -90, -1, "silenceDb")
    silence_sec = number(payload.get("silenceMinSec", 0.25), 0.01, 10, "silenceMinSec")
    def analyze(path, cancel, advance):
        info = media.probe(path, cancel)
        require(info["hasVideo"], "Reference must have a playable video stream", "INVALID_MEDIA")
        duration = info["duration"]
        cuts = _video_stats(media, path, info, scene_threshold, cancel)
        advance(0.25, "Detected reference scene cuts")
        active = (_active_audio(media, path, duration, silence_db, silence_sec, cancel)
                  if info["hasAudio"] else 0)
        advance(0.45, "Measured reference audio activity")
        chars, speech, fallback = None, None, None
        if use_model and active > 0:
            try:
                chars, speech = _speech_stats(media, path, duration, provider, cancel)
            except SidecarError as exc:
                if not allow_fallback or exc.code not in FALLBACK_CODES:
                    raise
                fallback = exc.code
        video = {
            "durationSec": duration, "cutCount": cuts, "shotCount": cuts + 1,
            "avgShotDurationSec": duration / (cuts + 1), "hasAudioTrack": info["hasAudio"],
            "activeAudioSec": active, "speechSec": speech, "speechCharCount": chars,
            "speechCharsPerSec": chars / speech if speech else None,
            "speechDetected": bool(speech) if speech is not None else (False if not active else None),
            "speechEngine": "faster-whisper" if speech is not None else "missing",
        }
        advance(1, "Analyzed reference video")
        return video, fallback

    def report(fraction, message):
        progress("style", fraction * 99, message)

    workers = concurrency("DOCUVIDEO_STYLE_CONCURRENCY", 2)
    if use_model and os.environ.get("DOCUVIDEO_ASR_PERSISTENT", "1") == "0":
        workers = 1
    analyzed = ordered_analysis(
        paths, workers, analyze, cancel_event=cancel_event,
        report=report if progress else None,
    )
    videos = [video for video, _ in analyzed]
    fallback_codes = {fallback for _, fallback in analyzed if fallback}

    check_cancel(cancel_event)
    total = sum(video["durationSec"] for video in videos)
    cut_count = sum(video["cutCount"] for video in videos)
    shot_count = sum(video["shotCount"] for video in videos)
    active = sum(video["activeAudioSec"] for video in videos)
    asr_videos = [video for video in videos if video["speechSec"] is not None]
    reviewed = sum(video["durationSec"] for video in asr_videos)
    evaluated = reviewed + sum(video["durationSec"] for video in videos if not video["activeAudioSec"])
    speech = sum(video["speechSec"] for video in asr_videos)
    chars = sum(video["speechCharCount"] for video in asr_videos)
    speech_rate = chars / speech if speech else None
    shot_score = _score(cut_count / total, 1)
    speech_score = _score(speech_rate, 8) if speech_rate is not None else None
    notes = [
        "画面切点与音频活动由 FFmpeg 启发式估计。得分表示节奏或活动强度。",
        "ASR 只估计语音，包含对白。当前没有音乐、环境声或解说角色分类器，这三项占比为 null。",
    ]
    if not asr_videos:
        notes.append("本次使用离线启发式，语音统计缺失或参考片无可检测音频。")
    if fallback_codes:
        notes.append("部分音轨的本地 ASR 不可用，已回退到音频活动统计。")

    lengths = [count for sentence in re.split(r"[。！？.!?；;\n]+", sample_text)
               if (count := speech_char_count(sentence))]
    sample_stats = {"charCount": sum(lengths), "sentenceCount": len(lengths),
                    "avgSentenceChars": sum(lengths) / len(lengths) if lengths else None}
    return {"styleProfile": {
        "engine": "ffmpeg-heuristic+faster-whisper" if asr_videos else "ffmpeg-heuristic",
        "scores": {"pacing": round((shot_score + speech_score) / 2, 2)
                   if speech_score is not None else shot_score,
                   "speechPacing": speech_score, "shotPacing": shot_score,
                   "audioStyle": _score(active / total, 1)},
        "features": {
            "durationSec": total, "cutCount": cut_count, "shotCount": shot_count,
            "avgShotDurationSec": total / shot_count, "activeAudioRatio": active / total,
            "silenceRatio": 1 - active / total, "speechCharsPerSec": speech_rate,
            "speechRatio": min(1, speech / evaluated) if evaluated else None,
            "speechCoverageRatio": evaluated / total,
            "unclassifiedActiveAudioRatio": max(
                0, active - sum(min(v["activeAudioSec"], v["speechSec"]) for v in asr_videos)
            ) / total,
            "narrationRatio": None, "ambientRatio": None, "musicRatio": None,
            "subtitles": "missing", "visualStyle": "missing", "sceneThreshold": scene_threshold,
            "silenceDb": silence_db, "silenceMinSec": silence_sec,
            "sampleTextStats": sample_stats if "sampleText" in payload else None,
            "videos": videos,
        },
        "confidence": round(0.55 + 0.20 * reviewed / total, 2),
        "fallbackCodes": sorted(fallback_codes), "notes": notes,
    }}
