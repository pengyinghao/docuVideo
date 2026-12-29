import { convertFileSrc, isTauri } from '@tauri-apps/api/core'

const BUNDLED_WEB_PREFIXES = ['/demo/', '/images/', '/assets/', '/icons/', '/favicon', '/icon.png']

function isTauriEnvironment(): boolean {
  if (typeof window === 'undefined') return false
  try {
    if (isTauri()) return true
  } catch {
    // ignore outside Tauri
  }
  return '__TAURI_INTERNALS__' in window
}

/**
 * Resolves media paths for both Vite web dev/build and Tauri WKWebView local files.
 * - Remote/blob/data/asset URLs pass through unchanged.
 * - Bundled static assets (`/demo/...`, `/images/...`, `/assets/...`) stay root-relative.
 * - Local absolute filesystem paths inside Tauri use `convertFileSrc` (assetProtocol).
 */
export function resolveMediaSrc(src: string): string {
  if (!src) return ''
  if (/^(https?:|blob:|data:|asset:)/.test(src)) return src
  if (BUNDLED_WEB_PREFIXES.some((prefix) => src.startsWith(prefix))) {
    return src
  }
  if (src.startsWith('/') || /^[A-Za-z]:[\\/]/.test(src)) {
    if (isTauriEnvironment()) {
      try {
        return convertFileSrc(src)
      } catch {
        return src
      }
    }
    return src
  }
  return `/${src}`
}

export const DEMO_VIDEO_SRC = '/demo/demo-source.mp4'
export const DEMO_AUDIO_SRC = '/demo/demo-source.wav'
export const DEMO_PEAKS_SRC = '/demo/demo-peaks.json'
