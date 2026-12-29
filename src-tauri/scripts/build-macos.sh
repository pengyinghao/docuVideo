#!/usr/bin/env bash
# docuVideo macOS arm64 build, bundle, signing, and notarization helper.
# Usage:
#   ./src-tauri/scripts/build-macos.sh [--mode debug|release] [--no-bundle] [--target aarch64-apple-darwin]
#
# Optional environment variables for code signing & notarization (never hardcoded):
#   APPLE_SIGNING_IDENTITY   e.g. "Developer ID Application: Your Name (TEAMID)"
#   APPLE_ID                 Apple Developer account email for notarytool
#   APPLE_PASSWORD           App-specific password for notarytool
#   APPLE_TEAM_ID            10-character Apple Developer Team ID

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

MODE="debug"
NO_BUNDLE="false"
TARGET="aarch64-apple-darwin"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode)
      MODE="${2:-debug}"
      shift 2
      ;;
    --no-bundle)
      NO_BUNDLE="true"
      shift
      ;;
    --target)
      TARGET="${2:-aarch64-apple-darwin}"
      shift 2
      ;;
    -h|--help)
      sed -n '2,10p' "${BASH_SOURCE[0]}"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ "${MODE}" != "debug" && "${MODE}" != "release" ]]; then
  echo "Invalid --mode '${MODE}': expected 'debug' or 'release'" >&2
  exit 1
fi

cd "${REPO_ROOT}"

echo "==> Checking prerequisites (macOS arm64)"
echo "    repo:   ${REPO_ROOT}"
echo "    mode:   ${MODE}"
echo "    target: ${TARGET}"
echo "    bundle: $([[ "${NO_BUNDLE}" == "true" ]] && echo "disabled" || echo "enabled")"

command -v pnpm >/dev/null 2>&1 || { echo "Error: pnpm not found" >&2; exit 1; }
command -v cargo >/dev/null 2>&1 || { echo "Error: cargo not found" >&2; exit 1; }

BUILD_ARGS=("tauri" "build" "--target" "${TARGET}")
if [[ "${MODE}" == "debug" ]]; then
  BUILD_ARGS+=("--debug")
fi
if [[ "${NO_BUNDLE}" == "true" ]]; then
  BUILD_ARGS+=("--no-bundle")
fi

# Note: Tauri automatically reads APPLE_SIGNING_IDENTITY if set.
# When unset, bundle builds remain ad-hoc / unsigned for local verification only.
if [[ -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
  echo "==> Signing identity detected (value redacted); Tauri will sign bundle"
else
  echo "==> [SKIP] APPLE_SIGNING_IDENTITY not set; building unsigned / local verification artifact"
fi

echo "==> Running: pnpm ${BUILD_ARGS[*]}"
pnpm "${BUILD_ARGS[@]}"

if [[ "${NO_BUNDLE}" == "true" ]]; then
  echo "==> Build complete (no bundle requested)"
  exit 0
fi

BUNDLE_DIR="${REPO_ROOT}/src-tauri/target/${TARGET}/${MODE}/bundle"
APP_PATH="${BUNDLE_DIR}/macos/docuVideo.app"
DMG_PATH="$(find "${BUNDLE_DIR}/dmg" -maxdepth 1 -name '*.dmg' 2>/dev/null | head -n 1 || true)"

echo "==> Bundle outputs:"
[[ -d "${APP_PATH}" ]] && echo "    app: ${APP_PATH}" || echo "    app: (not found at ${APP_PATH})"
[[ -n "${DMG_PATH}" ]] && echo "    dmg: ${DMG_PATH}" || echo "    dmg: (none produced)"

# Placeholder: verify code signature if identity was provided
if [[ -n "${APPLE_SIGNING_IDENTITY:-}" && -d "${APP_PATH}" ]]; then
  echo "==> Verifying code signature"
  codesign --verify --deep --strict --verbose=2 "${APP_PATH}"
fi

# Placeholder: Apple notarization step (requires APPLE_SIGNING_IDENTITY + APPLE_ID + APPLE_PASSWORD + APPLE_TEAM_ID)
if [[ -n "${APPLE_SIGNING_IDENTITY:-}" && -n "${APPLE_ID:-}" && -n "${APPLE_PASSWORD:-}" && -n "${APPLE_TEAM_ID:-}" ]]; then
  if [[ -n "${DMG_PATH}" ]]; then
    echo "==> [PLACEHOLDER] Ready to notarize: ${DMG_PATH}"
    echo "    Run manually when releasing:"
    echo "    xcrun notarytool submit \"${DMG_PATH}\" --apple-id \"\${APPLE_ID}\" --password \"\${APPLE_PASSWORD}\" --team-id \"\${APPLE_TEAM_ID}\" --wait"
    echo "    xcrun stapler staple \"${DMG_PATH}\""
  else
    echo "==> [SKIP] Notarization skipped: no DMG found under ${BUNDLE_DIR}/dmg"
  fi
else
  echo "==> [SKIP] Notarization credentials (APPLE_ID / APPLE_PASSWORD / APPLE_TEAM_ID) not set; skipping notarization"
fi

echo "==> Done"
