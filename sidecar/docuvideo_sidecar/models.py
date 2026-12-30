"""Manifest-backed installation for the local sidecar model store."""
import argparse
import base64
import errno
import hashlib
import json
import os
import re
import shutil
import stat
import tarfile
import zipfile
from contextlib import ExitStack, contextmanager, nullcontext
from functools import lru_cache
from pathlib import Path
from threading import Lock
from time import monotonic
from urllib.parse import quote, urlsplit
from uuid import uuid4

import requests
from requests.adapters import HTTPAdapter
from urllib3.util import Retry

from .errors import SidecarError, require
from .runner import CommandFailed, ProcessRunner, check_cancel

CHUNK = 1024 * 1024
ACTIVE = set()
ACTIVE_LOCK = Lock()


def models_root(path=None):
    return Path(path or os.environ.get("DOCUVIDEO_MODELS_DIR") or
                Path.home() / ".docuvideo/models").expanduser().resolve()


def ollama_directory(root):
    expected = safe_path(root, "ollama")
    for variable in ("DOCUVIDEO_OLLAMA_MODELS", "OLLAMA_MODELS"):
        if directory := os.environ.get(variable):
            require(Path(directory).expanduser().resolve() == expected,
                    "Ollama storage must be <modelsRoot>/ollama", "PATH_FORBIDDEN")
    return expected


@lru_cache(maxsize=1)
def manifest():
    return json.loads(Path(__file__).with_name("models_manifest.json").read_text(encoding="utf-8"))


def default_model(role):
    return next(model for model in manifest() if model["role"] == role and model["required"])


def get_model(model_id):
    for model in manifest():
        if model["id"] == model_id:
            return model
    raise SidecarError("MODEL_NOT_FOUND", "Unknown model ID", {"modelId": model_id})


def safe_path(root, relative):
    path = Path(relative)
    require(path.parts and not path.is_absolute() and ".." not in path.parts,
            "Path escapes model directory", "PATH_FORBIDDEN")
    current = root
    for part in path.parts:
        require(not current.exists() or current.is_dir(), "Model parent must be a directory",
                "PATH_FORBIDDEN")
        current /= part
        require(not current.is_symlink(), "Symlinks are forbidden in model paths", "PATH_FORBIDDEN")
    return current


def file_size(path):
    try:
        info = path.stat()
    except FileNotFoundError:
        return None
    require(stat.S_ISREG(info.st_mode), "Expected a regular model file", "PATH_FORBIDDEN")
    return info.st_size


def checksum(path, cancel):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(CHUNK):
            check_cancel(cancel)
            digest.update(chunk)
    return digest.hexdigest()


def part_path(root, asset):
    path = safe_path(root, asset["path"] + ".part")
    if file_size(path) is not None:
        require(path.stat().st_nlink == 1, "Hard-linked download parts are forbidden", "PATH_FORBIDDEN")
    return path


def all_files(model):
    for asset in model["files"]:
        yield asset
        yield from asset.get("outputs", [])


def ollama_manifest_paths(root, tag):
    name, version = tag.rsplit(":", 1)
    require(re.fullmatch(r"[a-zA-Z0-9_.-]+(?:/[a-zA-Z0-9_.-]+){0,2}", name)
            and re.fullmatch(r"[a-zA-Z0-9_.-]+", version)
            and all(part not in (".", "..") for part in (*name.split("/"), version)),
            "Invalid Ollama model tag", "PATH_FORBIDDEN")
    store = ollama_directory(root)
    namespace = name if "/" in name else "library/" + name
    legacy = safe_path(store, f"manifests/registry.ollama.ai/{namespace}/{version}")
    current = safe_path(store, f"manifests-v2/ollama.com/{namespace}") / version
    if current.is_symlink():
        # Ollama v2 tags are relative links to content-addressed manifest blobs.
        relative = current.readlink()
        require(relative.parent == Path("../../../../blobs")
                and re.fullmatch(r"sha256-[a-f0-9]{64}", relative.name),
                "Ollama model manifest link escapes its store", "PATH_FORBIDDEN")
        safe_path(store, "blobs/" + relative.name)
    return current, legacy


def ollama_manifest(root, tag):
    current, legacy = ollama_manifest_paths(root, tag)
    return current if current.is_symlink() or current.is_file() else legacy


def ollama_imported(root, model):
    tag = model.get("ollamaModel")
    if not tag:
        return False
    try:
        path = ollama_manifest(root, tag)
        metadata = json.loads(path.read_bytes())
        store = ollama_directory(root)
        layers = [metadata["config"], *metadata["layers"]]
        model_layers = {layer["digest"] for layer in metadata["layers"]
                        if layer["mediaType"] in ("application/vnd.ollama.image.model",
                                                  "application/vnd.ollama.image.projector")}
        if model_layers != {"sha256:" + asset["sha256"] for asset in model["files"]}:
            return False
        return all(re.fullmatch(r"sha256:[a-f0-9]{64}", layer["digest"])
                   and file_size(safe_path(store, "blobs/" + layer["digest"].replace(":", "-"))) == layer["size"]
                   for layer in layers)
    except (OSError, ValueError, KeyError, TypeError, SidecarError):
        return False


def model_status(root, model, *, verify=False, cancel=None, verifying=None, show_active=True):
    files, missing, invalid = [], [], []
    occupied = 0
    partial = False
    for asset in all_files(model):
        check_cancel(cancel)
        relative = asset["path"]
        size = None
        try:
            path = safe_path(root, relative)
            size = file_size(path)
            partial |= file_size(safe_path(root, relative + ".part")) is not None
            valid = size == asset["sizeBytes"]
            if valid and verify:
                if verifying:
                    verifying(relative)
                valid = checksum(path, cancel) == asset["sha256"]
        except SidecarError as exc:
            if exc.code != "PATH_FORBIDDEN":
                raise
            valid = False
            invalid.append(relative)
        if size is None and relative not in invalid:
            missing.append(relative)
        elif not valid and relative not in invalid:
            invalid.append(relative)
        occupied += size or 0
        files.append({k: asset[k] for k in ("path", "sizeBytes", "sha256")} |
                     {"downloaded": valid})
    imported = ollama_imported(root, model)
    complete = not missing and not invalid
    installed = complete and (not model.get("ollamaModel") or imported)
    status = ("invalid" if invalid else "installed" if installed else
              "partial" if occupied or partial or imported else "missing")
    with ACTIVE_LOCK:
        if show_active and (root, model["id"]) in ACTIVE:
            status = "downloading"
    return {key: value for key, value in model.items() if key != "files"} | {
        "files": files, "installed": installed, "status": status, "installedBytes": occupied,
        "missingFiles": missing, "invalidFiles": invalid, "ollamaImported": imported,
        "sha256Verified": complete if verify else None,
    }


