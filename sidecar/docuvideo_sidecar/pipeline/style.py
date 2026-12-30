"""Extract aggregate style statistics from local reference videos."""

import base64
import os
import re
import wave
from pathlib import Path
from time import monotonic

from ..contracts import MAX_REFERENCE_PATHS, number
from ..errors import SidecarError, require
from ..lifecycle import task_scratch
from ..media.edl import interval_union
from ..runner import check_cancel
from .parallel import concurrency, ordered_analysis, representatives
from .providers import infer_with_cancel
from .style_features import cover_pixels, edge_fade, editing, evidence, narration, validate_visual, visual_styles
from .script import speech_char_count

SCENE_THRESHOLD = 0.30
SPEECH_SAMPLE_SEC = 45
MODEL_SAMPLE_LIMIT = 6
BATCH_SPEECH_SECONDS = 60
BATCH_TIMEOUT = 120
MEDIA_PHASE_TIMEOUT = 60
VIDEO_TIMEOUT = 12
SCENE_WINDOW_SEC = 4
MEDIA_ERRORS = {
    "NOT_FOUND", "INVALID_MEDIA", "PROCESS_FAILED", "PROCESS_OUTPUT_LIMIT",
    "PROCESS_STALLED", "PROCESS_TIMEOUT",
}
FALLBACK_CODES = {"MODEL_MISSING", "INFERENCE_UNAVAILABLE", "MEMORY_INSUFFICIENT"}


class Deadline:
    def __init__(self, cancel, seconds, *, end=None):
        self.cancel = cancel
        self.end = monotonic() + seconds
        if end is not None:
            self.end = min(self.end, end)

    def is_set(self):
        return monotonic() >= self.end or (self.cancel is not None and self.cancel.is_set())


def _video_stats(media, path, info, threshold, cancel, *, window=None):
    duration = info["duration"] if window is None else window[1]
    seek = [] if window is None else ["-ss", str(window[0])]
    trim = "" if window is None else f"trim=duration={duration},"
    timestamps = []
    first, last = [], []
    timestamp = None

    def record(line):
        nonlocal timestamp
        if line.startswith("frame:"):
            match = re.search(r"pts_time:([\d.eE+-]+)", line)
            timestamp = float(match[1]) if match else None
        elif timestamp is not None:
            time = timestamp
            if line.startswith("lavfi.scene_score=") and 0 < time < duration:
                if float(line.split("=", 1)[1]) > threshold:
                    timestamps.append(time)
            elif line.startswith("lavfi.signalstats.YAVG="):
                sample = (time, float(line.split("=", 1)[1]))
                if time <= 2.1 and (not first or time - first[-1][0] >= 0.08):
                    first.append(sample)
                if time >= duration - 2.2 and (not last or time - last[-1][0] >= 0.08):
                    last.append(sample)

    media.ffmpeg([
        "-xerror", "-progress", "pipe:1", *seek, *media.local_input(path),
        "-map", f"0:{info['videoStreamIndex']}", "-an", "-vf",
        f"setpts=PTS-STARTPTS,{trim}scale=160:-2,select='gt(scene,{threshold})"
        f"+lte(t,2.1)+gte(t,{duration - 2.2})',signalstats,"
        "metadata=mode=print:file=-",
        "-f", "null", "-",
    ], on_line=record, cancel_event=cancel)
    return sorted(set(timestamps)), edge_fade(first), edge_fade(last, reverse=True)


def _cover_stats(media, path, info, cancel):
    first_frame = media.ffmpeg([
        "-xerror", *media.local_input(path), "-map", f"0:{info['videoStreamIndex']}",
        "-an", "-frames:v", "1", "-vf", "scale=32:32", "-c:v", "rawvideo",
        "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
    ], cancel_event=cancel)
    pixels = cover_pixels(first_frame)
    require(pixels is not None, "Reference has no decodable video frame", "INVALID_MEDIA")
    return pixels


