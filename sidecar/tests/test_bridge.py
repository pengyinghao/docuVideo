from threading import Event

import pytest

from docuvideo_sidecar.bridge import OllamaBridge, response_object
from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.pipeline.subtitle import anchor_to_asr


def test_json_repair_preserves_string_punctuation():
    assert response_object('Here is JSON\n```json\n{"candidates":["leave ,} alone",],}\n```') == {
        "candidates": ["leave ,} alone"],
    }


@pytest.mark.parametrize("code", ["MEMORY_INSUFFICIENT", "INFERENCE_UNAVAILABLE", "MODEL_MISSING"])
def test_bridge_routes_to_smaller_model(tmp_path, monkeypatch, code):
    monkeypatch.setenv("DOCUVIDEO_WORK_DIR", str(tmp_path))
    monkeypatch.setenv("DOCUVIDEO_LLM_FALLBACK", "small:1b")
    bridge = OllamaBridge()
    monkeypatch.setattr(bridge, "installed", lambda: ["big:7b", "small:1b"])
    calls = []

    def request(_url, payload, **options):
        calls.append(payload["model"])
        if payload["model"] == "big:7b":
            raise SidecarError(code, "Big model failed")
        assert options["cancel_event"] is cancellation
        return {"message": {"content": '{"candidates":["描述画面。"]}'}}

    monkeypatch.setattr("docuvideo_sidecar.bridge.local_request", request)
    cancellation = Event()
    result = bridge.infer("script", "big:7b", {"draft": "描述画面"}, cancellation)
    assert calls == ["big:7b", "small:1b"]
    assert result["modelVersion"] == "small:1b"
    assert result["routedFrom"] == "big:7b"


def test_bridge_cancellation_stops_routing(tmp_path, monkeypatch):
    monkeypatch.setenv("DOCUVIDEO_WORK_DIR", str(tmp_path))
    bridge = OllamaBridge()
    monkeypatch.setattr(bridge, "installed", lambda: ["big:7b"])
    cancellation = Event()
    cancellation.set()
    with pytest.raises(SidecarError, match="cancelled") as error:
        bridge.infer("script", "big:7b", {}, cancellation)
    assert error.value.code == "CANCELLED"


def test_asr_anchors_confirmed_text_without_replacing_it():
    cues = [{"text": "彩色。", "start": 5, "end": 8, "needsReview": True}]
    transcript = [{"text": "彩色", "start": 0.4, "end": 1.4, "words": [
        {"text": "彩", "start": 0.4, "end": 0.8}, {"text": "色", "start": 1, "end": 1.4},
    ]}]
    assert anchor_to_asr(cues, transcript, 5, 3) == 1
    assert cues == [{"text": "彩色。", "start": 5.4, "end": 6.4, "needsReview": False,
                     "confidence": 0.8, "timingSource": "asrAnchor"}]


def test_review_uses_word_anchors_for_two_clauses_in_one_asr_segment():
    from docuvideo_sidecar.pipeline.subtitle import sync_review

    baseline = [{"text": "彩色，", "start": 0, "end": 1.5},
                {"text": "画面。", "start": 1.5, "end": 3}]
    transcript = [{"text": "彩色画面", "start": 0.4, "end": 2.4, "words": [
        {"text": "彩色", "start": 0.4, "end": 1.2},
        {"text": "画面", "start": 1.4, "end": 2.4},
    ]}]
    cues = baseline.copy()
    assert anchor_to_asr(cues, transcript, 0, 3) == 2
    review = sync_review(baseline, cues, transcript, 0, 2)
    assert review["matchedCueCount"] == 2 and review["baselineMaxErrorMs"] == 600
    assert review["segmentComparisonCount"] == 0 and not review["hardThresholdExceeded"]
    assert [cue["end"] for cue in cues] == [1.2, 2.4]


def test_discovery_model_error_names_field_without_returning_model_content(tmp_path, monkeypatch):
    from docuvideo_sidecar.pipeline.similar import QUERY_OPERATION

    monkeypatch.setenv("DOCUVIDEO_WORK_DIR", str(tmp_path))
    bridge = OllamaBridge()
    monkeypatch.setattr(bridge, "installed", lambda: ["local:2b"])
    monkeypatch.setattr("docuvideo_sidecar.bridge.local_request", lambda *args, **kwargs: {
        "message": {"content": 'Model text: {"queries": [null]}'},
    })
    with pytest.raises(SidecarError) as caught:
        bridge.infer(QUERY_OPERATION, "local:2b", {
            "frames": [{"time": 0, "seedIndex": 0, "jpegBase64": "/9j/2Q=="}],
        }, Event())
    assert caught.value.as_dict() == {
        "code": "INFERENCE_RESULT_INVALID", "message": "Model returned no usable queries",
        "detail": "queries",
    }


def test_discovery_rank_maps_candidate_index_to_id(tmp_path, monkeypatch):
    from docuvideo_sidecar.pipeline.similar import RANK_OPERATION

    monkeypatch.setenv("DOCUVIDEO_WORK_DIR", str(tmp_path))
    bridge = OllamaBridge()
    monkeypatch.setattr(bridge, "installed", lambda: ["local:2b"])

    def request(_url, payload, **options):
        assert options["timeout"] == 70
        ranks = payload["format"]["properties"]["ranks"]
        assert ranks["minItems"] == ranks["maxItems"] == 1
        assert ranks["items"]["properties"]["candidateIndex"]["enum"] == [0]
        return {"message": {"content": '''{"ranks":[
            {"candidateIndex":0,"seedIndex":0,"score":80,"reason":"同样在室外维修发动机"},
            {"candidateIndex":42,"seedIndex":0,"score":99,"reason":"无效索引"}
        ]}'''}}

    monkeypatch.setattr("docuvideo_sidecar.bridge.local_request", request)
    frame = {"time": 0, "jpegBase64": "/9j/2Q=="}
    result = bridge.infer(RANK_OPERATION, "local:2b", {
        "frames": [frame, frame], "seedCount": 1,
        "candidates": [{"id": "AAAAAAAAAAA", "title": "Engine repair"}],
    }, Event())
    assert result["ranks"] == [{"candidateIndex": 0, "id": "AAAAAAAAAAA",
                                "seedIndex": 0, "score": 80, "reason": "同样在室外维修发动机"}]
