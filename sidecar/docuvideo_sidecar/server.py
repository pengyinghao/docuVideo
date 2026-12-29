import argparse
import hmac
import json
import logging
import signal
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from urllib.parse import parse_qs, quote, urlsplit

from . import __version__
from .callback import RustCallback
from .config import Config
from .errors import SidecarError, require
from .media.edl import from_request, output_to_source, source_to_output
from .media.ffmpeg import Media
from .pipeline.export import export_package
from .pipeline.ingest import Ingest
from .pipeline.providers import LocalHTTPProvider
from .pipeline.script import generate_script_candidates
from .pipeline.segment import segment_video
from .pipeline.subtitle import FasterWhisperProvider, align_segment, force_align, srt
from .pipeline.voice import VOICES, LocalTTSProvider, PiperProvider, naturalness_check, synthesize
from .tasks import TaskManager

LOG = logging.getLogger(__name__)


def operations(media):
    config = media.config
    ingest = Ingest(media)
    vlm = LocalHTTPProvider(config.inference_url, config.vlm_model, work_dir=config.work_dir)
    llm = LocalHTTPProvider(config.inference_url, config.llm_model, work_dir=config.work_dir)
    tts = PiperProvider(config, media) if config.piper_model else LocalTTSProvider(config.tts_url)
    asr = FasterWhisperProvider(config.whisper_path, config.asr_model, config.asr_python)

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

    def segment(payload, progress, cancel):
        use_model = payload.get("useModel", bool(config.inference_url and config.vlm_model))
        return segment_video(
            media, payload["path"], vlm if use_model else None, material_id=payload.get("materialId"),
            sample_interval=payload.get("sampleInterval", 1), progress=progress, cancel_event=cancel,
            allow_fallback=payload.get("allowFallback", True),
        )

    def script(payload, _progress, cancel):
        use_model = payload.get("useModel", bool(config.inference_url and config.llm_model))
        return generate_script_candidates(
            payload["segment"], llm if use_model else None, confirmed=payload.get("planConfirmed"),
            authorized_notes=payload.get("authorizedNotes", ""), draft=payload.get("draft", ""),
            chars_per_sec=payload.get("charsPerSec", 3.5), pause_sec=payload.get("pauseSec", 0),
            allow_fallback=payload.get("allowFallback", True), cancel_event=cancel,
        )

    def voice(payload, _progress, cancel):
        return synthesize(media, payload["segment"], payload["voiceId"], payload.get("params", {}),
                          payload["outPath"], tts, fallback_voice_id=payload.get("fallbackVoiceId"),
                          cancel_event=cancel)

    def subtitle(payload, _progress, cancel):
        if payload.get("alignment") == "forced":
            force_align(payload["text"], payload.get("audioPath"))
        result = align_segment(media, payload, provider=asr, cancel_event=cancel)
        return result | {"srt": srt(result["cues"])}

    return {
        "media.probe": lambda p, _, c: media.probe(p["path"], c),
        "media.thumbnails": lambda p, progress, c: media.thumbnails(
            p["path"], p["times"], p["outputDir"], width=p.get("width", 320),
            image_format=p.get("imageFormat", "jpg"), progress=progress, cancel_event=c,
        ),
        "media.peaks": lambda p, _, c: {"peaks": media.peaks(p["path"], p["buckets"], c)},
        "edl.preview": preview,
        "ingest.parse": parse,
        "ingest.download": lambda p, progress, c: ingest.download(
            p["url"], p["dest"], progress, c, rights=p["rights"],
            known_fingerprints=p.get("knownFingerprints", ()),
            known_source_ids=p.get("knownSourceIds", ()), resume_identity=p.get("resumeIdentity"),
        ),
        "ingest.importLocal": lambda p, _, c: ingest.import_local(
            p["path"], p["dest"], rights=p["rights"],
            known_fingerprints=p.get("knownFingerprints", ()), cancel_event=c,
        ),
        "pipeline.segment": segment,
        "pipeline.script": script,
        "pipeline.voice": voice,
        "pipeline.voiceRegenerate": voice,
        "pipeline.naturalness": lambda p, _, c: naturalness_check(media, p["path"], p.get("text", ""), c),
        "pipeline.subtitle": subtitle,
        "export": lambda p, progress, c: export_package(media, p, progress=progress, cancel_event=c),
    }


