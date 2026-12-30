import argparse
import hmac
import json
import logging
import os
import select
import socket
from contextlib import contextmanager
from functools import partial
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Event, Thread
from urllib.parse import parse_qs, quote, urlsplit

from . import __version__
from .callback import RustCallback
from .config import Config
from .contracts import bind_request
from .errors import SidecarError, require
from .lifecycle import clean_task_scratch, service_lifetime
from .media.edl import from_request, output_to_source, source_to_output
from .media.ffmpeg import Media
from .models import (
    change_model, compare_local_models, delete_model, discover_online_models,
    download_model, list_models, pull_ollama_model, verify_model,
)
from .pipeline.cache import ByteCache, DiskCache
from .pipeline.export import export_package
from .pipeline.ingest import Ingest, exclude_chinese_option, min_duration_option, search_exclusions
from .pipeline.preview import STREAM_ID, PreviewResolver, proxy_stream
from .pipeline.providers import CloudProvider, LocalHTTPProvider, RoutedProvider
from .pipeline.script import generate_script_candidates
from .pipeline.similar import find_similar
from .pipeline.segment import DEFAULT_MAX_MODEL_SEGMENTS, segment_video
from .pipeline.style import analyze_style
from .pipeline.subtitle import FasterWhisperProvider, align_segment, srt
from .pipeline.voice import (DEFAULT_VOICE, KokoroProvider, LocalTTSProvider, PiperProvider, naturalness_check,
                             synthesize, voice_catalog)
from .runner import shutdown_requested
from .tasks import TaskManager

LOG = logging.getLogger(__name__)


