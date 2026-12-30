import json
import math
import struct
from pathlib import Path
from threading import Event
from time import perf_counter

import pytest

from docuvideo_sidecar import bridge
from docuvideo_sidecar.contracts import bind_request
from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.media.edl import from_request
from docuvideo_sidecar.media.ffmpeg import Media
from docuvideo_sidecar.pipeline.export import export_package
from docuvideo_sidecar.pipeline.script import generate_script_candidates
from docuvideo_sidecar.pipeline.style import analyze_style
from docuvideo_sidecar.runner import CommandFailed


def band_amplitude(media, path, start, duration, hz):
    pcm = media.ffmpeg([
        "-ss", str(start), *media.local_input(path), "-t", str(duration),
        "-vn", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1",
    ])
    samples = [x for x, in struct.iter_unpack("<f", pcm)]
    step = math.tau * hz / 48000
    return 2 * abs(sum(sample * complex(math.cos(i * step), math.sin(i * step))
                       for i, sample in enumerate(samples))) / len(samples)


def test_loudness_and_ducking_export(media, source, rights, tmp_path):
    bgm, narration = tmp_path / "bgm.wav", tmp_path / "narration.wav"
    for path, expression in (
        (bgm, "sine=frequency=440:sample_rate=48000:duration=4"),
        (narration, "aevalsrc=0.4*sin(2*PI*700*t)*"
         "max(0\\,min(1\\,min((t-1)/0.03\\,(2.5-t)/0.03))):s=48000:d=4"),
    ):
        media.ffmpeg(["-f", "lavfi", "-i", expression, str(path)])
    payload = {
        "sourcePath": str(source), "edl": {"clips": [{"srcIn": 0, "srcOut": 4, "speed": 1.25}]},
        "source": "synthetic", "project": "p", "collection": "c", "episode": 1, "revision": 1,
        "editPlanVersion": 1, "outputDir": str(tmp_path / "export"), "cues": [],
        "planConfirmed": True, "budgetApproved": True, "rights": rights | {"bgmApproved": True},
        "quality": {"approved": True, "subtitleSync": {"maxErrorMs": 0, "crossSegment": False, "overlap": False}},
        "render": {"narrationPath": str(narration), "bgmPath": str(bgm), "bgmVolume": 0.7,
                   "timing": "beforeSpeed", "vertical": True},
    }
    with pytest.raises(SidecarError) as error:
        export_package(media, payload | {"rights": rights})
    assert error.value.code == "RIGHTS_BLOCKED"

    measurements = []
    for revision, options in enumerate((
        {"bgmDucking": False, "loudnessNorm": False},
        {"bgmDucking": {"threshold": 0.025, "ratio": 8}, "loudnessNorm": False},
        {},
    ), 1):
        options = payload["render"] | options
        package = export_package(media, payload | {"revision": revision, "render": options})
        directory = Path(package["packagePath"])
        meta = json.loads((directory / "meta.json").read_text())["render"]
        video = directory / "video.mp4"
        assert (meta["width"], meta["height"], meta["frameCount"], meta["videoDuration"]) == (1080, 1920, 80, 3.2)
        assert abs(media.probe(video)["duration"] - 3.2) <= 0.040001
        assert meta["bgmDucking"]["applied"] is (revision > 1)
        assert meta["loudnessNorm"]["applied"] is (revision == 3)
        if revision < 3:
            measurements.append([band_amplitude(media, video, start, 0.25, 440)
                                 for start in (0.2, 1.2, 2.7)])
        else:
            levels = []
            media.run([
                media.config.ffmpeg, "-hide_banner", "-loglevel", "error", *media.local_input(video),
                "-vn", "-af", "ebur128=peak=true:metadata=1,ametadata=print:file=-", "-f", "null", "-",
            ], on_line=levels.append)
            integrated = [float(line.split("=")[-1]) for line in levels if line.startswith("lavfi.r128.I=")][-1]
            true_peak = [float(line.split("=")[-1]) for line in levels if line.startswith("lavfi.r128.true_peaks_ch0=")]
            dbtp = 20 * math.log10(max(true_peak))
            assert abs(integrated + 14) < 1.2
            assert dbtp <= -1
            print(f"normalized export: {integrated:.2f} LUFS, {dbtp:.2f} dBTP")
    attenuation = [20 * math.log10(on / off) for on, off in zip(measurements[1], measurements[0])]
    assert abs(attenuation[0]) < 1
    assert attenuation[1] < -9
    assert abs(attenuation[2]) < 1
    print(f"440 Hz ducking before/during/after: {attenuation} dB")
    pcm = media.ffmpeg([*media.local_input(video), "-vn", "-ac", "1", "-ar", "48000",
                        "-f", "f32le", "pipe:1"])
    samples = [x for x, in struct.iter_unpack("<f", pcm)]
    assert max(abs(a - b) for a, b in zip(samples, samples[1:])) < 0.15


