import base64
import json
import shutil
from threading import Event
from time import monotonic
from urllib.error import HTTPError

import pytest

from docuvideo_sidecar.bridge import inference_prompt
from docuvideo_sidecar.config import Config
from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.pipeline.ingest import Ingest
from docuvideo_sidecar.pipeline.providers import LocalHTTPProvider
from docuvideo_sidecar.pipeline.similar import QUERY_OPERATION, RANK_OPERATION
from docuvideo_sidecar.pipeline.subtitle import FasterWhisperProvider
from docuvideo_sidecar.runner import CommandFailed, check_cancel
from docuvideo_sidecar.server import SidecarServer
from test_http import get_json, request, serving

FIRST = "AAAAAAAAAAA"
SECOND = "BBBBBBBBBBB"
THIRD = "CCCCCCCCCCC"
EXCLUDED = "DDDDDDDDDDD"
CHINESE = "EEEEEEEEEEE"
QUERIES = ["river nature documentary", "rivers and valleys", "河流 自然 纪录片"]


def events(base, task):
    with request(base, f"/tasks/{task['taskId']}/events") as response:
        assert response.headers.get_content_type() == "application/x-ndjson"
        return [json.loads(line) for line in response]


@pytest.fixture
def discovery(media, source, monkeypatch):
    actual = media.run
    jpeg = media.jpeg_at(source, 0)
    calls = {"search": [], "thumb": []}

    def runner(args, **kwargs):
        if args[0] == media.config.yt_dlp:
            calls["search"].append(args[-1])
            check_cancel(kwargs["cancel_event"])
            return b"\n".join(json.dumps({
                "id": identifier, "title": title, "duration": 720,
                "description": "discard this", "replay_count": 99,
            }).encode() for identifier, title in [
                (EXCLUDED, "Made before"), (FIRST, "River scenery"),
                (FIRST, "Duplicate"), (SECOND, "Nature river"), (THIRD, "Another Documentary"),
                (CHINESE, "修车频道"),
            ])
        if args[0] == "curl":
            calls["thumb"].append(args[-1])
            assert kwargs["max_output_bytes"] == 512 * 1024
            assert kwargs["timeout"] == 5
            assert args[-1].startswith("https://i.ytimg.com/vi/")
            if THIRD in args[-1]:
                raise CommandFailed("Unavailable thumbnail")
            return jpeg
        return actual(args, **kwargs)

    monkeypatch.setattr(media, "run", runner)
    monkeypatch.setattr(FasterWhisperProvider, "ready", lambda self: False)
    return media, source, calls


