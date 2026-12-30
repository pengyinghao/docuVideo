"""Loopback adapter for a local-only Ollama daemon."""
import base64
import binascii
import json
import os
import re
import select
import socket
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import BoundedSemaphore, Event, Thread
from urllib.parse import parse_qs, urlsplit

from .errors import SidecarError, require
from .models import change_model, default_model, manifest, models_root, ollama_directory, ollama_imported, ollama_manifest
from .pipeline.parallel import concurrency
from .pipeline.providers import local_request, provider_error
from .pipeline.style_features import VISUAL_SCHEMA, validate_visual
from .runner import check_cancel

VISION = {
    "reasonType": {"enum": ["keep", "filler", "repeat", "no_info", "slow"]},
    "reason": {"type": "string", "maxLength": 100},
    "sceneSummary": {"type": "string", "maxLength": 140},
    "confidence": {"type": "number", "minimum": 0, "maximum": 1},
}
SCRIPT = {"candidates": {"type": "array", "minItems": 1, "maxItems": 3,
                         "items": {"type": "string"}}}


def response_object(content):
    # Accept a fenced object or wrappers around it, and repair trailing commas
    # outside strings only. Invalid or incomplete responses go to the pipeline fallback.
    token = re.compile(r'"(?:[^"\\]|\\.)*"|(,)(?=\s*[}\]])')
    normalized = token.sub(lambda match: "" if match[1] else match[0], content)
    decoder = json.JSONDecoder()
    for match in re.finditer(r"\{", normalized):
        try:
            result, _ = decoder.raw_decode(normalized[match.start():])
            return result
        except ValueError:
            continue
    raise SidecarError("INFERENCE_UNAVAILABLE", "Model did not return a JSON object")


def validate_result(operation, result, model):
    if operation == "style":
        return validate_visual(result) | {"modelVersion": model}
    if operation == "segment":
        valid = (result.get("reasonType") in VISION["reasonType"]["enum"]
                 and all(isinstance(result.get(k), str) and result[k].strip()
                         for k in ("reason", "sceneSummary"))
                 and type(result.get("confidence")) in (int, float)
                 and 0 <= result["confidence"] <= 1)
    else:
        candidates = result.get("candidates")
        valid = (isinstance(candidates, list) and 1 <= len(candidates) <= 3
                 and all(isinstance(x, str) and x.strip() for x in candidates))
    require(valid, "Model returned missing or invalid fields", "INFERENCE_UNAVAILABLE")
    fields = VISION if operation == "segment" else SCRIPT
    return {key: result[key] for key in fields} | {"modelVersion": model}