class SidecarServer(ThreadingHTTPServer):
    def __init__(self, config, *, media=None):
        self.config = config
        self.media = media or Media(config)
        self.callback = RustCallback(config.callback_url, config.callback_token)
        super().__init__(("127.0.0.1", config.port), Handler)
        self.tasks = TaskManager(
            operations(self.media), self.report_event if config.callback_url else None,
        )

    def report_event(self, event, kind, payload):
        status = event["status"]
        result = event.get("result", {})
        material_id, export_id = payload.get("materialId"), payload.get("exportId")
        ok = True
        if isinstance(material_id, str) and kind in ("ingest.download", "ingest.importLocal"):
            path = f"materials/{quote(material_id, safe='')}/result"
            if status == "completed":
                ok = self.callback.send(path, {
                    "status": result["materialStatus"], "filePath": result["filePath"],
                    "durationSec": result["durationSec"], "fingerprint": result["fingerprint"],
                    "metadata": result["metadata"],
                })
            if status == "failed":
                error = event["error"]
                next_status = error.get("detail", {}).get("materialStatus", "failed")
                if error["code"] == "RIGHTS_BLOCKED":
                    next_status = "waiting_upload"
                ok = self.callback.send(path, {"status": next_status, "errorMessage": error["message"]})
        if isinstance(export_id, str) and kind == "export" and status in ("completed", "failed"):
            path = f"exports/{quote(export_id, safe='')}/result"
            ok = self.callback.send(path, {"status": status, "packagePath": result.get("packagePath"),
                                           "metadata": result.get("metadata")})
        if not self.callback.task_event(event) or not ok:
            LOG.warning("Callback delivery failed for task %s seq %s", event["taskId"], event["seq"])

    def server_close(self):
        super().server_close()
        if hasattr(self, "tasks"):
            self.tasks.close()


class Handler(BaseHTTPRequestHandler):
    timeout = 10

    def _json(self, status, value):
        self._send(status, "application/json; charset=utf-8",
                   json.dumps(value, ensure_ascii=False, allow_nan=False).encode())

    def _send(self, status, content_type, data):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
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
        require(self.headers.get("Host", "").split(":")[0] in ("127.0.0.1", "localhost")
                and not self.headers.get("Origin"), "Native loopback requests only", "UNAUTHORIZED")
        if self.command == "GET" and parts == ["health"]:
            self._json(200, {"status": "ok", "version": __version__,
                             "ffmpegOk": self.server.media.available(),
                             "modelsReady": self.server.config.models_ready()})
            return
        token = self.server.config.token or self.server.config.callback_token
        require(not token or hmac.compare_digest(
            self.headers.get("X-Internal-Token", "").encode(), token.encode()
        ), "Missing or invalid sidecar token", "UNAUTHORIZED")
        tasks = self.server.tasks
        if self.command == "GET" and parts == ["voices"]:
            piper = PiperProvider(self.server.config)
            self._json(200, {"voices": [
                voice | {"available": piper.ready() and voice["id"] == piper.voice_id,
                         **({"modelHint": "Piper zh_CN-huayan-medium", "licenseStatus": "unverified"}
                            if piper.model and voice["id"] == piper.voice_id else {})}
                for voice in VOICES
            ]})
        elif self.command == "POST" and parts == ["tasks"]:
            body = self._body()
            task = tasks.submit(body["kind"], body.get("payload", {}), body.get("taskId"))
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
                # Reject simple browser POSTs even when running without a token.
                require(self.headers.get_content_type() == "application/json", "JSON request required")
                self._json(202, task.cancel())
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
                      "NOT_IMPLEMENTED": 501, "UNAUTHORIZED": 401}.get(err.code, 400)
            self._json(status, err.as_dict())
        except (KeyError, TypeError, ValueError, OverflowError):
            self._json(400, SidecarError("BAD_REQUEST", "Invalid JSON request").as_dict())

    do_GET = do_POST = _handle


def main():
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
            serve(8766 if args.port is None else args.port)
        except KeyboardInterrupt:
            pass
        return
    config = replace(config, port=config.port if args.port is None else args.port)
    config.work_dir.mkdir(parents=True, exist_ok=True)
    with SidecarServer(config) as server:
        signal.signal(signal.SIGTERM, lambda *_: Thread(target=server.shutdown, daemon=True).start())
        print(f"docuvideo-sidecar listening on http://127.0.0.1:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
