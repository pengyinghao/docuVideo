import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { clearAudioPeaksCache, loadAudioPeaks, slicePeaksForRange } from './waveform.ts'

describe('waveform WKWebView native sidecar peaks fallback', () => {
  it('falls back to native sidecar getMediaPeaks when fetch/WebAudio fails and caches hit', async () => {
    clearAudioPeaksCache()
    const origFetch = globalThis.fetch
    let nativeCalls = 0
    globalThis.fetch = async () => {
      throw new Error('WKWebView asset protocol cross-origin decode blocked')
    }
    try {
      const res1 = await loadAudioPeaks('/Users/test/video.mp4', undefined, 4, {
        materialId: 'mat-1',
        isTauri: true,
        durationHintSec: 12,
        getNativePeaks: async (params) => {
          nativeCalls += 1
          assert.equal(params.materialId, 'mat-1')
          assert.equal(params.buckets, 4)
          return { durationSec: 10, buckets: 4, peaks: [0.1, 0.8, 0.4, 0.2] }
        },
      })
      assert.equal(res1.source, 'sidecar-peaks')
      assert.equal(res1.durationSec, 10)
      assert.deepEqual(res1.peaks, [0.1, 0.8, 0.4, 0.2])
      assert.equal(nativeCalls, 1)

      // Cached hit does not invoke native fetcher again
      const res2 = await loadAudioPeaks('/Users/test/video.mp4', undefined, 4, {
        materialId: 'mat-1',
        isTauri: true,
        getNativePeaks: async () => {
          nativeCalls += 1
          return { durationSec: 10, buckets: 4, peaks: [0, 0, 0, 0] }
        },
      })
      assert.equal(res2.source, 'sidecar-peaks')
      assert.equal(nativeCalls, 1)

      // Slice interpolation works with sidecar peaks
      const sliced = slicePeaksForRange(res1, 0, 5, 4)
      assert.equal(sliced.length, 4)
      assert.ok(sliced.some((v) => v > 0.5))

      // Clearing cache forces fresh fetch
      clearAudioPeaksCache()
      const res3 = await loadAudioPeaks('/Users/test/video.mp4', undefined, 4, {
        materialId: 'mat-1',
        isTauri: true,
        getNativePeaks: async () => {
          nativeCalls += 1
          return { durationSec: 10, buckets: 4, peaks: [0.3, 0.6, 0.9, 0.2] }
        },
      })
      assert.equal(nativeCalls, 2)
      assert.deepEqual(res3.peaks, [0.3, 0.6, 0.9, 0.2])
    } finally {
      globalThis.fetch = origFetch
      clearAudioPeaksCache()
    }
  })

  it('does not permanently cache empty failures so transient startup errors can retry', async () => {
    clearAudioPeaksCache()
    const origFetch = globalThis.fetch
    let attempts = 0
    globalThis.fetch = async () => {
      throw new Error('offline')
    }
    try {
      const first = await loadAudioPeaks('/Users/test/retry.mp4', undefined, 4, {
        materialId: 'mat-retry',
        isTauri: true,
        getNativePeaks: async () => {
          attempts += 1
          throw new Error('sidecar still starting')
        },
      })
      assert.equal(first.peaks.length, 0)
      assert.equal(attempts, 1)

      // Allow microtask queue cleanup
      await Promise.resolve()

      const second = await loadAudioPeaks('/Users/test/retry.mp4', undefined, 4, {
        materialId: 'mat-retry',
        isTauri: true,
        durationHintSec: 8,
        getNativePeaks: async () => {
          attempts += 1
          return { durationSec: 0, buckets: 4, peaks: [0.2, 0.4, 0.6, 0.8] }
        },
      })
      assert.equal(attempts, 2)
      assert.equal(second.source, 'sidecar-peaks')
      assert.equal(second.durationSec, 8)
    } finally {
      globalThis.fetch = origFetch
      clearAudioPeaksCache()
    }
  })
})
