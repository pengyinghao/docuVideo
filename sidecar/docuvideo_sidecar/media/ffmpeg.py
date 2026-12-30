import fcntl
import json
import math
import os
import re
import shutil
import sys
from array import array
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from fractions import Fraction
from pathlib import Path
from time import monotonic

from ..config import Config
from ..contracts import local_file, number, seconds_to_us
from ..errors import SidecarError, require
from ..lifecycle import staging_directory, task_scratch
from ..pipeline.cache import ByteCache, file_revision
from ..runner import ProcessRunner, check_cancel

JPEG_SCALE = ("scale=w='min({edge},iw)':h='min({edge},ih)':"
              "force_original_aspect_ratio=decrease:force_divisible_by=2")
# One-shot MJPEG starts at q=5. Constant quality also keeps later frames
# from being quantized to the image sequence's default bitrate.
JPEG_QUALITY = "5"
X264_PRESETS = ("ultrafast", "superfast", "veryfast", "faster", "fast", "medium",
                "slow", "slower", "veryslow", "placebo")
DEFAULT_X264_PRESET = "fast"
DEFAULT_X264_CRF = 20

TARGET_LUFS = -14
TARGET_TRUE_PEAK = -1.5
TARGET_LRA = 11
LOUDNORM = f"loudnorm=I={TARGET_LUFS}:TP={TARGET_TRUE_PEAK}:LRA={TARGET_LRA}"


