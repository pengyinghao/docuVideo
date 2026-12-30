import { resolveMediaSrc } from './media.ts'

export interface AudioPeaksData {
  durationSec: number
  buckets: number
  peaks: number[]
  source: 'webaudio' | 'peaks-json' | 'sidecar-peaks'
}

export interface NativePeaksFetcherParams {
  materialId: string
  buckets: number
  audioPath?: string
}

export interface NativePeaksResponse {
  durationSec: number
  buckets: number
  peaks: number[]
}

export interface LoadAudioPeaksOptions {
  materialId?: string
  audioPath?: string
  isTauri?: boolean
  durationHintSec?: number
  getNativePeaks?: (params: NativePeaksFetcherParams) => Promise<NativePeaksResponse>
}

const peaksCache = new Map<string, Promise<AudioPeaksData>>()

export function clearAudioPeaksCache(): void {
  peaksCache.clear()
}

export function computePeaksFromBuffer(buffer: AudioBuffer, buckets = 320): number[] {
  const channel = buffer.getChannelData(0)
  const total = channel.length
  const step = Math.max(1, Math.floor(total / buckets))
  const peaks: number[] = []
  let globalMax = 0.001

  for (let b = 0; b < buckets; b++) {
    const start = b * step
    const end = Math.min(total, start + step)
    let sumSq = 0
    let maxAbs = 0
    for (let i = start; i < end; i++) {
      const v = Math.abs(channel[i])
      if (v > maxAbs) maxAbs = v
      sumSq += v * v
    }
    const rms = end > start ? Math.sqrt(sumSq / (end - start)) : 0
    const combined = 0.55 * maxAbs + 0.45 * rms * 1.8
    if (combined > globalMax) globalMax = combined
    peaks.push(combined)
  }

  return peaks.map((p) => Number(Math.min(1, p / globalMax).toFixed(3)))
}

async function fetchNativeSidecarPeaks(
  options: LoadAudioPeaksOptions,
  buckets: number
): Promise<AudioPeaksData | null> {
  if (!options.materialId) return null
  const isTauri =
    options.isTauri ??
    (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window)
  if (!isTauri && !options.getNativePeaks) return null
  try {
    let res: NativePeaksResponse
    if (options.getNativePeaks) {
      res = await options.getNativePeaks({
        materialId: options.materialId,
        buckets,
        audioPath: options.audioPath,
      })
    } else {
      const { tauriApi } = await import('@/lib/tauriBridge')
      res = await tauriApi.getMediaPeaks({
        materialId: options.materialId,
        buckets,
        audioPath: options.audioPath,
      })
    }
    if (Array.isArray(res.peaks) && res.peaks.length > 0) {
      return {
        durationSec:
          res.durationSec > 0 ? res.durationSec : (options.durationHintSec ?? 0),
        buckets: res.peaks.length,
        peaks: res.peaks,
        source: 'sidecar-peaks',
      }
    }
  } catch {
    // ignore native fallback error; caller falls back to empty or demo peaks-json
  }
  return null
}

export async function loadAudioPeaks(
  audioSrc: string,
  fallbackPeaksJson?: string,
  buckets = 320,
  options?: LoadAudioPeaksOptions
): Promise<AudioPeaksData> {
  const resolved = resolveMediaSrc(audioSrc)
  const cacheKey = `${resolved}|${fallbackPeaksJson ?? ''}|${buckets}|${options?.materialId ?? ''}|${options?.audioPath ?? ''}`
  const existing = peaksCache.get(cacheKey)
  if (existing) return existing

  const promise = (async (): Promise<AudioPeaksData> => {
    try {
      const res = await fetch(resolved)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const arr = await res.arrayBuffer()
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      const ctx = new AudioCtx()
      try {
        const decoded = await ctx.decodeAudioData(arr)
        const peaks = computePeaksFromBuffer(decoded, buckets)
        if (peaks.length > 0) {
          return {
            durationSec: decoded.duration,
            buckets,
            peaks,
            source: 'webaudio',
          }
        }
      } finally {
        await ctx.close().catch(() => {})
      }
    } catch {
      // Fall through to WKWebView native sidecar fallback / demo peaks-json
    }

    if (options) {
      const native = await fetchNativeSidecarPeaks(options, buckets)
      if (native) return native
    }

    if (fallbackPeaksJson) {
      try {
        const res = await fetch(resolveMediaSrc(fallbackPeaksJson))
        if (res.ok) {
          const json = (await res.json()) as {
            durationSec: number
            buckets: number
            peaks: number[]
          }
          if (Array.isArray(json.peaks) && json.peaks.length > 0) {
            return {
              durationSec: json.durationSec,
              buckets: json.peaks.length,
              peaks: json.peaks,
              source: 'peaks-json',
            }
          }
        }
      } catch {
        // ignore fallback error
      }
    }

    return {
      durationSec: 0,
      buckets: 0,
      peaks: [],
      source: 'peaks-json',
    }
  })()

  peaksCache.set(cacheKey, promise)
  // Avoid permanently caching transient empty results (e.g., sidecar still booting).
  promise.then((data) => {
    if (data.peaks.length === 0) {
      peaksCache.delete(cacheKey)
    }
  })
  return promise
}

export function slicePeaksForRange(
  data: AudioPeaksData | null,
  srcIn: number,
  srcOut: number,
  targetBars = 40
): number[] {
  if (!data || data.peaks.length === 0 || data.durationSec <= 0) {
    return []
  }
  const startRatio = Math.max(0, Math.min(1, srcIn / data.durationSec))
  const endRatio = Math.max(startRatio + 0.005, Math.min(1, srcOut / data.durationSec))
  const startIdx = Math.floor(startRatio * data.peaks.length)
  const endIdx = Math.max(startIdx + 1, Math.ceil(endRatio * data.peaks.length))
  const slice = data.peaks.slice(startIdx, endIdx)
  if (slice.length === 0) return []
  const result: number[] = []
  for (let i = 0; i < targetBars; i++) {
    const pos = (i / Math.max(1, targetBars - 1)) * (slice.length - 1)
    const lo = Math.floor(pos)
    const hi = Math.min(slice.length - 1, Math.ceil(pos))
    const val = slice[lo] * (1 - (pos - lo)) + slice[hi] * (pos - lo)
    result.push(val)
  }
  return result
}
