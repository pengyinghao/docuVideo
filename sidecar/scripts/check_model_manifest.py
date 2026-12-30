"""Check packaged model declarations without downloading weights."""
import json
import re
from pathlib import Path
from urllib.parse import urlsplit


def main():
    path = Path(__file__).resolve().parents[1] / "docuvideo_sidecar/models_manifest.json"
    models = json.loads(path.read_text(encoding="utf-8"))
    seen = set()
    for model in models:
        identifier = model["id"]
        if identifier in seen or not re.fullmatch(r"[a-z0-9.-]+", identifier):
            raise ValueError(f"Duplicate or invalid model ID: {identifier}")
        seen.add(identifier)
        if not model["source"].strip() or not model["license"].strip():
            raise ValueError(f"Missing source or license: {identifier}")
        if not re.fullmatch(r"[a-f0-9]{40}", model["version"]):
            raise ValueError(f"Unpinned model revision: {identifier}")
        if model["totalBytes"] != sum(asset["sizeBytes"] for asset in model["files"]):
            raise ValueError(f"Invalid totalBytes: {identifier}")
        files = set()
        for asset in model["files"]:
            url = urlsplit(asset["url"])
            if url.scheme != "https" or not url.hostname or url.username:
                raise ValueError(f"Invalid model source URL: {identifier}")
            for item in (asset, *asset.get("outputs", ())):
                relative = Path(item["path"])
                if relative.is_absolute() or ".." in relative.parts or relative in files:
                    raise ValueError(f"Invalid model file path: {relative}")
                files.add(relative)
                if item["sizeBytes"] <= 0 or not re.fullmatch(r"[a-f0-9]{64}", item["sha256"]):
                    raise ValueError(f"Invalid model file declaration: {relative}")
        print(f"{identifier}\t{model['version']}\t{model['license']}")


if __name__ == "__main__":
    main()
