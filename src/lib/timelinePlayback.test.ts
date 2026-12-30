import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  clampPlaybackRate,
  clampSeekTarget,
  createTimelineClock,
  findNextPreloadClip,
  getEdlSignature,
  getNarrationFadeLeadSec,
  getSeamLeadSec,
  isContiguousClip,
  type PlaybackSliceLike,
} from './timelinePlayback.ts'

function clip(id: string, srcIn: number, srcOut: number, audioSrc?: string): PlaybackSliceLike {
  return {
    chapter: { id, audioSrc },
    srcIn,
    srcOut,
    duration: srcOut - srcIn,
  }
}

describe('timelinePlayback helpers', () => {
  it('detects contiguous clips within epsilon and rejects gaps or reorders', () => {
    const ch5 = clip('ch-5', 34, 44)
    const ch6 = clip('ch-6', 44, 50)
    const ch6Tiny = clip('ch-6b', 44.05, 50)
    const ch8 = clip('ch-8', 56, 64)
    const reordered = clip('ch-1', 0, 8)

    assert.equal(isContiguousClip(ch5, ch6), true)
    assert.equal(isContiguousClip(ch5, ch6Tiny), true)
    assert.equal(isContiguousClip(ch6, ch8), false)
    assert.equal(isContiguousClip(ch5, reordered), false)
  })

  it('looks ahead past contiguous runs when choosing the next video preload target', () => {
    const demoKeep = [
      clip('ch-1', 0, 8, '/demo/narration/ch-1.m4a'),
      clip('ch-3', 16, 26, '/demo/narration/ch-3.m4a'),
      clip('ch-5', 34, 44, '/demo/narration/ch-5.m4a'),
      clip('ch-6', 44, 50, '/demo/narration/ch-6.m4a'),
      clip('ch-8', 56, 64, '/demo/narration/ch-8.m4a'),
    ]

    assert.equal(findNextPreloadClip(demoKeep, 0)?.chapter.id, 'ch-3')
    assert.equal(findNextPreloadClip(demoKeep, 1)?.chapter.id, 'ch-5')
    // ch-5 -> ch-6 is contiguous, so standby video should preload ch-8 ahead of time
    assert.equal(findNextPreloadClip(demoKeep, 2)?.chapter.id, 'ch-8')
    assert.equal(findNextPreloadClip(demoKeep, 3)?.chapter.id, 'ch-8')
    assert.equal(findNextPreloadClip(demoKeep, 4), null)
    // Edge cases: empty / single clip / out of range
    assert.equal(findNextPreloadClip([], 0), null)
    assert.equal(findNextPreloadClip([demoKeep[0]], 0), null)
    assert.equal(findNextPreloadClip(demoKeep, -1), null)
  })

  it('handles fully contiguous EDL without scheduling unnecessary video seeks', () => {
    const allContiguous = [clip('a', 0, 5), clip('b', 5, 10), clip('c', 10, 15)]
    assert.equal(findNextPreloadClip(allContiguous, 0), null)
    assert.equal(findNextPreloadClip(allContiguous, 1), null)
  })

  it('scales seam lead and narration fade lead safely for speed and ultra-short clips', () => {
    assert.ok(getSeamLeadSec(8, 1) >= 0.03 && getSeamLeadSec(8, 1) <= 0.05)
    assert.ok(getSeamLeadSec(8, 2) > getSeamLeadSec(8, 1))
    assert.ok(getSeamLeadSec(0.5, 4) <= 0.5 / 3 + 1e-9)
    assert.ok(getNarrationFadeLeadSec(8, 1) > getSeamLeadSec(8, 1))
    assert.ok(getNarrationFadeLeadSec(0.5, 2) <= 0.25 + 1e-9)
  })

  it('clamps playback rate, seek targets, and detects EDL mutations via signature', () => {
    assert.equal(clampPlaybackRate(undefined), 1)
    assert.equal(clampPlaybackRate(NaN), 1)
    assert.equal(clampPlaybackRate(0.05), 0.25)
    assert.equal(clampPlaybackRate(8), 4)
    assert.equal(clampPlaybackRate(1.5), 1.5)

    assert.equal(clampSeekTarget(-3, 64), 0)
    assert.equal(clampSeekTarget(64, 64), 63.98)
    assert.equal(clampSeekTarget(12, undefined), 12)

    const sig1 = getEdlSignature([clip('ch-1', 0, 8, 'a.m4a'), clip('ch-3', 16, 26, 'b.m4a')])
    const sigReordered = getEdlSignature([clip('ch-3', 16, 26, 'b.m4a'), clip('ch-1', 0, 8, 'a.m4a')])
    const sigTrimmed = getEdlSignature([clip('ch-1', 0, 7.5, 'a.m4a'), clip('ch-3', 16, 26, 'b.m4a')])
    const sigAudio = getEdlSignature([clip('ch-1', 0, 8, 'a2.m4a'), clip('ch-3', 16, 26, 'b.m4a')])
    assert.notEqual(sig1, sigReordered)
    assert.notEqual(sig1, sigTrimmed)
    assert.notEqual(sig1, sigAudio)
  })

  it('decouples high-frequency clock updates via subscribe without duplicate noise', () => {
    const clock = createTimelineClock(0)
    const seen: Array<{ sec: number; force: boolean }> = []
    const unsub = clock.subscribe((sec, force) => {
      seen.push({ sec, force })
    })
    assert.equal(clock.getSubscriberCount(), 1)
    assert.equal(clock.getTime(), 0)

    clock.setTime(0.0001) // below epsilon, ignored unless forced
    assert.equal(seen.length, 0)

    clock.setTime(1.25)
    clock.setTime(1.25) // duplicate ignored
    assert.equal(seen.length, 1)
    assert.deepEqual(seen[0], { sec: 1.25, force: false })

    clock.setTime(1.25, { force: true }) // boundary/seek always flushes
    assert.equal(seen.length, 2)
    assert.deepEqual(seen[1], { sec: 1.25, force: true })

    clock.setTime(-5)
    assert.equal(clock.getTime(), 0)

    unsub()
    assert.equal(clock.getSubscriberCount(), 0)
    clock.setTime(3.0)
    assert.equal(seen.length, 3)
  })
})