def operations(media, cloud=None):
    config = media.config
    ingest = Ingest(media)
    cloud = cloud if cloud is not None else CloudProvider(config)
    vlm = LocalHTTPProvider(config.inference_url, config.vlm_model, work_dir=config.work_dir)
    llm = LocalHTTPProvider(config.inference_url, config.llm_model, work_dir=config.work_dir)
    piper = PiperProvider(config, media)
    tts = LocalTTSProvider(config.tts_url)
    kokoro = KokoroProvider(config, media)
    asr_cache = DiskCache(config, "asr")
    alignment_cache = DiskCache(config, "alignment")
    asr = FasterWhisperProvider(config.whisper_path, config.asr_model, config.asr_python,
                                cache=asr_cache, models_dir=config.models_dir)
    discovery_asr = FasterWhisperProvider(config.whisper_path, config.asr_model, config.asr_python,
                                          cache=ByteCache(0), models_dir=config.models_dir)
    discovery_vlm = LocalHTTPProvider(config.inference_url, config.vlm_model, timeout=80,
                                      work_dir=config.work_dir)
    subtitle_asr = FasterWhisperProvider(config.whisper_path, config.asr_model, config.asr_python,
                                        reset_context=True, cache=asr_cache, models_dir=config.models_dir)

    def voice_provider(voice_id, rights_approved):
        if voice_id == DEFAULT_VOICE:
            return piper
        if isinstance(voice_id, str) and voice_id in kokoro.voices:
            if config.tts_url and rights_approved is True and not kokoro.ready():
                return tts
            return kokoro
        return tts

    def preview(payload, _progress, _cancel):
        edl = from_request(payload)
        return edl | {
            "sourceToOutput": [{"time": t, "mappedTime": source_to_output(edl, t)}
                               for t in payload.get("sourceTimes", [])],
            "outputToSource": [{"time": t, "mappedTime": output_to_source(edl, t)}
                               for t in payload.get("outputTimes", [])],
        }

    def parse(payload, progress, cancel):
        progress("parse", 5, "Resolving YouTube metadata")
        return ingest.parse_url(payload["url"], cancel)

    def search(payload, progress, cancel):
        progress("search", 5, "Searching YouTube metadata")
        return ingest.search(payload.get("query"), payload.get("limit", 10),
                             project_id=payload.get("projectId"), cancel_event=cancel,
                             excluded=search_exclusions(payload), exclude_chinese=exclude_chinese_option(payload),
                             min_duration_sec=min_duration_option(payload))

    def model_provider(local, payload):
        for key in ("useCloud", "allowCloudFallback"):
            require(key not in payload or type(payload[key]) is bool, f"{key} must be boolean")
        cloud_first = payload.get("useCloud", False)
        local_configured = bool(local.url and local.model)
        if payload.get("useModel") is False:
            return None
        if cloud.enabled and (cloud_first or (cloud.configured and payload.get("allowCloudFallback", True))):
            return RoutedProvider(local, cloud, cloud_first=cloud_first,
                                  local_fallback=payload.get("allowFallback", True))
        if cloud_first:
            if payload.get("allowFallback", True) and local_configured:
                return RoutedProvider(local, cloud, cloud_first=True, local_fallback=True)
            return cloud
        return local if payload.get("useModel", local_configured) else None

    def segment(payload, progress, cancel):
        return segment_video(
            media, payload["path"], model_provider(vlm, payload), material_id=payload.get("materialId"),
            sample_interval=payload.get("sampleInterval", 1), progress=progress, cancel_event=cancel,
            max_model_segments=payload.get("maxModelSegments", DEFAULT_MAX_MODEL_SEGMENTS),
            allow_fallback=payload.get("allowFallback", True),
        )

    def script(payload, _progress, cancel):
        if "charsPerSec" in payload:
            require(payload["charsPerSec"] is not None, "Invalid charsPerSec")
        return generate_script_candidates(
            payload["segment"], model_provider(llm, payload), confirmed=payload.get("planConfirmed"),
            authorized_notes=payload.get("authorizedNotes", ""), draft=payload.get("draft", ""),
            chars_per_sec=payload.get("charsPerSec"), pause_sec=payload.get("pauseSec", 0),
            style_profile=payload.get("styleProfile"),
            allow_fallback=payload.get("allowFallback", True), cancel_event=cancel,
        )

    def voice(payload, _progress, cancel):
        rights_approved = payload.get("voiceRightsApproved")
        return synthesize(media, payload["segment"], payload["voiceId"], payload.get("params", {}),
                          payload["outPath"], voice_provider(payload["voiceId"], rights_approved),
                          fallback_voice_id=payload.get("fallbackVoiceId"),
                          fallback_provider=voice_provider(payload.get("fallbackVoiceId"), rights_approved),
                          voice_rights_approved=rights_approved,
                          cancel_event=cancel)

    def subtitle(payload, _progress, cancel):
        result = align_segment(media, payload, provider=subtitle_asr, cancel_event=cancel,
                               cache=alignment_cache)
        return result | {"srt": srt(result["cues"])}

    def model_operation(operation):
        def execute(payload, progress, cancel):
            require(isinstance(payload.get("modelId"), str) and payload["modelId"],
                    "modelId is required")
            result = operation(payload["modelId"], config.models_dir, progress, cancel)
            if operation is verify_model and not result["sha256Verified"]:
                code = "CHECKSUM_MISMATCH" if result["invalidFiles"] else "MODEL_MISSING"
                raise SidecarError(code, "Model verification failed", result)
            return result
        return execute

    def using_models(operation):
        def execute(payload, progress, cancel):
            with change_model(config.models_dir, shared=True):
                return operation(payload, progress, cancel)
        return execute

    def download(p, progress, cancel):
        fallback = p.get("manualFallback")
        require("manualFallback" not in p or type(fallback) is bool,
                "manualFallback must be a boolean")
        slots = p.get("maxConcurrency", 1)
        require(type(slots) is int and slots > 0, "maxConcurrency must be a positive integer")
        try:
            return ingest.download(
                p["url"], p["dest"], progress, cancel, rights=p["rights"],
                known_fingerprints=p.get("knownFingerprints", ()),
                known_source_ids=p.get("knownSourceIds", ()), resume_identity=p.get("resumeIdentity"),
                known_raw_fingerprints=p.get("knownRawFingerprints", ()), quality=p.get("quality", "best"),
            )
        except SidecarError as exc:
            # Rust also derives the material status from the terminal task error code.
            waiting_codes = {"RIGHTS_BLOCKED", "INGEST_LOGIN_REQUIRED", "INGEST_RATE_LIMITED",
                             "INGEST_UNAVAILABLE"}
            if fallback is None or not (
                exc.code.startswith("INGEST_") or exc.code in waiting_codes
                or exc.code in {"YTDLP_NOT_FOUND", "DISK_FULL", "INVALID_MEDIA", "PROCESS_FAILED"}
            ):
                raise
            status = "waiting_upload" if fallback else "failed"
            code = exc.code
            if fallback and code not in waiting_codes:
                code = "INGEST_UNAVAILABLE"
            elif not fallback and code in waiting_codes:
                code = "INGEST_FAILED"
            detail = (exc.detail or {}) | {"materialStatus": status}
            if code != exc.code:
                detail["causeCode"] = exc.code
            raise SidecarError(code, str(exc), detail) from exc

    return {
        "models.download": model_operation(download_model),
        "models.verify": model_operation(verify_model),
        "models.delete": model_operation(delete_model),
        "models.pull": lambda p, progress, c: pull_ollama_model(
            p.get("tag") or p.get("modelId"), media.config.models_dir, progress_cb=progress, cancel_event=c,
        ),
        "media.probe": lambda p, _, c: media.probe(p["path"], c),
        "media.thumbnails": lambda p, progress, c: media.thumbnails(
            p["path"], p["times"], p["outputDir"], width=p.get("width", 320),
            image_format=p.get("imageFormat", "jpg"), progress=progress, cancel_event=c,
        ),
        "media.peaks": lambda p, _, c: {"peaks": media.peaks(p["path"], p["buckets"], c)},
        "edl.preview": preview,
        "ingest.parse": parse,
        "ingest.search": search,
        "ingest.findSimilar": using_models(lambda p, progress, c: find_similar(
            media, ingest, p, discovery_vlm, discovery_asr, progress, c,
        )),
        "ingest.download": download,
        "ingest.importLocal": lambda p, _, c: ingest.import_local(
            p["path"], p["dest"], rights=p["rights"],
            known_fingerprints=p.get("knownFingerprints", ()), cancel_event=c,
        ),
        "pipeline.segment": using_models(segment),
        "pipeline.style": using_models(lambda p, progress, c: analyze_style(
            media, p, provider=asr, visual_provider=vlm if vlm.url and vlm.model else None,
            progress=progress, cancel_event=c,
        )),
        "pipeline.script": using_models(script),
        "pipeline.voice": using_models(voice),
        "pipeline.voiceRegenerate": using_models(voice),
        "pipeline.naturalness": lambda p, _, c: naturalness_check(media, p["path"], p.get("text", ""), c),
        "pipeline.subtitle": using_models(subtitle),
        "export": lambda p, progress, c: export_package(media, p, progress=progress, cancel_event=c),
    }


