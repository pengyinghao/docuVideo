import os
import sys
from dataclasses import dataclass, field
from pathlib import Path

from .models import default_model, manifest, models_root, model_status, ollama_directory


@dataclass(frozen=True)
class Config:
    port: int = 8765
    ffmpeg: str = "ffmpeg"
    ffprobe: str = "ffprobe"
    yt_dlp: str = "yt-dlp"
    callback_url: str = ""
    callback_token: str = ""
    token: str = ""
    inference_url: str = ""
    vlm_model: str = ""
    llm_model: str = ""
    cloud_enabled: str = ""
    cloud_base_url: str = field(default="", repr=False)
    cloud_model: str = field(default="", repr=False)
    cloud_api_key: str = field(default="", repr=False)
    tts_url: str = ""
    whisper_path: str = ""
    asr_model: str = ""
    asr_python: str = ""
    piper_model: str = ""
    piper_bin: str = "piper"
    allowed_roots: str = ""
    task_scratch_retention_hours: float = 24.0
    cache_max_mib: int = 256
    cache_retention_days: float = 7.0
    ingest_max_bytes: int = 8 * 1024**3
    max_pending: int = 64
    max_completed: int = 200
    max_events: int = 2000
    models_dir: Path = field(default_factory=models_root)
    work_dir: Path = field(default_factory=lambda: Path.cwd() / ".tmp")

    @classmethod
    def from_env(cls):
        defaults = cls()
        values = {
            key: type(value)(os.environ.get(f"DOCUVIDEO_{key.upper()}", str(value)))
            for key, value in vars(defaults).items()
        }
        if "DOCUVIDEO_PORT" not in os.environ and "DOCUVIDEO_SERVICE_PORT" in os.environ:
            values["port"] = int(os.environ["DOCUVIDEO_SERVICE_PORT"])
        if "DOCUVIDEO_YT_DLP" not in os.environ:
            venv_yt_dlp = Path(sys.executable).parent / "yt-dlp"
            if venv_yt_dlp.is_file() and os.access(venv_yt_dlp, os.X_OK):
                values["yt_dlp"] = str(venv_yt_dlp)
        root = models_root(values["models_dir"])
        values["models_dir"] = root
        values["piper_model"] = os.environ.get("DOCUVIDEO_PIPER_MODEL") or str(
            root / default_model("tts")["files"][0]["path"])
        values["whisper_path"] = os.environ.get("DOCUVIDEO_WHISPER_PATH") or str(
            (root / default_model("asr")["files"][0]["path"]).parent)
        for role in ("vlm", "llm"):
            key = role + "_model"
            if f"DOCUVIDEO_{key.upper()}" not in os.environ:
                values[key] = default_model(role)["ollamaModel"]
        return cls(**values)

    @property
    def ollama_models(self):
        return ollama_directory(self.models_dir)

    def models(self):
        from urllib.parse import urlencode, urlsplit, urlunsplit

        from .errors import SidecarError
        from .pipeline.providers import local_request
        from .pipeline.subtitle import FasterWhisperProvider
        from .pipeline.voice import KokoroProvider, PiperProvider

        asr = FasterWhisperProvider(self.whisper_path, self.asr_model, self.asr_python,
                                    models_dir=self.models_dir)
        bridge = {}
        if self.inference_url:
            try:
                endpoint = urlsplit(self.inference_url)
                query = urlencode({"model": [self.vlm_model, self.llm_model]}, doseq=True)
                health_url = urlunsplit((endpoint.scheme, endpoint.netloc, "/health", query, ""))
                bridge = local_request(health_url, None, timeout=3, work_dir=self.work_dir)
            except (SidecarError, ValueError, OSError):
                pass
        installed = bridge.get("installedModels")
        fallbacks = bridge.get("fallbacks")
        capabilities = bridge.get("modelCapabilities")
        if not (isinstance(installed, list) and isinstance(fallbacks, dict)
                and isinstance(capabilities, dict)):
            installed, fallbacks, capabilities = [], {}, {}

        def available(model, operation):
            for name in (model, fallbacks.get(operation)):
                if not isinstance(name, str) or not name:
                    continue
                tag = name if ":" in name.rsplit("/", 1)[-1] else name + ":latest"
                capability = "vision" if operation == "segment" else "completion"
                supported = capabilities.get(tag)
                if tag in installed and isinstance(supported, list) and capability in supported:
                    return name
            return None

        def state(role, configured, model, available, entry=None):
            entry = entry or default_model(role)
            status = model_status(self.models_dir, entry)
            return {"configured": bool(configured), "available": bool(available), "model": model or None,
                    "modelId": entry["id"], "installed": status["installed"], "status": status["status"],
                    "downloadRequired": not available and not status["installed"]}

        def managed_entry(role, tag):
            if not tag:
                return None
            tag = tag if ":" in tag.rsplit("/", 1)[-1] else tag + ":latest"
            return next((entry for entry in manifest() if entry["role"] == role
                         and entry.get("ollamaModel") == tag), None)

        asr_path = asr.model_path
        asr_entry = asr.managed_model(asr_path)
        vlm = available(self.vlm_model, "segment") if self.vlm_model else None
        llm = available(self.llm_model, "script") if self.llm_model else None
        piper_ready = PiperProvider(self).ready()
        kokoro = KokoroProvider(self)
        if not piper_ready and kokoro.voices and kokoro.ready():
            tts = state("tts", True, "kokoro-zh", True, entry=kokoro.model)
        else:
            tts = state("tts", self.piper_model or self.tts_url,
                        "piper:zh_CN-huayan-medium" if self.piper_model else None, piper_ready)
        return {
            "vlm": state("vlm", self.inference_url and self.vlm_model, vlm or self.vlm_model, vlm, managed_entry("vlm", vlm or self.vlm_model)),
            "llm": state("llm", self.inference_url and self.llm_model, llm or self.llm_model, llm, managed_entry("llm", llm or self.llm_model)),
            "asr": state("asr", self.whisper_path or self.asr_model, self.whisper_path or self.asr_model,
                         asr.ready(), asr_entry),
            "tts": tts,
        }
