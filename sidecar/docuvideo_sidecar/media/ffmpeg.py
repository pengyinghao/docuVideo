import fcntl
import json
import math
import os
import shutil
import sys
from array import array
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory

from ..config import Config
from ..contracts import local_file, number, seconds_to_us
from ..errors import require
from ..runner import ProcessRunner, check_cancel


class Media:
    def __init__(self, config=None, runner=None):
        self.config = config or Config()
        self.run = runner or ProcessRunner()

    def available(self):
        return all(shutil.which(tool) for tool in (self.config.ffmpeg, self.config.ffprobe))

    def probe(self, path, cancel_event=None):
        path = local_file(path)
        info = json.loads(self.run([
            self.config.ffprobe, "-v", "error", "-protocol_whitelist", "file",
            "-show_streams", "-show_format", "-of", "json", str(path),
        ], cancel_event=cancel_event))
        streams = info.get("streams", [])
        video = next((s for s in streams if s["codec_type"] == "video"
                      and not s.get("disposition", {}).get("attached_pic")), {})
        audio = next((s for s in streams if s["codec_type"] == "audio"), {})
        rate = video.get("avg_frame_rate", "0/1")
        duration = float(info.get("format", {}).get("duration", 0))
        require(math.isfinite(duration) and duration > 0 and (video or audio),
                "Media has no playable stream with duration", "INVALID_MEDIA")
        fps = Fraction(rate) if rate not in ("0/0", "N/A") else Fraction(0)
        return {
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
        info = self.probe(path, cancel_event)
        require(info["hasVideo"], "Video stream required", "INVALID_MEDIA")
        times = [seconds_to_us(t) / 1e6 for t in times]
        require(all(t < info["duration"] for t in times), "Thumbnail time outside source")
        dest = Path(output_dir).resolve()
        dest.parent.mkdir(parents=True, exist_ok=True)
        require(not dest.exists(), "Thumbnail directory already exists", "INVALID_TRANSITION")
        with TemporaryDirectory(dir=dest.parent) as work:
            staged = Path(work) / "frames"
            staged.mkdir()
            results = []
            for i, timestamp in enumerate(times):
                name = f"frame-{i:04d}.{image_format}"
                self.ffmpeg([
                    "-ss", str(timestamp), *self.local_input(path), "-map",
                    f"0:{info['videoStreamIndex']}", "-frames:v", "1", "-vf",
                    f"scale={width}:-2", "-update", "1", str(staged / name),
                ], cancel_event=cancel_event)
                require((staged / name).is_file(), "No frame at requested time", "INVALID_MEDIA")
                results.append({"time": timestamp, "path": str(dest / name)})
                if progress:
                    progress("thumbnails", 100 * (i + 1) / len(times), "Extracted frame")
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

    def jpeg_at(self, path, timestamp, cancel_event=None):
        timestamp = seconds_to_us(timestamp) / 1e6
        frame = self.ffmpeg([
            "-ss", str(timestamp), *self.local_input(path), "-map", "0:V:0", "-frames:v", "1",
            "-vf", "scale=w='min(320,iw)':h='min(320,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2", "-c:v", "mjpeg", "-f", "image2pipe", "pipe:1",
        ], cancel_event=cancel_event)
        require(frame.startswith(b"\xff\xd8"), "No visual evidence frame at requested time",
                "INVALID_MEDIA")
        return frame

    def visual_samples(self, path, interval, cancel_event=None):
        info = self.probe(path, cancel_event)
        require(info["hasVideo"], "Video stream required", "INVALID_MEDIA")
        interval = max(interval, info["duration"] / 2400)
        raw = self.ffmpeg([
            *self.local_input(path), "-map", f"0:{info['videoStreamIndex']}", "-vf",
            f"fps=1/{interval}:start_time=0:round=up,scale=32:18,format=gray",
            "-f", "rawvideo", "-pix_fmt", "gray", "-an", "pipe:1",
        ], cancel_event=cancel_event)
        size = 32 * 18
        return info["duration"], [(i // size * interval, raw[i:i + size])
                                  for i in range(0, len(raw) - size + 1, size)]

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
                          cancel_event=None):
        info = self.probe(source, cancel_event)
        require(info["hasVideo"] and info["fps"] > 0, "Video stream required", "INVALID_MEDIA")
        duration = edl["outputDuration"]
        require(duration > 0, "Render requires a kept clip", "INVALID_TRANSITION")
        number(source_volume, 0, 4, "sourceVolume")
        number(narration_volume, 0, 4, "narrationVolume")
        number(fade_sec, 0, duration / 2, "fadeSec")
        require(not source_volume or source_audio_authorized is True,
                "Source audio requires authorization", "RIGHTS_BLOCKED")
        require(not burn_subtitles or srt_file, "Burn-in requires an SRT")
        require(all(clip["srcOut"] <= info["duration"] + 0.000001 for clip in edl["clips"]),
                "EDL exceeds source media duration")
        args = ["-y", "-progress", "pipe:1", "-nostats", *self.local_input(source)]
        if narration_path:
            args += self.local_input(narration_path)
        if srt_file and not burn_subtitles:
            args += self.local_input(srt_file)

        graph, videos, audios = [], [], []
        use_source_audio = bool(source_volume and info["hasAudio"])
        rate = Fraction(info["frameRate"])
        for i, clip in enumerate(edl["clips"]):
            start, end = clip["srcIn"], clip["srcOut"]
            frames = round(clip["outputOut"] * rate) - round(clip["outputIn"] * rate)
            require(frames > 0, "Kept clip is shorter than one output frame")
            label = f"[v{i}]"
            graph.append(
                f"[0:{info['videoStreamIndex']}]setpts=PTS-STARTPTS,"
                f"trim=start={start}:end={end},setpts=PTS-STARTPTS,fps={rate},"
                f"tpad=stop_mode=clone:stop={frames},trim=end_frame={frames}{label}"
            )
            videos.append(label)
            if use_source_audio:
                audio_label = f"[a{i}]"
                length = round(end - start, 6)
                graph.append(
                    f"[0:a:0]aresample=48000:first_pts=0,"
                    f"atrim=start={start}:end={end},asetpts=PTS-STARTPTS,"
                    f"apad=whole_dur={length},atrim=duration={length}{audio_label}"
                )
                audios.append(audio_label)

        # Compute video timestamps on the cumulative output frame grid.
        graph.append("".join(videos) + f"concat=n={len(videos)}:v=1:a=0[vjoined]")
        filters = [f"setpts=N/({rate}*TB)"]
        if vertical:
            filters.append("crop=w=trunc(min(iw\\,ih*9/16)/2)*2:h=trunc(min(ih\\,iw*16/9)/2)*2")
        filters.append("pad=ceil(iw/2)*2:ceil(ih/2)*2")
        if fade_sec:
            filters += [f"fade=t=in:d={fade_sec}", f"fade=t=out:st={duration - fade_sec}:d={fade_sec}"]
        if burn_subtitles:
            # render() copies the file into its private cwd under this fixed name.
            filters.append("subtitles=captions.srt")
        graph.append("[vjoined]" + ",".join(filters) + "[video]")
        audio_labels = []
        if audios:
            graph.append("".join(audios) + f"concat=n={len(audios)}:v=0:a=1,"
                         f"volume={source_volume}[original]")
            audio_labels.append("[original]")
        if narration_path:
            graph.append(f"[1:a:0]asetpts=PTS-STARTPTS,volume={narration_volume},"
                         f"apad,atrim=duration={duration}[narration]")
            audio_labels.append("[narration]")
        if len(audio_labels) == 2:
            graph.append("".join(audio_labels) + "amix=inputs=2:duration=longest:normalize=0[mix]")
            audio_labels = ["[mix]"]
        if audio_labels:
            audio_filters = [f"atrim=duration={duration}"]
            if fade_sec:
                audio_filters += [
                    f"afade=t=in:d={fade_sec}", f"afade=t=out:st={duration - fade_sec}:d={fade_sec}"
                ]
            graph.append(audio_labels[0] + ",".join(audio_filters) + "[audio]")

        filtergraph = ";".join(graph)
        args += ["-filter_complex", filtergraph, "-map", "[video]",
                 "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", str(rate)]
        if audio_labels:
            args += ["-map", "[audio]", "-c:a", "aac"]
        if srt_file and not burn_subtitles:
            args += ["-map", f"{1 + bool(narration_path)}:s:0", "-c:s", "mov_text",
                     "-metadata:s:s:0", "language=zho"]
        args += ["-map_metadata", "-1", "-map_chapters", "-1", "-movflags", "+faststart",
                 "-t", str(duration), str(Path(output).resolve())]
        return {"args": args, "filterGraph": filtergraph, "outputDuration": duration,
                "stagedSubtitle": str(local_file(srt_file)) if burn_subtitles else None}

    def render(self, source, edl, output, *, progress=None, cancel_event=None, **options):
        destination = Path(output).resolve()
        require(destination.suffix.lower() == ".mp4", "Render destination must be MP4")
        destination.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=destination.parent) as work:
            staged = Path(work) / "video.mp4"
            plan = self.build_render_plan(source, edl, staged, cancel_event=cancel_event, **options)
            if plan["stagedSubtitle"]:
                shutil.copyfile(plan["stagedSubtitle"], Path(work) / "captions.srt")

            def on_line(line):
                key, _, value = line.partition("=")
                if progress and key == "out_time_us" and value.lstrip("-").isdigit():
                    percent = 100 * int(value) / (plan["outputDuration"] * 1e6)
                    progress("render", max(0, min(99, percent)), "Rendering video")

            self.ffmpeg(plan["args"], cancel_event=cancel_event, on_line=on_line, cwd=work)
            info = self.validate_video(staged, cancel_event)
            require(abs(info["duration"] - plan["outputDuration"]) <= 1 / info["fps"] + 0.000001,
                    "Rendered duration differs from EDL by more than one frame", "INVALID_MEDIA")
            check_cancel(cancel_event)
            publish_file(staged, destination)
        return {"path": str(destination), **info}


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