def test_multiseed_model_search_and_rank(discovery, monkeypatch):
    media, source, calls = discovery
    other = source.with_name("other.mp4")
    shutil.copyfile(source, other)
    model_calls = []

    def model(self, operation, payload, *, cancel_event):
        check_cancel(cancel_event)
        _, message, images, fields = inference_prompt(operation, payload)
        assert images and "images" not in message
        model_calls.append(operation)
        if operation == QUERY_OPERATION:
            assert set(json.loads(message["content"])["seedIndices"]) == {0, 1}
            assert len(images) == 4
            assert set(fields) == {"queries"}
            return {"topics": ["rivers"], "queries": QUERIES, "visualStyleNotes": "自然场景"}
        assert len(images) == 3
        assert payload["candidateContactSheet"] is True
        assert list(fields) == ["ranks"]
        return {"ranks": [{"id": row["id"], "score": 94 if row["id"] == SECOND else 61,
                           "reason": "相似的自然场景", "seedIndex": 1}
                          for row in payload["candidates"]]}

    monkeypatch.setattr(LocalHTTPProvider, "infer", model)
    config = Config(port=0, token="test-token", allowed_roots=str(source.parent),
                    inference_url="http://127.0.0.1:1/infer", vlm_model="test")
    with serving(SidecarServer(config, media=media)) as base:
        task = get_json(base, "/tasks", {"kind": "ingest.findSimilar", "payload": {
            "referencePath": str(source), "referencePaths": [str(source), str(other)],
            "limit": 2, "queries": ["Extra query", QUERIES[0].upper(), "钢板"], "excludeIds": [EXCLUDED],
        }})
        received = events(base, task)
    assert [received[0]["status"], received[-1]["status"]] == ["queued", "completed"]
    assert {event["stage"] for event in received} >= {"analyze", "search", "rerank"}
    result = received[-1]["result"]
    assert result["reference"] == {"durationSec": 8.0, "seedCount": 2,
                                   "topics": ["rivers"], "visualStyleNotes": "自然场景"}
    assert [seed["path"] for seed in result["seeds"]] == [str(source), str(other)]
    assert result["seeds"] == result["references"]
    assert all(len(seed["sampleFrames"]) == 3 for seed in result["seeds"])
    assert result["method"] == "vlm" and result["usedFallback"] is False
    assert set(result["timingsMs"]) == {"analyze", "search", "rerank"}
    assert result["excludedCount"] == 1 and result["excludedIds"] == [EXCLUDED]
    assert result["queries"] == ["Extra query", *(q.upper() if i == 0 else q
                                                   for i, q in enumerate(QUERIES) if q.isascii())]
    assert all(query.startswith("ytsearch26:") and query.isascii() for query in calls["search"])
    assert any("Discarded" in note for note in result["notes"])
    assert result["excludedChineseCount"] == 1
    assert any("Excluded 1 Chinese" in note for note in result["notes"])
    assert model_calls == [QUERY_OPERATION, RANK_OPERATION]
    assert len(calls["thumb"]) == 3 and all(EXCLUDED not in url for url in calls["thumb"])
    candidates = result["candidates"]
    assert [c["id"] for c in candidates] == [SECOND, FIRST]
    assert candidates[0]["similarity"] > candidates[1]["similarity"] > 50
    for candidate in candidates:
        assert candidate["matchedQueries"] == result["queries"]
        assert candidate["seedIndex"] == 1 and candidate["rightsStatus"] == "unknown"
        assert candidate["webpageUrl"] == f'https://www.youtube.com/watch?v={candidate["id"]}'
        assert set(candidate) == {"id", "title", "thumbnail", "uploader", "webpageUrl", "rightsStatus",
                                  "durationSec", "similarity", "similarityReason", "seedIndex",
                                  "confidence", "method", "matchedQueries"}


def test_no_model_offline_signals_and_thumbnail_failure(discovery):
    media, source, calls = discovery
    config = Config(port=0, token="test-token", allowed_roots=str(source.parent),
                    work_dir=source.parent)
    with serving(SidecarServer(config, media=media)) as base:
        discovery_task = get_json(base, "/tasks", {"kind": "ingest.findSimilar", "payload": {
            "referencePath": str(source), "queries": QUERIES,
            "excludeUrls": [f"https://youtu.be/{EXCLUDED}"],
        }})
        terminal = events(base, discovery_task)[-1]
    assert terminal["status"] == "completed", terminal.get("error")
    result = terminal["result"]
    assert result["method"] == "heuristic" and result["usedFallback"] is True
    assert result["reference"]["durationSec"] == 4
    assert result["queries"] == [q for q in QUERIES if q.isascii()]
    by_id = {candidate["id"]: candidate for candidate in result["candidates"]}
    assert set(by_id) == {FIRST, SECOND, THIRD}
    assert by_id[FIRST]["similarity"] > by_id[THIRD]["similarity"]
    assert "Thumbnail unavailable" in by_id[THIRD]["similarityReason"]
    assert all(c["confidence"] == "low" and 0 <= c["similarity"] <= 50 for c in by_id.values())


def test_keyword_search_exclusions(discovery):
    media, source, calls = discovery
    config = Config(port=0, token="test-token", allowed_roots=str(source.parent))
    with serving(SidecarServer(config, media=media)) as base:
        task = get_json(base, "/tasks", {"kind": "ingest.search", "payload": {
            "query": "river", "limit": 2, "excludeIds": [EXCLUDED, EXCLUDED],
        }})
        result = events(base, task)[-1]["result"]
    assert calls["search"] == ["ytsearch26:river"]
    assert result["excludedCount"] == 1 and result["excludedIds"] == [EXCLUDED]
    assert [candidate["id"] for candidate in result["candidates"]] == [FIRST, SECOND]


