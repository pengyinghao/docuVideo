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
REQUIRE_SIGNING="false"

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
    --require-signing)
      REQUIRE_SIGNING="true"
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
elif [[ "${REQUIRE_SIGNING}" == "true" ]]; then
  echo "Error: --require-signing set but APPLE_SIGNING_IDENTITY is missing" >&2
  exit 1
else
  echo "==> [SKIP] APPLE_SIGNING_IDENTITY not set; building unsigned / local verification artifact"
fi

# Sync & verify frozen sidecar onedir layout (`sidecar/dist/docuvideo-engine` -> `src-tauri/binaries/docuvideo-engine`).
SIDECAR_DIST="${REPO_ROOT}/sidecar/dist/docuvideo-engine"
SIDECAR_DIR="${REPO_ROOT}/src-tauri/binaries/docuvideo-engine"
if [[ -x "${SIDECAR_DIST}/docuvideo-engine" && -s "${SIDECAR_DIST}/_internal/base_library.zip" ]]; then
  echo "==> Syncing frozen sidecar from ${SIDECAR_DIST} -> ${SIDECAR_DIR}"
  mkdir -p "${REPO_ROOT}/src-tauri/binaries"
  rm -rf "${SIDECAR_DIR}"
  cp -a "${SIDECAR_DIST}" "${SIDECAR_DIR}"
  chmod +x "${SIDECAR_DIR}/docuvideo-engine"
fi

if [[ "${NO_BUNDLE}" != "true" ]]; then
  if [[ -x "${SIDECAR_DIR}/docuvideo-engine" && -s "${SIDECAR_DIR}/_internal/base_library.zip" ]]; then
    echo "==> Found bundled sidecar onedir layout: ${SIDECAR_DIR}/docuvideo-engine"
  else
    echo "Error: Bundled sidecar incomplete or missing at ${SIDECAR_DIR}/docuvideo-engine" >&2
    echo "       Expected executable docuvideo-engine and _internal/base_library.zip." >&2
    echo "       Run sidecar/scripts/build_sidecar.sh first (or pass --no-bundle)." >&2
    exit 1
  fi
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
if [[ ! -d "${APP_PATH}" ]]; then
  echo "Error: Expected app bundle not found at ${APP_PATH}" >&2
  exit 1
fi
echo "    app: ${APP_PATH}"

if [[ -z "${DMG_PATH}" ]]; then
  echo "Error: Expected DMG installer not found under ${BUNDLE_DIR}/dmg" >&2
  exit 1
fi
echo "    dmg: ${DMG_PATH}"

# Verify code signature if identity was provided (strict failure on invalid signature).
if [[ -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
  echo "==> Verifying code signature"
  codesign --verify --deep --strict --verbose=2 "${APP_PATH}"
fi

# Apple notarization step (requires APPLE_SIGNING_IDENTITY + APPLE_ID + APPLE_PASSWORD + APPLE_TEAM_ID)
if [[ -n "${APPLE_SIGNING_IDENTITY:-}" && -n "${APPLE_ID:-}" && -n "${APPLE_PASSWORD:-}" && -n "${APPLE_TEAM_ID:-}" ]]; then
  echo "==> Notarizing DMG: ${DMG_PATH}"
  xcrun notarytool submit "${DMG_PATH}" \
    --apple-id "${APPLE_ID}" \
    --password "${APPLE_PASSWORD}" \
    --team-id "${APPLE_TEAM_ID}" \
    --wait
  xcrun stapler staple "${DMG_PATH}"
elif [[ "${REQUIRE_SIGNING}" == "true" ]]; then
  echo "Error: --require-signing set but notarization credentials (APPLE_ID/APPLE_PASSWORD/APPLE_TEAM_ID) are incomplete" >&2
  exit 1
else
  echo "==> [SKIP] Notarization credentials not set; artifact is unsigned/unnotarized (local verification only)"
fi

echo "==> Done"
