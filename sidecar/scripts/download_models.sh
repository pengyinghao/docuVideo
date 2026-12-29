#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
case "${1:-runtime}" in
  runtime)
    mkdir -p .tmp .uv-cache
    export TMPDIR="$PWD/.tmp" UV_CACHE_DIR="$PWD/.uv-cache"
    exec uv pip install --python .venv/bin/python '.[runtime]' ;;
  tts) set -- piper-huayan kokoro-zh ;;
  asr) set -- faster-whisper-small ;;
  gguf) set -- qwen3-1.7b qwen3-vl-2b ;;
  all) set -- piper-huayan kokoro-zh faster-whisper-small qwen3-1.7b qwen3-vl-2b ;;
  download) shift ;;
  *) echo "Usage: $0 runtime|tts|asr|gguf|all|download MODEL_ID..." >&2; exit 2 ;;
esac
exec .venv/bin/python -m docuvideo_sidecar.models download "$@"
