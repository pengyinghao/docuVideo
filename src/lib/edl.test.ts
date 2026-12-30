import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  getEdlTotals,
  getKeepClips,
  mapTimelineToSource,
  recomputeEdl,
  splitChapterByIdAtSrc,
  updateChapterSpeedById,
} from './edl.ts'
import type { WorkbenchChapter } from '../types/app.ts'

function makeChapter(overrides: Partial<WorkbenchChapter>): WorkbenchChapter {
  return {
    id: 'ch-1',
    title: '片段1',
    range: '00:00-00:10',
    srcIn: 0,
    srcOut: 10,
    timelineStart: 0,
    speed: 1,
    status: 'keep',
    thumbnail: '/demo/frames/ch-1.jpg',
    sceneSummary: 'test',
    reasonType: 'keep',
    reason: 'keep',
    confidence: 95,
    estimatedSavedSec: 0,
    ...overrides,
  }
}

describe('edl per-segment speed', () => {
  it('recomputes timelineStart and output totals using per-clip speed', () => {
    const ch1 = makeChapter({ id: 'a', srcIn: 0, srcOut: 10, speed: 2 })
    const ch2 = makeChapter({ id: 'b', srcIn: 10, srcOut: 20, speed: 0.5 })
    const next = recomputeEdl([ch1, ch2])
    assert.equal(next[0].timelineStart, 0)
    assert.equal(next[1].timelineStart, 5)

    const clips = getKeepClips(next)
    assert.equal(clips[0].rawDuration, 10)
    assert.equal(clips[0].duration, 5)
    assert.equal(clips[1].duration, 20)
    assert.equal(clips[1].timelineEnd, 25)

    const totals = getEdlTotals(next, 20)
    assert.equal(totals.sourceTotalSec, 20)
    assert.equal(totals.keptTotalSec, 25)
  })

  it('maps composed timeline seconds back to source time with clip speed', () => {
    const chapters = updateChapterSpeedById(
      [makeChapter({ id: 'a', srcIn: 4, srcOut: 14 }), makeChapter({ id: 'b', srcIn: 14, srcOut: 24 })],
      'a',
      2
    )
    const hitA = mapTimelineToSource(chapters, 2.5)
    assert.ok(hitA)
    assert.equal(hitA.clip.chapter.id, 'a')
    assert.equal(hitA.srcTime, 9) // 4 + 2.5 * 2

    const hitB = mapTimelineToSource(chapters, 7)
    assert.ok(hitB)
    assert.equal(hitB.clip.chapter.id, 'b')
    assert.equal(hitB.srcTime, 16) // 14 + (7 - 5) * 1
  })

  it('clamps speed to [0.5, 2.0] and propagates speed when splitting a clip', () => {
    const clampedHigh = updateChapterSpeedById([makeChapter({ id: 'a' })], 'a', 5)
    assert.equal(clampedHigh[0].speed, 2)
    const clampedLow = updateChapterSpeedById([makeChapter({ id: 'a' })], 'a', 0.1)
    assert.equal(clampedLow[0].speed, 0.5)

    const base = updateChapterSpeedById([makeChapter({ id: 'a', srcIn: 0, srcOut: 10 })], 'a', 1.5)
    const split = splitChapterByIdAtSrc(base, 'a', 4)
    assert.equal(split.chapters.length, 2)
    assert.equal(split.chapters[0].speed, 1.5)
    assert.equal(split.chapters[1].speed, 1.5)
  })
})
