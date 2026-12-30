import json
import wave

import pytest

from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.media.ffmpeg import Media
from docuvideo_sidecar.pipeline.ingest import Ingest
from docuvideo_sidecar.pipeline.style import _sample_windows, analyze_style
from docuvideo_sidecar.pipeline.subtitle import asr_timeout
from docuvideo_sidecar.runner import CommandFailed


@pytest.mark.parametrize(("quality", "height"), [
    ("1080p（推荐）", 1080), ("4K 超清", 2160), ("720p 省流", 720), ("best", None),
])
def test_quality_selector_keeps_fallback_video_only(quality, height, tmp_path, rights):
    calls = []
    direct = "[acodec=none][protocol=https]"
    best = f"bestvideo{direct}"

    def runner(args, **_):
        calls.append(args)
        selector = args[args.index("-f") + 1]
        if "--simulate" in args:
            assert selector == (f"{best}[height<={height}]/{best}" if height else best)
            assert args[args.index("-S") + 1] == "height"
            # Simulate yt-dlp choosing a direct video-only fallback above the cap.
            return json.dumps({"url": "https://asset.googlevideo.com/read",
                               "format_id": "315", "acodec": "none", "height": 4320})
        assert selector == f"315{direct}"
        assert {"--no-write-subs", "--no-write-auto-subs", "--no-write-description"} <= set(args)
        raise CommandFailed("Video unavailable")

    ingest = Ingest(Media(runner=runner))
    with pytest.raises(SidecarError) as error:
        ingest.download("https://youtu.be/abcdefghijk", tmp_path / "picture.mkv",
                        rights=rights, quality=quality)
    assert error.value.code == "INGEST_UNAVAILABLE"
    assert len(calls) == 2


def test_sample_windows_are_spread_and_skip_silent_strata():
    activity = [(10, 33), (100, 120), (175, 198)]
    windows = _sample_windows(200, activity, 45)
    assert len(windows) == 3
    assert all(a <= start < end <= b for (start, end), (a, b) in zip(windows, activity))
    assert sum(b - a for a, b in windows) <= 45


def test_style_sampling_reports_actual_audio_and_full_overrides(media, tmp_path):
    reference = tmp_path / "reference.mp4"
    media.ffmpeg([
        "-f", "lavfi", "-i", "color=s=64x48:r=2:d=24", "-f", "lavfi", "-i",
        "sine=frequency=550:sample_rate=16000:duration=24", "-c:v", "libx264",
        "-c:a", "aac", str(reference),
    ])
    lengths = []

    class Asr:
        def ready(self):
            return True

        def transcribe(self, audio, _):
            with wave.open(str(audio), "rb") as pcm:
                length = pcm.getnframes() / pcm.getframerate()
            lengths.append(length)
            return [{"start": 0, "end": length / 2, "text": "文" * int(length)}]

    for sample, full, expected in [(9, False, 9), (0, False, 24), (9, True, 24)]:
        result = analyze_style(media, {
            "videoPaths": [str(reference)], "speechSampleSec": sample, "fullAsr": full,
        }, provider=Asr())
        features = result["styleProfile"]["features"]
        assert features["speechSampledSec"] == pytest.approx(expected)
        assert features["speechSampleRatio"] == pytest.approx(expected / 24)
        assert features["speechCoverageRatio"] == features["speechSampleRatio"]
        assert features["videos"][0]["speechSampledSec"] == features["speechSampledSec"]
        assert features["speechRatio"] == pytest.approx(.5)
        assert features["speechCharsPerSec"] == pytest.approx(2)
    assert lengths == [9, 24, 24]

    silent = tmp_path / "silent.mp4"
    media.ffmpeg(["-f", "lavfi", "-i", "color=s=64x48:r=2:d=12", "-c:v", "libx264", str(silent)])
    result = analyze_style(media, {
        "videoPaths": [str(reference), str(silent)], "speechSampleSec": 9,
    }, provider=Asr())
    features = result["styleProfile"]["features"]
    assert lengths == [9, 24, 24, 9]
    assert features["speechSampleRatio"] == pytest.approx(9 / 36)
    assert features["speechCoverageRatio"] == pytest.approx((9 + 12) / 36)
    assert features["speechRatio"] == pytest.approx(4.5 / (9 + 12))
    assert features["speechCharsPerSec"] == pytest.approx(2)


@pytest.mark.parametrize(("duration", "timeout"), [(45, 240), (250, 375), (440, 660)])
def test_asr_timeout_scales_with_wav_duration(tmp_path, duration, timeout):
    audio = tmp_path / "input.wav"
    with wave.open(str(audio), "wb") as pcm:
        pcm.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
        pcm.writeframes(bytes(duration * 8000 * 2))
    assert asr_timeout(audio) == timeout


@pytest.mark.parametrize("persistent", ["0", "1"])
def test_asr_timeout_reaches_worker(tmp_path, monkeypatch, persistent):
    from docuvideo_sidecar.pipeline import subtitle

    monkeypatch.setenv("DOCUVIDEO_ASR_PERSISTENT", persistent)
    audio = tmp_path / "input.wav"
    with wave.open(str(audio), "wb") as pcm:
        pcm.setparams((1, 2, 1000, 0, "NONE", "not compressed"))
        pcm.writeframes(bytes(250 * 1000 * 2))
    model = tmp_path / "model"
    model.mkdir()
    for name in subtitle.ASR_FILES:
        (model / name).touch()
    calls = []

    def run(*args, timeout, **_):
        calls.append((args, timeout))
        return b"[]" if persistent == "0" else []

    monkeypatch.setattr(subtitle.FasterWhisperProvider, "ready", lambda _: True)
    monkeypatch.setattr(subtitle, "ProcessRunner", lambda: run)
    monkeypatch.setattr(subtitle.asr_worker, "request", run)
    provider = subtitle.FasterWhisperProvider(model, models_dir=tmp_path / "managed")
    assert provider.transcribe(audio) == []
    assert [timeout for _, timeout in calls] == [375]
