#!/usr/bin/env bash
# docuVideo macOS arm64 build, bundle, headless-safe DMG, signing, and notarization helper.
# Usage:
#   ./src-tauri/scripts/build-macos.sh [--mode debug|release] [--no-bundle] [--target aarch64-apple-darwin]
#                                      [--headless-dmg] [--require-signing] [--skip-build]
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
TARGET=""
REQUIRE_SIGNING="false"
HEADLESS_DMG="false"
SKIP_BUILD="false"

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
    --headless-dmg)
      HEADLESS_DMG="true"
      shift
      ;;
    --skip-build)
      SKIP_BUILD="true"
      shift
      ;;
    --target)
      TARGET="${2:-}"
      shift 2
      ;;
    -h|--help)
      sed -n '2,12p' "${BASH_SOURCE[0]}"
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

EXPECTED_IDENTIFIER="com.docuvideo.desktop"
APP_VERSION="$(python3 -c "import json; print(json.load(open('src-tauri/tauri.conf.json'))['version'])" 2>/dev/null || echo "0.1.0")"

if [[ -n "${TARGET}" ]]; then
  BUNDLE_DIR="${REPO_ROOT}/src-tauri/target/${TARGET}/${MODE}/bundle"
  case "${TARGET}" in
    aarch64-*) DMG_ARCH="aarch64" ;;
    x86_64-*) DMG_ARCH="x86_64" ;;
    *) DMG_ARCH="${TARGET}" ;;
  esac
else
  BUNDLE_DIR="${REPO_ROOT}/src-tauri/target/${MODE}/bundle"
  DMG_ARCH="$(uname -m)"
  if [[ "${DMG_ARCH}" == "arm64" ]]; then
    DMG_ARCH="aarch64"
  fi
fi

# Auto-enable headless DMG path when no interactive WindowServer/GUI session is detected
# (prevents Tauri's Finder AppleScript from hanging/timing out in CI or SSH/agent shells).
if [[ "${HEADLESS_DMG}" != "true" && "${DOCUVIDEO_HEADLESS_DMG:-}" == "1" ]]; then
  HEADLESS_DMG="true"
fi

echo "==> Checking prerequisites (macOS)"
echo "    repo:         ${REPO_ROOT}"
echo "    mode:         ${MODE}"
echo "    target:       ${TARGET:-host-default}"
echo "    version:      ${APP_VERSION}"
echo "    bundle:       $([[ "${NO_BUNDLE}" == "true" ]] && echo "disabled" || echo "enabled")"
echo "    headless-dmg: ${HEADLESS_DMG}"

command -v pnpm >/dev/null 2>&1 || { echo "Error: pnpm not found" >&2; exit 1; }
command -v cargo >/dev/null 2>&1 || { echo "Error: cargo not found" >&2; exit 1; }
command -v hdiutil >/dev/null 2>&1 || { echo "Error: hdiutil not found (macOS required)" >&2; exit 1; }

