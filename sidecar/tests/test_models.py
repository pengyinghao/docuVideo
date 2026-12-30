import hashlib
import json
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event
from urllib.error import HTTPError
from zipfile import ZipFile

import pytest

from docuvideo_sidecar import models
from docuvideo_sidecar.config import Config
from docuvideo_sidecar.errors import SidecarError
from docuvideo_sidecar.pipeline.subtitle import ASR_FILES, FasterWhisperProvider
from docuvideo_sidecar.server import SidecarServer
from test_http import get_json, request, serving


def asset(path, data, url=""):
    return {"path": path, "sizeBytes": len(data), "sha256": hashlib.sha256(data).hexdigest(),
            "url": url}


@pytest.fixture
def weights(monkeypatch):
    data = b"local model test bytes" * 25
    control = {"ranges": [], "ignore_range": False, "fail_once": False}

    class Files(BaseHTTPRequestHandler):
        def do_GET(self):
            span = self.headers.get("Range")
            control["ranges"].append(span)
            if control.get("not_found"):
                self.send_error(404)
                return
            if control.pop("fail_once", False):
                self.send_error(503)
                return
            if span and control["ignore_range"] == "416":
                self.send_error(416)
                return
            resume = span and not control["ignore_range"]
            start = int(span.removeprefix("bytes=").rstrip("-")) if resume else 0
            self.send_response(206 if resume else 200)
            self.send_header("Content-Length", str(len(data) - start))
            if resume:
                self.send_header("Content-Range", f"bytes {start}-{len(data) - 1}/{len(data)}")
            self.end_headers()
            self.wfile.write(data[start:])

    with serving(ThreadingHTTPServer(("127.0.0.1", 0), Files)) as url:
        files = [asset(f"asr/tiny/{name}", data, url + "/" + name) for name in ("a.bin", "b.json")]
        model = dict(id="tiny", role="asr", name="Test", description="Test", required=True,
                     source="Test", license="MIT", version="1", files=files, totalBytes=2 * len(data))
        monkeypatch.setattr(models, "manifest", lambda: [model])
        yield model, data, control


def test_manifest_and_checksum_index(tmp_path):
    entries = models.manifest()
    assert {(m["id"], m["role"]) for m in entries if m["required"]} == {
        ("qwen3-vl-2b", "vlm"), ("qwen3-1.7b", "llm"),
        ("faster-whisper-small", "asr"), ("piper-huayan", "tts"),
    }
    paths = {}
    for model in entries:
        assert {"id", "role", "name", "description", "required", "source", "license", "version",
                "files", "totalBytes"} <= model.keys()
        assert model["totalBytes"] == sum(f["sizeBytes"] for f in model["files"])
        assert all(f["url"].startswith("https://") for f in model["files"])
        for file in models.all_files(model):
            assert models.safe_path(tmp_path, file["path"]).is_relative_to(tmp_path / model["role"])
            assert file["sizeBytes"] > 0 and re.fullmatch(r"[a-f0-9]{64}", file["sha256"])
            assert file["path"] not in paths
            paths[file["path"]] = file["sha256"]
    index = Path("scripts/model-sha256.txt").read_text().splitlines()[1:]
    assert paths == {path: digest for digest, path in (line.split() for line in index)}


def test_listing_and_verification(tmp_path, weights):
    model, data, _ = weights
    root = tmp_path / "models"
    assert models.list_models(root)["models"][0]["status"] == "missing"
    first, second = (root / f["path"] for f in model["files"])
    first.parent.mkdir(parents=True)
    first.write_bytes(data)
    item = models.list_models(root)["models"][0]
    assert item["status"] == "partial" and item["missingFiles"] == [model["files"][1]["path"]]
    second.write_bytes(data)
    result = models.verify_model("tiny", root)
    assert result["installed"] and result["sha256Verified"]
    assert models.list_models(root)["totalInstalledBytes"] == 2 * len(data)
    second.write_bytes(b"x" * len(data))
    assert models.list_models(root)["models"][0]["status"] == "installed"
    result = models.list_models(root, verify=True)["models"][0]
    assert result["status"] == "invalid" and result["invalidFiles"] == [model["files"][1]["path"]]
    second.write_bytes(b"short")
    assert models.list_models(root)["models"][0]["status"] == "invalid"