def inference_prompt(operation, payload):
    require(operation in ("segment", "style", "script") and isinstance(payload, dict),
            "Invalid inference request")
    if operation in ("segment", "style"):
        frames = payload.get("frames")
        require(isinstance(frames, list) and 1 <= len(frames) <= 8, "Expected 1–8 sampled frames")
        images, times = [], []
        for frame in frames:
            require(isinstance(frame, dict) and type(frame.get("time")) in (float, int),
                    "Invalid frame timestamp")
            encoded = frame.get("jpegBase64")
            require(isinstance(encoded, str) and len(encoded) <= 700000, "Invalid JPEG size")
            try:
                jpeg = base64.b64decode(encoded, validate=True)
            except binascii.Error as exc:
                raise SidecarError("BAD_REQUEST", "Invalid JPEG encoding") from exc
            require(jpeg.startswith(b"\xff\xd8") and jpeg.endswith(b"\xff\xd9"), "Expected JPEG frame")
            images.append(encoded)
            times.append(frame["time"])
        system = ("按顺序观察时间戳对应的图片。用简体中文简述可见画面并判断是否冗余。"
                  "reasonType 只能选 keep、filler、repeat、no_info、slow。"
                  "缺少对照画面时不要猜测跨镜头重复。confidence 在 0 和 1 之间。原因与简述各写一句。")
        user = {"frameTimes": times, "srcIn": payload.get("srcIn"), "srcOut": payload.get("srcOut")}
        fields = VISION
        if operation == "style":
            system = ("按时间顺序观察参考视频抽帧。仅根据首图判断封面替代帧的文字密度 "
                      "textDensity 与主体构图 composition。根据各图中一致可辨的口播字幕判断 "
                      "position、lines、contrast、emphasis；区分水印、场景文字和标题。"
                      "静态图不能证明动画效果，无法确认或各帧显著不一致的字段为 null。"
                      "只输出属性枚举和 0–1 的 confidence，禁止转录原文。")
            user = {"frameTimes": times, "coverFrameIndex": 0}
            fields = VISUAL_SCHEMA
    else:
        images = []
        system = ("根据画面简述与用户备注，润色草稿或生成一到三个原创普通话口播候选。"
                  "遵守 budgetChars 字数限制，不添加无法确认的事实。返回 candidates 字符串数组。")
        user = {key: payload[key] for key in ("sceneSummary", "authorizedNotes", "draft", "budgetChars")
                if key in payload}
        if "styleProfile" in payload:
            from .pipeline.script import STYLE_RULES

            system += STYLE_RULES
            user.update({key: payload[key] for key in ("styleProfile", "charsPerSec", "pauseSec") if key in payload})
        fields = SCRIPT
    message = {"role": "user", "content": json.dumps(user, ensure_ascii=False)}
    return system, message, images, fields


class OllamaBridge:
    def __init__(self):
        self.base = os.environ.get("DOCUVIDEO_OLLAMA_URL", "http://127.0.0.1:11435").rstrip("/")
        self.work = Path(os.environ.get("DOCUVIDEO_WORK_DIR", ".tmp")).resolve()
        self.work.mkdir(parents=True, exist_ok=True)
        self.models_root = models_root()
        self.fallbacks = {
            "segment": os.environ.get("DOCUVIDEO_VLM_FALLBACK", default_model("vlm")["ollamaModel"]),
            "script": os.environ.get("DOCUVIDEO_LLM_FALLBACK", default_model("llm")["ollamaModel"]),
        }
        self.slots = BoundedSemaphore(concurrency("DOCUVIDEO_VLM_CONCURRENCY", 1))

    def capabilities(self, installed, preferred):
        result = {}
        requested = [name if ":" in name.rsplit("/", 1)[-1] else name + ":latest"
                     for name in preferred if name]
        for model in dict.fromkeys([*(name for name in requested if name in installed), *installed[:4]]):
            try:
                shown = local_request(self.base + "/api/show", {"model": model},
                                      timeout=1, work_dir=self.work)
                result[model] = shown.get("capabilities", [])
            except SidecarError:
                continue
        return result

    def installed(self):
        response = local_request(self.base + "/api/tags", None, timeout=2, work_dir=self.work)
        managed = {model["ollamaModel"]: model for model in manifest() if "ollamaModel" in model}
        tags = (item["name"] for item in response.get("models", []))
        return sorted(tag for tag in tags
                      if ":" in tag and tag.rsplit(":", 1)[-1] != "cloud"
                      and (ollama_imported(self.models_root, managed[tag]) if tag in managed
                           else ollama_manifest(self.models_root, tag).is_file()))

    def infer(self, operation, model, payload, cancel):
        require(isinstance(model, str) and model, "Invalid inference model")
        system, message, images, fields = inference_prompt(operation, payload)
        if images:
            message["images"] = images
        schema = {"type": "object", "properties": fields, "required": list(fields)}
        check_cancel(cancel)
        installed = self.installed()
        names = list(dict.fromkeys(name for name in (model, self.fallbacks["segment" if operation == "style" else operation]) if name))
        failure = SidecarError("MODEL_MISSING", "Download and import the requested local Ollama model")
        for name in names:
            check_cancel(cancel)
            tag = name if ":" in name.rsplit("/", 1)[-1] else name + ":latest"
            if tag not in installed:
                continue
            # Bound queueing under concurrent visual and script jobs.
            if not self.slots.acquire(timeout=0.1):
                raise SidecarError("INFERENCE_UNAVAILABLE", "Ollama bridge is busy")
            try:
                response = local_request(self.base + "/api/chat", {
                    "model": tag, "stream": False, "format": schema, "think": False,
                    "keep_alive": os.environ.get("DOCUVIDEO_OLLAMA_KEEP_ALIVE", "90s"), "options": {"temperature": 0, "num_ctx": 6144 if images else 4096,
                                            "num_predict": 640 if images else 384},
                    "messages": [{"role": "system", "content": system}, message],
                }, timeout=70, cancel_event=cancel, work_dir=self.work)
                result = validate_result(operation, response_object(response["message"]["content"]), tag)
                if name != model:
                    result["routedFrom"] = model
                return result
            except SidecarError as exc:
                if exc.code == "CANCELLED":
                    raise
                failure = exc
            except (KeyError, TypeError, ValueError, MemoryError) as exc:
                failure = provider_error(exc)
            finally:
                self.slots.release()
        raise failure


