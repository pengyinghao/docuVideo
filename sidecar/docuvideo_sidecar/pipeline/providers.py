from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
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
        raw = exc.read(8192).decode(errors="replace")
        if code == 502:
            try:
                error = json.loads(raw)
            except ValueError:
                error = None
            if isinstance(error, dict) and error.get("code") == "INFERENCE_RESULT_INVALID":
                detail = error.get("detail")
                if detail in ("message.content", "queries", "ranks"):
                    return SidecarError("INFERENCE_RESULT_INVALID",
                                        f"Model response field failed validation: {detail}", detail)
        body = raw.lower()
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
    from urllib.parse import urlsplit

    from ..lifecycle import task_scratch
    from ..runner import CommandFailed, ProcessRunner

    target = urlsplit(url)
    require(target.scheme == "http" and target.hostname in ("127.0.0.1", "localhost", "::1")
            and not target.username and not target.password, "Expected a loopback HTTP endpoint")
    with task_scratch(work_dir) as directory:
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
    if isinstance(provider, (LocalHTTPProvider, RoutedProvider, CloudProvider)):
        return provider.infer(operation, payload, cancel_event=cancel_event)
    return provider.infer(operation, payload)


def retry_after(value, default):
    try:
        if value.isascii() and value.isdecimal():
            return int(value)
        date = parsedate_to_datetime(value)
        return max(0, (date - datetime.now(timezone.utc)).total_seconds())
    except (ValueError, TypeError, OverflowError):
        return default


def token_usage(response):
    usage = response.get("usage")
    if not isinstance(usage, dict):
        return {}
    return {key: usage[key] for key in ("prompt_tokens", "completion_tokens", "total_tokens")
            if type(usage.get(key)) is int and usage[key] >= 0}