def test_thumbnail_batch_and_roots(media, source, tmp_path):
    times = [3.6, 0, 0.4, 0.8, 1.2, 1.6, 2, 2.4, 2.8, 3.2]
    dest = tmp_path / "thumbs"
    start = perf_counter()
    frames = media.thumbnails(source, times, dest)
    print(f"10 distinct thumbnails: {perf_counter() - start:.3f}s")
    assert [frame["time"] for frame in frames] == times
    assert len({frame["path"] for frame in frames}) == 10
    assert all(Path(frame["path"]).read_bytes().startswith(b"\xff\xd8") for frame in frames)
    repeated = media.thumbnails(source, [0.4, 0.4], tmp_path / "duplicates")
    assert Path(repeated[0]["path"]).stat().st_ino == Path(repeated[1]["path"]).stat().st_ino
    with pytest.raises(SidecarError) as error:
        media.thumbnails(source, times, dest)
    assert error.value.code == "INVALID_TRANSITION"
    with pytest.raises(SidecarError) as error:
        bind_request({"path": str(source), "outputDir": str(tmp_path.parent / "outside")}, [tmp_path])
    assert error.value.code == "PATH_FORBIDDEN"


def test_encoder_paths(media, tmp_path):
    source = tmp_path / "source30.mp4"
    media.ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=160x96:r=30:d=6", "-c:v", "libx264", str(source)])
    edl = from_request({"clips": [{"srcIn": 3.2, "srcOut": 5.9, "speed": 1.25},
                                  {"srcIn": 0.2, "srcOut": 2.7, "speed": 0.9}]}, 6)
    for encoder in ("libx264", "h264_videotoolbox"):
        start = perf_counter()
        result = media.render(source, edl, tmp_path / f"{encoder}.mp4", encoder=encoder)
        assert not result["hasAudio"] and not result["loudnessNorm"]["applied"]
        assert result["encoder"]["requested"] == encoder
        assert result["frameCount"] == round(edl["outputDuration"] * 30)
        print(f"{result['encoder']}: {perf_counter() - start:.3f}s, {result['frameCount']} frames")

    def unavailable(argv, **kwargs):
        if "h264_videotoolbox" in argv:
            raise CommandFailed("Unknown encoder")
        return media.run(argv, **kwargs)

    result = Media(media.config, runner=unavailable).render(
        source, edl, tmp_path / "fallback.mp4", encoder="h264_videotoolbox")
    assert result["encoder"] == {"requested": "h264_videotoolbox", "used": "libx264",
                                 "fallbackCode": "PROCESS_FAILED"}


def test_style_messages_and_offline_fallback(monkeypatch, tmp_path):
    monkeypatch.setenv("DOCUVIDEO_WORK_DIR", str(tmp_path))
    provider = bridge.OllamaBridge()
    monkeypatch.setattr(provider, "installed", lambda: ["test:latest"])
    calls = []

    def local_request(_url, request, **_):
        calls.append(request["messages"])
        return {"message": {"content": '{"candidates":["门开了。"]}'}}

    monkeypatch.setattr(bridge, "local_request", local_request)

    class Provider:
        def infer(self, operation, payload):
            return provider.infer(operation, "test", payload, Event()) | {"inferenceSource": "local"}

    segment = {"id": "a", "status": "keep", "srcIn": 0, "srcOut": 5, "sceneSummary": "有人开门"}
    profile = {"scores": {"pacing": 65}, "features": {"speechCharsPerSec": 4.2},
               "notes": ["参考短句"], "description": "平静口语"}
    result = generate_script_candidates(segment, Provider(), confirmed=True, authorized_notes="可用备注",
                                        style_profile=profile)
    assert result["inferenceSource"] == "local"
    assert "套话" in calls[0][0]["content"]
    user = json.loads(calls[0][1]["content"])
    assert user["styleProfile"] == profile and user["authorizedNotes"] == "可用备注"
    assert user["budgetChars"] == 21 and user["charsPerSec"] == 4.2
    offline = generate_script_candidates(segment, confirmed=True, style_profile=profile, chars_per_sec=3)
    assert offline["stub"] and offline["styleGuidance"]["charsPerSec"] == 3
    plain = generate_script_candidates(segment, Provider(), confirmed=True)
    assert "styleGuidance" not in plain
    assert json.loads(calls[1][1]["content"]) == {
        "sceneSummary": "有人开门", "authorizedNotes": "", "draft": "", "budgetChars": 17,
    }


def test_style_heuristic_settings(media, source):
    profile = analyze_style(media, {"videoPaths": [str(source)], "useModel": False,
                                    "sceneThreshold": 0.42, "silenceDb": -10, "silenceMinSec": 0.2})["styleProfile"]
    features = profile["features"]
    assert features["sceneThreshold"] == 0.42
    assert features["silenceDb"] == -10 and features["silenceMinSec"] == 0.2
    assert features["narrationRatio"] is features["ambientRatio"] is features["musicRatio"] is None
    assert features["activeAudioRatio"] < 0.1