class Media:
    def __init__(self, config=None, runner=None):
        self.config = config or Config()
        self.run = runner or ProcessRunner()
        self._probe_cache = ByteCache(2 * 1024 * 1024)

    def available(self):
        try:
            for tool in (self.config.ffmpeg, self.config.ffprobe):
                self.run([tool, "-version"], timeout=2)
        except (SidecarError, OSError):
            return False
        return True

    def probe(self, path, cancel_event=None, *, timeout=3600):
        path = local_file(path)
        check_cancel(cancel_event)
        revision = (self.config.ffprobe, file_revision(path))
        raw = self._probe_cache.get(revision)
        if raw is None:
            raw = self.run([
                self.config.ffprobe, "-v", "error", "-protocol_whitelist", "file",
                "-show_streams", "-show_format", "-of", "json", str(path),
            ], cancel_event=cancel_event, timeout=timeout)
            if revision[1] == file_revision(path):
                self._probe_cache.put(revision, raw, cancel_event)
        info = json.loads(raw)
        streams = info.get("streams", [])
        video = next((s for s in streams if s["codec_type"] == "video"
                      and not s.get("disposition", {}).get("attached_pic")), {})
        audio = next((s for s in streams if s["codec_type"] == "audio"), {})
        rate = video.get("avg_frame_rate", "0/1")
        duration = float(info.get("format", {}).get("duration", 0))
        require(math.isfinite(duration) and duration > 0 and (video or audio),
                "Media has no playable stream with duration", "INVALID_MEDIA")
        fps = Fraction(rate) if rate not in ("0/0", "N/A") else Fraction(0)
        nominal = video.get("r_frame_rate", "0/1")
        nominal = Fraction(nominal) if nominal not in ("0/0", "N/A") else Fraction(0)
        frame_count = video.get("nb_frames", "")
        return {
            "nominalFrameRate": str(nominal),
            "frameCount": int(frame_count) if frame_count.isdecimal() else None,
            "videoDuration": float(video["duration"]) if video.get("duration", "N/A") != "N/A" else None,
            "duration": duration, "width": video.get("width"), "height": video.get("height"),
            "fps": float(fps), "frameRate": str(fps), "hasAudio": bool(audio),
            "hasVideo": bool(video), "codec": (video or audio).get("codec_name"),
            "audioCodec": audio.get("codec_name"), "videoStreamIndex": video.get("index"),
            "timeBase": (video or audio).get("time_base"),
        }

    def local_input(self, path):
        return ["-protocol_whitelist", "file", "-i", str(local_file(path))]

    def ffmpeg(self, args, **kwargs):
        return self.run([self.config.ffmpeg, "-hide_banner", "-nostdin", "-loglevel",
                         "error", *args], **kwargs)

    def thumbnails(self, path, times, output_dir, *, width=320, image_format="jpg",
                   progress=None, cancel_event=None):
        require(type(width) is int and 16 <= width <= 4096, "Invalid thumbnail width")
        require(image_format in ("jpg", "png"), "Expected jpg or png")
        require(isinstance(times, list) and 0 < len(times) <= 1000, "Invalid times array")
        input_args = self.local_input(path)
        info = self.probe(path, cancel_event)
        require(info["hasVideo"], "Video stream required", "INVALID_MEDIA")
        times = [seconds_to_us(t) / 1e6 for t in times]
        require(all(t < info["duration"] for t in times), "Thumbnail time outside source")
        dest = Path(output_dir).resolve()
        dest.parent.mkdir(parents=True, exist_ok=True)
        require(not dest.exists(), "Thumbnail directory already exists", "INVALID_TRANSITION")
        with staging_directory(self.config.work_dir, dest.parent) as work:
            staged = Path(work) / "frames"
            staged.mkdir()
            def extract(timestamp, target):
                self.ffmpeg([
                    "-ss", str(timestamp), "-threads", "1", *input_args, "-map",
                    f"0:{info['videoStreamIndex']}", "-frames:v", "1", "-filter_threads", "1",
                    "-vf", f"scale={width}:-2", "-threads:v", "1",
                    "-update", "1", str(target),
                ], cancel_event=cancel_event)
                require(target.is_file(), "No frame at requested time", "INVALID_MEDIA")

            results = []
            targets = [staged / f"frame-{i:04d}.{image_format}" for i in range(len(times))]
            extracted = {}
            pool = ThreadPoolExecutor(max_workers=min(3, len(set(times))))
            try:
                for timestamp, target in zip(times, targets):
                    check_cancel(cancel_event)
                    if timestamp not in extracted:
                        extracted[timestamp] = (target, pool.submit(extract, timestamp, target))
                for i, (timestamp, target) in enumerate(zip(times, targets), 1):
                    check_cancel(cancel_event)
                    original, task = extracted[timestamp]
                    task.result()
                    if original != target:
                        target.hardlink_to(original)
                    results.append({"time": timestamp, "path": str(dest / target.name)})
                    if progress:
                        progress("thumbnails", 100 * i / len(times), "Extracted frame")
            finally:
                pool.shutdown(cancel_futures=True)
            check_cancel(cancel_event)
            publish_directory(staged, dest)
        return results

    def pcm(self, path, cancel_event=None):
        raw = self.ffmpeg([
            *self.local_input(path), "-map", "0:a:0", "-ac", "1", "-ar", "8000",
            "-f", "s16le", "pipe:1",
        ], cancel_event=cancel_event)
        samples = array("h", raw)
        if sys.byteorder != "little":
            samples.byteswap()
        return samples

    def peaks(self, path, buckets, cancel_event=None):
        require(type(buckets) is int and 1 <= buckets <= 100_000, "Invalid bucket count")
        if not self.probe(path, cancel_event)["hasAudio"]:
            return []
        samples = self.pcm(path, cancel_event)
        result = []
        for i in range(buckets):
            left, right = (point * len(samples) // buckets for point in (i, i + 1))
            result.append(round(max(map(abs, samples[left:right]), default=0) / 32768, 5))
        return result

    def jpeg_at(self, path, timestamp, cancel_event=None, *, max_edge=320, timeout=3600):
        timestamp = seconds_to_us(timestamp) / 1e6
        frame = self.ffmpeg([
            "-ss", str(timestamp), *self.local_input(path), "-map", "0:V:0", "-frames:v", "1",
            "-vf", JPEG_SCALE.format(edge=max_edge), "-c:v", "mjpeg", "-q:v", JPEG_QUALITY, "-f", "image2pipe", "pipe:1",
        ], cancel_event=cancel_event, timeout=timeout)
        require(frame.startswith(b"\xff\xd8"), "No visual evidence frame at requested time",
                "INVALID_MEDIA")
        return frame

    def jpegs_at(self, path, times, cancel_event=None, *, max_edge=320):
        """Select the first video frame at or after each timestamp in one decode."""
        require(type(max_edge) is int and 64 <= max_edge <= 960, "Invalid JPEG edge")
        rounded = {time: seconds_to_us(time) / 1e6 for time in times}
        ordered = sorted(set(rounded.values()))
        if not ordered:
            return {}
        seek = max(0, ordered[0] - 1)
        # Binary search the requested timestamps inside the filter expression.
        # The index changes once per crossed threshold, avoiding one FFmpeg
        # expression evaluation per timestamp on every decoded video frame.
        def index_expression(first, end):
            if first == end:
                return str(first)
            middle = (first + end) // 2
            return (f"if(lt(t,{ordered[middle] - seek:.6f}),"
                    f"{index_expression(first, middle)},{index_expression(middle + 1, end)})")

        selector = f"st(1,{index_expression(0, len(ordered))});if(gt(ld(1),ld(0)),st(0,ld(1)))"
        with task_scratch(self.config.work_dir) as work:
            work = Path(work)
            self.ffmpeg([
                "-ss", str(seek), *self.local_input(path), "-map", "0:V:0", "-an", "-filter_threads", "1",
                "-vf", f"select='{selector}'," + JPEG_SCALE.format(edge=max_edge),
                "-frames:v", str(len(ordered)), "-fps_mode", "passthrough",
                "-c:v", "mjpeg", "-q:v", JPEG_QUALITY, "-threads:v", "1", str(work / "%06d.jpg"),
            ], cancel_event=cancel_event)
            files = sorted(work.glob("*.jpg"))
            if len(files) == len(ordered):
                frames = {time: file.read_bytes() for time, file in zip(ordered, files)}
            else:
                # Low-frame-rate sources can cross multiple thresholds in one
                # frame. Re-seek when the one-to-one mapping cannot be verified.
                frames = {time: self.jpeg_at(path, time, cancel_event, max_edge=max_edge)
                          for time in ordered}
        check_cancel(cancel_event)
        return {time: frames[timestamp] for time, timestamp in rounded.items()}

    @staticmethod
    def _visual_filter(interval):
        return f"fps=1/{interval}:start_time=0:round=up,scale=32:18,format=gray"

    @staticmethod
    def _sample_frames(raw, interval):
        size = 32 * 18
        return [(i // size * interval, raw[i:i + size]) for i in range(0, len(raw) - size + 1, size)]

    def visual_samples(self, path, interval, cancel_event=None):
        info = self.probe(path, cancel_event)
        require(info["hasVideo"], "Video stream required", "INVALID_MEDIA")
        interval = max(interval, info["duration"] / 2400)
        raw = self.ffmpeg([
            *self.local_input(path), "-map", f"0:{info['videoStreamIndex']}",
            "-vf", self._visual_filter(interval), "-f", "rawvideo", "-pix_fmt", "gray", "-an", "pipe:1",
        ], cancel_event=cancel_event)
        return info["duration"], self._sample_frames(raw, interval)

    @contextmanager
    def visual_evidence(self, path, interval, cancel_event=None, *, max_edge=320):
        """Share the scene-scan decode with the JPEG stream for typical clips."""
        info = self.probe(path, cancel_event)
        require(info["hasVideo"], "Video stream required", "INVALID_MEDIA")
        interval = max(interval, info["duration"] / 2400)
        if math.ceil(info["duration"] / interval) <= 300:
            with task_scratch(self.config.work_dir) as directory:
                directory = Path(directory)
                index = f"floor((t+0.0000005)/{interval})"
                previous = f"floor((prev_t+0.0000005)/{interval})"
                graph = (
                    f"[0:{info['videoStreamIndex']}]split[scan][frames];"
                    f"[scan]{self._visual_filter(interval)}[gray];"
                    f"[frames]select='isnan(prev_t)+gt({index},{previous})',"
                    + JPEG_SCALE.format(edge=max_edge)
                    + f",setpts='floor((T+0.0000005)/{interval})/TB',settb=1/1[jpegs]"
                )
                try:
                    raw = self.ffmpeg([
                        *self.local_input(path), "-filter_complex_threads", "1", "-filter_complex", graph,
                        "-map", "[gray]", "-threads:v", "1", "-f", "rawvideo", "pipe:1",
                        "-map", "[jpegs]", "-fps_mode", "passthrough", "-enc_time_base", "1/1",
                        "-c:v", "mjpeg", "-q:v", JPEG_QUALITY, "-threads:v", "1",
                        "-frame_pts", "1", str(directory / "%06d.jpg"),
                    ], cancel_event=cancel_event)
                except SidecarError as exc:
                    if exc.code not in ("PROCESS_FAILED", "INVALID_MEDIA"):
                        raise
                else:
                    def extract(times):
                        result, missing = {}, []
                        for time in times:
                            check_cancel(cancel_event)
                            frame = directory / f"{round(time / interval):06d}.jpg"
                            if frame.is_file():
                                result[time] = frame.read_bytes()
                            else:
                                missing.append(time)
                        if missing:
                            result.update(self.jpegs_at(path, missing, cancel_event, max_edge=max_edge))
                        return result

                    yield info["duration"], self._sample_frames(raw, interval), extract
                    return
        duration, samples = self.visual_samples(path, interval, cancel_event)
        yield duration, samples, lambda times: self.jpegs_at(path, times, cancel_event, max_edge=max_edge)

    def validate_video(self, path, cancel_event=None):
        info = self.probe(path, cancel_event)
        require(info["hasVideo"], "Video stream required", "INVALID_MEDIA")
        self.ffmpeg([
            "-xerror", *self.local_input(path), "-map", f"0:{info['videoStreamIndex']}",
            "-frames:v", "1", "-f", "null", "-",
        ], cancel_event=cancel_event)
        return info

    def build_render_plan(self, source, edl, output, *, narration_path=None,
                          source_volume=0, narration_volume=1, source_audio_authorized=False,
                          srt_file=None, burn_subtitles=False, fade_sec=0, vertical=False,
                          retime_narration=False, bgm_path=None, bgm_volume=0.15, bgm_fade_sec=0,
                          bgm_authorized=False, loudness_norm=True, bgm_ducking=True,
                          encoder="libx264", preset=DEFAULT_X264_PRESET, crf=DEFAULT_X264_CRF,
                          cancel_event=None):
        info = self.probe(source, cancel_event)
        require(info["hasVideo"], "Video stream required", "INVALID_MEDIA")
        duration = edl["outputDuration"]
        require(duration > 0, "Render requires a kept clip", "INVALID_TRANSITION")
        number(source_volume, 0, 4, "sourceVolume")
        number(narration_volume, 0, 4, "narrationVolume")
        number(fade_sec, 0, duration / 2, "fadeSec")
        require(not source_volume or source_audio_authorized is True,
                "Source audio requires authorization", "RIGHTS_BLOCKED")
        number(bgm_volume, 0, 1, "bgmVolume")
        number(bgm_fade_sec, 0, duration / 2, "bgmFadeSec")
        require(type(vertical) is bool, "vertical must be a boolean")
        require(type(loudness_norm) is bool, "loudnessNorm must be a boolean")
        require(encoder in ("libx264", "h264_videotoolbox"), "Invalid render encoder")
        require(preset in X264_PRESETS, "Invalid x264 preset")
        number(crf, 0, 51, "render.crf")
        x264_options = ["-preset", preset, "-crf", str(crf)]
        require(type(bgm_ducking) is bool or isinstance(bgm_ducking, dict), "Invalid bgmDucking")
        duck_options = bgm_ducking if isinstance(bgm_ducking, dict) else {"enabled": bgm_ducking}
        enabled = duck_options.get("enabled", True)
        require(type(enabled) is bool, "bgmDucking.enabled must be a boolean")
        ducking = {
            "enabled": enabled,
            "applied": bool(enabled and bgm_path is not None and bgm_volume and narration_path and narration_volume),
            "threshold": number(duck_options.get("threshold", 0.025), 0.00097563, 1, "bgmDucking.threshold"),
            "ratio": number(duck_options.get("ratio", 8), 1, 20, "bgmDucking.ratio"),
            "attackMs": number(duck_options.get("attackMs", 20), 0.01, 2000, "bgmDucking.attackMs"),
            "releaseMs": number(duck_options.get("releaseMs", 250), 0.01, 9000, "bgmDucking.releaseMs"),
        }
        if bgm_path is not None:
            require(bgm_authorized is True, "BGM requires authorization", "RIGHTS_BLOCKED")
            bgm = self.probe(bgm_path, cancel_event)
            require(bgm["hasAudio"] and not bgm["hasVideo"], "BGM must be an audio file", "INVALID_MEDIA")
        require(not burn_subtitles or srt_file, "Burn-in requires an SRT")
        require(all(clip["srcOut"] <= info["duration"] + 0.000001 for clip in edl["clips"]),
                "EDL exceeds source media duration")
        args = ["-y", "-progress", "pipe:1", "-nostats"]
        if burn_subtitles and narration_path and source_volume and len(edl["clips"]) > 1:
            # This source fans out to mixed audio and multiple video trims.
            # Avoid FFmpeg frame-thread scheduling freezes on this path.
            args += ["-threads:v", "1"]
        args += self.local_input(source)
        if narration_path:
            args += self.local_input(narration_path)
        bgm_index = 1 + bool(narration_path)
        if bgm_path is not None:
            args += ["-stream_loop", "-1", *self.local_input(bgm_path)]
        audio_inputs = args.copy()
        if srt_file and not burn_subtitles:
            args += self.local_input(srt_file)

        video_graph, audio_graph, videos, audios = [], [], [], []
        use_source_audio = bool(source_volume and info["hasAudio"])
        rate = Fraction(info["nominalFrameRate"])
        if not 1 <= rate <= 120 or rate.denominator not in (1, 1001):
            average = Fraction(info["frameRate"])
            rate = Fraction(min((24, 25, 30, 50, 60), key=lambda fps: abs(fps - average))
                            if average else 30)
        frame_count = round(Fraction(seconds_to_us(duration), 1_000_000) * rate)
        tick = 1 / rate

        def retimed_audio(input_label, start, end, speed, length, label, clip_index):
            edge = min(0.005, length / 2)
            fades = ""
            if clip_index > 0:
                fades += f",afade=t=in:d={edge:.6f}"
            if clip_index < clip_count - 1:
                fades += f",afade=t=out:st={length - edge:.6f}:d={edge:.6f}"
            tempo = f",atempo={speed}" if speed != 1 else ""
            audio_graph.append(
                f"{input_label}atrim=start={start}:end={end},asetpts=PTS-STARTPTS{tempo},"
                f"apad=whole_dur={length},atrim=duration={length}{fades}{label}"
            )

        if use_source_audio:
            audio_graph.append(f"[0:a:0]aresample=48000:first_pts=0,apad=whole_dur={info['duration']}[sourceAudio]")
        split_narration = narration_path and retime_narration and any(
            clip.get("speed", 1) != 1 for clip in edl["clips"]
        )
        if split_narration:
            baseline_duration = round(sum(c["srcOut"] - c["srcIn"] for c in edl["clips"]), 6)
            audio_graph.append(f"[1:a:0]asetpts=PTS-STARTPTS,aresample=48000:first_pts=0,"
                         f"apad=whole_dur={baseline_duration}[narrationInput]")
        # Each filter output pad has one consumer.
        clip_count = len(edl["clips"])
        if use_source_audio:
            audio_graph.append(f"[sourceAudio]asplit={clip_count}" + "".join(
                f"[sourceAudio{i}]" for i in range(clip_count)))
        if split_narration:
            audio_graph.append(f"[narrationInput]asplit={clip_count}" + "".join(
                f"[narrationInput{i}]" for i in range(clip_count)))

        narration_cursor = 0
        narration_clips = []
        for i, clip in enumerate(edl["clips"]):
            start, end = clip["srcIn"], clip["srcOut"]
            speed = number(clip.get("speed", 1), 0.5, 2, "clip speed")
            length = round(clip["outputOut"] - clip["outputIn"], 6)
            output_in = Fraction(seconds_to_us(clip["outputIn"]), 1_000_000)
            output_out = Fraction(seconds_to_us(clip["outputOut"]), 1_000_000)
            first_frame = round(output_in * rate)
            frames = round(output_out * rate) - first_frame
            require(frames > 0, "Kept clip is shorter than one output frame")
            # Trim before sampling so rounding can never select a frame from another clip.
            # Shift into the cumulative grid's phase without rebasing to the first decoded frame.
            # Allow one microsecond for rounding when the source is converted to AVTB.
            phase_us = float((output_in - first_frame * tick) * 1_000_000) - 1
            label = f"[v{i}]"
            tail = ""
            # Some containers retain audio beyond the last video timestamp.
            # Hold the last picture only for that uncovered source tail.
            video_end = info["videoDuration"]
            if video_end is not None and end > video_end + 0.000001:
                require(start < video_end, "Kept clip has no source video", "INVALID_MEDIA")
                tail_frames = math.ceil((end - video_end) / speed * rate) + 1
                tail = f",tpad=stop_mode=clone:stop={tail_frames}"
            video_graph.append(
                f"[0:{info['videoStreamIndex']}]setpts=PTS-STARTPTS,settb=AVTB,"
                f"trim=start={start}:end={end},"
                f"setpts=(PTS-{seconds_to_us(start)})/{speed}+({phase_us:.9f}),"
                f"fps={rate}:start_time=0:round=up{tail},trim=end_frame={frames}{label}"
            )
            videos.append(label)
            if use_source_audio:
                audio_label = f"[a{i}]"
                retimed_audio(f"[sourceAudio{i}]", start, end, speed, length, audio_label, i)
                audios.append(audio_label)
            if split_narration:
                narration_end = round(narration_cursor + end - start, 6)
                narration_label = f"[n{i}]"
                retimed_audio(f"[narrationInput{i}]", narration_cursor, narration_end,
                              speed, length, narration_label, i)
                narration_clips.append(narration_label)
                narration_cursor = narration_end

        # Compute video timestamps on the cumulative output frame grid.
        video_graph.append("".join(videos) + f"concat=n={len(videos)}:v=1:a=0[vjoined]")
        filters = [f"settb={tick}", "setpts=N"]
        if vertical:
            filters += [
                "scale=1080:1920:force_original_aspect_ratio=increase:"
                "force_divisible_by=2:reset_sar=1",
                "crop=1080:1920", "setsar=1",
            ]
        filters.append("pad=ceil(iw/2)*2:ceil(ih/2)*2")
        if fade_sec:
            filters += [f"fade=t=in:d={fade_sec}", f"fade=t=out:st={duration - fade_sec}:d={fade_sec}"]
        if burn_subtitles:
            # render() copies the file into its private cwd under this fixed name.
            filters.append("subtitles=captions.srt")
        video_graph.append("[vjoined]" + ",".join(filters) + "[video]")
        audio_labels = []
        if audios:
            audio_graph.append("".join(audios) + f"concat=n={len(audios)}:v=0:a=1,"
                         f"volume={source_volume}[original]")
            audio_labels.append("[original]")
        if narration_path:
            narration_input = "[1:a:0]asetpts=PTS-STARTPTS"
            if narration_clips:
                narration_input = "".join(narration_clips) + f"concat=n={clip_count}:v=0:a=1"
            audio_graph.append(f"{narration_input},volume={narration_volume},"
                         f"apad,atrim=duration={duration}[narration]")
            if ducking["applied"]:
                audio_graph.append("[narration]asplit[narrationMix][voiceKey]")
                audio_labels.insert(0, "[narrationMix]")
            else:
                audio_labels.insert(0, "[narration]")
        if bgm_path is not None:
            bgm_filter = f"[{bgm_index}:a:0]asetpts=PTS-STARTPTS,volume={bgm_volume},atrim=duration={duration}"
            if bgm_fade_sec:
                bgm_filter += (f",afade=t=in:d={bgm_fade_sec},"
                               f"afade=t=out:st={duration - bgm_fade_sec}:d={bgm_fade_sec}")
            audio_graph.append(bgm_filter + "[bgm]")
            if ducking["applied"]:
                audio_graph.append("[bgm][voiceKey]sidechaincompress="
                             f"threshold={ducking['threshold']}:ratio={ducking['ratio']}:"
                             f"attack={ducking['attackMs']}:release={ducking['releaseMs']}[ducked]")
            audio_labels.append("[ducked]" if ducking["applied"] else "[bgm]")
        if len(audio_labels) > 1:
            audio_graph.append("".join(audio_labels) +
                         f"amix=inputs={len(audio_labels)}:duration=longest:normalize=0[mix]")
            audio_labels = ["[mix]"]
        loudness = {"enabled": loudness_norm, "applied": bool(audio_labels and loudness_norm),
                    "mode": None, "targetLufs": TARGET_LUFS, "targetTruePeakDbtp": TARGET_TRUE_PEAK,
                    "targetLraLu": TARGET_LRA}
        if audio_labels:
            audio_filters = [f"atrim=duration={duration}"]
            if bgm_path is not None:
                audio_filters.append("alimiter=limit=0.95:level=0:latency=1")
            if fade_sec:
                audio_filters += [
                    f"afade=t=in:d={fade_sec}", f"afade=t=out:st={duration - fade_sec}:d={fade_sec}"
                ]
            audio_graph.append(audio_labels[0] + ",".join(audio_filters) + "[audio]")
        analysis_args = None
        if loudness["applied"]:
            analysis_graph = ";".join(audio_graph + ["[audio]" + LOUDNORM + ":print_format=json[measured]"])
            analysis_args = audio_inputs + [
                "-filter_complex_threads", "1", "-filter_complex", analysis_graph,
                "-map", "[measured]", "-f", "null", "-",
            ]
            audio_graph.append("[audio]" + LOUDNORM + ",aresample=48000,"
                               f"apad=whole_dur={duration},atrim=duration={duration}[normalized]")

        filtergraph = ";".join(video_graph + audio_graph)
        # Limit filter worker overhead. The encoder uses its own worker pool.
        args += ["-filter_complex_threads", "1", "-filter_complex", filtergraph, "-map", "[video]",
                 "-c:v", encoder, "-pix_fmt", "yuv420p", "-fps_mode", "passthrough",
                 "-enc_time_base", str(tick)]
        if encoder == "h264_videotoolbox":
            args += ["-allow_sw", "0", "-b:v", str(max(400_000, (
                (1080 * 1920 if vertical else info["width"] * info["height"]) * rate
            ) // 10))]
        else:
            args += x264_options
        if audio_labels:
            args += ["-map", "[normalized]" if loudness["applied"] else "[audio]", "-c:a", "aac"]
        if srt_file and not burn_subtitles:
            args += ["-map", f"{bgm_index + (bgm_path is not None)}:s:0", "-c:s", "mov_text",
                     "-metadata:s:s:0", "language=zho"]
        # MP4 edit lists otherwise round B-frame track duration to milliseconds.
        args += ["-map_metadata", "-1", "-map_chapters", "-1", "-movflags", "+faststart",
                 "-movie_timescale", "1000000",
                 "-t", str(max(duration, float(frame_count * tick))), str(Path(output).resolve())]
        return {"args": args, "x264Options": x264_options, "filterGraph": filtergraph, "outputDuration": duration,
                "frameCount": frame_count, "frameRate": str(rate),
                "loudnessNorm": loudness, "bgmDucking": ducking, "analysisArgs": analysis_args,
                "stagedSubtitle": str(local_file(srt_file)) if burn_subtitles else None}

    def measure_loudness(self, plan, *, cancel_event, deadline):
        # FFmpeg releases without loudnorm stats_file still emit JSON on stderr.
        log = self.run([
            self.config.ffmpeg, "-hide_banner", "-nostdin", "-loglevel", "info", *plan["analysisArgs"],
        ], cancel_event=cancel_event, timeout=deadline - monotonic(),
            on_line=lambda _line: None, stderr_output=True).decode("utf-8", errors="replace")
        match = re.search(r'\{\s*"input_i"[^{}]*\}', log)
        require(match, "FFmpeg did not report loudness measurements", "PROCESS_FAILED")
        stats = json.loads(match[0])
        fields = {"measured_I": "input_i", "measured_TP": "input_tp", "measured_LRA": "input_lra",
                  "measured_thresh": "input_thresh", "offset": "target_offset"}
        values = {key: float(stats[value]) for key, value in fields.items()}
        loudness = plan["loudnessNorm"]
        loudness["inputLufs"] = values["measured_I"] if math.isfinite(values["measured_I"]) else None
        loudness["inputTruePeakDbtp"] = values["measured_TP"] if math.isfinite(values["measured_TP"]) else None
        if (all(math.isfinite(v) for v in values.values()) and -99 <= values["measured_I"] <= 0
                and -99 <= values["measured_TP"] <= 99 and -99 <= values["offset"] <= 99):
            loudness["mode"] = "twoPass"
            measured = ":".join(f"{key}={value}" for key, value in values.items())
            index = plan["args"].index("-filter_complex") + 1
            plan["args"][index] = plan["filterGraph"].replace(LOUDNORM, f"{LOUDNORM}:{measured}", 1)
        else:
            loudness["mode"] = "singlePassUnmeasurable"

    def render(self, source, edl, output, *, progress=None, cancel_event=None, **options):
        destination = Path(output).resolve()
        require(destination.suffix.lower() == ".mp4", "Render destination must be MP4")
        destination.parent.mkdir(parents=True, exist_ok=True)
        with staging_directory(self.config.work_dir, destination.parent) as work:
            staged = Path(work) / "video.mp4"
            plan = self.build_render_plan(source, edl, staged, cancel_event=cancel_event, **options)
            if plan["stagedSubtitle"]:
                shutil.copyfile(plan["stagedSubtitle"], Path(work) / "captions.srt")

            reported = 0

            def on_line(line):
                nonlocal reported
                key, _, value = line.partition("=")
                if progress and key == "out_time_us" and value.lstrip("-").isdigit():
                    percent = max(0, min(99, 100 * int(value) / (plan["outputDuration"] * 1e6)))
                    if percent > reported:
                        reported = percent
                        progress("render", reported, "Rendering video")

            deadline = monotonic() + 3600
            if plan["analysisArgs"]:
                if progress:
                    progress("render", reported, "Measuring final mix loudness")
                self.measure_loudness(plan, cancel_event=cancel_event, deadline=deadline)

            def encode(args):
                for attempt in range(2):
                    try:
                        self.ffmpeg(args, cancel_event=cancel_event, on_line=on_line, cwd=work,
                                    timeout=deadline - monotonic())
                        break
                    except SidecarError as exc:
                        if exc.code != "PROCESS_STALLED" or attempt:
                            raise
                        check_cancel(cancel_event)
                        staged.unlink(missing_ok=True)
                        if progress:
                            progress("render", reported, "Retrying after FFmpeg progress stalled")
                info = self.validate_video(staged, cancel_event)
                require(info["frameRate"] == plan["frameRate"]
                        and info["nominalFrameRate"] == plan["frameRate"]
                        and info["frameCount"] == plan["frameCount"],
                        "Rendered frame grid differs from EDL", "INVALID_MEDIA")
                expected_video_duration = plan["frameCount"] / info["fps"]
                require(info["videoDuration"] is not None
                        and abs(info["videoDuration"] - expected_video_duration) <= 0.000001,
                        "Rendered video duration differs from frame grid", "INVALID_MEDIA")
                require(abs(info["duration"] - plan["outputDuration"]) <= 1 / info["fps"] + 0.000001,
                        "Rendered duration differs from EDL by more than one frame", "INVALID_MEDIA")
                return info

            requested = options.get("encoder", "libx264")
            encoder = {"requested": requested, "used": requested, "fallbackCode": None}
            try:
                info = encode(plan["args"])
            except SidecarError as exc:
                if requested != "h264_videotoolbox" or exc.code not in ("PROCESS_FAILED", "INVALID_MEDIA"):
                    raise
                check_cancel(cancel_event)
                encoder.update(used="libx264", fallbackCode=exc.code)
                staged.unlink(missing_ok=True)
                fallback_args = plan["args"].copy()
                fallback_args[fallback_args.index("-c:v") + 1] = "libx264"
                hardware_flags = fallback_args.index("-allow_sw")
                fallback_args[hardware_flags:hardware_flags + 4] = plan["x264Options"]
                if progress:
                    progress("render", reported, "Retrying with libx264")
                info = encode(fallback_args)
            check_cancel(cancel_event)
            publish_file(staged, destination)
        x264_settings = ({"preset": plan["x264Options"][1], "crf": float(plan["x264Options"][3])}
                         if encoder["used"] == "libx264" else {})
        return {"path": str(destination), **info, "encoder": encoder, **x264_settings,
                "loudnessNorm": plan["loudnessNorm"], "bgmDucking": plan["bgmDucking"]}


def publish_file(staged, destination):
    """Publish atomically without overwriting an existing artifact."""
    try:
        destination.hardlink_to(staged)
    except FileExistsError:
        require(False, "Output already exists", "INVALID_TRANSITION")


def publish_directory(staged, destination):
    """Reserve the directory name among sidecar writers before atomic publication."""
    parent_fd = os.open(destination.parent, os.O_RDONLY)
    try:
        fcntl.flock(parent_fd, fcntl.LOCK_EX)
        require(not destination.exists(), "Output already exists", "INVALID_TRANSITION")
        staged.rename(destination)
    finally:
        os.close(parent_fd)