@pytest.mark.parametrize("ignore_range", [False, True, "416"])
def test_resume_and_retry(tmp_path, weights, ignore_range):
    model, data, control = weights
    control.update(ignore_range=ignore_range, fail_once=True)
    first = tmp_path / (model["files"][0]["path"] + ".part")
    first.parent.mkdir(parents=True)
    first.write_bytes(data[:20])
    progress = []
    result = models.download_model("tiny", tmp_path, lambda *p: progress.append(p))
    expected = ["bytes=20-", "bytes=20-", None]
    if ignore_range == "416":
        expected.append(None)
    assert result["installed"] and control["ranges"] == expected
    assert not first.exists() and (tmp_path / model["files"][0]["path"]).read_bytes() == data
    assert {p[0] for p in progress} == {"download", "verify"}
    assert any("MiB/s" in p[2] and "remaining" in p[2] for p in progress)


def test_checksum_mismatch_never_publishes(tmp_path, weights):
    model, _, _ = weights
    model["files"][0]["sha256"] = "0" * 64
    with pytest.raises(SidecarError) as error:
        models.download_model("tiny", tmp_path)
    assert error.value.code == "CHECKSUM_MISMATCH"
    first = tmp_path / model["files"][0]["path"]
    assert not first.exists() and not first.with_suffix(".bin.part").exists()


def test_cancel_preserves_part_and_releases_lock(tmp_path, weights, monkeypatch):
    model, data, control = weights
    monkeypatch.setattr(models, "CHUNK", 8)
    cancellation = Event()

    def progress(stage, value, message):
        if stage == "verify":
            assert models.list_models(tmp_path)["models"][0]["status"] == "downloading"
            with pytest.raises(SidecarError) as error:
                models.delete_model("tiny", tmp_path)
            assert error.value.code == "MODEL_IN_USE"
            cancellation.set()

    with pytest.raises(SidecarError) as error:
        models.download_model("tiny", tmp_path, progress, cancellation)
    assert error.value.code == "CANCELLED"
    assert (tmp_path / (model["files"][0]["path"] + ".part")).read_bytes() == data
    result = models.download_model("tiny", tmp_path)
    assert result["installed"] and control["ranges"] == [None, None]


@pytest.mark.parametrize("symlink", [False, True])
def test_delete_rejects_escape(tmp_path, weights, symlink):
    model, _, _ = weights
    root = tmp_path / "models"
    outside = tmp_path / "outside"
    outside.mkdir()
    sentinel = outside / "a.bin"
    sentinel.write_bytes(b"keep")
    if symlink:
        root.mkdir()
        (root / "asr").symlink_to(outside, target_is_directory=True)
    else:
        model["files"][0]["path"] = "../outside/a.bin"
    with pytest.raises(SidecarError) as error:
        models.delete_model("tiny", root)
    assert error.value.code == "PATH_FORBIDDEN"
    assert sentinel.read_bytes() == b"keep"


def test_archive_only_publishes_listed_members(tmp_path):
    archive = tmp_path / "g2pw.whl"
    data = b"dictionary"
    output = asset("tts/preset/g2pW/dict.txt", data) | {"member": "g2pw/dict.txt"}
    with ZipFile(archive, "w") as package:
        package.writestr("g2pw/dict.txt", data)
        package.writestr("../outside", b"do not extract")
    models.unpack(tmp_path, archive, {"outputs": [output]}, None)
    assert (tmp_path / output["path"]).read_bytes() == data
    assert not (tmp_path.parent / "outside").exists()