def serve(port, *, parent_pid=None):
    from .lifecycle import clean_task_scratch, service_lifetime
    from .server import Handler

    bridge = OllamaBridge()
    clean_task_scratch(bridge.work, float(os.environ.get("DOCUVIDEO_TASK_SCRATCH_RETENTION_HOURS", "24")))

    class BridgeHandler(Handler):
        def _route(self):
            require(self.headers.get("Host", "").split(":")[0] in ("127.0.0.1", "localhost")
                    and not self.headers.get("Origin"), "Native loopback requests only", "UNAUTHORIZED")
            route = urlsplit(self.path)
            if self.command == "GET" and route.path == "/health":
                try:
                    models = bridge.installed()
                    self._json(200, {"ollamaReachable": True, "installedModels": models,
                                     "ollamaModelsDir": str(ollama_directory(bridge.models_root)),
                                     "fallbacks": bridge.fallbacks,
                                     "modelCapabilities": bridge.capabilities(
                                         models, parse_qs(route.query).get("model", [])[:2]
                                         + list(bridge.fallbacks.values()),
                                     )})
                except SidecarError:
                    self._json(200, {"ollamaReachable": False, "installedModels": [],
                                     "fallbacks": bridge.fallbacks})
                return
            require(self.command == "POST" and self.path == "/infer", "Route not found", "NOT_FOUND")
            body = self._body()
            cancel, done = Event(), Event()

            def watch_client():
                while not done.is_set():
                    readable, _, _ = select.select([self.connection], [], [], 0.1)
                    if readable:
                        try:
                            disconnected = not self.connection.recv(1, socket.MSG_PEEK)
                        except OSError:
                            disconnected = True
                        if disconnected:
                            cancel.set()
                        return

            watcher = Thread(target=watch_client, daemon=True)
            watcher.start()
            try:
                with change_model(bridge.models_root, shared=True):
                    result = bridge.infer(body["operation"], body["model"], body["input"], cancel)
                self._json(200, result)
            except SidecarError as exc:
                status = {"MODEL_MISSING": 404, "MEMORY_INSUFFICIENT": 507,
                          "INFERENCE_UNAVAILABLE": 503, "CANCELLED": 409}.get(exc.code, 400)
                if not cancel.is_set():
                    self._json(status, exc.as_dict())
            finally:
                done.set()
                watcher.join()

    parent_pid = os.getppid() if parent_pid is None else parent_pid
    class BridgeServer(ThreadingHTTPServer):
        daemon_threads = False

    with BridgeServer(("127.0.0.1", port), BridgeHandler) as server, service_lifetime(
        server, parent_pid=parent_pid,
    ):
        print(f"docuvideo-bridge listening on http://127.0.0.1:{server.server_port}", flush=True)
        server.serve_forever()