def test_reference_path_binding_and_strict_mode(discovery):
    media, source, _ = discovery
    allowed = source.parent / "allowed"
    allowed.mkdir()
    valid = allowed / source.name
    shutil.copyfile(source, valid)
    escape = allowed / "escape.mp4"
    escape.symlink_to(source)
    config = Config(port=0, token="test-token", allowed_roots=str(allowed))
    with serving(SidecarServer(config, media=media)) as base:
        for payload in ({"referencePath": str(source)}, {"referencePaths": [str(valid), str(escape)]}):
            with pytest.raises(HTTPError) as caught:
                get_json(base, "/tasks", {"kind": "ingest.findSimilar", "payload": payload})
            with caught.value as response:
                assert response.code == 403 and json.load(response)["code"] == "PATH_FORBIDDEN"
        for paths in ([], [str(valid)] * 51, [str(valid), str(allowed / "bad.txt")]):
            with pytest.raises(HTTPError) as caught:
                get_json(base, "/tasks", {"kind": "ingest.findSimilar",
                                          "payload": {"referencePaths": paths}})
            with caught.value as response:
                assert response.code == 400 and json.load(response)["code"] == "BAD_REQUEST"
        for payload, error in [
            ({"referencePath": str(allowed / "absent.mp4")}, "BAD_REQUEST"),
            ({"referencePath": str(valid), "allowFallback": False}, "MODEL_MISSING"),
            ({"referencePath": str(valid), "excludeIds": ["not-an-id"]}, "BAD_REQUEST"),
        ]:
            task = get_json(base, "/tasks", {"kind": "ingest.findSimilar", "payload": payload})
            terminal = events(base, task)[-1]
            assert terminal["status"] == "failed" and terminal["error"]["code"] == error


def test_running_discovery_cancels_search(discovery, monkeypatch):
    media, source, _ = discovery
    runner = media.run
    started = Event()

    def blocking(args, **kwargs):
        if args[0] == media.config.yt_dlp:
            started.set()
            for _ in range(100):
                check_cancel(kwargs["cancel_event"])
                Event().wait(0.02)
            pytest.fail("Search did not receive cancellation")
        return runner(args, **kwargs)

    monkeypatch.setattr(media, "run", blocking)
    config = Config(port=0, token="test-token", allowed_roots=str(source.parent))
    with serving(SidecarServer(config, media=media)) as base:
        task = get_json(base, "/tasks", {"kind": "ingest.findSimilar", "payload": {
            "referencePath": str(source), "queries": ["river"],
        }})
        assert started.wait(3)
        get_json(base, f"/tasks/{task['taskId']}/cancel", {})
        terminal = events(base, task)[-1]
    assert terminal["status"] == "cancelled" and terminal["error"]["code"] == "CANCELLED"


def test_model_rerank_error_is_reported(discovery, monkeypatch):
    media, source, _ = discovery

    def model(self, operation, payload, *, cancel_event):
        if operation == QUERY_OPERATION:
            return {"topics": ["rivers"], "queries": QUERIES, "visualStyleNotes": "自然场景"}
        raise SidecarError("INFERENCE_UNAVAILABLE", "Mock model stopped")

    monkeypatch.setattr(LocalHTTPProvider, "infer", model)
    config = Config(port=0, token="test-token", allowed_roots=str(source.parent))
    with serving(SidecarServer(config, media=media)) as base:
        task = get_json(base, "/tasks", {"kind": "ingest.findSimilar", "payload": {
            "referencePath": str(source), "excludeIds": [EXCLUDED],
        }})
        terminal = events(base, task)[-1]
    assert terminal["status"] == "completed"
    assert terminal["result"]["usedFallback"] is True
    assert "INFERENCE_UNAVAILABLE" in " ".join(terminal["result"]["notes"])


def test_fallback_speech_queries_use_both_seeds(discovery, monkeypatch):
    media, source, calls = discovery
    other = source.with_name("other.mp4")
    shutil.copyfile(source, other)
    audio_files = []

    def transcribe(self, path, cancel):
        assert path.read_bytes().startswith(b"RIFF")
        audio_files.append(path)
        repeated = "waterfall" if len(audio_files) == 1 else "rainforest"
        return [{"text": f"The {repeated} was visible. A {repeated}."}]

    monkeypatch.setattr(FasterWhisperProvider, "ready", lambda self: True)
    monkeypatch.setattr(FasterWhisperProvider, "transcribe", transcribe)
    config = Config(port=0, token="test-token", allowed_roots=str(source.parent))
    with serving(SidecarServer(config, media=media)) as base:
        task = get_json(base, "/tasks", {"kind": "ingest.findSimilar", "payload": {
            "referencePaths": [str(source), str(other)], "useModel": False,
            "excludeIds": [EXCLUDED],
        }})
        terminal = events(base, task)[-1]
    assert terminal["status"] == "completed", terminal.get("error")
    assert terminal["result"]["queries"] == ["waterfall", "rainforest"]
    assert len(audio_files) == 2 and all(not audio.exists() for audio in audio_files)