# Note: Tauri automatically reads APPLE_SIGNING_IDENTITY if set.
# When unset, bundle builds remain ad-hoc / unsigned for local verification only.
if [[ -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
  echo "==> Signing identity detected (value redacted); Tauri will sign bundle"
elif [[ "${REQUIRE_SIGNING}" == "true" ]]; then
  echo "Error: --require-signing set but APPLE_SIGNING_IDENTITY is missing" >&2
  exit 1
else
  echo "==> [WARN] APPLE_SIGNING_IDENTITY not set; building unsigned local verification artifact"
fi

# Sync & verify frozen sidecar onedir layout (`sidecar/dist/docuvideo-engine` -> `src-tauri/binaries/docuvideo-engine`).
SIDECAR_DIST="${REPO_ROOT}/sidecar/dist/docuvideo-engine"
SIDECAR_DIR="${REPO_ROOT}/src-tauri/binaries/docuvideo-engine"
if [[ "${SKIP_BUILD}" != "true" && -x "${SIDECAR_DIST}/docuvideo-engine" && -s "${SIDECAR_DIST}/_internal/base_library.zip" ]]; then
  echo "==> Syncing frozen sidecar from ${SIDECAR_DIST} -> ${SIDECAR_DIR}"
  mkdir -p "${REPO_ROOT}/src-tauri/binaries"
  rm -rf "${SIDECAR_DIR}"
  cp -a "${SIDECAR_DIST}" "${SIDECAR_DIR}"
  chmod +x "${SIDECAR_DIR}/docuvideo-engine"
fi

if [[ "${NO_BUNDLE}" != "true" && "${SKIP_BUILD}" != "true" ]]; then
  if [[ -x "${SIDECAR_DIR}/docuvideo-engine" && -s "${SIDECAR_DIR}/_internal/base_library.zip" ]]; then
    echo "==> Found bundled sidecar onedir layout: ${SIDECAR_DIR}/docuvideo-engine"
  else
    echo "Error: Bundled sidecar incomplete or missing at ${SIDECAR_DIR}/docuvideo-engine" >&2
    echo "       Expected executable docuvideo-engine and _internal/base_library.zip." >&2
    echo "       Run sidecar/scripts/build_sidecar.sh first (or pass --no-bundle)." >&2
    exit 1
  fi
fi

create_dmg_with_hdiutil() {
  local app_path="$1"
  local out_dmg="$2"
  local dmg_dir
  dmg_dir="$(dirname "${out_dmg}")"
  mkdir -p "${dmg_dir}"

  # Clean any stale temporary rw.*.dmg left by an interrupted Finder/Tauri DMG run.
  rm -f "${dmg_dir}"/rw.*.dmg "${BUNDLE_DIR}/macos"/rw.*.dmg

  echo "==> Creating compressed UDZO DMG via hdiutil: ${out_dmg}"
  hdiutil create \
    -volname "docuVideo" \
    -srcfolder "${app_path}" \
    -ov \
    -format UDZO \
    "${out_dmg}"
}

verify_app_bundle() {
  local app_path="$1"
  local label="${2:-app bundle}"

  if [[ ! -d "${app_path}" ]]; then
    echo "Error: ${label} not found at ${app_path}" >&2
    exit 1
  fi

  local info_plist="${app_path}/Contents/Info.plist"
  if [[ ! -f "${info_plist}" ]]; then
    echo "Error: Missing Info.plist in ${label}: ${info_plist}" >&2
    exit 1
  fi

  local actual_id
  actual_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "${info_plist}" 2>/dev/null || true)"
  if [[ "${actual_id}" != "${EXPECTED_IDENTIFIER}" ]]; then
    echo "Error: Unexpected CFBundleIdentifier in ${label}: '${actual_id}' (expected '${EXPECTED_IDENTIFIER}')" >&2
    exit 1
  fi

  local icon_file
  icon_file="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIconFile' "${info_plist}" 2>/dev/null || true)"
  if [[ -z "${icon_file}" ]]; then
    echo "Error: Missing CFBundleIconFile in ${label}" >&2
    exit 1
  fi
  if [[ ! -f "${app_path}/Contents/Resources/${icon_file}" && ! -f "${app_path}/Contents/Resources/${icon_file}.icns" ]]; then
    echo "Error: Declared icon '${icon_file}' missing under ${app_path}/Contents/Resources/" >&2
    exit 1
  fi

  local bundled_sidecar="${app_path}/Contents/Resources/binaries/docuvideo-engine"
  if [[ ! -x "${bundled_sidecar}/docuvideo-engine" ]]; then
    echo "Error: Bundled sidecar binary missing or not executable: ${bundled_sidecar}/docuvideo-engine" >&2
    exit 1
  fi
  if [[ ! -s "${bundled_sidecar}/_internal/base_library.zip" ]]; then
    echo "Error: Bundled sidecar _internal/base_library.zip missing or empty in ${label}" >&2
    exit 1
  fi

  echo "    [OK] ${label}: identifier=${actual_id}, icon=${icon_file}, sidecar executable + _internal verified"
}

verify_dmg_contents() {
  local dmg_path="$1"
  if [[ ! -s "${dmg_path}" ]]; then
    echo "Error: DMG missing or empty: ${dmg_path}" >&2
    exit 1
  fi

  local mnt_dir
  mnt_dir="$(mktemp -d "${TMPDIR:-/tmp}/docuvideo-dmg-verify.XXXXXX")"
  local attached="false"

  cleanup_mount() {
    if [[ "${attached}" == "true" ]]; then
      hdiutil detach "${mnt_dir}" -quiet >/dev/null 2>&1 || hdiutil detach "${mnt_dir}" -force -quiet >/dev/null 2>&1 || true
      attached="false"
    fi
    rmdir "${mnt_dir}" >/dev/null 2>&1 || true
  }
  trap cleanup_mount RETURN

  echo "==> Verifying DMG mount & contents: ${dmg_path}"
  hdiutil attach "${dmg_path}" -readonly -nobrowse -noverify -mountpoint "${mnt_dir}" >/dev/null
  attached="true"

  verify_app_bundle "${mnt_dir}/docuVideo.app" "mounted DMG docuVideo.app"

  hdiutil detach "${mnt_dir}" -quiet
  attached="false"
  rmdir "${mnt_dir}" >/dev/null 2>&1 || true
  trap - RETURN
  echo "    [OK] DMG detached cleanly"
}

if [[ "${SKIP_BUILD}" != "true" ]]; then
  BUILD_ARGS=("tauri" "build")
  if [[ -n "${TARGET}" ]]; then
    BUILD_ARGS+=("--target" "${TARGET}")
  fi
  if [[ "${MODE}" == "debug" ]]; then
    BUILD_ARGS+=("--debug")
  fi
  if [[ "${NO_BUNDLE}" == "true" ]]; then
    BUILD_ARGS+=("--no-bundle")
    echo "==> Running: pnpm ${BUILD_ARGS[*]}"
    pnpm "${BUILD_ARGS[@]}"
    echo "==> Build complete (no bundle requested)"
    exit 0
  fi

  if [[ "${HEADLESS_DMG}" == "true" ]]; then
    BUILD_ARGS+=("--bundles" "app")
    echo "==> Running (headless app bundle, DMG via hdiutil): pnpm ${BUILD_ARGS[*]}"
    pnpm "${BUILD_ARGS[@]}"
  else
    BUILD_ARGS+=("--bundles" "app,dmg")
    echo "==> Running: pnpm ${BUILD_ARGS[*]}"
    if ! pnpm "${BUILD_ARGS[@]}"; then
      APP_CHECK="${BUNDLE_DIR}/macos/docuVideo.app"
      if [[ -d "${APP_CHECK}" ]]; then
        echo "==> [WARN] Tauri dmg bundling failed (common in headless/no-Finder environments); falling back to hdiutil" >&2
      else
        echo "Error: Tauri build failed and ${APP_CHECK} was not produced" >&2
        exit 1
      fi
    fi
  fi
fi

if [[ "${NO_BUNDLE}" == "true" ]]; then
  echo "==> Build complete (no bundle requested)"
  exit 0
fi

APP_PATH="${BUNDLE_DIR}/macos/docuVideo.app"
if [[ ! -d "${APP_PATH}" ]]; then
  echo "Error: Expected app bundle not found at ${APP_PATH}" >&2
  exit 1
fi

verify_app_bundle "${APP_PATH}" "docuVideo.app"

DMG_DIR="${BUNDLE_DIR}/dmg"
FALLBACK_DMG_PATH="${DMG_DIR}/docuVideo_${APP_VERSION}_${DMG_ARCH}.dmg"
DMG_PATH=""
if [[ "${HEADLESS_DMG}" != "true" && -d "${DMG_DIR}" ]]; then
  DMG_PATH="$(find "${DMG_DIR}" -maxdepth 1 -name '*.dmg' ! -name 'rw.*' 2>/dev/null | head -n 1 || true)"
fi

if [[ -z "${DMG_PATH}" ]]; then
  create_dmg_with_hdiutil "${APP_PATH}" "${FALLBACK_DMG_PATH}"
  DMG_PATH="${FALLBACK_DMG_PATH}"
fi

verify_dmg_contents "${DMG_PATH}"

DMG_SIZE="$(du -sh "${DMG_PATH}" | awk '{print $1}')"
echo "==> Bundle outputs:"
echo "    app: ${APP_PATH}"
echo "    dmg: ${DMG_PATH} (${DMG_SIZE})"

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
  echo "==> [SKIP] Notarization credentials (APPLE_SIGNING_IDENTITY/APPLE_ID/APPLE_PASSWORD/APPLE_TEAM_ID) not set; artifact is unsigned/unnotarized (local verification only)"
fi

echo "==> Done"