def _visual_stats(media, path, duration, provider, cancel):
    times = [0, duration * 0.25, duration * 0.5, duration * 0.75]
    images = media.jpegs_at(path, times, cancel)
    result = infer_with_cancel(provider, "style", {"frames": [
        {"time": t, "jpegBase64": base64.b64encode(images[t]).decode("ascii")} for t in times
    ]}, cancel)
    observation = validate_visual(result)
    return observation | {"modelVersion": result.get("modelVersion")}, times


def _active_audio(media, path, duration, silence_db, silence_sec, cancel):
    silence = []
    start = None

    def accumulate_silence(line):
        nonlocal start
        if line.startswith("lavfi.silence_start="):
            start = float(line.split("=", 1)[1])
        elif line.startswith("lavfi.silence_end=") and start is not None:
            silence.append((max(0, start), min(duration, float(line.split("=", 1)[1]))))
            start = None

    media.ffmpeg([
        "-xerror", "-progress", "pipe:1", *media.local_input(path), "-map", "0:a:0", "-vn", "-af",
        f"aresample=16000:first_pts=0,apad=whole_dur={duration},atrim=duration={duration},"
        f"silencedetect=noise={silence_db}dB:duration={silence_sec},ametadata=mode=print:file=-",
        "-f", "null", "-",
    ], on_line=accumulate_silence, cancel_event=cancel)
    if start is not None:
        silence.append((max(0, start), duration))
    active, previous = [], 0
    for first, last in interval_union(silence):
        if first > previous:
            active.append((previous, first))
        previous = last
    if previous < duration:
        active.append((previous, duration))
    return active


def _sample_windows(duration, active, budget):
    if not budget or duration <= budget:
        return [(0, duration)]
    # Spread windows across the source timeline and move each towards audible
    # material in its stratum. Keep neighboring speech context around short bursts.
    count = min(6, max(3, int(budget / 8)))
    length = budget / count
    windows = []
    for index in range(count):
        first, last = duration * index / count, duration * (index + 1) / count
        midpoint = (first + last) / 2
        candidates = [(max(first, a), min(last, b)) for a, b in active if a < last and b > first]
        if not candidates:
            continue
        centers = [
            min(b - length / 2, max(a + length / 2, midpoint)) if b - a >= length else (a + b) / 2
            for a, b in candidates
        ]
        center = min(centers, key=lambda t: abs(t - midpoint))
        start = min(last - length, max(first, center - length / 2))
        windows.append((start, start + length))
    return windows


def _speech_stats(media, path, duration, windows, provider, cancel):
    require(provider and provider.ready(), "Local ASR model or runtime is unavailable", "MODEL_MISSING")
    with task_scratch(media.config.work_dir) as work:
        audio = Path(work) / "reference.wav"
        command = ["-xerror", *media.local_input(path)]
        full = windows == [(0, duration)]
        if full:
            command += ["-map", "0:a:0", "-t", str(duration)]
        else:
            branches = [f"[part{i}]" for i in range(len(windows))]
            outputs = [f"[clip{i}]" for i in range(len(windows))]
            filters = [
                f"[0:a:0]aresample=16000:first_pts=0,apad=whole_dur={duration},"
                f"asplit={len(windows)}{''.join(branches)}"
            ]
            for branch, output, (first, last) in zip(branches, outputs, windows):
                start = round(first * 16000)
                frames = int(round((last - first) * 16000, 8))
                filters.append(f"{branch}atrim=start_sample={start}:end_sample={start + frames},"
                               f"asetpts=N/SR/TB{output}")
            filters.append(f"{''.join(outputs)}concat=n={len(windows)}:v=0:a=1[sample]")
            command += ["-filter_complex", ";".join(filters), "-map", "[sample]"]
        media.ffmpeg([*command, "-vn", "-ar", "16000", "-ac", "1", str(audio)], cancel_event=cancel)
        with wave.open(str(audio), "rb") as pcm:
            sampled = min(duration, pcm.getnframes() / pcm.getframerate())
        transcript = provider.transcribe(audio, cancel)
    chars = 0
    intervals = []
    timed_cues = []
    for cue in transcript:
        count = speech_char_count(cue["text"])
        start, end = max(0, cue["start"]), min(sampled, cue["end"])
        if count and start < end:
            chars += count
            intervals.append((start, end))
            timed_cues.append((start, end, cue["text"], count))
    lengths, rates, pauses = [], [], []
    offset = 0
    for first, last in windows:
        length = round((last - first) * 16000) / 16000
        local = [(start, end, text, count) for start, end, text, count in timed_cues
                 if offset <= start < end <= offset + length + 1e-8]
        for start, end, text, count in local:
            lengths.extend(_sentence_lengths(text))
            rates.append(count / (end - start))
        merged = interval_union((start, end) for start, end, _, _ in local)
        for (_, left), (right, _) in zip(merged, merged[1:]):
            if right - left >= 0.25:
                pauses.append({"startSec": first + left - offset, "endSec": first + right - offset,
                               "durationSec": right - left})
        offset += length
    return (chars, sum(end - start for start, end in interval_union(intervals)), sampled,
            lengths, rates, pauses)


