/**
 * Resolves media paths for both Vite web dev/build and future Tauri WKWebView local files.
 * Public demo assets like `/demo/demo-source.mp4` work directly in web and bundled Tauri apps.
 * When a local absolute filesystem path is passed in Tauri, `convertFileSrc` can be plugged in.
 */
export function resolveMediaSrc(src: string): string {
  if (!src) return ''
  if (/^(https?:|blob:|data:|asset:)/.test(src)) return src
  if (src.startsWith('/')) {
    return src
  }
  // Placeholder hook for Tauri local path resolution:
  // const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  // if (isTauri) return convertFileSrc(src)
  return `/${src}`
}

export const DEMO_VIDEO_SRC = '/demo/demo-source.mp4'
export const DEMO_AUDIO_SRC = '/demo/demo-source.wav'
export const DEMO_PEAKS_SRC = '/demo/demo-peaks.json'
