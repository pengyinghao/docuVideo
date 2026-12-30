import json

import pytest

from docuvideo_sidecar.bridge import inference_prompt, validate_result
from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.pipeline.style import analyze_style


@pytest.fixture
def reference(media, tmp_path):
    path = tmp_path / "faded.mp4"
    media.ffmpeg([
        "-f", "lavfi", "-i", "color=white:s=128x72:r=25:d=4",
        "-f", "lavfi", "-i", "sine=d=4",
        "-vf", "fade=in:0:20,fade=out:79:20", "-c:v", "libx264", "-c:a", "aac", str(path),
    ])
    return str(path)


def test_offline_fades_cover_and_sample_evidence(media, reference):
    payload = {"videoPaths": [reference] * 3, "useModel": False}
    profile = analyze_style(media, payload)["styleProfile"]
    features = profile["features"]
    dims = features["styleDimensions"]
    assert features["cutCount"] == 0
    keys = ("editingStyle", "coverStyle", "subtitleStyle", "narrationStyle", "audioStyle")
    for _ in range(2):
        repeat = analyze_style(media, payload)["styleProfile"]["features"]["styleDimensions"]
        assert {key: repeat[key] for key in keys} == {key: dims[key] for key in keys}
    assert dims["sampleCount"] == 1 and not dims["sampleSufficient"]
    assert dims["warnings"] == ["FEWER_THAN_3_DISTINCT_REFERENCES", "REFERENCE_SHORTER_THAN_30_SECONDS"]
    edit = dims["editingStyle"]
    assert edit["fadeInDetected"] and edit["fadeOutDetected"]
    assert edit["shotDurationsSec"]["median"] == pytest.approx(4, abs=0.03)
    assert edit["shotDurationHistogram"]["3To10Sec"] == 1
    assert dims["coverStyle"]["textDensity"] is None
    assert dims["coverStyle"]["colorTone"]["brightness"] < 0.02
    assert dims["subtitleStyle"]["position"] is None
    assert dims["subtitleStyle"]["confidence"] == 0
    assert dims["narrationStyle"]["pausesSec"] is None
    assert dims["audioStyle"]["narrationRatio"] is None


def test_local_visual_prompt_and_asr_cue_statistics(media, reference):
    class Asr:
        def ready(self):
            return True

        def transcribe(self, path, cancel):
            return [{"start": 0.1, "end": 0.8, "text": "独有原文。两字"},
                    {"start": 1.2, "end": 3.5, "text": "另外四字"}]

    class Vision:
        def infer(self, operation, payload):
            assert operation == "style"
            prompt, message, images, fields = inference_prompt(operation, payload)
            assert len(images) == 4 and json.loads(message["content"])["coverFrameIndex"] == 0
            assert "禁止转录原文" in prompt and None in fields["lines"]["enum"]
            result = {"position": "lower", "lines": 2, "contrast": "high", "emphasis": None,
                      "textDensity": "none", "composition": None, "confidence": 0.9}
            return validate_result(operation, result | {"text": "隐藏原文"}, "test-vlm")

    profile = analyze_style(media, {"videoPaths": [reference]}, provider=Asr(),
                            visual_provider=Vision())["styleProfile"]
    dims = profile["features"]["styleDimensions"]
    assert dims["subtitleStyle"]["lines"] == 2
    assert dims["subtitleStyle"]["confidence"] == 0.75
    assert dims["coverStyle"]["textDensity"] == "none"
    voice = dims["narrationStyle"]
    assert voice["sentenceLengthsChars"]["median"] == 4
    assert voice["speechRateStdDev"] > 0
    assert voice["pausesSec"]["mean"] == pytest.approx(0.4)
    assert voice["emotion"] is None and voice["perspective"] is None
    assert "原文" not in json.dumps(profile, ensure_ascii=False)


def test_visual_failure_is_explicit_and_switchable(media, reference):
    class Vision:
        def infer(self, operation, payload):
            return {"position": "made up"}

    payload = {"videoPaths": [reference]}
    profile = analyze_style(media, payload, visual_provider=Vision())["styleProfile"]
    assert "INFERENCE_UNAVAILABLE" in profile["fallbackCodes"]
    video = profile["features"]["videos"][0]["styleDimensions"]
    assert video["visualFallbackCode"] == "INFERENCE_UNAVAILABLE"
    assert video["coverStyle"]["colorTone"] is not None
    profile = analyze_style(media, payload | {"useVisualModel": False},
                            visual_provider=Vision())["styleProfile"]
    assert profile["fallbackCodes"] == ["MODEL_MISSING"]
    with pytest.raises(SidecarError, match="Invalid visual style response"):
        analyze_style(media, {"videoPaths": [reference], "allowFallback": False},
                      provider=QuietAsr(), visual_provider=Vision())