@pytest.mark.parametrize("count", [1, 20, 50])
def test_candidate_and_visual_batch_caps(discovery, monkeypatch, count):
    from docuvideo_sidecar.pipeline import similar

    media, source, _ = discovery
    jpeg = media.jpeg_at(source, 0)
    seeded = []
    ranks, query_calls = [], []
    paths = [str(source)]
    for index in range(1, count):
        path = source.with_name(f"seed-{index}.mp4")
        if count != 20 or index != 1:
            shutil.copyfile(source, path)
        paths.append(str(path))
    valid_paths = paths[:1] + paths[2:] if count == 20 else paths

    def search(self, query, limit, **kwargs):
        assert limit == 20
        first = len(seeded)
        candidates = [{"id": f"video{i:06}", "title": query, "durationSec": 720}
                      for i in range(first, first + limit)]
        seeded.extend(candidates)
        return {"candidates": candidates}

    def model(self, operation, payload, *, cancel_event):
        _, message, images, _ = inference_prompt(operation, payload)
        if operation == QUERY_OPERATION:
            indices = json.loads(message["content"])["seedIndices"]
            assert len(images) == (3 if count == 1 else 4)
            assert set(indices) <= set(range(len(valid_paths)))
            assert indices[0] == 0 and max(indices) == len(valid_paths) - 1
            query_calls.append(indices)
            return {"topics": ["rivers"], "queries": QUERIES, "visualStyleNotes": "自然场景"}
        assert len(images) == payload["seedCount"] + 1 <= 5
        assert payload["seedCount"] == min(4, len(valid_paths))
        assert payload["frames"][payload["seedCount"] - 1]["seedIndex"] == len(valid_paths) - 1
        ranks.append(len(payload["candidates"]))
        return {"ranks": [{"id": c["id"], "score": 90, "reason": "相似场景",
                           "seedIndex": payload["seedCount"] - 1}
                          for c in payload["candidates"]]}

    calls = []

    def thumb(media, identifier, path, cancel):
        calls.append(identifier)
        return jpeg, [1.0] + [0.0] * 63

    monkeypatch.setattr(Ingest, "search", search)
    monkeypatch.setattr(similar, "thumbnail", thumb)
    monkeypatch.setattr(LocalHTTPProvider, "infer", model)
    config = Config(port=0, token="test-token", allowed_roots=str(source.parent))
    with serving(SidecarServer(config, media=media)) as base:
        started = monotonic()
        task = get_json(base, "/tasks", {"kind": "ingest.findSimilar", "payload": {
            "referencePath": str(source), "referencePaths": paths,
            "limit": 20, "queries": ["mountain river"],
        }})
        terminal = events(base, task)[-1]
        assert monotonic() - started < similar.SEED_SAMPLE_TIMEOUT
    assert terminal["status"] == "completed", terminal.get("error")
    result = terminal["result"]
    assert len(seeded) == 60 and len(set(calls)) == 30
    assert len(query_calls) == 1
    assert len(ranks) == 4 and max(ranks) == 4
    assert [seed["path"] for seed in result["seeds"]] == valid_paths
    assert all(len(seed["sampleFrames"]) == (3 if count == 1 else 1) for seed in result["seeds"])
    assert result["skippedSeeds"] == ([{"path": paths[1], "code": "BAD_REQUEST"}] if count == 20 else [])
    assert len(result["candidates"]) == 20
    for candidate in result["candidates"]:
        assert 0 <= candidate["seedIndex"] < len(valid_paths)
        assert 0 <= candidate["similarity"] <= 100
        if candidate["method"] == "vlm":
            assert candidate["seedIndex"] == len(valid_paths) - 1


