"""Manifest-backed installation for the local sidecar model store."""
import argparse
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
from urllib.parse import urlsplit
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


def list_models(root=None, *, verify=False):
    root = models_root(root)
    ancestor = next(path for path in (root, *root.parents) if path.is_dir())
    lock = change_model(root) if verify and root.is_dir() else nullcontext()
    with lock:
        models = [model_status(root, model, verify=verify) for model in manifest()]
    return {"modelsRoot": str(root), "diskFreeBytes": shutil.disk_usage(ancestor).free,
            "totalInstalledBytes": sum(model["installedBytes"] for model in models),
            "totalDiskBytes": model_store_bytes(root), "models": models}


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
    model, root = get_model(model_id), models_root(root)
    check_cancel(cancel_event)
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
