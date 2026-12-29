import os
from dataclasses import dataclass, field
from pathlib import Path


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
    tts_url: str = ""
    whisper_path: str = ""
    asr_model: str = ""
    asr_python: str = ""
    piper_model: str = ""
    piper_bin: str = "piper"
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
        return cls(**values)

    def models_ready(self):
        from urllib.parse import urlencode, urlsplit, urlunsplit

        from .errors import SidecarError
        from .pipeline.providers import local_request
        from .pipeline.subtitle import FasterWhisperProvider, whisper_files_present
        from .pipeline.voice import PiperProvider

        asr = FasterWhisperProvider(self.whisper_path, self.asr_model, self.asr_python)
        bridge = {}
        if self.inference_url:
            endpoint = urlsplit(self.inference_url)
            try:
                query = urlencode({"model": [self.vlm_model, self.llm_model]}, doseq=True)
                health_url = urlunsplit((endpoint.scheme, endpoint.netloc, "/health", query, ""))
                bridge = local_request(health_url,
                                       None, timeout=3, work_dir=self.work_dir)
            except (SidecarError, ValueError, OSError):
                pass
        installed = bridge.get("installedModels", [])
        fallbacks = bridge.get("fallbacks", {})
        capabilities = bridge.get("modelCapabilities", {})

        def available(model, operation):
            for name in (model, fallbacks.get(operation)):
                if not name:
                    continue
                tag = name if ":" in name.rsplit("/", 1)[-1] else name + ":latest"
                capability = "vision" if operation == "segment" else "completion"
                if tag in installed and capability in capabilities.get(tag, []):
                    return True
            return False

        return {
            "vlmConfigured": bool(self.inference_url and self.vlm_model),
            "llmConfigured": bool(self.inference_url and self.llm_model),
            "ttsConfigured": bool(self.tts_url or self.piper_model),
            "whisperFilesPresent": whisper_files_present(asr.model_path),
            "vlmReady": bool(self.vlm_model and available(self.vlm_model, "segment")),
            "llmReady": bool(self.llm_model and available(self.llm_model, "script")),
            "ttsReady": PiperProvider(self).ready(),
            "asrReady": asr.ready(),
        }
