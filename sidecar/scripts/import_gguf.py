"""Import local GGUF files (including an optional vision projector) into test Ollama."""
import argparse
import hashlib
from http.client import HTTPConnection
import json
import subprocess
from pathlib import Path

BASE = "http://127.0.0.1:11435"


def curl(*args):
    return subprocess.check_output([
        "curl", "-q", "--fail", "--silent", "--show-error", "--noproxy", "*", "--max-time", "180", *args,
    ])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name")
    parser.add_argument("files", type=Path, nargs="+")
    args = parser.parse_args()
    files = {}
    for path in args.files:
        with path.open("rb") as stream:
            digest = "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()
        client = HTTPConnection("127.0.0.1", 11435, timeout=150)
        try:
            with path.open("rb") as stream:
                client.request("POST", "/api/blobs/" + digest, stream,
                               {"Content-Length": str(path.stat().st_size)})
            response = client.getresponse()
            if response.status not in (200, 201):
                raise SystemExit(f"Blob import failed: HTTP {response.status} {response.read(4096)!r}")
        finally:
            client.close()
        files[path.name] = digest
    request = json.dumps({"model": args.name, "files": files, "stream": False})
    result = json.loads(curl("-H", "Content-Type: application/json", "--data-binary", request, BASE + "/api/create"))
    if result.get("status") != "success":
        raise SystemExit(result)
    print(result)


if __name__ == "__main__":
    main()
