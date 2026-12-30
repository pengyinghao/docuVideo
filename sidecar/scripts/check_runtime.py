#!/usr/bin/env python3
"""Check host executables and the helper interpreter used by a frozen engine."""
import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path


def probe(command):
    try:
        env = {key: value for key, value in os.environ.items()
               if key.upper() != "DOCUVIDEO_CLOUD_API_KEY"}
        subprocess.run(command, capture_output=True, text=True, timeout=15, check=True, env=env)
    except FileNotFoundError:
        return "Executable not found"
    except subprocess.TimeoutExpired:
        return "Runtime check timed out"
    except subprocess.CalledProcessError as exc:
        lines = (exc.stderr or exc.stdout).strip().splitlines()
        return lines[-1] if lines else f"Runtime exited with status {exc.returncode}"
    except OSError as exc:
        return str(exc)
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true", help="Print machine-readable results")
    args = parser.parse_args()
    python = os.environ.get("DOCUVIDEO_ASR_PYTHON")
    runtime_fix = "Install the sidecar wheel with its runtime extra into a venv and set DOCUVIDEO_ASR_PYTHON."
    checks = []
    for name, flag, fix in (
        ("ffmpeg", "-version", "Install FFmpeg and set DOCUVIDEO_FFMPEG or add it to PATH."),
        ("ffprobe", "-version", "Install FFmpeg and set DOCUVIDEO_FFPROBE or add it to PATH."),
        ("yt-dlp", "--version", "Install yt-dlp and set DOCUVIDEO_YT_DLP or add it to PATH."),
        ("ollama", "--version", "Install Ollama and add its CLI to PATH."),
        ("piper", "--help", "Install the runtime extra and set DOCUVIDEO_PIPER_BIN to its piper executable."),
    ):
        key = "DOCUVIDEO_" + name.replace("-", "_").upper()
        binary = os.environ.get("DOCUVIDEO_PIPER_BIN" if name == "piper" else key, name)
        if name == "ollama":
            binary = name  # The server uses DOCUVIDEO_OLLAMA_URL, not a CLI override.
        if name == "piper" and binary == name and not shutil.which(binary):
            for interpreter in filter(None, (sys.executable, python)):
                sibling = Path(interpreter).expanduser().parent / name
                if shutil.which(str(sibling)):
                    binary = str(sibling)
                    break
        error = probe([binary, flag])
        checks.append({"name": name, "path": shutil.which(binary), "ok": error is None,
                       **({"error": error, "fix": fix} if error else {})})

    for name, imports in (
        ("asr", "import av, faster_whisper, docuvideo_sidecar.asr_worker"),
        ("kokoro", "import numpy, sherpa_onnx, docuvideo_sidecar.kokoro_worker"),
    ):
        error = probe([python, "-I", "-B", "-c", imports]) if python else (
            "DOCUVIDEO_ASR_PYTHON is required for frozen inference helpers"
        )
        checks.append({"name": name, "path": str(Path(python).expanduser()) if python else None,
                       "ok": error is None, **({"error": error, "fix": runtime_fix} if error else {})})
    if args.json:
        print(json.dumps(checks, indent=2))
    else:
        for check in checks:
            if check["ok"]:
                print(f"OK {check['name']} ({check['path']})")
            else:
                print(f"MISSING {check['name']} — {check['error']}. {check['fix']}")
    return 0 if all(check["ok"] for check in checks) else 1


if __name__ == "__main__":
    sys.exit(main())
