import { formatMmSs } from './workbench.ts'
import type { WorkbenchChapter } from '../types/app.ts'

export const MIN_CLIP_SEC = 0.5
export const DEFAULT_DEMO_DURATION_SEC = 64
export const MIN_CLIP_SPEED = 0.5
export const MAX_CLIP_SPEED = 2.0
export const SEGMENT_SPEED_PRESETS = [0.5, 1, 1.5, 2] as const

export interface KeepClipSlice {
  chapter: WorkbenchChapter
  index: number
  srcIn: number
  srcOut: number
  speed: number
  rawDuration: number
  duration: number
  timelineStart: number
  timelineEnd: number
}

export interface EdlTotals {
  sourceTotalSec: number
  keptTotalSec: number
  deletedCount: number
  deletedSec: number
  suggestedCount: number
  suggestedSavedSec: number
  compressionRatio: number
}

export interface TimelineHit {
  clip: KeepClipSlice
  srcTime: number
  offsetInClip: number
}

export function roundSec(val: number): number {
  return Math.round(val * 100) / 100
}

export function getClipSpeed(ch: Pick<WorkbenchChapter, 'speed'>): number {
  const s = ch.speed
  if (typeof s !== 'number' || !Number.isFinite(s)) return 1
  return roundSec(Math.max(MIN_CLIP_SPEED, Math.min(MAX_CLIP_SPEED, s)))
}

export function getClipDuration(ch: Pick<WorkbenchChapter, 'srcIn' | 'srcOut'>): number {
  return Math.max(0, roundSec(ch.srcOut - ch.srcIn))
}

export function getClipOutputDuration(
  ch: Pick<WorkbenchChapter, 'srcIn' | 'srcOut' | 'speed'>
): number {
  const raw = getClipDuration(ch)
  const speed = getClipSpeed(ch)
  return Math.max(0, roundSec(raw / speed))
}

