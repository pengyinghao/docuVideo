#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p .tmp/ollama-home .tmp/models/ollama
export HOME="$PWD/.tmp/ollama-home" TMPDIR="$PWD/.tmp"
export OLLAMA_MODELS="$PWD/.tmp/models/ollama" OLLAMA_HOST=127.0.0.1:11435
export OLLAMA_NO_CLOUD=1 OLLAMA_MAX_LOADED_MODELS=1
exec ollama serve