def test_large_seed_audio_budget(tmp_path, monkeypatch):
    from docuvideo_sidecar.pipeline import similar

    clock = [0]
    monkeypatch.setattr(similar, "monotonic", lambda: clock[0])
    sampled = []

    def extract(media, path, duration, audio, max_seconds, cancel):
        sampled.append((path, max_seconds))
        assert not cancel.is_set()

    class SlowASR:
        def ready(self):
            return True

        def transcribe(self, audio, cancel):
            clock[0] = cancel.end
            check_cancel(cancel)

    monkeypatch.setattr(similar, "sample_speech", extract)
    seeds = [({"path": str(index), "durationSec": 100}, [], [], True) for index in range(50)]
    notes, progress = [], []
    result = similar.speech_queries(None, SlowASR(), seeds, tmp_path, notes, 25,
                                    lambda *event: progress.append(event), similar.Deadline(None, 165))
    assert result == []
    assert sampled == [(str(index), 5) for index in (0, 10, 20, 29, 39, 49)]
    assert sum(seconds for _, seconds in sampled) <= 60
    assert clock[0] == 35 and len(progress) == 6
    assert any("PROCESS_TIMEOUT" in note for note in notes)


@pytest.mark.parametrize("code", ["INGEST_NETWORK", "INGEST_RATE_LIMITED", "INGEST_UNAVAILABLE"])
def test_search_preserves_platform_error(discovery, monkeypatch, code):
    media, source, _ = discovery

    def unavailable(*args, **kwargs):
        raise SidecarError(code, "Mock YouTube search failure")

    monkeypatch.setattr(Ingest, "search", unavailable)
    config = Config(port=0, token="test-token", allowed_roots=str(source.parent))
    with serving(SidecarServer(config, media=media)) as base:
        task = get_json(base, "/tasks", {"kind": "ingest.findSimilar", "payload": {
            "referencePath": str(source), "queries": ["river"], "useModel": False,
        }})
        terminal = events(base, task)[-1]
    assert terminal["status"] == "failed" and terminal["error"]["code"] == code


def test_no_semantic_queries_returns_actionable_error(discovery):
    media, source, calls = discovery
    config = Config(port=0, token="test-token", allowed_roots=str(source.parent))
    with serving(SidecarServer(config, media=media)) as base:
        task = get_json(base, "/tasks", {"kind": "ingest.findSimilar", "payload": {
            "referencePath": str(source), "useModel": False, "excludeChinese": False,
        }})
        terminal = events(base, task)[-1]
    assert terminal["status"] == "failed"
    assert terminal["error"]["code"] == "NEEDS_QUERIES"
    assert calls["search"] == []


@pytest.mark.parametrize("first", ["timeout", "invalid", "Chinese only"])
def test_query_retry_keeps_usable_content_and_uses_fewer_frames(first, monkeypatch):
    from docuvideo_sidecar.pipeline import similar

    clock = [0]
    monkeypatch.setattr(similar, "monotonic", lambda: clock[0])
    calls, notes = [], []

    def infer(model, operation, payload, cancel):
        calls.append(payload)
        if len(calls) == 1:
            if first == "timeout":
                clock[0] += similar.QUERY_TIMEOUT + 1
                check_cancel(cancel)
            if first == "invalid":
                return {"queries": []}
            return {"queries": ["卡车维修"], "topics": ["卡车"]}
        return {"queries": {"en": ["truck repair"], "zh": ["拖拉机维修"]}}

    monkeypatch.setattr(similar, "infer_with_cancel", infer)
    result = similar.discover_queries(object(), [1], [2, 3], notes, similar.Deadline(None, 300))
    assert calls == [{"frames": [1, 2, 3], "retry": False}, {"frames": [1], "retry": True}]
    assert result["queries"][-2:] == ["拖拉机维修", "truck repair"]
    if first == "Chinese only":
        assert result["queries"][0] == "卡车维修"
        assert result["topics"] == ["卡车"]
    assert notes


def test_query_normalization_retains_language_beyond_query_cap():
    from docuvideo_sidecar.pipeline.similar import validated_analysis

    result = validated_analysis({
        "queries": ["卡车维修", None, "", "农机", "拆卸", "车间", "安装", "修车", "Truck repair"],
        "visualStyleNotes": " 现场实拍 ", "topics": [None, "卡车", "卡车"],
    })
    assert result == {
        "queries": ["卡车维修", "农机", "拆卸", "车间", "安装", "Truck repair"],
        "visualStyleNotes": "现场实拍", "topics": ["卡车"],
    }
    assert validated_analysis({"queries": ["卡车维修", "truck repair"]}) == {
        "queries": ["卡车维修", "truck repair"],
    }


