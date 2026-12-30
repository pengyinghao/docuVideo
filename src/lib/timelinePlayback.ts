export const CONTIGUOUS_GAP_EPSILON_SEC = 0.08
export const MIN_PLAYBACK_RATE = 0.25
export const MAX_PLAYBACK_RATE = 4

export interface PlaybackSliceLike {
  chapter: {
    id: string
    audioSrc?: string
    speed?: number
  }
  srcIn: number
  srcOut: number
  duration: number
}

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

export function clampPlaybackRate(rate?: number): number {
  if (rate === undefined || !Number.isFinite(rate)) return 1
  return Math.max(MIN_PLAYBACK_RATE, Math.min(MAX_PLAYBACK_RATE, rate))
}

export function clampSeekTarget(targetSec: number, mediaDurationSec?: number): number {
  const safe = Math.max(0, Number.isFinite(targetSec) ? targetSec : 0)
  if (mediaDurationSec !== undefined && Number.isFinite(mediaDurationSec) && mediaDurationSec > 0) {
    return Math.min(safe, Math.max(0, mediaDurationSec - 0.02))
  }
  return safe
}

/**
 * True when two adjacent keep clips touch continuously in the source media
 * so playback can keep the active video element running without seeking/swapping.
 */
export function isContiguousClip(prev: PlaybackSliceLike, next: PlaybackSliceLike): boolean {
  return Math.abs(next.srcIn - prev.srcOut) <= CONTIGUOUS_GAP_EPSILON_SEC
}

/**
 * Finds the next clip ahead of `currentIdx` that requires a non-contiguous video jump.
 * Contiguous runs play straight through on the active video, so we look ahead to preload
 * the next real cut instead of wasting a seek on a continuous boundary.
 */
export function findNextPreloadClip<T extends PlaybackSliceLike>(
  clips: readonly T[],
  currentIdx: number
): T | null {
  if (currentIdx < 0 || currentIdx >= clips.length - 1) return null
  let prev = clips[currentIdx]
  for (let i = currentIdx + 1; i < clips.length; i++) {
    const candidate = clips[i]
    if (!isContiguousClip(prev, candidate)) {
      return candidate
    }
    prev = candidate
  }
  return null
}

/**
 * How far before `srcOut` to switch clips so rAF ticks don't overshoot into deleted frames.
 * Scales with playbackRate so faster speeds still cut cleanly on the boundary.
 */
export function getSeamLeadSec(clipDuration: number, playbackRate = 1): number {
  const rate = clampPlaybackRate(playbackRate)
  const raw = Math.max(0.02, Math.min(0.12, 0.04 * rate))
  return Math.min(raw, Math.max(0.01, clipDuration / 3))
}

/**
 * How far before `srcOut` to start the short outgoing narration fade-out (de-click ramp).
 */
export function getNarrationFadeLeadSec(clipDuration: number, playbackRate = 1): number {
  const rate = clampPlaybackRate(playbackRate)
  const seamLead = getSeamLeadSec(clipDuration, rate)
  const fadeWindow = Math.min(0.09, Math.max(0.025, 0.03 * rate))
  return Math.min(seamLead + fadeWindow, Math.max(0.02, clipDuration / 2))
}

export function getEdlSignature(clips: readonly PlaybackSliceLike[]): string {
  return clips
    .map(
      (c) =>
        `${c.chapter.id}:${c.srcIn.toFixed(2)}:${c.srcOut.toFixed(2)}:${(c.chapter.speed ?? 1).toFixed(2)}:${c.chapter.audioSrc ?? ''}`
    )
    .join('|')
}

export type TimelineClockListener = (sec: number, force: boolean) => void

export interface TimelineClock {
  getTime: () => number
  setTime: (sec: number, opts?: { force?: boolean }) => void
  subscribe: (listener: TimelineClockListener) => () => void
  getSubscriberCount: () => number
}

/**
 * Lightweight external playback clock decoupling high-frequency rAF playhead updates
 * from React state/reconciliation so heavy workbench panels never re-render at 60fps.
 */
export function createTimelineClock(initialSec = 0): TimelineClock {
  let current = Number.isFinite(initialSec) && initialSec > 0 ? initialSec : 0
  let lastNotified = current
  const listeners = new Set<TimelineClockListener>()

  return {
    getTime: () => current,
    setTime: (sec: number, opts?: { force?: boolean }) => {
      const safe = Number.isFinite(sec) && sec > 0 ? sec : 0
      const force = Boolean(opts?.force)
      current = safe
      if (!force && Math.abs(safe - lastNotified) < 0.0005) {
        return
      }
      lastNotified = safe
      listeners.forEach((listener) => {
        listener(safe, force)
      })
    },
    subscribe: (listener: TimelineClockListener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSubscriberCount: () => listeners.size,
  }
}
