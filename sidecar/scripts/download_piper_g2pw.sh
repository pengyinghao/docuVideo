#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p .tmp/models/g2pW .tmp/models/bert
base=https://huggingface.co/datasets/rhasspy/piper-checkpoints/resolve/b18a8fea65d1e6b6519648456cabeff5d76ab8de/zh/zh_CN/_resources
curl -q -fLsS --max-time 240 --max-filesize 120000000 "$base/g2pw.tar.gz" -o .tmp/models/g2pw.tar.gz
.venv/bin/python -c 'import tarfile; tarfile.open(".tmp/models/g2pw.tar.gz").extractall(".tmp/models/g2pW", filter="data")'
bert=https://huggingface.co/google-bert/bert-base-chinese/resolve/8f23c25b06e129b6c986331a13d8d025a92cf0ea
for file in vocab.txt tokenizer_config.json config.json; do
  curl -q -fLsS --max-time 20 --max-filesize 200000 "$bert/$file" -o ".tmp/models/bert/$file.part"
  mv ".tmp/models/bert/$file.part" ".tmp/models/bert/$file"
done
.venv/bin/python - <<'PY'
from pathlib import Path
config = Path(".tmp/models/g2pW/config.py")
config.write_text(config.read_text().replace("model_source = 'bert-base-chinese'", "model_source = './bert'"))
PY
UV_CACHE_DIR="$PWD/.uv-cache" TMPDIR="$PWD/.tmp" uv pip install --python .venv/bin/python --no-deps 'g2pW==0.1.1'
.venv/bin/python - <<'PY'
from importlib.util import find_spec
from pathlib import Path
from shutil import copyfile

package = Path(find_spec("g2pw").origin).parent
for name in ("bopomofo_to_pinyin_wo_tune_dict.json", "char_bopomofo_dict.json", "bert-base-chinese_s2t_dict.txt"):
    copyfile(package / name, Path(".tmp/models/g2pW") / name)
PY
