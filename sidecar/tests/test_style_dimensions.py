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