def _sentence_lengths(text):
    return [count for sentence in re.split(r"[。！？.!?；;\n]+", text)
            if (count := speech_char_count(sentence))]


def _score(rate, ceiling):
    return round(min(100, 100 * rate / ceiling), 2)


def analyze_style(media, payload, *, provider=None, visual_provider=None, progress=None, cancel_event=None):
    paths = payload.get("videoPaths")
    require(isinstance(paths, list) and 1 <= len(paths) <= MAX_REFERENCE_PATHS,
            f"videoPaths must contain 1–{MAX_REFERENCE_PATHS} paths")
    batch = len(paths) > MODEL_SAMPLE_LIMIT
    deadline = Deadline(cancel_event, BATCH_TIMEOUT) if batch else cancel_event
    media_deadline = Deadline(cancel_event, MEDIA_PHASE_TIMEOUT) if batch else None
    use_model = payload.get("useModel", True)
    allow_fallback = payload.get("allowFallback", True)
    require(type(use_model) is bool and type(allow_fallback) is bool,
            "useModel and allowFallback must be booleans")
    use_visual_model = payload.get("useVisualModel", True)
    require(type(use_visual_model) is bool, "useVisualModel must be boolean")
    if not use_model or not use_visual_model:
        visual_provider = None
    sample_text = payload.get("sampleText", "")
    require(isinstance(sample_text, str) and len(sample_text) <= 20000,
            "sampleText must contain at most 20000 characters")

    scene_threshold = number(payload.get("sceneThreshold", SCENE_THRESHOLD), 0, 1, "sceneThreshold")
    silence_db = number(payload.get("silenceDb", -40), -90, -1, "silenceDb")
    silence_sec = number(payload.get("silenceMinSec", 0.25), 0.01, 10, "silenceMinSec")
    sample_budget = number(payload.get("speechSampleSec", SPEECH_SAMPLE_SEC),
                           0, 3600, "speechSampleSec")
    require(sample_budget == 0 or sample_budget >= 1, "speechSampleSec must be 0 or at least 1")
    full_asr = payload.get("fullAsr", False)
    require(type(full_asr) is bool, "fullAsr must be a boolean")
    if full_asr:
        sample_budget = 0

    def measure(path, stopped, advance):
        cancel = (Deadline(stopped, VIDEO_TIMEOUT, end=media_deadline.end)
                  if batch else stopped)
        try:
            check_cancel(cancel)
            info = media.probe(path, cancel)
            require(info["hasVideo"], "Reference must have a playable video stream", "INVALID_MEDIA")
            duration = info["duration"]
            if batch and duration > 3 * SCENE_WINDOW_SEC:
                starts = [0, (duration - SCENE_WINDOW_SEC) / 2, duration - SCENE_WINDOW_SEC]
                windows = [(start, SCENE_WINDOW_SEC) for start in starts]
                scenes = [_video_stats(media, path, info, scene_threshold, cancel, window=window)
                          for window in windows]
            else:
                windows = [(0, duration)]
                scenes = [_video_stats(media, path, info, scene_threshold, cancel)]
            cuts = sum(len(timestamps) for timestamps, _, _ in scenes)
            shots = []
            for (_, length), (timestamps, _, _) in zip(windows, scenes):
                boundaries = [0, *timestamps, length]
                shots.extend(end - start for start, end in zip(boundaries, boundaries[1:]))
            fade_in, fade_out = scenes[0][1], scenes[-1][2]
            pixels = _cover_stats(media, path, info, cancel)
            activity = (_active_audio(media, path, duration, silence_db, silence_sec, cancel)
                        if info["hasAudio"] else [])
        except SidecarError as exc:
            check_cancel(stopped)
            timed_out = exc.code == "CANCELLED" and batch and cancel.is_set()
            if not timed_out and exc.code not in MEDIA_ERRORS:
                raise
            result = None, {"path": path, "code": "PROCESS_TIMEOUT" if timed_out else exc.code}
        except OSError:
            result = None, {"path": path, "code": "PROCESS_FAILED"}
        else:
            result = (info, cuts, shots, fade_in, fade_out, pixels, activity), None
        advance(1, "Measured reference video and audio activity")
        return result

    def report(fraction, message):
        progress("style", fraction, message)

    workers = concurrency("DOCUVIDEO_STYLE_CONCURRENCY", 2)
    measured = ordered_analysis(
        paths, workers, measure, cancel_event=cancel_event,
        report=(lambda fraction, message: report(fraction * 65, message)) if progress else None,
    )
    entries = [(index, path, values) for index, (path, (values, _)) in
               enumerate(zip(paths, measured)) if values is not None]
    skipped = [error for _, error in measured if error is not None]
    if not entries:
        code = skipped[0]["code"] if len(paths) == 1 else "BAD_REQUEST"
        raise SidecarError(code, "No usable reference videos", {"skippedVideos": skipped})

    def select_indices(candidates):
        if batch:
            distinct = {}
            for index, path, _ in candidates:
                distinct.setdefault(Path(path).resolve(), index)
            return set(representatives(list(distinct.values()), MODEL_SAMPLE_LIMIT))
        return {index for index, _, _ in candidates}

    visual_indices = select_indices(entries) if visual_provider is not None else set()
    speech_indices = select_indices([entry for entry in entries if entry[2][-1]]) if use_model else set()
    if batch and speech_indices:
        per_video_budget = BATCH_SPEECH_SECONDS / len(speech_indices)
        sample_budget = min(sample_budget or per_video_budget, per_video_budget)

    def analyze(entry, cancel, advance):
        index, path, values = entry
        info, cuts, shots, fade_in, fade_out, pixels, activity = values
        duration = info["duration"]
        active = sum(last - first for first, last in activity)
        scene_sampled = 3 * SCENE_WINDOW_SEC if batch and duration > 3 * SCENE_WINDOW_SEC else duration
        chars, speech = None, None
        fallbacks = set()
        lengths, rates, pauses = [], [], []
        sampled, classified_active = 0, 0
        if index in speech_indices:
            try:
                check_cancel(deadline if batch else cancel)
                windows = _sample_windows(duration, activity, sample_budget)
                chars, speech, sampled, lengths, rates, pauses = _speech_stats(
                    media, path, duration, windows, provider, deadline if batch else cancel,
                )
                sampled_active = sum(
                    max(0, min(end, last) - max(start, first))
                    for start, end in windows for first, last in activity
                )
                classified_active = min(sampled_active, sampled, speech)
            except SidecarError as exc:
                check_cancel(cancel)
                code = "PROCESS_TIMEOUT" if batch and deadline.is_set() else exc.code
                if not allow_fallback or code not in FALLBACK_CODES | (MEDIA_ERRORS if batch else set()):
                    raise
                fallbacks.add(code)
        visual, times, visual_fallback = None, [], None
        if index in visual_indices:
            try:
                check_cancel(deadline if batch else cancel)
                visual, times = _visual_stats(media, path, duration, visual_provider, deadline if batch else cancel)
            except SidecarError as exc:
                check_cancel(cancel)
                visual_fallback = "PROCESS_TIMEOUT" if batch and deadline.is_set() else exc.code
                if not allow_fallback or visual_fallback not in FALLBACK_CODES | (
                    MEDIA_ERRORS if batch else {"INVALID_MEDIA"}
                ):
                    raise
                fallbacks.add(visual_fallback)
        subtitles, cover = visual_styles([visual] if visual else [], [pixels])
        video = {
            "durationSec": duration, "cutCount": cuts, "shotCount": len(shots), "sceneSampledSec": scene_sampled,
            "avgShotDurationSec": scene_sampled / len(shots), "hasAudioTrack": info["hasAudio"],
            "activeAudioSec": active, "speechSec": speech, "speechCharCount": chars,
            "speechCharsPerSec": chars / speech if speech else None,
            "speechSampledSec": sampled, "speechSampleRatio": sampled / duration,
            "speechDetected": bool(speech) if speech is not None else (False if not active else None),
            "styleDimensions": {
                "subtitleStyle": subtitles, "coverStyle": cover,
                "editingStyle": editing(shots, [fade_in], [fade_out]),
                "narrationStyle": narration(lengths, rates, pauses) | {
                    "pauseExamples": pauses[:20],
                },
                "visualModelVersion": visual["modelVersion"] if visual else None,
                "visualFrameTimesSec": times, "visualFallbackCode": visual_fallback,
            },
            "speechEngine": "faster-whisper" if speech is not None else "missing",
        }
        advance(1, "Analyzed reference video")
        measurements = (shots, fade_in, fade_out, lengths, rates, pauses, visual, pixels)
        return video, fallbacks, classified_active, measurements

    model_workers = workers
    if batch or visual_provider is not None or use_model and os.environ.get("DOCUVIDEO_ASR_PERSISTENT", "1") == "0":
        model_workers = 1
    analyzed = ordered_analysis(
        entries, model_workers, analyze, cancel_event=cancel_event,
        report=(lambda fraction, message: report(65 + fraction * 34, message)) if progress else None,
    )
    videos = [video for video, _, _, _ in analyzed]
    fallback_codes = set().union(*(fallbacks for _, fallbacks, _, _ in analyzed))
    unique = {}
    short_samples, long_samples = [], []
    for (index, path, _), (video, _, _, measurements) in zip(entries, analyzed):
        key = Path(path).resolve()
        unique.setdefault(key, measurements)
        if video["durationSec"] < 30:
            short_samples.append(index)
        elif video["durationSec"] > 90:
            long_samples.append(index)
    shots, fades_in, fades_out, sentence_lengths, rates, pauses, visuals, covers = zip(*unique.values())
    if batch:
        visuals = [measurements[6] for (index, _, _), (_, _, _, measurements)
                   in zip(entries, analyzed) if index in visual_indices]
        speech_measurements = [measurements for (index, _, _), (_, _, _, measurements)
                               in zip(entries, analyzed) if index in speech_indices]
        sentence_lengths, rates, pauses = ([values[i] for values in speech_measurements]
                                           for i in (3, 4, 5))
    subtitles, cover = visual_styles(list(visuals), covers)
    warnings = []
    if len(unique) < 3:
        warnings.append("FEWER_THAN_3_DISTINCT_REFERENCES")
    if short_samples:
        warnings.append("REFERENCE_SHORTER_THAN_30_SECONDS")
    if long_samples:
        warnings.append("REFERENCE_LONGER_THAN_90_SECONDS")

    check_cancel(cancel_event)
    total = sum(video["durationSec"] for video in videos)
    cut_count = sum(video["cutCount"] for video in videos)
    shot_count = sum(video["shotCount"] for video in videos)
    active = sum(video["activeAudioSec"] for video in videos)
    asr_videos = [video for video in videos if video["speechSec"] is not None]
    reviewed = sum(video["speechSampledSec"] for video in asr_videos)
    evaluated = reviewed + sum(video["durationSec"] for video in videos if not video["activeAudioSec"])
    speech = sum(video["speechSec"] for video in asr_videos)
    chars = sum(video["speechCharCount"] for video in asr_videos)
    speech_rate = chars / speech if speech else None
    scene_sampled = sum(video["sceneSampledSec"] for video in videos)
    shot_score = _score(cut_count / scene_sampled, 1)
    speech_score = _score(speech_rate, 8) if speech_rate is not None else None
    notes = [
        "画面切点与音频活动由 FFmpeg 启发式估计。得分表示节奏或活动强度。",
        "ASR 只估计语音，包含对白。当前没有音乐、环境声或解说角色分类器，这三项占比为 null。",
    ]
    if any(0 < video["speechSampledSec"] < video["durationSec"] - 0.01 for video in asr_videos):
        notes.append("语速和语音比例基于实际转写窗口，语音覆盖率以参考片总时长为分母。")
    if not asr_videos:
        notes.append("本次使用离线启发式，语音统计缺失或参考片无可检测音频。")
    if skipped:
        notes.append(f"跳过 {len(skipped)} 条无法分析的参考片，原因见 skippedVideos。")
    if batch:
        notes.append(f"已分析 {len(videos)} 条参考片。长片按首、中、尾窗口测量切镜，"
                     f"转写 {len(asr_videos)} 条代表片，视觉模型判读 {sum(v is not None for v in visuals)} 条。")
    if "PROCESS_TIMEOUT" in fallback_codes and batch and deadline.is_set():
        notes.append("模型抽样达到任务时限，保留已完成的证据。")
    if any(index in speech_indices and video["speechSec"] is None
           for (index, _, _), video in zip(entries, videos)):
        notes.append("部分音轨的本地 ASR 不可用，已回退到音频活动统计。")
    if any(video["styleDimensions"]["visualFallbackCode"] for video in videos):
        notes.append("部分参考片的本地视觉模型不可用，保留首帧像素统计。")
    notes.append("五维原始证据供人工评分。样本数量与时长提示基于文件，授权、口播可辨性和发布资格由人工复核。")

    lengths = _sentence_lengths(sample_text)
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
            "avgShotDurationSec": scene_sampled / shot_count, "sceneSampledSec": scene_sampled,
            "analyzedVideoCount": len(videos), "sampledSpeechCount": len(asr_videos),
            "skippedVideos": skipped, "activeAudioRatio": active / total,
            "silenceRatio": 1 - active / total, "speechCharsPerSec": speech_rate,
            "speechRatio": min(1, speech / evaluated) if evaluated else None,
            "speechCoverageRatio": evaluated / total,
            "speechSampledSec": reviewed, "speechSampleRatio": reviewed / total,
            "unclassifiedActiveAudioRatio": max(
                0, active - sum(classified for _, _, classified, _ in analyzed)
            ) / total,
            "narrationRatio": None, "ambientRatio": None, "musicRatio": None,
            "subtitles": "missing", "visualStyle": "missing", "sceneThreshold": scene_threshold,
            "silenceDb": silence_db, "silenceMinSec": silence_sec,
            "sampleTextStats": sample_stats if "sampleText" in payload else None,
            "videos": videos,
            "styleDimensions": {
                "subtitleStyle": subtitles, "coverStyle": cover,
                "editingStyle": editing([shot for video_shots in shots for shot in video_shots],
                                        fades_in, fades_out),
                "narrationStyle": narration([length for group in sentence_lengths for length in group],
                                            [rate for group in rates for rate in group],
                                            [pause for group in pauses for pause in group]),
                "audioStyle": evidence("unavailable", "no-audio-role-classifier", 0) | {
                    "narrationRatio": None, "ambientRatio": None, "musicRatio": None,
                    "activeAudioRatio": active / total,
                    "activityEvidence": evidence("ffmpeg-heuristic", "silencedetect", 0.55),
                    "note": "ASR can include dialogue. Audio activity does not identify audio roles.",
                },
                "sampleCount": len(unique), "sampleSufficient": len(unique) >= 3,
                "shortSampleIndices": short_samples, "longSampleIndices": long_samples,
                "warnings": warnings,
            },
        },
        "confidence": round(0.55 + 0.20 * reviewed / total, 2),
        "fallbackCodes": sorted(fallback_codes), "notes": notes,
    }}