@pytest.mark.parametrize("manifest_v2", [False, True])
@pytest.mark.parametrize("model_id", ["qwen3-vl-4b", "qwen3-4b"])
def test_ollama_import_commands_and_storage_probe(tmp_path, monkeypatch, manifest_v2, model_id):
    root = tmp_path
    ollama = root / "ollama"
    model = models.get_model(model_id).copy()
    files = []
    for item in model["files"]:
        relative = item["path"]
        data = relative.encode()
        target = root / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        files.append(asset(relative, data))
    model.update(files=files, totalBytes=sum(f["sizeBytes"] for f in files))
    monkeypatch.setattr(models, "manifest", lambda: [model])
    requests = []
    allow_probe = False

    class Ollama(BaseHTTPRequestHandler):
        def do_HEAD(self):
            digest = self.path.rsplit("/", 1)[-1].replace(":", "-")
            exists = allow_probe and (ollama / "blobs" / digest).is_file()
            self.send_response(200 if exists else 404)
            self.end_headers()

        def do_POST(self):
            payload = self.rfile.read(int(self.headers["Content-Length"]))
            requests.append(self.path)
            if self.path.startswith("/api/blobs/"):
                digest = self.path.rsplit("/", 1)[-1].replace(":", "-")
                (ollama / "blobs" / digest).write_bytes(payload)
                self.send_response(201)
                self.end_headers()
                return
            create = json.loads(payload)
            assert create == {"model": model["ollamaModel"], "stream": False, "files": {
                Path(f["path"]).name: "sha256:" + f["sha256"] for f in model["files"]}}
            markers = models.ollama_manifest_paths(root, model["ollamaModel"])
            marker = markers[0] if manifest_v2 else markers[1]
            marker.parent.mkdir(parents=True)
            layers = [
                {"mediaType": "application/vnd.ollama.image." + layer,
                 "digest": "sha256:" + f["sha256"], "size": f["sizeBytes"]}
                for f, layer in zip(model["files"], ("model", "projector"))
            ]
            metadata = json.dumps({"config": layers[0], "layers": layers}).encode()
            if manifest_v2:
                blob = "sha256-" + hashlib.sha256(metadata).hexdigest()
                (ollama / "blobs" / blob).write_bytes(metadata)
                marker.symlink_to("../../../../blobs/" + blob)
            else:
                marker.write_bytes(metadata)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"status":"success"}')

        def do_DELETE(self):
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            models.ollama_manifest(root, payload["model"]).unlink()
            self.send_response(200)
            self.end_headers()

    with serving(ThreadingHTTPServer(("127.0.0.1", 0), Ollama)) as url:
        monkeypatch.setenv("DOCUVIDEO_OLLAMA_URL", url)
        monkeypatch.setenv("OLLAMA_MODELS", str(ollama))
        with pytest.raises(SidecarError, match="OLLAMA_MODELS"):
            models.import_ollama(root, model, lambda *_: None, None)
        assert not requests and not list((ollama / "blobs").iterdir())
        allow_probe = True
        before = models.list_models(root)["models"][0]
        assert before["status"] == "partial" and not before["ollamaImported"]
        assert models.download_model(model_id, root)["installed"]
        assert requests[-1] == "/api/create" and len(requests) == len(files) + 1
        listing = models.list_models(root)["models"][0]
        assert listing["installed"] and listing["ollamaImported"]
        assert models.verify_model(model_id, root)["sha256Verified"]
        assert models.delete_model(model_id, root)["status"] == "missing"
        assert not models.ollama_imported(root, model)