@pytest.mark.parametrize("vehicle", ["卡车", "拖拉机"])
def test_chinese_offline_keywords(vehicle):
    from docuvideo_sidecar.pipeline.similar import speech_terms

    terms = speech_terms([
        {"text": f"今天在巴基斯坦，他们在维修这个{vehicle}。"},
        {"text": f"这辆{vehicle}在维修。这里是巴基斯坦。"},
    ])
    assert set(terms) == {vehicle, "维修", "巴基斯坦"}
    assert speech_terms([{"text": "就是那个，然后就是那个。"}]) == []


def test_ranking_keeps_valid_rows_from_incomplete_reply():
    from docuvideo_sidecar.pipeline.similar import validated_ranks

    valid = {"id": FIRST, "score": 85, "reason": "修理卡车", "seedIndex": 0}
    assert validated_ranks({"ranks": [valid, valid | {"id": SECOND, "score": 101}]},
                           {FIRST, SECOND}, 1) == {FIRST: (85, "修理卡车", 0)}


def test_speech_terms_avoid_overlapping_fragments():
    from docuvideo_sidecar.pipeline.similar import speech_terms

    assert speech_terms([{"text": "制动拉杆接回。制动拉杆接回。"}]) == ["制动拉杆", "接回"]


@pytest.mark.parametrize(("budget", "elapsed", "timeout_batches", "expected_batches", "scored_indices"), [
    (95, 12, set(), [4, 4, 2], set(range(10))),
    (95, 90, set(), [4], set(range(4))),
    (95, 12, {2}, [4, 4, 2], {*range(4), 8, 9}),
    (68, 28, {3}, [4, 4, 2], set(range(8))),
])
def test_four_seed_ten_candidate_rank_budget(
    discovery, monkeypatch, budget, elapsed, timeout_batches, expected_batches, scored_indices,
):
    from docuvideo_sidecar.pipeline import similar

    media, source, _ = discovery
    jpeg = media.jpeg_at(source, 0, max_edge=320)
    colors = [1.0] + [0.0] * 63
    seeds = [({"durationSec": 4}, [similar.model_frame(0, jpeg, i)], [colors], False) for i in range(4)]
    candidates = [{"id": f"video{i:06}", "title": "river", "durationSec": 4, "matchedQueries": ["river"]}
                  for i in range(10)]
    clock = [0]
    monkeypatch.setattr(similar, "monotonic", lambda: clock[0])
    monkeypatch.setattr(similar, "thumbnail", lambda *_: (jpeg, colors))
    calls, notes = [], []

    def infer(model, operation, payload, cancel):
        _, _, images, _ = inference_prompt(operation, payload)
        batch = payload["candidates"]
        assert operation == RANK_OPERATION and len(images) == 5
        assert 8 <= cancel.end - clock[0] <= similar.RANK_TIMEOUT
        calls.append(len(batch))
        for index, encoded in enumerate(images):
            path = source.parent / f"rank-inspect-{index}.jpg"
            path.write_bytes(base64.b64decode(encoded))
            info = json.loads(media.run([media.config.ffprobe, "-v", "error", "-show_streams",
                                         "-of", "json", str(path)]))["streams"][0]
            size = info["width"], info["height"]
            assert max(size) <= 384
            if index == 4:
                assert size == (384, 384 if len(batch) > 2 else 192)
        if len(calls) in timeout_batches:
            clock[0] = cancel.end
            check_cancel(cancel)
        if elapsed < budget - 10:
            assert cancel.end - clock[0] >= elapsed
        clock[0] += elapsed
        return {"ranks": [{"id": row["id"], "score": 90, "reason": "River", "seedIndex": 3}
                          for row in batch]}

    monkeypatch.setattr(similar, "infer_with_cancel", infer)
    result = similar.rank(media, candidates, ["river"], seeds, object(), True, source.parent, notes,
                          lambda *_: None, similar.Deadline(None, budget), 10)
    assert calls == expected_batches
    for index, row in enumerate(result):
        if index in scored_indices:
            assert row["method"] == "vlm" and row["seedIndex"] == 3
        else:
            assert row["method"] == "heuristic" and row["confidence"] == "low"
    if timeout_batches:
        assert any("batch timed out" in note for note in notes)
    elif len(scored_indices) < 10:
        assert any("reached its time budget" in note for note in notes)
    else:
        assert not notes


