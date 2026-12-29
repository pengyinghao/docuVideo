#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p .tmp/models .uv-cache
export TMPDIR="$PWD/.tmp" UV_CACHE_DIR="$PWD/.uv-cache"
case "${1:-runtime}" in
  runtime) uv pip install --python .venv/bin/python 'faster-whisper==1.2.1' 'av==16.1.0' 'piper-tts==1.9.3' 'transformers>=4,<5' sentence-stream unicode-rbnf ;;
  tts)
    base=https://huggingface.co/rhasspy/piper-voices/resolve/b35e8d70c72a6e090b48d2886a80bce91d8a9593/zh/zh_CN/huayan/medium
    for file in zh_CN-huayan-medium.onnx zh_CN-huayan-medium.onnx.json MODEL_CARD; do
      curl -q -fLsS --max-time 180 --max-filesize 70000000 "$base/$file" -o ".tmp/models/$file.part"
      mv ".tmp/models/$file.part" ".tmp/models/$file"
    done ;;
  gguf)
    fetch() {
      if [ ! -f ".tmp/models/$3" ] || [ "$(wc -c < ".tmp/models/$3" | tr -d ' ')" != "$2" ]; then
        curl -q -fLsS --max-time 600 --max-filesize "$2" "$1" -o ".tmp/models/$3.part"
        mv ".tmp/models/$3.part" ".tmp/models/$3"
      fi
    }
    llm=https://huggingface.co/Qwen/Qwen3-1.7B-GGUF/resolve/90862c4b9d2787eaed51d12237eafdfe7c5f6077
    vlm=https://huggingface.co/unsloth/Qwen3-VL-2B-Instruct-GGUF/resolve/8dcb98e52a1d1d02dce9249e5ab15bae8121c666
    fetch "$llm/Qwen3-1.7B-Q8_0.gguf" 1834426016 qwen3-1.7b-q8.gguf
    fetch "$vlm/Qwen3-VL-2B-Instruct-Q4_K_M.gguf" 1107410624 Qwen3-VL-2B-Instruct-Q4_K_M.gguf
    fetch "$vlm/mmproj-F16.gguf" 819395232 mmproj-F16.gguf
    .venv/bin/python scripts/import_gguf.py docuvideo-qwen3:1.7b .tmp/models/qwen3-1.7b-q8.gguf
    .venv/bin/python scripts/import_gguf.py docuvideo-qwen3-vl:2b \
      .tmp/models/Qwen3-VL-2B-Instruct-Q4_K_M.gguf .tmp/models/mmproj-F16.gguf ;;
  ollama)
    shift
    mkdir -p .tmp/ollama-home
    export OLLAMA_HOST=127.0.0.1:11435 HOME="$PWD/.tmp/ollama-home"
    for model in "${@}"; do
      case "$model" in qwen3:1.7b|qwen3:4b|qwen3-vl:2b|qwen3-vl:4b) ollama pull "$model" ;; *) exit 2 ;; esac
    done ;;
  *) exit 2 ;;
esac
