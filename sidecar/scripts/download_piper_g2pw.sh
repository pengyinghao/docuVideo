#!/bin/sh
set -eu
exec "$(dirname "$0")/download_models.sh" tts