class SidecarServer(ThreadingHTTPServer):
    def __init__(self, config, *, media=None):
        self.config = config
        self.media = media or Media(config)
        self.cloud = CloudProvider(config)
        roots = [Path(root) for root in config.allowed_roots.split(":") if root]
        require((not config.allowed_roots or roots) and all(root.is_absolute() for root in roots),
                "Allowed roots must be absolute")
        self.bind_payload = partial(bind_request, roots=tuple(
            root.resolve() for root in (roots or [Path.cwd(), config.work_dir])
        ))
        super().__init__(("127.0.0.1", config.port), Handler)
        self.preview = PreviewResolver(Ingest(self.media), self.server_port)
        self.callback = RustCallback(config.callback_url, config.callback_token or config.token)
        self.tasks = TaskManager(
            operations(self.media, self.cloud), self.callback.task_event if config.callback_url else None,
            self.publish_result if config.callback_url else None, bind_payload=self.bind_payload,
            max_pending=config.max_pending,
            max_completed=config.max_completed, max_events=config.max_events,
        )

    @staticmethod
    def result_path(kind, payload):
        if kind in ("ingest.download", "ingest.importLocal") and payload.get("materialId"):
            return f"materials/{quote(payload['materialId'], safe='')}/result"
        if kind == "export" and payload.get("exportId"):
            return f"exports/{quote(payload['exportId'], safe='')}/result"
        return None

    def publish_result(self, task, payload, result=None, *, error=None):
        path = self.result_path(task.kind, payload)
        if path is None:
            return
        material = task.kind.startswith("ingest.")
        if error:
            status = error.get("detail", {}).get("materialStatus", "failed") if material else "failed"
            if material and error["code"] == "RIGHTS_BLOCKED":
                status = "waiting_upload"
            body = {"status": status, "errorCode": error["code"], "errorMessage": error["message"]}
        else:
            body = result | {"status": result["materialStatus"]} if material else result
        delivered = self.callback.send(path, body, task.id, task.next_seq(), required=True)
        if not error:
            require(delivered, "Rust did not acknowledge the published artifact", "CALLBACK_FAILED")

    def server_close(self):
        super().server_close()
        if hasattr(self, "tasks"):
            self.tasks.close()
        if hasattr(self, "callback"):
            self.callback.close()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 30

    def log_request(self, code="-", size="-"):
        if "/preview/stream/" in self.requestline:
            self.log_message("Preview stream %s %s", code, size)
        else:
            super().log_request(code, size)

    def _json(self, status, value):
        self._send(status, "application/json; charset=utf-8",
                   json.dumps(value, ensure_ascii=False, allow_nan=False).encode())

    def _send(self, status, content_type, data):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def _body(self):
        require(self.headers.get_content_type() == "application/json", "JSON body required")
        size = int(self.headers.get("Content-Length", "0"))
        require(0 < size <= 4 * 1024 * 1024, "Invalid request body size")

        def invalid_number(_):
            raise ValueError("Non-finite JSON number")
        value = json.loads(self.rfile.read(size), parse_constant=invalid_number)
        require(isinstance(value, dict), "Expected a JSON object")
        return value

    @contextmanager
    def _watch_disconnect(self):
        cancel, done = Event(), Event()

        def watch():
            while not done.is_set():
                if shutdown_requested.is_set():
                    cancel.set()
                    return
                try:
                    readable, _, _ = select.select([self.connection], [], [], 0.05)
                    if readable:
                        if not self.connection.recv(1, socket.MSG_PEEK):
                            cancel.set()
                        return
                except OSError:
                    cancel.set()
                    return

        watcher = Thread(target=watch, daemon=True)
        watcher.start()
        try:
            yield cancel
        finally:
            done.set()
            watcher.join()

    def _events(self, task, after_seq):
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        for event in task.stream(after_seq):
            self.wfile.write(json.dumps(event, ensure_ascii=False).encode() + b"\n")
            self.wfile.flush()

    def _route(self):
        path = urlsplit(self.path)
        parts = path.path.strip("/").split("/")
        require(self.headers.get("Host", "").split(":")[0] in ("127.0.0.1", "localhost"), "Native loopback requests only", "UNAUTHORIZED")
        if self.command == "OPTIONS" and parts[:2] == ["preview", "stream"]:
            self.send_response(204)
            for k, v in (
                ("Access-Control-Allow-Origin", "*"),
                ("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS"),
                ("Access-Control-Allow-Headers", "Range"),
                ("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges"),
                ("Access-Control-Max-Age", "600"),
                ("Content-Length", "0"),
                ("Connection", "close"),
            ):
                self.send_header(k, v)
            self.close_connection = True
            self.end_headers()
            return
        if self.command in ("GET", "HEAD") and parts[:2] == ["preview", "stream"]:
            identifier = parts[2] if len(parts) == 3 else ""
            stream = (self.server.preview.stream(identifier) if STREAM_ID.fullmatch(identifier)
                      and path.path == f"/preview/stream/{identifier}" and not path.query else None)
            require(stream is not None, "Preview stream unavailable", "NOT_FOUND")
            proxy_stream(self, stream, self.headers.get("Range"))
            return
        require("Origin" not in self.headers, "Native loopback requests only", "UNAUTHORIZED")
        if self.command == "GET" and parts == ["health"]:
            self._json(200, {"status": "ok", "service": "docuvideo-engine", "version": __version__,
                             "ffmpegOk": self.server.media.available(),
                             "models": self.server.config.models(), "cloud": self.server.cloud.health()})
            return
        token = self.server.config.token or self.server.config.callback_token
        require(token, "No sidecar token is configured", "UNAUTHORIZED")
        require(hmac.compare_digest(
            self.headers.get("X-Internal-Token", "").encode(), token.encode()
        ), "Missing or invalid sidecar token", "UNAUTHORIZED")
        tasks = self.server.tasks
        if self.command == "GET" and parts == ["voices"]:
            piper = PiperProvider(self.server.config)
            self._json(200, {"voices": voice_catalog(piper, KokoroProvider(self.server.config))})
        elif self.command == "GET" and parts == ["models"]:
            verify = parse_qs(path.query).get("verify") == ["1"]
            self._json(200, list_models(self.server.config.models_dir, verify=verify))
        elif self.command == "GET" and parts == ["models", "online"]:
            qs = parse_qs(path.query)
            role = qs.get("role", [None])[0]
            q = qs.get("q", [None])[0]
            mem_raw = qs.get("memoryGb", [None])[0]
            memory_gb = int(mem_raw) if isinstance(mem_raw, str) and mem_raw.isdigit() else None
            self._json(200, discover_online_models(
                self.server.config.models_dir, role=role, query=q, memory_gb=memory_gb,
            ))
        elif self.command == "POST" and parts == ["models", "compare"]:
            body = self._body()
            if isinstance(body.get("samplePath"), str) and body["samplePath"].strip():
                body = body | {"samplePath": self.server.bind_payload({"path": body["samplePath"]})["path"]}
            with self._watch_disconnect() as cancel:
                try:
                    result = compare_local_models(
                        self.server.media, self.server.config.models_dir, body, cancel_event=cancel,
                    )
                except SidecarError:
                    if not cancel.is_set():
                        raise
                    self.close_connection = True
                else:
                    self._json(200, result)
        elif self.command == "POST" and parts == ["preview"]:
            body = self._body()
            with self._watch_disconnect() as cancel:
                try:
                    result = self.server.preview.resolve(body, cancel)
                except SidecarError:
                    if not cancel.is_set():
                        raise
                    self.close_connection = True
                else:
                    self._json(200, result)
        elif self.command == "POST" and parts == ["tasks"]:
            body = self._body()
            payload = self.server.bind_payload(body.get("payload", {}))
            task = tasks.submit(body["kind"], payload, body.get("taskId"))
            self._json(202, task.snapshot())
        elif len(parts) in (2, 3) and parts[0] == "tasks":
            task = tasks.get(parts[1])
            if self.command == "GET" and len(parts) == 2:
                self._json(200, task.snapshot())
            elif self.command == "GET" and parts[2:] == ["events"]:
                after = int(parse_qs(path.query).get("afterSeq", ["0"])[0])
                require(0 <= after <= task.snapshot()["seq"], "Invalid replay cursor")
                self._events(task, after)
            elif self.command == "POST" and parts[2:] == ["cancel"]:
                require(self.headers.get_content_type() == "application/json", "JSON request required")
                self._json(202, tasks.cancel(parts[1]))
            else:
                raise SidecarError("NOT_FOUND", "Route not found")
        else:
            raise SidecarError("NOT_FOUND", "Route not found")

    def _handle(self):
        try:
            self._route()
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            self.close_connection = True
        except SidecarError as err:
            status = {"NOT_FOUND": 404, "INVALID_TRANSITION": 409,
                      "NOT_IMPLEMENTED": 501, "UNAUTHORIZED": 401,
                      "QUEUE_FULL": 429, "INGEST_RATE_LIMITED": 429, "PATH_FORBIDDEN": 403, "MODEL_IN_USE": 409}.get(err.code, 400)
            self._json(status, err.as_dict())
        except (KeyError, TypeError, ValueError, OverflowError):
            self._json(400, SidecarError("BAD_REQUEST", "Invalid JSON request").as_dict())

    do_GET = do_POST = do_HEAD = do_OPTIONS = _handle


def main():
    parent_pid = os.getppid()
    logging.basicConfig(level=logging.INFO)
    config = Config.from_env()
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", nargs="?", choices=("engine", "bridge"), default="engine")
    parser.add_argument("--port", type=int)
    args = parser.parse_args()
    from dataclasses import replace

    if args.mode == "bridge":
        from .bridge import serve

        try:
            serve(8766 if args.port is None else args.port, parent_pid=parent_pid)
        except KeyboardInterrupt:
            pass
        return
    config = replace(config, port=config.port if args.port is None else args.port)
    config.work_dir.mkdir(parents=True, exist_ok=True)
    clean_task_scratch(config.work_dir, config.task_scratch_retention_hours)
    DiskCache(config, "startup").cleanup()
    with SidecarServer(config) as server, service_lifetime(server, parent_pid=parent_pid):
        print(f"docuvideo-sidecar listening on http://127.0.0.1:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
