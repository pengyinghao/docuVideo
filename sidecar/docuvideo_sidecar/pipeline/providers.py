import io
import json
from typing import Protocol
from urllib.error import HTTPError, URLError

from ..callback import loopback_post
from ..errors import SidecarError, require


class Provider(Protocol):
    def infer(self, operation: str, payload: dict) -> dict: ...


def provider_error(exc):
    if isinstance(exc, HTTPError):
        code = exc.code
        body = exc.read(8192).decode(errors="replace").lower()
    else:
        code, body = None, str(exc).lower()
    if isinstance(exc, MemoryError) or code == 507 or any(
        term in body for term in ("out of memory", "memory_insufficient", "cannot allocate memory",
                                  "requires more system memory", "failed to allocate")
    ) or "oom" in body.split():
        return SidecarError("MEMORY_INSUFFICIENT", "Local inference memory insufficient")
    if code == 404 or "model not found" in body:
        return SidecarError("MODEL_MISSING", "Local model or endpoint unavailable")
    return SidecarError("INFERENCE_UNAVAILABLE", "Local inference failed or timed out")


class LocalHTTPProvider:
    """Custom JSON bridge for a preloaded loopback VLM or LLM."""

    def __init__(self, url, model, timeout=155, work_dir=None):
        self.url = url
        self.model = model
        self.timeout = timeout
        self.work_dir = work_dir

    def infer(self, operation, payload, *, cancel_event=None):
        require(self.url and self.model, "Local model has not been configured", "MODEL_MISSING")
        request = {"operation": operation, "model": self.model, "input": payload}
        if self.work_dir is not None:
            return local_request(self.url, request, timeout=self.timeout, work_dir=self.work_dir,
                                 cancel_event=cancel_event)
        try:
            result = json.loads(loopback_post(
                self.url, request,
                timeout=self.timeout,
            ))
            require(isinstance(result, dict), "Invalid model response", "INFERENCE_UNAVAILABLE")
            return result
        except (HTTPError, URLError, OSError, ValueError, MemoryError) as exc:
            raise provider_error(exc) from exc


def local_request(url, payload, *, timeout, work_dir, cancel_event=None):
    """Use a cancellable local HTTP client without proxies, redirects or curl rc files."""
    from pathlib import Path
    from tempfile import TemporaryDirectory
    from urllib.parse import urlsplit

    from ..runner import CommandFailed, ProcessRunner

    target = urlsplit(url)
    require(target.scheme == "http" and target.hostname in ("127.0.0.1", "localhost", "::1")
            and not target.username and not target.password, "Expected a loopback HTTP endpoint")
    Path(work_dir).mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=work_dir) as directory:
        body = Path(directory) / "request.json"
        args = ["curl", "-q", "--silent", "--show-error", "--noproxy", "*", "--globoff",
                "--max-time", str(timeout), "--max-filesize", str(8 * 1024 * 1024),
                "--write-out", "\\n%{http_code}"]
        if payload is not None:
            body.write_text(json.dumps(payload, ensure_ascii=False, allow_nan=False), encoding="utf-8")
            args += ["--header", "Content-Type: application/json", "--data-binary", "@" + str(body)]
        try:
            data = ProcessRunner()([*args, "--", url], timeout=timeout + 1,
                                   cancel_event=cancel_event, missing_code="INFERENCE_UNAVAILABLE")
            raw, status = data.rsplit(b"\n", 1)
            if status != b"200":
                error = HTTPError(url, int(status), "", {}, io.BytesIO(raw))
                raise provider_error(error)
            result = json.loads(raw)
            require(isinstance(result, dict), "Invalid local JSON response", "INFERENCE_UNAVAILABLE")
            return result
        except CommandFailed as exc:
            raise provider_error(exc.stderr) from exc
        except (ValueError, OSError, MemoryError) as exc:
            raise provider_error(exc) from exc
        except SidecarError as exc:
            if exc.code == "PROCESS_TIMEOUT":
                raise SidecarError("INFERENCE_UNAVAILABLE", "Local inference timed out") from exc
            raise


def infer_with_cancel(provider, operation, payload, cancel_event):
    if isinstance(provider, LocalHTTPProvider):
        return provider.infer(operation, payload, cancel_event=cancel_event)
    return provider.infer(operation, payload)
