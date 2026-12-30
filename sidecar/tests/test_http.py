import json
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Event, Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from docuvideo_sidecar.config import Config
from docuvideo_sidecar.runner import check_cancel
from docuvideo_sidecar.server import SidecarServer


@contextmanager
def serving(server):
    thread = Thread(target=server.serve_forever)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def request(base, path, body=None, token="test-token"):
    return urlopen(Request(
        base + path, data=None if body is None else json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "X-Internal-Token": token},
    ), timeout=5)


def get_json(base, path, body=None, **kwargs):
    with request(base, path, body, **kwargs) as response:
        return json.load(response)


def test_health_task_events_replay_and_rust_callback(source):
    received = []
    completed = Event()

    class RustStub(BaseHTTPRequestHandler):
        def do_POST(self):
            received.append((self.path, self.headers["X-Internal-Token"],
                             json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
            self.send_response(200)
            self.end_headers()
            if self.path.endswith("/complete"):
                completed.set()

    with serving(ThreadingHTTPServer(("127.0.0.1", 0), RustStub)) as callback_url:
        with serving(SidecarServer(Config(port=0, token="test-token", callback_url=callback_url,
                                          allowed_roots=str(source.parent),
                                          callback_token="rust-token"))) as base:
            health = get_json(base, "/health", token="")
            assert health["ffmpegOk"] and not health["models"]["asr"]["available"]
            with pytest.raises(HTTPError) as unauthorized:
                get_json(base, "/voices", token="incorrect")
            assert unauthorized.value.code == 401
            task = get_json(base, "/tasks", {
                "taskId": "rust-task", "kind": "media.probe", "payload": {"path": str(source)},
            })
            assert task["taskId"] == "rust-task"
            with request(base, "/tasks/rust-task/events") as response:
                assert response.headers.get_content_type() == "application/x-ndjson"
                events = [json.loads(line) for line in response]
            assert [event["seq"] for event in events] == [1, 2, 3]
            assert all({"taskId", "stage", "progress", "message"} <= event.keys() for event in events)
            assert events[-1]["status"] == "completed" and events[-1]["result"]["hasAudio"]
            with request(base, "/tasks/rust-task/events?afterSeq=2") as response:
                assert [json.loads(line) for line in response] == events[-1:]
            assert get_json(base, "/tasks/rust-task")["progress"] == 100
            assert completed.wait(3)
    assert [item[0] for item in received] == [
        "/internal/v1/tasks/rust-task/progress", "/internal/v1/tasks/rust-task/complete",
    ]
    assert all(item[1] == "rust-token" for item in received)
    assert received[-1][2]["resultPayload"]["duration"] == 4


def test_http_errors_and_cancel():
    started = Event()

    def polling(_payload, _progress, cancel):
        started.set()
        cancel.wait(3)
        check_cancel(cancel)

    server = SidecarServer(Config(port=0, token="test-token", max_pending=1))
    server.tasks.operations["test.poll"] = polling
    with serving(server) as base:
        for url, body, code in [
            ("/tasks/missing", None, "NOT_FOUND"),
            ("/tasks", {"kind": "unknown"}, "NOT_IMPLEMENTED"),
            ("/tasks", {}, "BAD_REQUEST"),
        ]:
            with pytest.raises(HTTPError) as err:
                get_json(base, url, body)
            with err.value as response:
                assert json.load(response)["code"] == code

        running = get_json(base, "/tasks", {"kind": "test.poll"})["taskId"]
        assert started.wait(2)
        queued = get_json(base, "/tasks", {"kind": "test.poll"})["taskId"]
        cancelled = get_json(base, f"/tasks/{queued}/cancel", {})
        assert cancelled["status"] == "cancelled"
        replacement = get_json(base, "/tasks", {"kind": "test.poll"})["taskId"]
        for identifier in (replacement, running):
            assert get_json(base, f"/tasks/{identifier}/cancel", {})["cancelRequested"]
            with request(base, f"/tasks/{identifier}/events") as response:
                terminal = [json.loads(line) for line in response][-1]
            assert terminal["status"] == "cancelled"
            assert terminal["error"]["code"] == "CANCELLED"
        with pytest.raises(HTTPError) as err:
            get_json(base, f"/tasks/{running}/cancel", {})
        with err.value as response:
            assert json.load(response)["code"] == "INVALID_TRANSITION"


def terminal(base, task_id):
    with request(base, f"/tasks/{task_id}/events") as response:
        return [json.loads(line) for line in response][-1]


def test_auth_path_binding_and_rights(source, tmp_path, rights):
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    (allowed / "escape").symlink_to(source)
    (allowed / "source.mp4").write_bytes(source.read_bytes())
    with serving(SidecarServer(Config(port=0))) as base:
        assert get_json(base, "/health", token="")["service"] == "docuvideo-engine"
        for path, body in [("/voices", None), ("/tasks", {}), ("/tasks/x", None),
                           ("/tasks/x/events", None), ("/tasks/x/cancel", {})]:
            with pytest.raises(HTTPError) as exc:
                get_json(base, path, body)
            assert exc.value.code == 401 and json.load(exc.value)["code"] == "UNAUTHORIZED"

    with serving(SidecarServer(Config(port=0, callback_token="test-token",
                                      allowed_roots=str(allowed)))) as base:
        voices = get_json(base, "/voices")["voices"]
        assert [voice["id"] for voice in voices] == [
            "voice-docu-male", "voice-warm-female", "voice-casual-host", "voice-news-anchor",
        ]
        assert not any(voice["available"] for voice in voices)
        assert [(voice["status"], voice["licenseStatus"]) for voice in voices] == [
            ("preset", "unverified"), ("preset", "verified"), ("preset", "verified"),
            ("preset", "verified"),
        ]
        assert [voice["speakerId"] for voice in voices[1:]] == [3, 58, 59]
        for path in (source, allowed / "escape", allowed / ".." / source.name):
            with pytest.raises(HTTPError) as exc:
                get_json(base, "/tasks", {"kind": "media.probe", "payload": {"path": str(path)}})
            assert exc.value.code == 403 and json.load(exc.value)["code"] == "PATH_FORBIDDEN"
        with pytest.raises(HTTPError) as exc:
            get_json(base, "/tasks", {"kind": "ingest.importLocal", "payload": {"materialId": "../x"}})
        assert exc.value.code == 400
        payload = {"path": str(allowed / "source.mp4"), "dest": str(allowed / "copy.mp4"),
                   "materialId": "material-1"}
        unknown = get_json(base, "/tasks", {"kind": "ingest.importLocal",
                           "payload": payload | {"rights": rights | {"status": "UNKNOWN"}}})
        assert terminal(base, unknown["taskId"])["error"]["code"] == "RIGHTS_BLOCKED"
        approved = get_json(base, "/tasks", {"kind": "ingest.importLocal",
                            "payload": payload | {"rights": rights}})
        assert terminal(base, approved["taskId"])["status"] == "completed"


@pytest.mark.parametrize("failure", ["once", "always", "disconnect"])
def test_artifact_ack_and_callback_retry(source, rights, tmp_path, failure):
    received = []
    completed = Event()

    class RustStub(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            received.append((self.path, body))
            if self.path.endswith("/result"):
                attempts = sum(path.endswith("/result") for path, _ in received)
                if failure == "disconnect" and attempts == 1:
                    self.close_connection = True
                    return
                if failure == "always" or (failure == "once" and attempts == 1):
                    self.send_response(500)
                    self.end_headers()
                    return
            self.send_response(200)
            self.end_headers()
            if self.path.endswith(("/complete", "/fail")):
                completed.set()

    with serving(ThreadingHTTPServer(("127.0.0.1", 0), RustStub)) as callback_url:
        with serving(SidecarServer(Config(port=0, token="test-token", callback_url=callback_url,
                                          allowed_roots=str(tmp_path)))) as base:
            task = get_json(base, "/tasks", {"kind": "ingest.importLocal", "payload": {
                "path": str(source), "dest": str(tmp_path / "artifact.mp4"),
                "materialId": "test-material", "rights": rights,
            }})
            result = terminal(base, task["taskId"])
            assert completed.wait(3)
    paths = [path.rsplit("/", 1)[-1] for path, _ in received]
    assert paths == (["progress", "result", "result", "result", "fail"] if failure == "always"
                     else ["progress", "result", "result", "complete"])
    seq = [body["seq"] for _, body in received]
    assert seq == sorted(seq) and seq[0] < seq[1] < seq[-1]
    assert all(body["payload"]["seq"] == body["seq"] and body["taskId"] == task["taskId"]
               for _, body in received)
    assert received[1][1] == received[2][1]
    if failure == "always":
        assert result["status"] == "failed" and result["error"]["code"] == "CALLBACK_FAILED"
        assert received[-1][1]["errorCode"] == "CALLBACK_FAILED"
    else:
        assert result["status"] == "completed"
        assert received[-1][1]["resultPayload"]["fingerprint"] == received[2][1]["fingerprint"]


def test_terminal_callback_replayed_after_recovery():
    online = Event()
    initially_failed = Event()
    recovered = Event()
    completions = []

    class RustStub(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if self.path.endswith("/complete"):
                completions.append(body)
                if len(completions) == 3:
                    initially_failed.set()
            if not online.is_set():
                self.close_connection = True
                return
            self.send_response(200)
            self.end_headers()
            if self.path.endswith("/complete"):
                recovered.set()

    with serving(ThreadingHTTPServer(("127.0.0.1", 0), RustStub)) as callback_url:
        with serving(SidecarServer(Config(port=0, token="test-token", callback_url=callback_url))) as base:
            task = get_json(base, "/tasks", {"kind": "edl.preview", "payload": {
                "sourceDuration": 1, "clips": [{"srcIn": 0, "srcOut": 1}],
            }})
            assert terminal(base, task["taskId"])["status"] == "completed"
            assert initially_failed.wait(3)
            online.set()
            assert recovered.wait(3)
    assert len(completions) == 4 and completions.count(completions[0]) == 4


def test_queue_limit_history_and_snapshot_lru():
    started, release = Event(), Event()

    def produce(payload, progress, cancel):
        if payload.get("hold"):
            started.set()
            assert release.wait(4)
        for i in range(1, 6):
            progress("frames", i, str(i))
        return {}

    server = SidecarServer(Config(port=0, token="test-token", max_pending=1,
                                  max_completed=2, max_events=3))
    server.tasks.operations["test.produce"] = produce
    with serving(server) as base:
        def submit(identifier, **payload):
            return get_json(base, "/tasks", {"taskId": identifier, "kind": "test.produce",
                                             "payload": payload})

        submit("first", hold=True)
        assert started.wait(2)
        submit("second")
        assert not server.tasks.get("second").snapshot()["cancelRequested"]
        assert server.tasks.get("second").snapshot()["status"] == "queued"
        with pytest.raises(HTTPError) as exc:
            submit("overflow")
        try:
            assert exc.value.code == 429 and json.load(exc.value)["code"] == "QUEUE_FULL"
        finally:
            release.set()
        assert terminal(base, "second")["status"] == "completed"
        with request(base, "/tasks/first/events?afterSeq=0") as response:
            events = [json.loads(line) for line in response]
        assert [event["seq"] for event in events] == [6, 7, 8]
        submit("third")
        assert terminal(base, "third")["status"] == "completed"
        with pytest.raises(HTTPError) as exc:
            get_json(base, "/tasks/second")
        assert exc.value.code == 404
        assert get_json(base, "/tasks/first")["status"] == "completed"


def test_health_reports_actual_tool_failure(tmp_path):
    with serving(SidecarServer(Config(port=0, ffmpeg="/usr/bin/false", models_dir=tmp_path,
                                      piper_model="/missing/preset.onnx"))) as base:
        health = get_json(base, "/health", token="")
    assert health["service"] == "docuvideo-engine" and health["version"]
    assert health["ffmpegOk"] is False
    assert health["cloud"] == {"enabled": False, "configured": False, "available": False}
    assert set(health["models"]) == {"vlm", "llm", "asr", "tts"}
    assert health["models"]["tts"] == {
        "configured": True, "available": False, "model": "piper:zh_CN-huayan-medium",
        "modelId": "piper-huayan", "installed": False, "status": "missing", "downloadRequired": True,
    }
    assert health["models"]["asr"] == {
        "configured": False, "available": False, "model": None, "modelId": "faster-whisper-small",
        "installed": False, "status": "missing", "downloadRequired": True,
    }


def test_health_reports_kokoro_when_piper_is_unavailable(tmp_path, monkeypatch):
    from docuvideo_sidecar.pipeline.voice import KokoroProvider

    monkeypatch.setattr(KokoroProvider, "ready", lambda _: True)
    with serving(SidecarServer(Config(port=0, models_dir=tmp_path,
                                      piper_model="/missing/preset.onnx", token="test-token"))) as base:
        tts = get_json(base, "/health", token="")["models"]["tts"]
        voices = get_json(base, "/voices")["voices"]
    assert tts["configured"] and tts["available"] and not tts["downloadRequired"]
    assert tts["modelId"] == "kokoro-zh"
    assert not voices[0]["available"] and sum(voice["available"] for voice in voices) == 3


def test_export_callback_body_matches_package(source, segments, rights, tmp_path):
    delivered = []
    completed = Event()

    class RustStub(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            delivered.append((self.path, body))
            self.send_response(200)
            self.end_headers()
            if self.path.endswith("/complete"):
                completed.set()

    payload = {
        "projectId": "project-1", "materialId": "material-1", "exportId": "export-1",
        "project": "fixture", "collection": "test", "episode": 1, "revision": 1,
        "editPlanVersion": 1, "sourcePath": str(source), "outputDir": str(tmp_path),
        "source": {"id": "material-1"}, "rights": rights, "edl": {"segments": segments},
        "planConfirmed": True, "budgetApproved": True, "cues": [],
        "quality": {"approved": True, "subtitleSync": {
            "maxErrorMs": 0, "crossSegment": False, "overlap": False}},
    }
    with serving(ThreadingHTTPServer(("127.0.0.1", 0), RustStub)) as callback_url:
        with serving(SidecarServer(Config(port=0, token="test-token", callback_url=callback_url,
                                          allowed_roots=str(tmp_path)))) as base:
            task = get_json(base, "/tasks", {"kind": "export", "payload": payload})
            assert terminal(base, task["taskId"])["status"] == "completed"
            assert completed.wait(3)
    path, result = next((path, body) for path, body in delivered if path.endswith("/result"))
    assert path == "/internal/v1/exports/export-1/result"
    assert result["seq"] < delivered[-1][1]["seq"]
    assert delivered[-1][1]["resultPayload"] == {
        key: result[key] for key in ("status", "packagePath", "files", "metadata")
    }
    meta = json.loads((tmp_path / "fixture-test-E001-r01" / "meta.json").read_text())
    assert result["metadata"] == meta and meta["projectId"] == payload["projectId"]


def test_search_and_style_tasks_use_ndjson_and_bind_paths(media, source, tmp_path):
    outside = source.parent / "outside"
    outside.mkdir()
    allowed = source.parent / "allowed"
    allowed.mkdir()
    local_reference = allowed / source.name
    source.rename(local_reference)
    (allowed / "escape.mp4").symlink_to(outside / "file.mp4")
    run = media.run

    def runner(args, **kwargs):
        if args[0] == media.config.yt_dlp:
            assert args[-1] == "ytsearch25:keyword"
            return b'{"id":"ABCDEFGHIJK","title":"candidate","duration":720}\n'
        return run(args, **kwargs)

    media.run = runner
    config = Config(port=0, token="test-token", allowed_roots=str(allowed), work_dir=tmp_path)
    with serving(SidecarServer(config, media=media)) as base:
        def terminal(kind, payload):
            task = get_json(base, "/tasks", {"kind": kind, "payload": payload})
            with request(base, f"/tasks/{task['taskId']}/events") as response:
                return [json.loads(line) for line in response][-1]

        search = terminal("ingest.search", {"query": "keyword", "limit": 1})
        assert search["result"]["candidates"][0]["id"] == "ABCDEFGHIJK"
        style = terminal("pipeline.style", {"videoPaths": [str(local_reference)], "useModel": False})
        assert style["result"]["styleProfile"]["engine"] == "ffmpeg-heuristic"
        for kind, payload in [
            ("pipeline.style", {"videoPaths": [str(allowed / "escape.mp4")]}),
            ("export", {"render": {"bgmPath": str(outside / "bed.wav")}}),
        ]:
            with pytest.raises(HTTPError) as error:
                terminal(kind, payload)
            assert error.value.code == 403
            with error.value as response:
                assert json.load(response)["code"] == "PATH_FORBIDDEN"


def test_kokoro_catalog_and_synthesis_routes(tmp_path, monkeypatch):
    from docuvideo_sidecar.pipeline.voice import KokoroProvider

    monkeypatch.setattr(KokoroProvider, "ready", lambda _provider: True)
    spoken = []

    def synthesize(provider, text, voice_id, params, output, *, cancel_event):
        spoken.append((voice_id, provider.voices[voice_id]["speakerId"]))
        provider.media.ffmpeg(["-f", "lavfi", "-i", "sine=frequency=700", "-t", "0.25", str(output)])

    monkeypatch.setattr(KokoroProvider, "synthesize", synthesize)
    config = Config(port=0, token="test-token", models_dir=tmp_path, work_dir=tmp_path,
                    allowed_roots=str(tmp_path))
    with serving(SidecarServer(config)) as base:
        voices = {voice["id"]: voice for voice in get_json(base, "/voices")["voices"]}
        for voice_id, speaker_id in (("voice-warm-female", 3), ("voice-casual-host", 58), ("voice-news-anchor", 59)):
            assert voices[voice_id]["available"] and voices[voice_id]["speakerId"] == speaker_id
            submitted = get_json(base, "/tasks", {"kind": "pipeline.voice", "payload": {
                "voiceId": voice_id, "segment": {"id": "c", "confirmed": True, "text": "清晨。"},
                "outPath": str(tmp_path / (voice_id + ".wav")),
            }})
            with request(base, f"/tasks/{submitted['taskId']}/events") as response:
                terminal = [json.loads(line) for line in response][-1]
            assert terminal["status"] == "completed"
            assert terminal["result"]["modelVersion"] == voices[voice_id]["sourceModel"]
            assert spoken[-1] == (voice_id, speaker_id)


def test_media_peaks_task_contract(source, tmp_path):
    from docuvideo_sidecar.media.ffmpeg import Media

    silent = tmp_path / "video-only.mp4"
    Media().ffmpeg(["-i", str(source), "-an", "-c:v", "copy", str(silent)])
    outside = tmp_path.parent / "outside-peaks.mp4"
    outside.write_bytes(source.read_bytes())
    link = tmp_path / "escape.mp4"
    link.symlink_to(outside)

    with serving(SidecarServer(Config(port=0, token="test-token", allowed_roots=str(tmp_path),
                                      work_dir=tmp_path))) as base:
        def submit(path, buckets):
            return get_json(base, "/tasks", {"kind": "media.peaks",
                            "payload": {"path": str(path), "buckets": buckets}})

        result = terminal(base, submit(source, 200)["taskId"])["result"]
        assert set(result) == {"peaks"}
        assert len(result["peaks"]) == 200
        assert all(0 < peak <= 1 for peak in result["peaks"])
        assert terminal(base, submit(silent, 200)["taskId"])["result"] == {"peaks": []}
        assert terminal(base, submit(source, True)["taskId"])["error"]["code"] == "BAD_REQUEST"
        with pytest.raises(HTTPError) as error:
            submit(link, 200)
        assert error.value.code == 403 and json.load(error.value)["code"] == "PATH_FORBIDDEN"


def test_download_preferences_match_terminal_and_material_status(tmp_path, rights):
    from docuvideo_sidecar.media.ffmpeg import Media
    from docuvideo_sidecar.runner import CommandFailed

    calls, received = [], []

    def runner(args, **_):
        calls.append(args)
        if len(calls) <= 2:
            # Stop retries immediately after acquisition classifies the rate limit.
            raise CommandFailed("HTTP 429 Retry-After: 90")
        raise CommandFailed("Video exceeds maximum file size")

    class RustStub(BaseHTTPRequestHandler):
        def do_POST(self):
            if "/materials/" in self.path:
                received.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            self.send_response(200)
            self.end_headers()

    with serving(ThreadingHTTPServer(("127.0.0.1", 0), RustStub)) as callback:
        config = Config(port=0, token="test-token", work_dir=tmp_path,
                        allowed_roots=str(tmp_path), callback_url=callback)
        with serving(SidecarServer(config, media=Media(config, runner=runner))) as base:
            defaults = {
                "url": "https://youtu.be/abcdefghijk", "dest": str(tmp_path / "video.mkv"),
                "materialId": "material", "rights": rights, "maxConcurrency": 4,
            }
            for overrides, status, code in [
                ({"manualFallback": True, "quality": "720p 省流"}, "waiting_upload", "INGEST_RATE_LIMITED"),
                ({"manualFallback": False}, "failed", "INGEST_FAILED"),
                ({"manualFallback": True}, "waiting_upload", "INGEST_UNAVAILABLE"),
                ({"manualFallback": None}, "failed", "BAD_REQUEST"),
                ({"maxConcurrency": True}, "failed", "BAD_REQUEST"),
                ({"maxConcurrency": 0}, "failed", "BAD_REQUEST"),
                ({"quality": "auto"}, "failed", "BAD_REQUEST"),
            ]:
                task = get_json(base, "/tasks", {
                    "kind": "ingest.download", "payload": defaults | overrides,
                })
                with request(base, f"/tasks/{task['taskId']}/events") as response:
                    terminal = [json.loads(line) for line in response][-1]
                assert terminal["status"] == "failed" and terminal["error"]["code"] == code
                assert received[-1]["status"] == status and received[-1]["errorCode"] == code
                if code in {"INGEST_FAILED", "INGEST_UNAVAILABLE"}:
                    cause = "INGEST_RATE_LIMITED" if code == "INGEST_FAILED" else "INGEST_SIZE_LIMIT"
                    assert terminal["error"]["detail"]["causeCode"] == cause
    assert len(calls) == 3 and "[height<=720]" in calls[0][calls[0].index("-f") + 1]
