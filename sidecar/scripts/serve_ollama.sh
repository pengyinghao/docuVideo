#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export DOCUVIDEO_MODELS_DIR=${DOCUVIDEO_MODELS_DIR:-"$HOME/.docuvideo/models"}
OLLAMA_MODELS=$(.venv/bin/python -c 'from docuvideo_sidecar.models import models_root, ollama_directory; print(ollama_directory(models_root()))')
mkdir -p "$OLLAMA_MODELS" .tmp/ollama-home
export HOME="$PWD/.tmp/ollama-home" TMPDIR="$PWD/.tmp"
export OLLAMA_MODELS OLLAMA_HOST="${OLLAMA_HOST:-127.0.0.1:11435}"
export OLLAMA_NO_CLOUD=1 OLLAMA_MAX_LOADED_MODELS=1
exec ollama serve