export function formatPreciseTimecode(totalSeconds: number): string {
  const safe = Math.max(0, totalSeconds)
  const mins = Math.floor(safe / 60)
  const secs = Math.floor(safe % 60)
  const tenths = Math.floor((safe - Math.floor(safe)) * 10)
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`
}

/**
 * Recomputes `timelineStart`, `range`, and `estimatedSavedSec` sequentially for all chapters.
 * Kept clips are always packed tightly with zero gaps, accounting for each clip's `speed`.
 */
export function recomputeEdl(chapters: WorkbenchChapter[]): WorkbenchChapter[] {
  let cursor = 0
  return chapters.map((ch) => {
    const srcIn = roundSec(Math.max(0, ch.srcIn))
    const srcOut = roundSec(Math.max(srcIn + MIN_CLIP_SEC, ch.srcOut))
    const speed = getClipSpeed(ch)
    const rawDur = roundSec(srcOut - srcIn)
    const outDur = roundSec(rawDur / speed)
    const range = `${formatMmSs(srcIn)}-${formatMmSs(srcOut)}`
    const timelineStart = ch.status === 'keep' ? roundSec(cursor) : 0
    if (ch.status === 'keep') {
      cursor += outDur
    }
    return {
      ...ch,
      srcIn,
      srcOut,
      speed,
      timelineStart,
      range,
      estimatedSavedSec: ch.aiSuggestedDelete ? Math.round(rawDur) : 0,
    }
  })
}

export function buildFullFidelityClip(
  chapters: WorkbenchChapter[],
  mediaDurationSec?: number
): KeepClipSlice | null {
  const maxSrcOut = chapters.reduce((acc, ch) => Math.max(acc, ch.srcOut), 0)
  const sumAll = roundSec(chapters.reduce((acc, ch) => acc + getClipDuration(ch), 0))
  const fullDur = roundSec(
    Math.max(mediaDurationSec && mediaDurationSec > 0 ? mediaDurationSec : maxSrcOut, sumAll, 0)
  )
  if (fullDur <= 0) return null
  const template = chapters[0]
  const syntheticChapter: WorkbenchChapter = template
    ? {
        ...template,
        id: 'full-source',
        title: '完整源画面（完全保真）',
        range: `00:00-${formatMmSs(fullDur)}`,
        srcIn: 0,
        srcOut: fullDur,
        timelineStart: 0,
        speed: 1,
        status: 'keep',
        estimatedSavedSec: 0,
      }
    : {
        id: 'full-source',
        title: '完整源画面（完全保真）',
        range: `00:00-${formatMmSs(fullDur)}`,
        srcIn: 0,
        srcOut: fullDur,
        timelineStart: 0,
        speed: 1,
        status: 'keep',
        thumbnail: '',
        sceneSummary: '完全保真模式：保留全部源画面，不删减、不重排、不变速。',
        reasonType: 'keep',
        reason: '完全保真',
        confidence: 100,
        estimatedSavedSec: 0,
      }
  return {
    chapter: syntheticChapter,
    index: 0,
    srcIn: 0,
    srcOut: fullDur,
    speed: 1,
    rawDuration: fullDur,
    duration: fullDur,
    timelineStart: 0,
    timelineEnd: fullDur,
  }
}

export function getKeepClips(
  chapters: WorkbenchChapter[],
  fullFidelity = false,
  mediaDurationSec?: number
): KeepClipSlice[] {
  if (fullFidelity) {
    const full = buildFullFidelityClip(chapters, mediaDurationSec)
    return full ? [full] : []
  }
  const slices: KeepClipSlice[] = []
  let cursor = 0
  chapters.forEach((chapter) => {
    if (chapter.status !== 'keep') return
    const rawDur = getClipDuration(chapter)
    if (rawDur <= 0) return
    const speed = getClipSpeed(chapter)
    const dur = roundSec(rawDur / speed)
    const start = roundSec(cursor)
    const end = roundSec(cursor + dur)
    slices.push({
      chapter,
      index: slices.length,
      srcIn: chapter.srcIn,
      srcOut: chapter.srcOut,
      speed,
      rawDuration: rawDur,
      duration: dur,
      timelineStart: start,
      timelineEnd: end,
    })
    cursor = end
  })
  return slices
}

export function getEdlTotals(
  chapters: WorkbenchChapter[],
  mediaDurationSec?: number,
  fullFidelity = false
): EdlTotals {
  const sumAllClips = roundSec(
    chapters.reduce((acc, ch) => acc + getClipDuration(ch), 0)
  )
  const maxSrcOut = chapters.reduce((acc, ch) => Math.max(acc, ch.srcOut), 0)
  const sourceTotalSec = roundSec(
    Math.max(mediaDurationSec && mediaDurationSec > 0 ? mediaDurationSec : maxSrcOut, sumAllClips, 0)
  )
  const suggestedChapters = chapters.filter((ch) => ch.aiSuggestedDelete)
  const suggestedSavedSec = roundSec(
    suggestedChapters.reduce((acc, ch) => acc + getClipDuration(ch), 0)
  )
  if (fullFidelity) {
    return {
      sourceTotalSec,
      keptTotalSec: sourceTotalSec,
      deletedCount: 0,
      deletedSec: 0,
      suggestedCount: suggestedChapters.length,
      suggestedSavedSec,
      compressionRatio: 0,
    }
  }
  const keptTotalSec = roundSec(
    chapters
      .filter((ch) => ch.status === 'keep')
      .reduce((acc, ch) => acc + getClipOutputDuration(ch), 0)
  )
  const deletedChapters = chapters.filter((ch) => ch.status === 'delete')
  const deletedSec = roundSec(
    deletedChapters.reduce((acc, ch) => acc + getClipDuration(ch), 0)
  )
  // RV-06 / docs: compression ratio denominator is the full source duration so trimmed gaps count as deleted.
  const denom = sourceTotalSec > 0 ? sourceTotalSec : sumAllClips
  const compressionRatio =
    denom > 0 ? Math.max(0, Math.min(100, Math.round(((denom - keptTotalSec) / denom) * 100))) : 0

  return {
    sourceTotalSec,
    keptTotalSec,
    deletedCount: deletedChapters.length,
    deletedSec,
    suggestedCount: suggestedChapters.length,
    suggestedSavedSec,
    compressionRatio,
  }
}

export function mapTimelineToSource(
  chapters: WorkbenchChapter[],
  timelineSec: number,
  fullFidelity = false,
  mediaDurationSec?: number
): TimelineHit | null {
  const clips = getKeepClips(chapters, fullFidelity, mediaDurationSec)
  if (clips.length === 0) return null
  const clamped = Math.max(0, Math.min(clips[clips.length - 1].timelineEnd, timelineSec))

  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i]
    const isLast = i === clips.length - 1
    if (clamped >= clip.timelineStart && (clamped < clip.timelineEnd || isLast)) {
      const offset = roundSec(Math.max(0, Math.min(clip.duration, clamped - clip.timelineStart)))
      const srcOffset = offset * clip.speed
      return {
        clip,
        srcTime: roundSec(Math.min(clip.srcOut, clip.srcIn + srcOffset)),
        offsetInClip: offset,
      }
    }
  }
  const last = clips[clips.length - 1]
  return { clip: last, srcTime: last.srcOut, offsetInClip: last.duration }
}

export function findNextKeepClip(
  chapters: WorkbenchChapter[],
  currentChapterId: string
): KeepClipSlice | null {
  const clips = getKeepClips(chapters)
  const idx = clips.findIndex((c) => c.chapter.id === currentChapterId)
  if (idx === -1 || idx + 1 >= clips.length) return null
  return clips[idx + 1]
}

export function trimChapterEdges(
  chapters: WorkbenchChapter[],
  id: string,
  nextSrcIn: number,
  nextSrcOut: number,
  sourceDurationSec: number
): WorkbenchChapter[] {
  const maxSrcOut = chapters.reduce((acc, ch) => Math.max(acc, ch.srcOut), 0)
  const maxDur = Math.max(sourceDurationSec || 0, maxSrcOut, MIN_CLIP_SEC)
  const updated = chapters.map((ch) => {
    if (ch.id !== id) return ch
    let clampedIn = Math.max(0, Math.min(maxDur - MIN_CLIP_SEC, nextSrcIn))
    let clampedOut = Math.max(MIN_CLIP_SEC, Math.min(maxDur, nextSrcOut))
    if (clampedOut - clampedIn < MIN_CLIP_SEC) {
      if (Math.abs(nextSrcIn - ch.srcIn) > Math.abs(nextSrcOut - ch.srcOut)) {
        clampedIn = Math.max(0, clampedOut - MIN_CLIP_SEC)
      } else {
        clampedOut = Math.min(maxDur, clampedIn + MIN_CLIP_SEC)
      }
    }
    return {
      ...ch,
      srcIn: roundSec(clampedIn),
      srcOut: roundSec(clampedOut),
    }
  })
  return recomputeEdl(updated)
}

function splitChineseText(text: string, ratio: number): [string, string] {
  const clean = text.trim()
  if (clean.length < 6) return [clean, `${clean}（续）`]
  const approx = Math.round(clean.length * Math.max(0.25, Math.min(0.75, ratio)))
  const punctuations = ['，', '。', '！', '；', '、']
  let splitIdx = approx
  let bestDist = Infinity
  for (let i = Math.max(2, approx - 8); i < Math.min(clean.length - 2, approx + 8); i++) {
    if (punctuations.includes(clean[i])) {
      const dist = Math.abs(i - approx)
      if (dist < bestDist) {
        bestDist = dist
        splitIdx = i + 1
      }
    }
  }
  const left = clean.slice(0, splitIdx).trim()
  const right = clean.slice(splitIdx).trim()
  if (!left || !right) return [clean, `${clean}（续）`]
  return [left, right]
}

export function splitChapterAtTimeline(
  chapters: WorkbenchChapter[],
  timelineSec: number
): { chapters: WorkbenchChapter[]; newChapterId: string | null; splitError?: string } {
  const hit = mapTimelineToSource(chapters, timelineSec)
  if (!hit) {
    return { chapters, newChapterId: null, splitError: '当前没有可分割的保留片段' }
  }
  const { clip, srcTime } = hit
  const srcOffset = srcTime - clip.srcIn
  if (srcOffset < MIN_CLIP_SEC || clip.rawDuration - srcOffset < MIN_CLIP_SEC) {
    // Fall back to midpoint if playhead is right on a boundary
    if (clip.rawDuration < MIN_CLIP_SEC * 2) {
      return {
        chapters,
        newChapterId: null,
        splitError: `片段时长小于 ${(MIN_CLIP_SEC * 2).toFixed(1)}s，无法继续分割`,
      }
    }
    const midSrc = roundSec(clip.srcIn + clip.rawDuration / 2)
    return splitChapterByIdAtSrc(chapters, clip.chapter.id, midSrc)
  }
  return splitChapterByIdAtSrc(chapters, clip.chapter.id, srcTime)
}

export function splitChapterByIdAtSrc(
  chapters: WorkbenchChapter[],
  chapterId: string,
  srcSplitTime: number
): { chapters: WorkbenchChapter[]; newChapterId: string | null; splitError?: string } {
  const idx = chapters.findIndex((c) => c.id === chapterId)
  if (idx === -1) return { chapters, newChapterId: null, splitError: '未找到目标片段' }
  const target = chapters[idx]
  const dur = getClipDuration(target)
  if (dur < MIN_CLIP_SEC * 2) {
    return {
      chapters,
      newChapterId: null,
      splitError: `片段时长小于 ${(MIN_CLIP_SEC * 2).toFixed(1)}s，无法继续分割`,
    }
  }
  const clampedSplit = roundSec(
    Math.max(target.srcIn + MIN_CLIP_SEC, Math.min(target.srcOut - MIN_CLIP_SEC, srcSplitTime))
  )
  const ratio = (clampedSplit - target.srcIn) / dur
  const [leftScript, rightScript] = splitChineseText(target.scriptText ?? '', ratio)
  const newId = `ch-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  const baseTitle = target.title.replace(/（[AB]）$/, '')

  const left: WorkbenchChapter = {
    ...target,
    title: `${baseTitle}（A）`,
    srcOut: clampedSplit,
    scriptText: leftScript,
    speed: getClipSpeed(target),
  }
  const right: WorkbenchChapter = {
    ...target,
    id: newId,
    title: `${baseTitle}（B）`,
    srcIn: clampedSplit,
    scriptText: rightScript,
    speed: getClipSpeed(target),
    aiSuggestedDelete: target.aiSuggestedDelete,
  }

  const next = [...chapters.slice(0, idx), left, right, ...chapters.slice(idx + 1)]
  return { chapters: recomputeEdl(next), newChapterId: newId }
}