def test_english_query_failure_still_runs_visual_rank(discovery, monkeypatch):
    media, source, calls = discovery

    def infer(self, operation, payload, *, cancel_event):
        if operation == QUERY_OPERATION:
            return {"queries": ["钢板", "师傅"]}
        return {"ranks": [{"id": row["id"], "score": 20, "reason": "Different scene", "seedIndex": 0}
                          for row in payload["candidates"]]}

    monkeypatch.setattr(LocalHTTPProvider, "infer", infer)
    config = Config(port=0, token="test-token", allowed_roots=str(source.parent))
    with serving(SidecarServer(config, media=media)) as base:
        task = get_json(base, "/tasks", {"kind": "ingest.findSimilar", "payload": {
            "referencePath": str(source), "limit": 2, "queries": ["钢板", "river"], "useModel": True,
            "excludeIds": [EXCLUDED],
        }})
        result = events(base, task)[-1]["result"]
    assert result["queries"] == ["river"]
    assert calls["search"] == ["ytsearch26:river"]
    assert result["method"] == "vlm" and result["usedFallback"]
    assert [row["similarity"] for row in result["candidates"]] == [20, 20]
    assert any("INFERENCE_RESULT_INVALID" in note for note in result["notes"])


def test_min_duration_filters_short_and_unknown_without_filtering_seeds(media, source, monkeypatch):
    from docuvideo_sidecar.pipeline.subtitle import FasterWhisperProvider

    monkeypatch.setattr(FasterWhisperProvider, "ready", lambda self: False)
    actual = media.run
    jpeg = media.jpeg_at(source, 0)
    entries = [
        {"id": "SHORT000001", "title": "Short clip 1m", "duration": 59},
        {"id": "SHORT000002", "title": "Almost 10m", "duration": 599},
        {"id": "UNKNOWN0001", "title": "Unknown duration", "duration": None},
        {"id": "EXACT10M001", "title": "Exact 10m truck repair", "duration": 600},
        {"id": "LONG20M0001", "title": "Full 20m truck rebuild", "duration": 1200},
    ]

    def runner(args, **kwargs):
        if args[0] == media.config.yt_dlp:
            return b"\n".join(json.dumps(row).encode() for row in entries)
        if args[0] == "curl":
            return jpeg
        return actual(args, **kwargs)

    monkeypatch.setattr(media, "run", runner)
    config = Config(port=0, token="test-token", allowed_roots=str(source.parent))
    with serving(SidecarServer(config, media=media)) as base:
        # 1) ingest.search defaults to minDurationSec=600
        search_task = get_json(base, "/tasks", {"kind": "ingest.search", "payload": {
            "query": "truck repair", "limit": 10,
        }})
        search_res = events(base, search_task)[-1]["result"]
        assert [c["id"] for c in search_res["candidates"]] == ["EXACT10M001", "LONG20M0001"]
        assert search_res["excludedShortCount"] == 3
        assert any("shorter than 10min" in note for note in search_res["notes"])

        # 2) ingest.search with minDurationSec=0 disables duration filter
        unfiltered_task = get_json(base, "/tasks", {"kind": "ingest.search", "payload": {
            "query": "truck repair", "limit": 10, "minDurationSec": 0,
        }})
        unfiltered_res = events(base, unfiltered_task)[-1]["result"]
        assert len(unfiltered_res["candidates"]) == 5
        assert unfiltered_res["excludedShortCount"] == 0

        # 3) ingest.findSimilar keeps short local reference seed (4s) while filtering short YouTube candidates
        similar_task = get_json(base, "/tasks", {"kind": "ingest.findSimilar", "payload": {
            "referencePath": str(source), "queries": ["truck repair"], "useModel": False, "limit": 10,
        }})
        similar_res = events(base, similar_task)[-1]["result"]
        assert similar_res["reference"]["durationSec"] == 4
        assert similar_res["minDurationSec"] == 600
        assert similar_res["excludedShortCount"] == 3
        assert {c["id"] for c in similar_res["candidates"]} == {"EXACT10M001", "LONG20M0001"}
        assert any("shorter than 10min" in note for note in similar_res["notes"])

        # 4) invalid minDurationSec rejected
        for bad in (-1, True, "600", 10801):
            bad_task = get_json(base, "/tasks", {"kind": "ingest.search", "payload": {
                "query": "truck repair", "minDurationSec": bad,
            }})
            terminal = events(base, bad_task)[-1]
            assert terminal["status"] == "failed" and terminal["error"]["code"] == "BAD_REQUEST"