class QuietAsr:
    def ready(self):
        return True

    def transcribe(self, path, cancel):
        return []


@pytest.mark.parametrize("count", [20, 50])
def test_batch_style_samples_models_and_keeps_all_playable_videos(media, tmp_path, count):
    import shutil
    import wave
    from time import monotonic

    source = tmp_path / "speech.mp4"
    silent = tmp_path / "silent.mp4"
    media.ffmpeg([
        "-f", "lavfi", "-i", "color=blue:s=64x48:r=8:d=14",
        "-f", "lavfi", "-i", "sine=d=14", "-c:v", "libx264", "-c:a", "aac", str(source),
    ])
    media.ffmpeg([*media.local_input(source), "-an", "-c:v", "copy", str(silent)])
    paths = [tmp_path / f"reference-{index}.mp4" for index in range(count)]
    bad = paths[count // 2]
    for index, path in enumerate(paths):
        if path == bad:
            path.write_bytes(b"broken video")
        else:
            shutil.copyfile(source if index % 2 else silent, path)
    seconds, vision_calls = [], []

    class Asr(QuietAsr):
        def transcribe(self, path, cancel):
            with wave.open(str(path), "rb") as pcm:
                seconds.append(pcm.getnframes() / pcm.getframerate())
            return [{"start": 0.1, "end": 0.7, "text": "样本口播"}]

    class Vision:
        def infer(self, operation, payload):
            vision_calls.append(len(payload["frames"]))
            return {"position": "lower", "lines": 1, "contrast": "high", "emphasis": "none",
                    "textDensity": "none", "composition": "centered", "confidence": 0.9}

    start = monotonic()
    profile = analyze_style(media, {"videoPaths": list(map(str, paths)), "fullAsr": True},
                            provider=Asr(), visual_provider=Vision())["styleProfile"]
    assert monotonic() - start < 120
    features = profile["features"]
    assert features["skippedVideos"] == [{"path": str(bad), "code": "PROCESS_FAILED"}]
    assert features["analyzedVideoCount"] == count - 1
    assert features["sampledSpeechCount"] == len(seconds) == 6
    assert all(0 < duration <= 10 for duration in seconds)
    assert sum(seconds) == pytest.approx(features["speechSampledSec"])
    assert sum(seconds) <= 60
    assert vision_calls == [4] * 6
    videos = dict(zip((path for path in paths if path != bad), features["videos"], strict=True))
    speech_candidates = [path for index, path in enumerate(paths) if index % 2 and path != bad]
    expected = [speech_candidates[round(i * (len(speech_candidates) - 1) / 5)] for i in range(6)]
    assert [path for path, video in videos.items() if video["speechSampledSec"]] == expected
    assert all(video["sceneSampledSec"] == 12 for video in videos.values())
    assert all(video["styleDimensions"]["coverStyle"]["colorTone"] for video in videos.values())
    dims = features["styleDimensions"]
    assert dims["subtitleStyle"]["position"] == "lower"
    assert dims["narrationStyle"]["sentenceLengthsChars"]["count"] == 6
    assert dims["sampleCount"] == count - 1
    assert all(0 <= features[key] <= 1 for key in (
        "activeAudioRatio", "silenceRatio", "speechRatio", "speechCoverageRatio",
        "speechSampleRatio", "unclassifiedActiveAudioRatio",
    ))


def test_style_request_bounds_and_path_validation(media, tmp_path, reference):
    from docuvideo_sidecar.contracts import bind_request

    root = tmp_path.resolve()
    assert len(bind_request({"videoPaths": [reference] * 50}, [root])["videoPaths"]) == 50
    for paths in ([], [reference] * 51):
        for run in (lambda p: bind_request(p, [root]), lambda p: analyze_style(media, p)):
            with pytest.raises(SidecarError) as exc:
                run({"videoPaths": paths})
            assert exc.value.code == "BAD_REQUEST"
    for path, code in [(root / "wrong.wav", "BAD_REQUEST"),
                       (root.parent / "outside.mp4", "PATH_FORBIDDEN")]:
        with pytest.raises(SidecarError) as exc:
            bind_request({"videoPaths": [str(path)]}, [root])
        assert exc.value.code == code
    missing = [str(root / f"missing-{index}.mp4") for index in range(2)]
    with pytest.raises(SidecarError) as exc:
        analyze_style(media, {"videoPaths": missing, "useModel": False})
    assert exc.value.code == "BAD_REQUEST"
    assert exc.value.detail == {"skippedVideos": [
        {"path": path, "code": "NOT_FOUND"} for path in missing
    ]}