export function updateChapterSpeedById(
  chapters: WorkbenchChapter[],
  chapterId: string,
  speed: number
): WorkbenchChapter[] {
  const clamped = roundSec(Math.max(MIN_CLIP_SPEED, Math.min(MAX_CLIP_SPEED, speed)))
  return recomputeEdl(
    chapters.map((ch) => (ch.id === chapterId ? { ...ch, speed: clamped } : ch))
  )
}

export function reorderChaptersById(
  chapters: WorkbenchChapter[],
  fromId: string,
  toId: string
): WorkbenchChapter[] {
  if (fromId === toId) return chapters
  const fromIdx = chapters.findIndex((c) => c.id === fromId)
  const toIdx = chapters.findIndex((c) => c.id === toId)
  if (fromIdx === -1 || toIdx === -1) return chapters
  const next = [...chapters]
  const [moved] = next.splice(fromIdx, 1)
  next.splice(toIdx, 0, moved)
  return recomputeEdl(next)
}

export function moveChapterByStep(
  chapters: WorkbenchChapter[],
  id: string,
  direction: -1 | 1
): WorkbenchChapter[] {
  const fromIdx = chapters.findIndex((c) => c.id === id)
  if (fromIdx === -1) return chapters
  const moving = chapters[fromIdx]
  // When moving a keep clip, jump over any hidden deleted chapters to swap past the adjacent keep clip
  let targetIdx = fromIdx + direction
  if (moving.status === 'keep') {
    while (
      targetIdx >= 0 &&
      targetIdx < chapters.length &&
      chapters[targetIdx].status !== 'keep'
    ) {
      targetIdx += direction
    }
  }
  if (targetIdx < 0 || targetIdx >= chapters.length) return chapters
  const next = [...chapters]
  const [moved] = next.splice(fromIdx, 1)
  next.splice(targetIdx, 0, moved)
  return recomputeEdl(next)
}