class CloudProvider:
    """OpenAI-compatible transport shared by the text and vision routes."""

    def __init__(self, config, timeout=45):
        from threading import Lock
        from urllib.parse import urlsplit

        self.enabled = config.cloud_enabled == "true"
        self.model = config.cloud_model.strip()
        self._key = config.cloud_api_key
        self.timeout = timeout
        self._lock = Lock()
        self._reachable = None
        self.url = ""
        try:
            base = config.cloud_base_url.strip().rstrip("/")
            target = urlsplit(base)
            target.port  # Validate explicit ports too.
            if (target.hostname and target.scheme in ("http", "https")
                    and target.username is None and "?" not in base and "#" not in base
                    and self._key and self._key not in base):
                self.url = base + "/chat/completions"
        except ValueError:
            pass

    @property
    def configured(self):
        return bool(self.url and self.model and self._key not in self.model)

    def health(self):
        return {"enabled": self.enabled, "configured": self.configured,
                "available": self.enabled and self.configured and self._reachable is not False}

    def infer(self, operation, payload, *, cancel_event=None):
        from concurrent.futures import Future, TimeoutError
        from threading import Event, Thread
        from time import monotonic

        from ..bridge import inference_prompt, response_object, validate_result
        from ..runner import check_cancel

        check_cancel(cancel_event)
        require(self.enabled and self.configured, "Cloud model is not configured", "MODEL_MISSING")
        system, message, images, fields = inference_prompt(operation, payload)
        system += " 只返回包含以下字段的 JSON 对象：" + "、".join(fields) + "。"
        if images:
            message["content"] = [{"type": "text", "text": message["content"]}, *(
                {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + image}}
                for image in images
            )]
        request = {"model": self.model, "messages": [{"role": "system", "content": system}, message]}
        require(self._lock.acquire(blocking=False), "Cloud inference is busy", "INFERENCE_UNAVAILABLE")
        stopped = Event()
        future = Future()
        deadline = monotonic() + self.timeout

        def run():
            try:
                content, usage = self._complete(request, stopped, deadline)
                parsed = validate_result(operation, response_object(content), self.model)
                values = parsed["candidates"] if operation == "script" else (
                    parsed["reason"], parsed["sceneSummary"], parsed["reasonType"])
                require(all(self._key not in value for value in values),
                        "Cloud response contained a credential", "INFERENCE_UNAVAILABLE")
                future.set_result(parsed | {"inferenceSource": "cloud"}
                                  | ({"cloudUsage": usage} if usage else {}))
            except SidecarError as exc:
                future.set_exception(exc)
            except MemoryError:
                future.set_exception(SidecarError("MEMORY_INSUFFICIENT", "Cloud inference memory insufficient"))
            except Exception:
                future.set_exception(SidecarError("INFERENCE_UNAVAILABLE", "Cloud inference failed"))
            finally:
                self._lock.release()

        try:
            Thread(target=run, daemon=True).start()
        except RuntimeError:
            self._lock.release()
            raise SidecarError("INFERENCE_UNAVAILABLE", "Cloud inference could not start") from None
        try:
            while True:
                check_cancel(cancel_event)
                remaining = deadline - monotonic()
                require(remaining > 0, "Cloud inference timed out", "INFERENCE_UNAVAILABLE")
                try:
                    result = future.result(timeout=min(remaining, 0.05))
                except TimeoutError:
                    continue
                check_cancel(cancel_event)
                self._reachable = True
                return result
        except SidecarError as exc:
            if exc.code != "CANCELLED":
                self._reachable = False
            raise
        finally:
            stopped.set()

    def _complete(self, request, stopped, deadline):
        from time import monotonic

        import requests

        with requests.Session() as session:
            session.trust_env = False
            for attempt in range(3):
                remaining = deadline - monotonic()
                require(not stopped.is_set() and remaining > 0,
                        "Cloud inference timed out", "INFERENCE_UNAVAILABLE")
                with session.post(self.url, json=request, timeout=(min(5, remaining), remaining),
                                  headers={"Authorization": "Bearer " + self._key},
                                  stream=True, allow_redirects=False) as response:
                    status = response.status_code
                    if status == 429:
                        delay = retry_after(response.headers.get("Retry-After", ""), .25 * 2 ** attempt)
                        response.close()
                        if attempt == 2 or delay >= deadline - monotonic():
                            raise SidecarError("CLOUD_RATE_LIMITED", "Cloud rate limit exceeded")
                        if stopped.wait(delay):
                            raise SidecarError("CANCELLED", "Task cancelled")
                        continue
                    error = {
                        401: ("INFERENCE_UNAVAILABLE", "Cloud authentication failed"),
                        403: ("INFERENCE_UNAVAILABLE", "Cloud access denied"),
                        404: ("MODEL_MISSING", "Cloud model or endpoint unavailable"),
                        507: ("MEMORY_INSUFFICIENT", "Cloud inference memory insufficient"),
                    }.get(status)
                    if error:
                        raise SidecarError(*error)
                    data = bytearray()
                    for chunk in response.iter_content(chunk_size=8192):
                        require(not stopped.is_set() and monotonic() < deadline,
                                "Cloud inference timed out", "INFERENCE_UNAVAILABLE")
                        require(len(data) + len(chunk) <= 1024 * 1024,
                                "Cloud response exceeded size limit", "INFERENCE_UNAVAILABLE")
                        data.extend(chunk)
                    if status != 200:
                        if status >= 500 and provider_error(data.decode(errors="replace")).code == "MEMORY_INSUFFICIENT":
                            raise SidecarError("MEMORY_INSUFFICIENT", "Cloud inference memory insufficient")
                        raise SidecarError("INFERENCE_UNAVAILABLE", "Cloud endpoint rejected the request")
                    result = json.loads(data)
                    return result["choices"][0]["message"]["content"], token_usage(result)


RETRYABLE_INFERENCE_FAILURES = ("MODEL_MISSING", "MEMORY_INSUFFICIENT", "INFERENCE_UNAVAILABLE", "CLOUD_RATE_LIMITED")


class RoutedProvider:
    def __init__(self, local, cloud, *, cloud_first, local_fallback):
        self.local = local
        self.cloud = cloud
        self.cloud_first = cloud_first
        self.local_fallback = local_fallback

    def infer(self, operation, payload, *, cancel_event=None):
        first, second = ((self.cloud, self.local) if self.cloud_first else (self.local, self.cloud))
        try:
            return first.infer(operation, payload, cancel_event=cancel_event)
        except SidecarError as exc:
            if exc.code not in RETRYABLE_INFERENCE_FAILURES:
                raise
            if self.cloud_first:
                if not self.local_fallback or not (self.local.url and self.local.model):
                    raise
                try:
                    result = second.infer(operation, payload, cancel_event=cancel_event)
                except SidecarError as local_error:
                    if local_error.code not in RETRYABLE_INFERENCE_FAILURES:
                        raise
                    raise exc from None
                return result | {"inferenceSource": "local", "fallbackError": exc.as_dict()}
        return second.infer(operation, payload, cancel_event=cancel_event)
