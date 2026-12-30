import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  computeProjectSeedsSignature,
  extractYoutubeVideoId,
  formatVideoPlaybackError,
  isLoopbackPreviewProxyUrl,
  isPlayableStreamUrl,
  pickPreviewStreamUrls,
  shouldAutoTriggerSimilarSearch,
  validateLocalPreviewPath,
} from './videoPreview.ts'

describe('videoPreview helpers', () => {
  it('extracts YouTube video IDs from candidate IDs and URLs', () => {
    assert.equal(extractYoutubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'yt-dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
    assert.equal(extractYoutubeVideoId('https://youtu.be/abcDEF12345'), 'abcDEF12345')
    assert.equal(extractYoutubeVideoId('https://www.youtube.com/shorts/xyz789_ABCD'), 'xyz789_ABCD')
    assert.equal(extractYoutubeVideoId('https://www.youtube.com/watch?v=999aaaBBB11'), '999aaaBBB11')
    assert.equal(extractYoutubeVideoId('https://example.com/not-youtube'), undefined)
    assert.equal(extractYoutubeVideoId('', ''), undefined)
  })

  it('validates playable stream URLs safely', () => {
    assert.equal(isPlayableStreamUrl('https://rr1---sn-abc.googlevideo.com/videoplayback?id=1'), true)
    assert.equal(
      isPlayableStreamUrl('http://127.0.0.1:54321/preview/stream/0123456789abcdef0123456789abcdef'),
      true
    )
    assert.equal(isLoopbackPreviewProxyUrl('http://127.0.0.1:8765/preview/stream/deadbeef'), true)
    assert.equal(isLoopbackPreviewProxyUrl('http://127.0.0.1:8765/other/path'), false)
    assert.equal(isLoopbackPreviewProxyUrl('http://localhost:8765/preview/stream/deadbeef'), false)
    assert.equal(isLoopbackPreviewProxyUrl('http://example.com:8765/preview/stream/deadbeef'), false)
    assert.equal(isPlayableStreamUrl('http://evil.example/video.mp4'), false)
    assert.equal(isPlayableStreamUrl('http://127.0.0.1:8765/arbitrary'), false)
    assert.equal(isPlayableStreamUrl('asset://localhost/path/to/video.mp4'), true)
    assert.equal(isPlayableStreamUrl('blob:http://localhost:5173/123'), true)
    assert.equal(isPlayableStreamUrl('/demo/demo-source.mp4'), true)
    assert.equal(isPlayableStreamUrl('javascript:alert(1)'), false)
    assert.equal(isPlayableStreamUrl('file:///etc/passwd'), false)
    assert.equal(isPlayableStreamUrl(''), false)
  })

  it('prefers valid loopback proxyUrl over direct HTTPS streamUrl with fallback', () => {
    const proxy = 'http://127.0.0.1:55123/preview/stream/abcdef0123456789abcdef0123456789'
    const direct = 'https://rr1---sn-abc.googlevideo.com/videoplayback?id=1'
    assert.deepEqual(pickPreviewStreamUrls({ proxyUrl: proxy, streamUrl: direct }), {
      primaryUrl: proxy,
      primaryKind: 'proxy',
      fallbackUrl: direct,
    })
    assert.deepEqual(pickPreviewStreamUrls({ proxyUrl: null, streamUrl: direct }), {
      primaryUrl: direct,
      primaryKind: 'direct',
      fallbackUrl: null,
    })
    assert.deepEqual(
      pickPreviewStreamUrls({ proxyUrl: 'http://evil.example/proxy', streamUrl: direct }),
      {
        primaryUrl: direct,
        primaryKind: 'direct',
        fallbackUrl: null,
      }
    )
    assert.equal(
      pickPreviewStreamUrls({ proxyUrl: 'http://evil.example/proxy', streamUrl: 'http://bad.example/v.mp4' }),
      null
    )
  })

  it('validates local preview paths', () => {
    assert.deepEqual(validateLocalPreviewPath('/Users/demo/video.mp4'), { ok: true })
    assert.deepEqual(validateLocalPreviewPath('/demo/demo-source.mp4'), { ok: true })
    assert.equal(validateLocalPreviewPath('').ok, false)
    assert.equal(validateLocalPreviewPath('../secret.mp4').ok, false)
    assert.equal(validateLocalPreviewPath('/Users/demo/../secret.mp4').ok, false)
    assert.equal(validateLocalPreviewPath('relative/video.mp4').ok, false)
  })

  it('formats playback errors into readable messages', () => {
    assert.match(
      formatVideoPlaybackError({ code: 'INGEST_UNAVAILABLE', message: 'video removed' }, 'youtube'),
      /无法解析 YouTube 播放流/
    )
    assert.equal(formatVideoPlaybackError(new Error('network error'), 'local'), 'network error')
    assert.match(formatVideoPlaybackError(null, 'youtube'), /视频流解析失败/)
  })

  it('computes deterministic order-independent project seed signatures', () => {
    const sigA = computeProjectSeedsSignature([
      { materialId: 'mat-2', filePath: '/data/b.mp4', duration: '00:45' },
      { materialId: 'mat-1', filePath: '/data/a.mp4', duration: '01:02' },
    ])
    const sigB = computeProjectSeedsSignature([
      { materialId: 'mat-1', filePath: '/data/a.mp4', duration: '01:02' },
      { materialId: 'mat-2', filePath: '/data/b.mp4', duration: '00:45' },
    ])
    const sigC = computeProjectSeedsSignature([
      { materialId: 'mat-1', filePath: '/data/a.mp4', duration: '01:02' },
    ])
    assert.equal(sigA, sigB)
    assert.notEqual(sigA, sigC)
    assert.equal(computeProjectSeedsSignature([]), '')
  })

  it('guards auto similar-search triggers properly', () => {
    const base = {
      isTauri: true,
      isSearching: false,
      isUploading: false,
      usableSeedCount: 4,
      currentSignature: 'sig-v1',
      lastAttemptedSignature: null as string | null,
      lastSucceededSignature: null as string | null,
      hasResults: false,
    }
    assert.equal(shouldAutoTriggerSimilarSearch(base), true)
    assert.equal(shouldAutoTriggerSimilarSearch({ ...base, isTauri: false }), false)
    assert.equal(shouldAutoTriggerSimilarSearch({ ...base, isSearching: true }), false)
    assert.equal(shouldAutoTriggerSimilarSearch({ ...base, isUploading: true }), false)
    assert.equal(shouldAutoTriggerSimilarSearch({ ...base, usableSeedCount: 0 }), false)
    // Cached same-signature results -> skip
    assert.equal(
      shouldAutoTriggerSimilarSearch({
        ...base,
        lastAttemptedSignature: 'sig-v1',
        lastSucceededSignature: 'sig-v1',
        hasResults: true,
      }),
      false
    )
    // Same signature already attempted (avoid repeat loop on mount/tab switch) -> skip
    assert.equal(
      shouldAutoTriggerSimilarSearch({
        ...base,
        lastAttemptedSignature: 'sig-v1',
        hasResults: false,
      }),
      false
    )
    // Signature changed (new video uploaded or deleted) -> trigger once
    assert.equal(
      shouldAutoTriggerSimilarSearch({
        ...base,
        currentSignature: 'sig-v2',
        lastAttemptedSignature: 'sig-v1',
        lastSucceededSignature: 'sig-v1',
        hasResults: true,
      }),
      true
    )
  })
})