def model_store_bytes(root):
    occupied = 0
    seen = set()
    for directory, _, files in os.walk(root):
        for name in files:
            try:
                info = (Path(directory) / name).lstat()
            except FileNotFoundError:
                continue
            inode = (info.st_dev, info.st_ino)
            if stat.S_ISREG(info.st_mode) and inode not in seen:
                occupied += info.st_size
                seen.add(inode)
    return occupied


def _estimate_memory_gb(size_bytes):
    gb = max(1.0, (size_bytes or 0) / (1024 ** 3))
    # Quantized local models need roughly 1.6x-2.0x disk size in unified RAM including KV cache + OS headroom
    min_gb = max(8, int(round((gb * 1.8 + 4.0) / 4.0) * 4))
    rec_gb = max(min_gb, int(round((gb * 2.4 + 6.0) / 4.0) * 4))
    tier = 4 if gb >= 7.5 else (3 if gb >= 4.0 else (2 if gb >= 2.2 else 1))
    return min_gb, rec_gb, tier


def _discover_ollama_models(root, managed_tags):
    """Discover non-manifest local Ollama models stored under <modelsRoot>/ollama."""
    store = ollama_directory(root)
    if not store.is_dir():
        return []
    base = os.environ.get("DOCUVIDEO_OLLAMA_URL", "http://127.0.0.1:11435").rstrip("/")
    parsed = urlsplit(base)
    if (parsed.scheme != "http" or parsed.hostname not in ("localhost", "127.0.0.1", "::1")
            or parsed.path or parsed.username or parsed.password or parsed.query or parsed.fragment):
        return []
    try:
        session = requests.Session()
        session.trust_env = False
        resp = session.get(base + "/api/tags", timeout=(0.4, 1.2))
        if resp.status_code != 200:
            return []
        entries = resp.json().get("models", [])
    except (requests.RequestException, ValueError, TypeError):
        return []
    discovered = []
    for item in entries:
        if not isinstance(item, dict):
            continue
        tag = item.get("name")
        if not isinstance(tag, str) or ":" not in tag or tag.rsplit(":", 1)[-1] == "cloud":
            continue
        if tag in managed_tags:
            continue
        try:
            manifest_path = ollama_manifest(root, tag)
            if not (manifest_path.is_file() or manifest_path.is_symlink()):
                continue
        except SidecarError:
            continue
        capabilities = []
        details = item.get("details") if isinstance(item.get("details"), dict) else {}
        try:
            shown = session.post(base + "/api/show", json={"model": tag}, timeout=(0.4, 1.2))
            if shown.status_code == 200:
                payload = shown.json()
                raw_caps = payload.get("capabilities")
                if isinstance(raw_caps, list):
                    capabilities = [str(c).lower() for c in raw_caps]
                if not details and isinstance(payload.get("details"), dict):
                    details = payload["details"]
        except (requests.RequestException, ValueError, TypeError):
            pass
        if "vision" in capabilities:
            role = "vlm"
        elif not capabilities or "completion" in capabilities:
            role = "llm"
        else:
            continue
        size_bytes = item.get("size") if isinstance(item.get("size"), int) and item["size"] > 0 else 0
        min_mem, rec_mem, tier = _estimate_memory_gb(size_bytes)
        param_size = details.get("parameter_size") or ""
        quant = details.get("quantization_level") or ""
        desc_parts = [p for p in (param_size, quant) if isinstance(p, str) and p]
        summary = " · ".join(desc_parts)
        role_label = "视觉理解" if role == "vlm" else "文本推理"
        discovered.append({
            "id": f"ollama:{tag}",
            "role": role,
            "name": f"{tag}（本机自动发现）",
            "description": f"从本机 Ollama 自动发现的{role_label}模型{f'（{summary}）' if summary else ''}。",
            "required": False,
            "discovered": True,
            "source": "本机 Ollama 自动发现",
            "license": "本地自定义",
            "version": quant or "ollama",
            "totalBytes": size_bytes,
            "ollamaModel": tag,
            "minMemoryGb": min_mem,
            "recommendedMemoryGb": rec_mem,
            "tier": tier,
            "files": [],
            "installed": True,
            "status": "installed",
            "installedBytes": size_bytes,
            "missingFiles": [],
            "invalidFiles": [],
            "ollamaImported": True,
            "sha256Verified": None,
        })
    return discovered


def list_models(root=None, *, verify=False):
    root = models_root(root)
    ancestor = next(path for path in (root, *root.parents) if path.is_dir())
    lock = change_model(root) if verify and root.is_dir() else nullcontext()
    with lock:
        models = [model_status(root, model, verify=verify) for model in manifest()]
    managed_tags = {m["ollamaModel"] for m in models if m.get("ollamaModel")}
    discovered = _discover_ollama_models(root, managed_tags)
    all_models = [*models, *discovered]
    return {"modelsRoot": str(root), "diskFreeBytes": shutil.disk_usage(ancestor).free,
            "totalInstalledBytes": sum(model["installedBytes"] for model in all_models),
            "totalDiskBytes": model_store_bytes(root), "models": all_models}


