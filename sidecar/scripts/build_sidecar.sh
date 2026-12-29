#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p build .tmp
export TMPDIR="$PWD/.tmp" PYINSTALLER_CONFIG_DIR="$PWD/.tmp/pyinstaller"
exec .venv/bin/python -m PyInstaller --noconfirm --onedir --name docuvideo-engine \
  --paths "$PWD" --workpath build/freeze --specpath build --distpath dist scripts/frozen_entry.py
