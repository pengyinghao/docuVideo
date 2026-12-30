#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p build .tmp
export TMPDIR="$PWD/.tmp" PYINSTALLER_CONFIG_DIR="$PWD/.tmp/pyinstaller"
version=$(.venv/bin/python -m PyInstaller --version)
if [ "$version" != "6.22.3" ]; then
  echo "Expected PyInstaller 6.22.3, found $version. Install the freeze extra." >&2
  exit 1
fi
.venv/bin/python -m PyInstaller --noconfirm --onedir --name docuvideo-engine \
  --paths "$PWD" --copy-metadata pypinyin --add-data "$PWD/docuvideo_sidecar/models_manifest.json:docuvideo_sidecar" \
  --workpath build/freeze --specpath build --distpath dist scripts/frozen_entry.py
artifact=dist/docuvideo-engine
if [ ! -x "$artifact/docuvideo-engine" ] || [ ! -s "$artifact/_internal/base_library.zip" ]; then
  echo "PyInstaller onedir artifacts are incomplete at $artifact" >&2
  exit 1
fi

cp scripts/check_runtime.py "$artifact/check_runtime.py"