def test_defaults_overrides_and_dynamic_legacy_fallback(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    for key in ("DOCUVIDEO_MODELS_DIR", "DOCUVIDEO_WHISPER_PATH", "DOCUVIDEO_PIPER_MODEL",
                "DOCUVIDEO_OLLAMA_MODELS", "OLLAMA_MODELS"):
        monkeypatch.delenv(key, raising=False)
    assert Config.from_env().models_dir == tmp_path / ".docuvideo/models"
    root = tmp_path / "managed"
    monkeypatch.setenv("DOCUVIDEO_MODELS_DIR", str(root))
    config = Config.from_env()
    assert config.ollama_models == root / "ollama"
    assert Path(config.piper_model) == root / "tts/piper-huayan/zh_CN-huayan-medium.onnx"
    assert Path(config.whisper_path) == root / "asr/faster-whisper-small"
    cache = (tmp_path / ".cache/huggingface/hub/models--Systran--faster-whisper-small/snapshots"
             / ("a" * 40))
    cache.mkdir(parents=True)
    for name in ASR_FILES:
        (cache / name).touch()
    provider = FasterWhisperProvider(config.whisper_path, "Systran/faster-whisper-small")
    assert provider.model_path == cache
    preferred = Path(config.whisper_path)
    preferred.mkdir(parents=True)
    for name in ASR_FILES:
        (preferred / name).touch()
    assert provider.model_path == preferred
    for name, path in (("DOCUVIDEO_WHISPER_PATH", cache), ("DOCUVIDEO_PIPER_MODEL", root / "other.onnx")):
        monkeypatch.setenv(name, str(path))
    assert Config.from_env().whisper_path == str(cache)
    assert Config.from_env().piper_model == str(root / "other.onnx")


@pytest.mark.parametrize("required", [True, False])
def test_model_http_contract(tmp_path, weights, required):
    model, _, _ = weights
    model["required"] = required
    config = Config(port=0, token="test-token", models_dir=tmp_path, work_dir=tmp_path)

    def task(base, suffix, model_id):
        submitted = get_json(base, "/tasks", {"kind": "models." + suffix, "payload": {"modelId": model_id}})
        with request(base, f"/tasks/{submitted['taskId']}/events?afterSeq=0") as response:
            assert response.headers.get_content_type() == "application/x-ndjson"
            return [json.loads(line) for line in response]

    with serving(SidecarServer(config)) as base:
        with pytest.raises(HTTPError) as error:
            get_json(base, "/models", token="")
        assert error.value.code == 401
        listing = get_json(base, "/models")["models"][0]
        assert listing["status"] == "missing" and listing["required"] is required
        assert task(base, "verify", "missing")[-1]["error"]["code"] == "MODEL_NOT_FOUND"
        assert task(base, "verify", "tiny")[-1]["error"]["detail"]["missingFiles"]
        events = task(base, "download", "tiny")
        assert {"download", "verify"} <= {event["stage"] for event in events}
        assert [event["progress"] for event in events] == sorted(event["progress"] for event in events)
        assert events[-1]["progress"] == 100 and events[-1]["result"]["status"] == "installed"
        listing = get_json(base, "/models?verify=1")["models"][0]
        assert events[-1]["result"] == {"modelId": "tiny"} | listing
        assert task(base, "verify", "tiny")[-1]["result"]["sha256Verified"]
        _, _, control = weights
        control["ranges"].clear()
        assert task(base, "download", "tiny")[-1]["result"]["installed"]
        assert not control["ranges"]
        (tmp_path / model["files"][0]["path"]).write_bytes(b"invalid")
        assert task(base, "verify", "tiny")[-1]["error"]["code"] == "CHECKSUM_MISMATCH"
        assert task(base, "delete", "tiny")[-1]["result"]["status"] == "missing"


@pytest.mark.parametrize(("role", "model_id", "operation", "capability"), [
    ("vlm", "qwen3-vl-4b", "segment", "vision"),
    ("llm", "qwen3-4b", "script", "completion"),
])
def test_configured_optional_model_health(tmp_path, monkeypatch, role, model_id, operation, capability):
    from docuvideo_sidecar import bridge
    from docuvideo_sidecar.pipeline import providers

    model = models.get_model(model_id)
    tag = model["ollamaModel"]
    fallback = models.default_model(role)["ollamaModel"]
    monkeypatch.setenv("DOCUVIDEO_WORK_DIR", str(tmp_path))
    monkeypatch.setenv("DOCUVIDEO_MODELS_DIR", str(tmp_path))
    monkeypatch.setenv("DOCUVIDEO_INFERENCE_URL", "http://127.0.0.1:9999/infer")
    monkeypatch.setenv(f"DOCUVIDEO_{role.upper()}_MODEL", tag)
    monkeypatch.delenv(f"DOCUVIDEO_{role.upper()}_FALLBACK", raising=False)
    ollama = bridge.OllamaBridge()
    assert ollama.fallbacks[operation] == fallback
    capabilities = {tag: [capability]}

    def ollama_request(url, body, **_kwargs):
        if url.endswith("/api/tags"):
            return {"models": [{"name": name} for name in capabilities]}
        assert url.endswith("/api/show")
        return {"capabilities": capabilities[body["model"]]}

    monkeypatch.setattr(bridge, "local_request", ollama_request)
    monkeypatch.setattr(bridge, "ollama_imported", lambda _root, entry: entry["ollamaModel"] in capabilities)

    def health(url, *_args, **_kwargs):
        from urllib.parse import parse_qs, urlsplit

        preferred = parse_qs(urlsplit(url).query)["model"]
        assert tag in preferred
        installed = ollama.installed()
        return {"installedModels": installed, "fallbacks": ollama.fallbacks,
                "modelCapabilities": ollama.capabilities(installed, preferred)}

    monkeypatch.setattr(providers, "local_request", health)
    cfg = Config.from_env()
    state = cfg.models()[role]
    assert state["available"] and state["modelId"] == model_id and state["model"] == tag
    capabilities[tag] = []
    state = cfg.models()[role]
    assert not state["available"] and state["modelId"] == model_id
    capabilities[fallback] = [capability]
    state = cfg.models()[role]
    assert state["available"] and state["modelId"] == models.default_model(role)["id"]


def test_optional_asr_installation_health_and_worker(tmp_path, monkeypatch):
    from docuvideo_sidecar import config
    from docuvideo_sidecar.pipeline import subtitle

    model_id = "faster-whisper-large-v3-turbo"
    model = models.get_model(model_id).copy()
    model_dir = tmp_path / "asr" / model_id
    model_dir.mkdir(parents=True)
    model["files"] = [asset(f["path"], Path(f["path"]).name.encode()) for f in model["files"]]
    model["totalBytes"] = sum(f["sizeBytes"] for f in model["files"])
    entries = [m for m in models.manifest() if m["id"] != model_id] + [model]
    monkeypatch.setattr(config, "manifest", lambda: entries)
    monkeypatch.setattr(models, "manifest", lambda: entries)
    monkeypatch.setenv("DOCUVIDEO_MODELS_DIR", str(tmp_path))
    monkeypatch.setenv("DOCUVIDEO_WHISPER_PATH", str(model_dir))
    monkeypatch.delenv("DOCUVIDEO_ASR_PYTHON", raising=False)
    monkeypatch.setattr(subtitle, "find_spec", lambda _: object())
    cfg = Config.from_env()
    assert cfg.models()["asr"]["modelId"] == model_id
    assert cfg.models()["asr"]["status"] == "missing"

    for file in model["files"]:
        path = tmp_path / file["path"]
        if path.name == "preprocessor_config.json":
            assert not cfg.models()["asr"]["available"]
        path.write_bytes(path.name.encode())
        if path.name == "model.bin":
            assert cfg.models()["asr"]["status"] == "partial"
            assert not cfg.models()["asr"]["available"]
    assert cfg.models()["asr"]["installed"] and cfg.models()["asr"]["available"]
    assert models.verify_model(model_id, tmp_path)["sha256Verified"]
    with serving(SidecarServer(Config(port=0, token="test-token",
                                             models_dir=tmp_path, work_dir=tmp_path))) as base:
        listing = get_json(base, "/models?verify=1")["models"]
        listed = next(entry for entry in listing if entry["id"] == model_id)
        assert listed["installed"] and listed["sha256Verified"]
        assert not listed["ollamaImported"]

    audio = tmp_path / "test.wav"
    audio.write_bytes(b"stub audio")
    commands = []

    def run(command, **kwargs):
        assert command[1:] == ["-B", "-m", "docuvideo_sidecar.asr_worker", str(model_dir), str(audio)]
        assert kwargs["env"]["HF_HUB_OFFLINE"] == "1"
        commands.append(command)
        return b"[]"

    monkeypatch.setenv("DOCUVIDEO_ASR_PERSISTENT", "0")
    monkeypatch.setattr(subtitle, "ProcessRunner", lambda: run)
    provider = FasterWhisperProvider(cfg.whisper_path)
    assert provider.transcribe(audio) == provider.transcribe(audio) == []
    assert len(commands) == 1
    (model_dir / "preprocessor_config.json").write_bytes(b"updated processor")
    assert provider.transcribe(audio) == []
    assert len(commands) == 2
    assert models.delete_model(model_id, tmp_path)["status"] == "missing"
    assert not cfg.models()["asr"]["available"]


@pytest.mark.parametrize("failure", ["disk", "404"])
def test_download_reports_preflight_failures(tmp_path, weights, monkeypatch, failure):
    model, _, control = weights
    if failure == "disk":
        from types import SimpleNamespace

        zero_space = SimpleNamespace(free=0)
        monkeypatch.setattr(models.shutil, "disk_usage", lambda _: zero_space)
    else:
        control["not_found"] = True
    with pytest.raises(SidecarError) as error:
        models.download_model("tiny", tmp_path)
    if failure == "disk":
        assert error.value.code == "DISK_FULL"
    else:
        assert error.value.code == "MODEL_DOWNLOAD_FAILED"
        assert error.value.detail == {"path": model["files"][0]["path"], "httpStatus": 404}
    assert not list(tmp_path.rglob("*.part"))
    assert models.list_models(tmp_path)["models"][0]["status"] == "missing"


def test_cancel_during_transfer_resumes_range(tmp_path, weights, monkeypatch):
    model, data, control = weights
    cancellation = Event()
    monkeypatch.setattr(models, "CHUNK", 8)
    counter = iter(range(10000))
    monkeypatch.setattr(models, "monotonic", lambda: next(counter))

    def progress(stage, _value, message):
        if stage == "download" and f"8/{len(data)} bytes" in message:
            cancellation.set()

    with pytest.raises(SidecarError) as error:
        models.download_model("tiny", tmp_path, progress, cancellation)
    assert error.value.code == "CANCELLED"
    assert (tmp_path / (model["files"][0]["path"] + ".part")).read_bytes() == data[:8]
    assert models.download_model("tiny", tmp_path)["sha256Verified"]
    assert control["ranges"] == [None, "bytes=8-", None]


def test_model_delete_rejects_active_reader(tmp_path, weights):
    with models.change_model(tmp_path, shared=True):
        with pytest.raises(SidecarError) as error:
            models.delete_model("tiny", tmp_path)
    assert error.value.code == "MODEL_IN_USE"


def test_model_disk_preflight_does_not_contact_server(tmp_path, weights, monkeypatch):
    _model, _data, control = weights
    monkeypatch.setattr(models.shutil, "disk_usage", lambda _: type("Usage", (), {"free": 0})())
    with pytest.raises(SidecarError) as error:
        models.download_model("tiny", tmp_path)
    assert error.value.code == "DISK_FULL"
    assert not control["ranges"]


def test_manifest_contains_hardware_tiers_and_8b_14b_upgrades():
    by_id = {m["id"]: m for m in models.manifest()}
    assert {"qwen3-vl-8b", "qwen3-8b", "qwen3-14b"} <= set(by_id)
    assert by_id["qwen3-vl-8b"]["role"] == "vlm" and by_id["qwen3-vl-8b"]["tier"] > by_id["qwen3-vl-4b"]["tier"]
    assert by_id["qwen3-8b"]["role"] == "llm" and by_id["qwen3-8b"]["tier"] > by_id["qwen3-4b"]["tier"]
    assert by_id["qwen3-14b"]["role"] == "llm" and by_id["qwen3-14b"]["tier"] > by_id["qwen3-8b"]["tier"]
    for entry in by_id.values():
        assert isinstance(entry.get("minMemoryGb"), int) and entry["minMemoryGb"] >= 4
        assert isinstance(entry.get("recommendedMemoryGb"), int) and entry["recommendedMemoryGb"] >= entry["minMemoryGb"]
        assert isinstance(entry.get("tier"), int) and entry["tier"] >= 1


def test_discover_local_ollama_models_classifies_vision_and_completion(tmp_path, monkeypatch):
    root = tmp_path / "models"
    store = root / "ollama"
    for tag in ("qwen2.5vl:7b", "deepseek-r1:8b", "docuvideo-qwen3-vl:2b", "cloud-only:cloud"):
        name, version = tag.split(":")
        marker = store / "manifests/registry.ollama.ai/library" / name / version
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text("{}", encoding="utf-8")

    class FakeOllama(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_GET(self):
            assert self.path == "/api/tags"
            body = json.dumps({"models": [
                {"name": "qwen2.5vl:7b", "size": 5_500_000_000, "details": {"parameter_size": "7B", "quantization_level": "Q4_K_M"}},
                {"name": "deepseek-r1:8b", "size": 4_900_000_000, "details": {"parameter_size": "8B", "quantization_level": "Q4_K_M"}},
                {"name": "docuvideo-qwen3-vl:2b", "size": 1_900_000_000},
                {"name": "cloud-only:cloud", "size": 100},
            ]}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            assert self.path == "/api/show"
            req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            caps = ["completion", "vision"] if req["model"] == "qwen2.5vl:7b" else ["completion"]
            body = json.dumps({"capabilities": caps}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    with serving(ThreadingHTTPServer(("127.0.0.1", 0), FakeOllama)) as url:
        monkeypatch.setenv("DOCUVIDEO_OLLAMA_URL", url)
        listing = models.list_models(root)
    discovered = {m["id"]: m for m in listing["models"] if m.get("discovered")}
    assert set(discovered) == {"ollama:qwen2.5vl:7b", "ollama:deepseek-r1:8b"}
    assert discovered["ollama:qwen2.5vl:7b"]["role"] == "vlm"
    assert discovered["ollama:qwen2.5vl:7b"]["ollamaModel"] == "qwen2.5vl:7b"
    assert discovered["ollama:qwen2.5vl:7b"]["installed"] is True
    assert discovered["ollama:deepseek-r1:8b"]["role"] == "llm"
    assert discovered["ollama:deepseek-r1:8b"]["minMemoryGb"] >= 8


def test_discover_online_models_merges_ollama_and_hf_with_memory_fit(tmp_path, monkeypatch):
    def fake_hf(role, query, limit=8):
        return ([{
            "id": "online:hf:Qwen/Qwen4-VL-7B-GGUF",
            "role": "vlm",
            "name": "Qwen4-VL-7B-GGUF",
            "source": "huggingface",
            "ollamaTag": "hf.co/Qwen/Qwen4-VL-7B-GGUF",
            "repoId": "Qwen/Qwen4-VL-7B-GGUF",
            "url": "https://huggingface.co/Qwen/Qwen4-VL-7B-GGUF",
            "summary": "Live HF test",
            "estimatedBytes": 5_500_000_000,
            "minMemoryGb": 16,
            "recommendedMemoryGb": 24,
            "tier": 3,
            "capabilities": ["vision", "gguf"],
            "license": "apache-2.0",
            "downloads": 12345,
            "likes": 99,
            "lastModified": "2026-12-30T00:00:00Z",
        }], True)

    monkeypatch.setattr(models, "_fetch_hf_online_models", fake_hf)
    res = models.discover_online_models(tmp_path / "models", role="vlm", memory_gb=24)
    assert res["onlineReachable"] is True
    by_id = {m["id"]: m for m in res["models"]}
    assert "online:ollama:qwen3-vl:8b" in by_id
    assert by_id["online:ollama:qwen3-vl:8b"]["fitLevel"] == "recommended"
    assert by_id["online:ollama:qwen3-vl:8b"]["canRun"] is True
    assert by_id["online:ollama:qwen3-vl:32b"]["fitLevel"] == "insufficient"
    assert by_id["online:ollama:qwen3-vl:32b"]["canRun"] is False
    assert "online:hf:Qwen/Qwen4-VL-7B-GGUF" in by_id
    assert by_id["online:hf:Qwen/Qwen4-VL-7B-GGUF"]["fitLevel"] == "recommended"


def test_pull_ollama_model_streams_progress_and_classifies_vision(tmp_path, monkeypatch):
    root = tmp_path / "models"
    store = root / "ollama"
    store.mkdir(parents=True)

    class FakeOllamaPull(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_HEAD(self):
            # Verify nonce blob exists in store
            if self.path.startswith("/api/blobs/sha256:"):
                digest = self.path.rsplit(":", 1)[1]
                exists = (store / "blobs" / f"sha256-{digest}").is_file()
                self.send_response(200 if exists else 404)
                self.end_headers()
                return
            self.send_response(404)
            self.end_headers()

        def do_GET(self):
            if self.path == "/api/tags":
                body = json.dumps({"models": [{"name": "gemma3:12b", "size": 8_100_000_000}]}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            self.send_response(404)
            self.end_headers()

        def do_POST(self):
            req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if self.path == "/api/pull":
                assert req["model"] == "gemma3:12b"
                lines = [
                    json.dumps({"status": "pulling manifest"}),
                    json.dumps({"status": "downloading", "completed": 500_000_000, "total": 1_000_000_000}),
                    json.dumps({"status": "success"}),
                ]
                body = ("\n".join(lines) + "\n").encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/x-ndjson")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if self.path == "/api/show":
                body = json.dumps({"capabilities": ["completion", "vision"]}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            self.send_response(404)
            self.end_headers()

    events_seen = []
    with serving(ThreadingHTTPServer(("127.0.0.1", 0), FakeOllamaPull)) as url:
        monkeypatch.setenv("DOCUVIDEO_OLLAMA_URL", url)
        result = models.pull_ollama_model("gemma3:12b", root, progress_cb=lambda *e: events_seen.append(e))
    assert result["modelId"] == "ollama:gemma3:12b"
    assert result["role"] == "vlm"
    assert result["installed"] is True
    assert result["totalBytes"] == 8_100_000_000
    assert any(pct >= 50 for _, pct, _ in events_seen)


def test_compare_local_models_runs_both_models_sequentially(tmp_path, media, monkeypatch):
    root = tmp_path / "models"
    store = root / "ollama"
    for tag in ("qwen3:4b", "qwen3:8b"):
        name, ver = tag.split(":")
        marker = store / "manifests/registry.ollama.ai/library" / name / ver
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text("{}", encoding="utf-8")

    chat_calls = []

    class FakeOllamaCompare(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_GET(self):
            body = json.dumps({"models": [
                {"name": "qwen3:4b", "size": 2_500_000_000},
                {"name": "qwen3:8b", "size": 5_000_000_000},
            ]}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if self.path == "/api/show":
                body = json.dumps({"capabilities": ["completion"]}).encode()
            elif self.path == "/api/chat":
                chat_calls.append((req["model"], req.get("keep_alive")))
                body = json.dumps({"message": {"content": f"解说输出来自 {req['model']}"}}).encode()
            else:
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    with serving(ThreadingHTTPServer(("127.0.0.1", 0), FakeOllamaCompare)) as url:
        monkeypatch.setenv("DOCUVIDEO_OLLAMA_URL", url)
        res = models.compare_local_models(media, root, {
            "role": "llm",
            "modelA": "ollama:qwen3:4b",
            "modelB": "ollama:qwen3:8b",
            "sampleText": "重卡维修现场实拍",
        })
    assert chat_calls == [("qwen3:4b", "0"), ("qwen3:8b", "60s")]
    assert res["modelA"]["output"] == "解说输出来自 qwen3:4b"
    assert res["modelB"]["output"] == "解说输出来自 qwen3:8b"
    assert res["modelA"]["error"] is None and res["modelB"]["error"] is None