@contextmanager
def change_model(root, model_id=None, *, downloading=False, shared=False):
    # The task worker already serializes pipeline and model jobs. Also serialize CLI
    # operations and explicit verification across processes sharing this directory.
    import fcntl

    if shared and not root.is_dir():
        yield
        return
    root.mkdir(parents=True, exist_ok=True)
    lock_path = safe_path(root, ".models.lock")
    with lock_path.open("a+b") as lock:
        try:
            mode = fcntl.LOCK_SH if shared else fcntl.LOCK_EX
            fcntl.flock(lock, mode | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise SidecarError("MODEL_IN_USE", "Another model operation is running") from exc
        key = (root, model_id)
        if downloading:
            with ACTIVE_LOCK:
                ACTIVE.add(key)
        try:
            yield
        finally:
            if downloading:
                with ACTIVE_LOCK:
                    ACTIVE.discard(key)


def transfer(asset, part, progress, cancel):
    offset = file_size(part) or 0
    total = asset["sizeBytes"]
    if offset == total:
        return
    if offset > total:
        part.unlink()
        offset = 0
    require(shutil.disk_usage(part.parent).free >= total - offset,
            "Insufficient disk space to download model asset", "DISK_FULL")
    headers = {"Accept-Encoding": "identity"}
    if offset:
        headers["Range"] = f"bytes={offset}-"
    retries = Retry(total=2, allowed_methods={"GET"}, status_forcelist=(429, 500, 502, 503, 504),
                    backoff_factor=0.25, respect_retry_after_header=False,
                    raise_on_status=False)
    with ExitStack() as resources:
        session = resources.enter_context(requests.Session())
        session.trust_env = False  # Fixed public URLs; do not read credentials from netrc.
        for scheme in ("http://", "https://"):
            session.mount(scheme, HTTPAdapter(max_retries=retries))
        def get(response_headers):
            return resources.enter_context(session.get(
                asset["url"], headers=response_headers, stream=True, timeout=(3, 5)))

        response = get(headers)
        if offset and response.status_code == 416:
            response.close()
            headers.pop("Range")
            response = get(headers)
        if response.status_code >= 400:
            raise SidecarError("MODEL_DOWNLOAD_FAILED", "Model server returned an HTTP error",
                               {"path": asset["path"], "httpStatus": response.status_code})
        if offset and response.status_code == 206:
            match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", response.headers.get("Content-Range", ""))
            require(match and tuple(map(int, match.groups())) == (offset, total - 1, total),
                    "Server returned an invalid Content-Range", "MODEL_DOWNLOAD_FAILED")
        else:
            require(response.status_code == 200, "Unexpected model HTTP response", "MODEL_DOWNLOAD_FAILED")
            offset = 0
        existing_bytes = part.stat().st_blocks * 512 if not offset and part.exists() else offset
        additional = max(0, total - existing_bytes)
        free = shutil.disk_usage(part.parent).free
        require(free >= additional, "Insufficient disk space to download model asset", "DISK_FULL")
        written = offset
        started = last = monotonic()
        progress(written, 0)
        with part.open("ab" if offset else "wb") as output:
            for chunk in response.iter_content(chunk_size=CHUNK):
                check_cancel(cancel)
                if written + len(chunk) > total:
                    output.close()
                    part.unlink()
                    raise SidecarError("MODEL_DOWNLOAD_FAILED", "Model response exceeded its expected size")
                output.write(chunk)
                written += len(chunk)
                now = monotonic()
                if now - last >= 0.25 or written == total:
                    progress(written, (written - offset) / max(now - started, 0.001))
                    last = now
        require(written == total, "Model download ended early; retry to resume", "MODEL_DOWNLOAD_FAILED")

def publish(part, destination, asset, cancel):
    if file_size(part) != asset["sizeBytes"] or checksum(part, cancel) != asset["sha256"]:
        part.unlink()
        raise SidecarError("CHECKSUM_MISMATCH", "Model file failed SHA-256 verification",
                           {"path": asset["path"]})
    check_cancel(cancel)
    part.replace(destination)


def unpack(root, archive, asset, cancel):
    wheel = archive.suffix == ".whl"
    with (zipfile.ZipFile(archive) if wheel else tarfile.open(archive, "r:gz")) as bundle:
        for output in asset["outputs"]:
            check_cancel(cancel)
            destination = safe_path(root, output["path"])
            if file_size(destination) == output["sizeBytes"] and checksum(destination, cancel) == output["sha256"]:
                continue
            part = part_path(root, output)
            if wheel:
                source = bundle.open(output["member"])
            else:
                item = bundle.getmember(output["member"])
                require(item.isfile(), "Invalid model archive member", "MODEL_DOWNLOAD_FAILED")
                source = bundle.extractfile(item)
            destination.parent.mkdir(parents=True, exist_ok=True)
            try:
                require(shutil.disk_usage(destination.parent).free >= output["sizeBytes"],
                        "Insufficient disk space to unpack model asset", "DISK_FULL")
                with source, part.open("wb") as target:
                    if output["member"] == "config.py":
                        data = source.read(65536).replace(b"model_source = 'bert-base-chinese'",
                                                          b"model_source = './g2pW/bert'")
                        target.write(data)
                    else:
                        while data := source.read(CHUNK):
                            check_cancel(cancel)
                            target.write(data)
                publish(part, destination, output, cancel)
            except BaseException:
                source.close()
                part.unlink(missing_ok=True)
                raise



def ollama_request(root, method, endpoint, cancel, *, body=None, upload=None):
    store = ollama_directory(root)
    base = os.environ.get("DOCUVIDEO_OLLAMA_URL", "http://127.0.0.1:11435").rstrip("/")
    url = urlsplit(base)
    require(url.scheme == "http" and url.hostname in ("localhost", "127.0.0.1", "::1")
            and not (url.path or url.username or url.password or url.query or url.fragment),
            "Ollama must use a loopback HTTP endpoint", "MODEL_DOWNLOAD_FAILED")
    command = ["curl", "-q", "--noproxy", "*", "--silent", "--show-error",
               "--connect-timeout", "3", "--write-out", "\n%{http_code}"]
    command += ["--head"] if method == "HEAD" else ["-X", method]
    if body is not None:
        command += ["-H", "Content-Type: application/json", "--data-binary", json.dumps(body)]
    if upload is not None:
        command += ["--upload-file", str(upload)]
    command.append(base + endpoint)
    try:
        response = ProcessRunner()(command, cancel_event=cancel, timeout=600,
                                   env=os.environ | {"OLLAMA_MODELS": str(store)},
                                   missing_code="MODEL_DOWNLOAD_FAILED")
        data, _, status = response.rpartition(b"\n")
        if status in (b"200", b"201"):
            return data
        if status == b"404" and method in ("HEAD", "DELETE"):
            return None
        code = "DISK_FULL" if b"no space left" in data.lower() else "MODEL_DOWNLOAD_FAILED"
        raise SidecarError(code, "Ollama request failed",
                           {"endpoint": endpoint, "httpStatus": status.decode(),
                            "reason": data[-1000:].decode(errors="replace")})
    except CommandFailed as exc:
        raise SidecarError("MODEL_DOWNLOAD_FAILED", "Ollama request failed",
                           {"endpoint": endpoint, "reason": exc.stderr.strip()[-1000:]}) from exc
    except SidecarError as exc:
        if exc.code == "PROCESS_TIMEOUT":
            raise SidecarError("MODEL_DOWNLOAD_FAILED", "Ollama request timed out") from exc
        raise


def require_ollama_store(root, cancel):
    store = ollama_directory(root)
    # A nonce blob identifies the actual running daemon's store before any API writes.
    payload = uuid4().bytes
    digest = hashlib.sha256(payload).hexdigest()
    probe = safe_path(store, "blobs/sha256-" + digest)
    probe.parent.mkdir(parents=True, exist_ok=True)
    with probe.open("xb") as stream:
        stream.write(payload)
    try:
        require(ollama_request(root, "HEAD", "/api/blobs/sha256:" + digest, cancel) is not None,
                "Start Ollama with OLLAMA_MODELS=<modelsRoot>/ollama", "MODEL_DOWNLOAD_FAILED")
    finally:
        probe.unlink(missing_ok=True)


def import_ollama(root, model, progress, cancel):
    store = ollama_directory(root)
    # Reject redirected storage components before asking the daemon to write.
    ollama_manifest(root, model["ollamaModel"])
    progress("import", 91, "Checking the Ollama model store")
    require_ollama_store(root, cancel)
    files = {}
    for asset in model["files"]:
        digest = "sha256:" + asset["sha256"]
        path = safe_path(root, asset["path"])
        blob = safe_path(store, "blobs/sha256-" + asset["sha256"])
        endpoint = "/api/blobs/" + digest
        progress("import", 95, f"Importing {path.name} into Ollama")
        if ollama_request(root, "HEAD", endpoint, cancel) is None:
            ollama_request(root, "POST", endpoint, cancel, upload=path)
        require(file_size(blob) == asset["sizeBytes"],
                "Start Ollama with OLLAMA_MODELS=<modelsRoot>/ollama", "MODEL_DOWNLOAD_FAILED")
        files[path.name] = digest
    result = ollama_request(root, "POST", "/api/create", cancel,
                            body={"model": model["ollamaModel"], "files": files, "stream": False})
    require(json.loads(result).get("status") == "success" and ollama_imported(root, model),
            "Ollama did not publish the expected model in the configured store", "MODEL_DOWNLOAD_FAILED")


def download_model(model_id, root=None, progress_cb=None, cancel_event=None):
    model, root = get_model(model_id), models_root(root)
    progress = progress_cb or (lambda *_: None)
    completed = 0
    total = model["totalBytes"]
    check_cancel(cancel_event)
    try:
        with change_model(root, model_id, downloading=True):
            for asset in model["files"]:
                check_cancel(cancel_event)
                path = safe_path(root, asset["path"])
                part = part_path(root, asset)
                path.parent.mkdir(parents=True, exist_ok=True)
                base_progress = 90 * completed / total
                valid = file_size(path) == asset["sizeBytes"]
                if valid:
                    progress("verify", base_progress, f"Checking {path.name}")
                    valid = checksum(path, cancel_event) == asset["sha256"]
                if not valid:
                    def report(written, speed):
                        remaining = max(0, total - completed - written)
                        eta = f"{remaining / speed:.0f}s remaining" if speed else "estimating"
                        progress("download", 90 * (completed + written) / total,
                                 f"{path.name}: {written}/{asset['sizeBytes']} bytes, "
                                 f"{speed / CHUNK:.1f} MiB/s, {eta}")
                    transfer(asset, part, report, cancel_event)
                    progress("verify", 90 * (completed + asset["sizeBytes"]) / total,
                             f"Checking {path.name}")
                    publish(part, path, asset, cancel_event)
                elif part.exists():
                    part.unlink()
                if asset.get("outputs"):
                    progress("verify", 90 * (completed + asset["sizeBytes"]) / total,
                             f"Preparing resources from {path.name}")
                    unpack(root, path, asset, cancel_event)
                completed += asset["sizeBytes"]
            check_cancel(cancel_event)
            if model.get("ollamaModel") and not ollama_imported(root, model):
                import_ollama(root, model, progress, cancel_event)
            return ({"modelId": model_id} | model_status(root, model, show_active=False)
                    | {"sha256Verified": True})
    except requests.exceptions.RequestException as exc:
        raise SidecarError("MODEL_DOWNLOAD_FAILED", "Model transfer interrupted; retry to resume",
                           {"modelId": model_id}) from exc
    except (OSError, ValueError, tarfile.TarError, zipfile.BadZipFile) as exc:
        code = "DISK_FULL" if getattr(exc, "errno", None) == errno.ENOSPC else "MODEL_DOWNLOAD_FAILED"
        raise SidecarError(code, "Could not install model", {"modelId": model_id, "reason": str(exc)}) from exc


def verify_model(model_id, root=None, progress_cb=None, cancel_event=None):
    model, root = get_model(model_id), models_root(root)
    check_cancel(cancel_event)
    with change_model(root):
        return {"modelId": model_id} | model_status(
            root, model, verify=True, cancel=cancel_event,
            verifying=(lambda path: progress_cb("verify", 0, f"Checking {path}")) if progress_cb else None,
        )


def delete_model(model_id, root=None, progress_cb=None, cancel_event=None):
    root = models_root(root)
    check_cancel(cancel_event)
    if isinstance(model_id, str) and model_id.startswith("ollama:"):
        tag = model_id.removeprefix("ollama:")
        with change_model(root):
            markers = ollama_manifest_paths(root, tag)
            if any(marker.is_file() or marker.is_symlink() for marker in markers):
                require_ollama_store(root, cancel_event)
                ollama_request(root, "DELETE", "/api/delete", cancel_event, body={"model": tag})
                require(not any(marker.exists() or marker.is_symlink() for marker in markers),
                        "Ollama did not remove the local model", "MODEL_IN_USE")
        return {"modelId": model_id, "id": model_id, "installed": False, "status": "missing",
                "installedBytes": 0, "ollamaImported": False}
    model = get_model(model_id)
    with change_model(root):
        paths = [safe_path(root, asset["path"] + suffix)
                 for asset in all_files(model) for suffix in ("", ".part")]
        if tag := model.get("ollamaModel"):
            markers = ollama_manifest_paths(root, tag)
            if any(marker.is_file() or marker.is_symlink() for marker in markers):
                require_ollama_store(root, cancel_event)
                ollama_request(root, "DELETE", "/api/delete", cancel_event, body={"model": tag})
                require(not any(marker.exists() or marker.is_symlink() for marker in markers),
                        "Ollama did not remove the local model", "MODEL_IN_USE")
        for path in paths:
            path.unlink(missing_ok=True)
        parents = {parent for path in paths for parent in path.parents if root in parent.parents}
        for parent in sorted(parents, key=lambda path: len(path.parts), reverse=True):
            try:
                parent.rmdir()
            except OSError as exc:
                if exc.errno not in (errno.ENOENT, errno.ENOTEMPTY, errno.EEXIST):
                    raise
        return {"modelId": model_id} | model_status(root, model)


OLLAMA_TAG_RE = re.compile(r"^[a-zA-Z0-9_.-]+(?:/[a-zA-Z0-9_.-]+){0,2}(?::[a-zA-Z0-9_.-]+)?$")

OLLAMA_ONLINE_CATALOG = [
    {
        "id": "online:ollama:qwen3-vl:8b",
        "role": "vlm",
        "name": "Qwen3-VL 8B（Ollama 官方库）",
        "source": "ollama-library",
        "ollamaTag": "qwen3-vl:8b",
        "repoId": "qwen3-vl:8b",
        "url": "https://ollama.com/library/qwen3-vl",
        "summary": "新一代开源多模态视觉理解模型，中文细节识别与多图对比显著强于 4B。",
        "estimatedBytes": 6_100_000_000,
        "minMemoryGb": 16,
        "recommendedMemoryGb": 24,
        "tier": 3,
        "capabilities": ["vision", "chinese", "multi-image"],
        "license": "Apache-2.0",
    },
    {
        "id": "online:ollama:qwen2.5vl:7b",
        "role": "vlm",
        "name": "Qwen2.5-VL 7B（Ollama 官方库）",
        "source": "ollama-library",
        "ollamaTag": "qwen2.5vl:7b",
        "repoId": "qwen2.5vl:7b",
        "url": "https://ollama.com/library/qwen2.5vl",
        "summary": "成熟稳定的 7B 视觉模型，擅长细粒度画面主体、工具动作与场景文字识别。",
        "estimatedBytes": 6_000_000_000,
        "minMemoryGb": 16,
        "recommendedMemoryGb": 24,
        "tier": 3,
        "capabilities": ["vision", "chinese", "ocr"],
        "license": "Apache-2.0",
    },
    {
        "id": "online:ollama:gemma3:12b",
        "role": "vlm",
        "name": "Gemma 3 12B 多模态（Ollama 官方库）",
        "source": "ollama-library",
        "ollamaTag": "gemma3:12b",
        "repoId": "gemma3:12b",
        "url": "https://ollama.com/library/gemma3",
        "summary": "Google 12B 原生视觉+文本模型，画面语义推理强，24 GB 内存可单槽运行。",
        "estimatedBytes": 8_100_000_000,
        "minMemoryGb": 20,
        "recommendedMemoryGb": 32,
        "tier": 4,
        "capabilities": ["vision", "multilingual", "reasoning"],
        "license": "Gemma",
    },
    {
        "id": "online:ollama:minicpm-v:8b",
        "role": "vlm",
        "name": "MiniCPM-V 8B（Ollama 官方库）",
        "source": "ollama-library",
        "ollamaTag": "minicpm-v:8b",
        "repoId": "minicpm-v:8b",
        "url": "https://ollama.com/library/minicpm-v",
        "summary": "高性价比中英双语端侧视觉模型，高分辨率帧解析快、显存友好。",
        "estimatedBytes": 5_500_000_000,
        "minMemoryGb": 16,
        "recommendedMemoryGb": 24,
        "tier": 3,
        "capabilities": ["vision", "chinese", "fast"],
        "license": "Apache-2.0",
    },
    {
        "id": "online:ollama:qwen3-vl:32b",
        "role": "vlm",
        "name": "Qwen3-VL 32B 旗舰视觉（Ollama 官方库）",
        "source": "ollama-library",
        "ollamaTag": "qwen3-vl:32b",
        "repoId": "qwen3-vl:32b",
        "url": "https://ollama.com/library/qwen3-vl",
        "summary": "旗舰级视觉理解模型，适合 48 GB 及以上大内存工作站。",
        "estimatedBytes": 20_500_000_000,
        "minMemoryGb": 48,
        "recommendedMemoryGb": 64,
        "tier": 5,
        "capabilities": ["vision", "chinese", "flagship"],
        "license": "Apache-2.0",
    },
    {
        "id": "online:ollama:qwen3:8b",
        "role": "llm",
        "name": "Qwen3 8B（Ollama 官方库）",
        "source": "ollama-library",
        "ollamaTag": "qwen3:8b",
        "repoId": "qwen3:8b",
        "url": "https://ollama.com/library/qwen3",
        "summary": "中文解说词改写、口语节奏与去 AI 味全面超越 4B，24 GB 内存极速流畅。",
        "estimatedBytes": 5_200_000_000,
        "minMemoryGb": 16,
        "recommendedMemoryGb": 24,
        "tier": 3,
        "capabilities": ["completion", "chinese", "fast"],
        "license": "Apache-2.0",
    },
    {
        "id": "online:ollama:qwen3:14b",
        "role": "llm",
        "name": "Qwen3 14B（Ollama 官方库）",
        "source": "ollama-library",
        "ollamaTag": "qwen3:14b",
        "repoId": "qwen3:14b",
        "url": "https://ollama.com/library/qwen3",
        "summary": "长篇纪实解说逻辑连贯度与风格贴合度极佳，24 GB 单槽可运行。",
        "estimatedBytes": 9_300_000_000,
        "minMemoryGb": 24,
        "recommendedMemoryGb": 32,
        "tier": 4,
        "capabilities": ["completion", "chinese", "long-form"],
        "license": "Apache-2.0",
    },
    {
        "id": "online:ollama:deepseek-r1:8b",
        "role": "llm",
        "name": "DeepSeek-R1 8B（Ollama 官方库）",
        "source": "ollama-library",
        "ollamaTag": "deepseek-r1:8b",
        "repoId": "deepseek-r1:8b",
        "url": "https://ollama.com/library/deepseek-r1",
        "summary": "擅长结构化大纲与叙事钩子提炼的 8B 推理模型。",
        "estimatedBytes": 4_900_000_000,
        "minMemoryGb": 16,
        "recommendedMemoryGb": 24,
        "tier": 3,
        "capabilities": ["completion", "chinese", "reasoning"],
        "license": "MIT",
    },
    {
        "id": "online:ollama:qwen3:32b",
        "role": "llm",
        "name": "Qwen3 32B 旗舰文案（Ollama 官方库）",
        "source": "ollama-library",
        "ollamaTag": "qwen3:32b",
        "repoId": "qwen3:32b",
        "url": "https://ollama.com/library/qwen3",
        "summary": "旗舰级 32B 中文创作模型，适合 48 GB 及以上大内存设备。",
        "estimatedBytes": 20_200_000_000,
        "minMemoryGb": 48,
        "recommendedMemoryGb": 64,
        "tier": 5,
        "capabilities": ["completion", "chinese", "flagship"],
        "license": "Apache-2.0",
    },
]


def _normalize_ollama_tag(raw_tag):
    require(isinstance(raw_tag, str), "Ollama model tag must be a string")
    tag = raw_tag.strip()
    require(0 < len(tag) <= 120 and ".." not in tag and OLLAMA_TAG_RE.fullmatch(tag),
            "Invalid Ollama model tag (e.g. qwen3-vl:8b)")
    if ":" not in tag:
        tag = f"{tag}:latest"
    require(tag.rsplit(":", 1)[-1].lower() != "cloud", "Cloud-only Ollama tags are not supported")
    return tag


def _fit_from_memory(min_mem, rec_mem, memory_gb):
    if not isinstance(memory_gb, (int, float)) or memory_gb <= 0:
        return "compatible", True
    if memory_gb < min_mem:
        return "insufficient", False
    if memory_gb >= rec_mem:
        return "recommended", True
    return "heavy", True


def _infer_hf_size_and_tier(repo_id, role):
    lower = repo_id.lower()
    m = re.search(r"(\d+(?:\.\d+)?)\s*b\b", lower)
    params_b = float(m.group(1)) if m else (1.5 if role == "asr" else 7.0)
    if role == "asr":
        est = int(1_600_000_000 if "large" in lower else 500_000_000)
        return est, 8, 16, 2 if "large" in lower else 1
    est = int(params_b * 680_000_000 + (900_000_000 if role == "vlm" else 0))
    min_mem, rec_mem, tier = _estimate_memory_gb(est)
    if params_b >= 28:
        min_mem, rec_mem, tier = max(min_mem, 48), max(rec_mem, 64), 5
    elif params_b >= 12:
        min_mem, rec_mem, tier = max(min_mem, 20), max(rec_mem, 32), 4
    elif params_b >= 6.5:
        min_mem, rec_mem, tier = max(min_mem, 16), max(rec_mem, 24), 3
    return est, min_mem, rec_mem, tier


def _fetch_hf_online_models(role, query, limit=8):
    """Best-effort live HuggingFace Hub search for newer open-source VLM/LLM/ASR models."""
    search_term = (query or "").strip()
    if not search_term:
        search_term = {
            "vlm": "Qwen3-VL GGUF",
            "llm": "Qwen3 GGUF",
            "asr": "faster-whisper",
        }.get(role, "Qwen3-VL GGUF")
    params = {"search": search_term, "sort": "downloads", "direction": "-1", "limit": str(limit)}
    if role in ("vlm", "llm"):
        params["filter"] = "gguf"
    session = requests.Session()
    resp = session.get("https://huggingface.co/api/models", params=params, timeout=(4, 8))
    if resp.status_code != 200:
        return [], False
    raw_items = resp.json()
    if not isinstance(raw_items, list):
        return [], False
    results = []
    for row in raw_items:
        if not isinstance(row, dict):
            continue
        repo_id = row.get("id") or row.get("modelId")
        if not isinstance(repo_id, str) or "/" not in repo_id:
            continue
        tags = [str(t).lower() for t in (row.get("tags") or []) if isinstance(t, str)]
        lower_id = repo_id.lower()
        is_vision = any(k in lower_id for k in ("-vl", "vision", "minicpm-v", "internvl", "llava", "gemma-3", "gemma3")) or (
            "image-text-to-text" in tags or "vision" in tags
        )
        inferred_role = role if role in ("vlm", "llm", "asr") else ("vlm" if is_vision else "llm")
        if role == "vlm" and not is_vision and not search_term:
            continue
        est, min_mem, rec_mem, tier = _infer_hf_size_and_tier(repo_id, inferred_role)
        license_tag = next((t.removeprefix("license:") for t in tags if t.startswith("license:")), "见模型卡")
        # Suggest an Ollama hf.co pull tag for GGUF repos so users can pull directly if desired.
        ollama_hf_tag = f"hf.co/{repo_id}" if ("gguf" in tags or "gguf" in lower_id) and inferred_role in ("vlm", "llm") else None
        results.append({
            "id": f"online:hf:{repo_id}",
            "role": inferred_role,
            "name": repo_id.split("/", 1)[1],
            "source": "huggingface",
            "ollamaTag": ollama_hf_tag,
            "repoId": repo_id,
            "url": f"https://huggingface.co/{quote(repo_id, safe='/')}",
            "summary": f"HuggingFace 开源仓库（{repo_id}），支持查看量化规格或直接拉取。",
            "estimatedBytes": est,
            "minMemoryGb": min_mem,
            "recommendedMemoryGb": rec_mem,
            "tier": tier,
            "capabilities": ["vision", "gguf"] if inferred_role == "vlm" else (["asr", "ctranslate2"] if inferred_role == "asr" else ["completion", "gguf"]),
            "license": license_tag,
            "downloads": row.get("downloads") if isinstance(row.get("downloads"), int) else 0,
            "likes": row.get("likes") if isinstance(row.get("likes"), int) else 0,
            "lastModified": row.get("lastModified") if isinstance(row.get("lastModified"), str) else None,
        })
    return results, True


def discover_online_models(root=None, *, role=None, query=None, memory_gb=None, include_hf=True):
    """Combines curated Ollama library models with live HuggingFace Hub search results."""
    norm_role = role.strip().lower() if isinstance(role, str) and role.strip() else None
    if norm_role in ("all", ""):
        norm_role = None
    require(norm_role in (None, "vlm", "llm", "asr"), "role must be vlm, llm, or asr")
    q = query.strip().lower() if isinstance(query, str) else ""

    local_listing = list_models(root)
    installed_tags = {
        m["ollamaModel"].lower()
        for m in local_listing["models"]
        if m.get("installed") and isinstance(m.get("ollamaModel"), str)
    }
    installed_sources = {
        m["source"].lower()
        for m in local_listing["models"]
        if m.get("installed") and isinstance(m.get("source"), str)
    }

    items = []
    for entry in OLLAMA_ONLINE_CATALOG:
        if norm_role and entry["role"] != norm_role:
            continue
        if q and q not in f"{entry['name']} {entry['ollamaTag']} {entry['summary']}".lower():
            continue
        items.append(dict(entry))

    hf_reachable = False
    hf_error = None
    if include_hf:
        roles_to_query = [norm_role] if norm_role else (["vlm", "llm"] if not q else [None])
        seen_repos = set()
        for target_role in roles_to_query:
            try:
                found, ok = _fetch_hf_online_models(target_role, q or None, limit=6)
                hf_reachable = hf_reachable or ok
                for row in found:
                    if row["repoId"] not in seen_repos:
                        seen_repos.add(row["repoId"])
                        items.append(row)
            except (requests.RequestException, ValueError, TypeError) as exc:
                hf_error = str(exc)

    enriched = []
    for item in items:
        fit_level, can_run = _fit_from_memory(item["minMemoryGb"], item["recommendedMemoryGb"], memory_gb)
        tag_lower = (item.get("ollamaTag") or "").lower()
        repo_lower = (item.get("repoId") or "").lower()
        already = (tag_lower in installed_tags) or (repo_lower in installed_sources)
        enriched.append(item | {
            "fitLevel": fit_level,
            "canRun": can_run,
            "alreadyInstalled": already,
        })

    return {
        "onlineReachable": hf_reachable,
        "sourceNote": "已联网同步 HuggingFace 最新开源模型 + Ollama 官方库推荐" if hf_reachable else (
            "HuggingFace 暂时不可达，已展示 Ollama 官方库精选推荐（仍可直接输入任意标签拉取）"
        ),
        "error": hf_error if not hf_reachable else None,
        "models": enriched,
    }


def pull_ollama_model(tag, root=None, progress_cb=None, cancel_event=None):
    """Pulls an arbitrary Ollama model tag into <modelsRoot>/ollama with live progress."""
    norm_tag = _normalize_ollama_tag(tag)
    root = models_root(root)
    progress = progress_cb or (lambda *_: None)
    check_cancel(cancel_event)

    base = os.environ.get("DOCUVIDEO_OLLAMA_URL", "http://127.0.0.1:11435").rstrip("/")
    parsed = urlsplit(base)
    require(parsed.scheme == "http" and parsed.hostname in ("localhost", "127.0.0.1", "::1")
            and not (parsed.path or parsed.username or parsed.password or parsed.query or parsed.fragment),
            "Ollama must use a loopback HTTP endpoint", "MODEL_DOWNLOAD_FAILED")

    model_id = f"ollama:{norm_tag}"
    with change_model(root, model_id, downloading=True):
        progress("pull", 2, f"校验 Ollama 存储目录并连接拉取 {norm_tag}…")
        require_ollama_store(root, cancel_event)
        session = requests.Session()
        session.trust_env = False
        try:
            with session.post(
                base + "/api/pull",
                json={"model": norm_tag, "stream": True},
                stream=True,
                timeout=(5, 120),
            ) as resp:
                if resp.status_code >= 400:
                    raise SidecarError("MODEL_DOWNLOAD_FAILED", f"Ollama 拉取 {norm_tag} 失败（HTTP {resp.status_code}）",
                                       {"modelId": model_id, "httpStatus": resp.status_code})
                last_pct = 2
                for raw_line in resp.iter_lines(decode_unicode=True):
                    check_cancel(cancel_event)
                    if not raw_line:
                        continue
                    try:
                        evt = json.loads(raw_line)
                    except ValueError:
                        continue
                    if isinstance(evt, dict) and evt.get("error"):
                        raise SidecarError("MODEL_DOWNLOAD_FAILED", str(evt["error"]), {"modelId": model_id})
                    status_text = str(evt.get("status") or "pulling")
                    total = evt.get("total")
                    completed = evt.get("completed")
                    if isinstance(total, int) and total > 0 and isinstance(completed, int) and completed >= 0:
                        pct = min(96, max(last_pct, int(5 + (completed / total) * 90)))
                        last_pct = pct
                        progress("download", pct, f"{status_text} ({completed // (1024 * 1024)} / {total // (1024 * 1024)} MiB)")
                    else:
                        progress("download", last_pct, f"{norm_tag}: {status_text}")
        except requests.RequestException as exc:
            raise SidecarError("MODEL_DOWNLOAD_FAILED", f"拉取 Ollama 模型 {norm_tag} 中断：{exc}",
                               {"modelId": model_id}) from exc

        progress("verify", 98, f"正在识别 {norm_tag} 的视觉/文本能力…")
        capabilities = []
        try:
            shown = session.post(base + "/api/show", json={"model": norm_tag}, timeout=(3, 10))
            if shown.status_code == 200:
                raw_caps = shown.json().get("capabilities")
                if isinstance(raw_caps, list):
                    capabilities = [str(c).lower() for c in raw_caps]
        except (requests.RequestException, ValueError, TypeError):
            pass

        role = "vlm" if "vision" in capabilities else "llm"
        size_bytes = 0
        try:
            tags_resp = session.get(base + "/api/tags", timeout=(3, 10))
            if tags_resp.status_code == 200:
                for row in tags_resp.json().get("models", []):
                    if isinstance(row, dict) and row.get("name") == norm_tag and isinstance(row.get("size"), int):
                        size_bytes = row["size"]
                        break
        except (requests.RequestException, ValueError, TypeError):
            pass
        min_mem, rec_mem, tier = _estimate_memory_gb(size_bytes)
        return {
            "modelId": model_id,
            "id": model_id,
            "role": role,
            "name": f"{norm_tag}（本机自动发现）",
            "ollamaModel": norm_tag,
            "installed": True,
            "status": "installed",
            "discovered": True,
            "installedBytes": size_bytes,
            "totalBytes": size_bytes,
            "minMemoryGb": min_mem,
            "recommendedMemoryGb": rec_mem,
            "tier": tier,
            "capabilities": capabilities,
            "sha256Verified": True,
        }


def _resolve_compare_target(root, role, identifier):
    require(isinstance(identifier, str) and identifier.strip(), "model id is required")
    ident = identifier.strip()
    listing = list_models(root)["models"]
    for item in listing:
        if item["id"] == ident or item.get("ollamaModel") == ident:
            require(item["role"] == role, f"Model {ident} is {item['role']}, expected {role}")
            require(item.get("installed") and item.get("ollamaModel"),
                    f"Model {ident} is not installed in Ollama", "MODEL_MISSING")
            return item["id"], item["name"], item["ollamaModel"]
    raise SidecarError("MODEL_MISSING", f"Model {ident} is not installed", {"modelId": ident})


def compare_local_models(media, root, payload, cancel_event=None):
    """Runs two installed local Ollama models sequentially on the same sample for side-by-side comparison."""
    require(isinstance(payload, dict), "Expected JSON object")
    role = str(payload.get("role", "")).strip().lower()
    require(role in ("vlm", "llm"), "role must be vlm or llm")
    model_a = _resolve_compare_target(root, role, payload.get("modelA"))
    model_b = _resolve_compare_target(root, role, payload.get("modelB"))
    require(model_a[0] != model_b[0], "Select two different models to compare")

    base = os.environ.get("DOCUVIDEO_OLLAMA_URL", "http://127.0.0.1:11435").rstrip("/")
    parsed = urlsplit(base)
    require(parsed.scheme == "http" and parsed.hostname in ("localhost", "127.0.0.1", "::1")
            and not (parsed.path or parsed.username or parsed.password or parsed.query or parsed.fragment),
            "Ollama must use a loopback HTTP endpoint", "INFERENCE_UNAVAILABLE")

    images = []
    sample_label = ""
    if role == "vlm":
        sample_path = payload.get("samplePath")
        if isinstance(sample_path, str) and sample_path.strip():
            p = Path(sample_path.strip())
            require(p.is_file(), "Sample media file not found")
            if p.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp"):
                raw_img = p.read_bytes()
                require(0 < len(raw_img) <= 4 * 1024 * 1024, "Sample image too large")
                images = [base64.b64encode(raw_img).decode("ascii")]
            else:
                info = media.probe(str(p), cancel_event)
                dur = float(info.get("durationSec") or 0)
                ts = max(0.5, min(dur * 0.25, 15.0)) if dur > 1.0 else 0.0
                jpeg = media.jpeg_at(str(p), ts, max_edge=512, cancel_event=cancel_event)
                images = [base64.b64encode(jpeg).decode("ascii")]
            sample_label = f"视频/图片样本：{p.name}"
        else:
            # Generate a lightweight deterministic test frame via ffmpeg so comparison always works even with no project videos.
            raw = media.run([
                media.config.ffmpeg, "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc2=size=512x288:rate=1",
                "-frames:v", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1",
            ], cancel_event=cancel_event, timeout=15)
            images = [base64.b64encode(raw).decode("ascii")]
            sample_label = "内置测试画面（建议上传参考视频后用真实帧对比）"
        system_prompt = (
            "你是纪实视频画面理解助手。请用简洁中文分三点回答："
            "1）画面主体与场景；2）正在进行的动作或关键细节；3）该镜头在二创剪辑中是否值得保留及一句话理由。"
        )
        user_msg = {"role": "user", "content": "请分析这张画面并给出简短剪辑建议。", "images": images}
    else:
        sample_text = payload.get("sampleText")
        if not isinstance(sample_text, str) or not sample_text.strip():
            sample_text = (
                "画面：修车师傅在露天车间拆下重型卡车断裂的后桥轴头，用氧焊加热并敲出卡死的轴承，油污满手但动作利落。"
            )
        sample_text = sample_text.strip()[:600]
        sample_label = sample_text[:60] + ("…" if len(sample_text) > 60 else "")
        system_prompt = (
            "你是硬核纪实短视频中文解说撰稿人。把画面改写成 2-3 句自然口播解说（50-90字），"
            "要求有现场感、节奏利落、不要套话和 AI 腔。"
        )
        user_msg = {"role": "user", "content": sample_text}

    session = requests.Session()
    session.trust_env = False

    def run_one(target, unload_after):
        mid, name, tag = target
        check_cancel(cancel_event)
        t0 = monotonic()
        try:
            resp = session.post(
                base + "/api/chat",
                json={
                    "model": tag,
                    "stream": False,
                    "think": False,
                    "keep_alive": "0" if unload_after else "60s",
                    "options": {"temperature": 0.2, "num_predict": 240},
                    "messages": [{"role": "system", "content": system_prompt}, user_msg],
                },
                timeout=(5, 90),
            )
            elapsed = int(round((monotonic() - t0) * 1000))
            if resp.status_code != 200:
                return {"modelId": mid, "name": name, "ollamaTag": tag, "elapsedMs": elapsed,
                        "output": "", "error": f"Ollama 返回 HTTP {resp.status_code}"}
            content = ((resp.json().get("message") or {}).get("content") or "").strip()
            return {"modelId": mid, "name": name, "ollamaTag": tag, "elapsedMs": elapsed,
                    "output": content, "error": None}
        except (requests.RequestException, ValueError, TypeError) as exc:
            elapsed = int(round((monotonic() - t0) * 1000))
            return {"modelId": mid, "name": name, "ollamaTag": tag, "elapsedMs": elapsed,
                    "output": "", "error": str(exc)}

    with change_model(root, shared=True):
        res_a = run_one(model_a, unload_after=True)
        res_b = run_one(model_b, unload_after=False)

    return {
        "role": role,
        "sampleLabel": sample_label,
        "modelA": res_a,
        "modelB": res_b,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("list", "download", "verify", "delete", "checksums"))
    parser.add_argument("model_ids", nargs="*")
    args = parser.parse_args()
    if args.action == "checksums":
        print("# SHA-256 索引，由 models_manifest.json 生成。")
        for model in manifest():
            for asset in all_files(model):
                print(f"{asset['sha256']}  {asset['path']}")
        return
    if args.action == "list":
        print(json.dumps(list_models(), ensure_ascii=False, indent=2))
        return
    if not args.model_ids:
        parser.error("at least one model ID is required")
    operation = {"download": download_model, "verify": verify_model, "delete": delete_model}[args.action]
    import sys

    try:
        for item in args.model_ids:
            result = operation(item, progress_cb=lambda stage, value, msg:
                               print(f"{stage} {value:.0f}% {msg}", file=sys.stderr))
            print(json.dumps(result, ensure_ascii=False, indent=2))
            if args.action == "verify" and not result["sha256Verified"]:
                return 1
    except SidecarError as exc:
        print(json.dumps(exc.as_dict(), ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
