import * as React from 'react'
import {
  DEFAULT_DEMO_DURATION_SEC,
  getClipSpeed,
  getKeepClips,
  mapTimelineToSource,
  roundSec,
  type KeepClipSlice,
} from '@/lib/edl'
import { resolveMediaSrc } from '@/lib/media'
import {
  clampPlaybackRate,
  clampSeekTarget,
  clampUnit,
  createTimelineClock,
  findNextPreloadClip,
  getEdlSignature,
  getNarrationFadeLeadSec,
  getSeamLeadSec,
  isContiguousClip,
  type TimelineClock,
} from '@/lib/timelinePlayback'
import type { WorkbenchChapter } from '@/types/app'

export type MediaSlot = 'A' | 'B'

interface UseTimelinePlayerOptions {
  chapters: WorkbenchChapter[]
  videoSrc?: string
  initialSourceDurationSec?: number
  narrationVolume: number
  originalVolume: number
  originalMuted: boolean
  playbackRate?: number
  fullFidelity?: boolean
  onActiveClipChange?: (chapterId: string) => void
}

interface VideoPreloadState {
  slot: MediaSlot
  clipId: string
  srcIn: number
  ready: boolean
  error: boolean
  token: number
}

interface NarrationSlotState {
  src: string
  ready: boolean
  token: number
}

interface PendingSwapState {
  targetClipId: string
  targetSrcIn: number
  targetSlot: MediaSlot | null
  startedAt: number
  fallbackTried: boolean
}

const OTHER_SLOT: Record<MediaSlot, MediaSlot> = { A: 'B', B: 'A' }
const NARRATION_FADE_OUT_MS = 28
const NARRATION_FADE_IN_MS = 22
const SWAP_FALLBACK_TIMEOUT_MS = 2000
const UI_SYNC_INTERVAL_MS = 16
const PRELOAD_DEFER_MS = 20
const PRELOAD_SEEK_TOLERANCE_SEC = 0.2

export function useTimelinePlayer({
  chapters,
  videoSrc,
  initialSourceDurationSec,
  narrationVolume,
  originalVolume,
  originalMuted,
  playbackRate = 1,
  fullFidelity = false,
  onActiveClipChange,
}: UseTimelinePlayerOptions) {
  const videoARef = React.useRef<HTMLVideoElement | null>(null)
  const videoBRef = React.useRef<HTMLVideoElement | null>(null)
  const narrationARef = React.useRef<HTMLAudioElement | null>(null)
  const narrationBRef = React.useRef<HTMLAudioElement | null>(null)
  const auditionAudioRef = React.useRef<HTMLAudioElement | null>(null)

  const [isPlaying, setIsPlaying] = React.useState(false)
  const timelineClockRef = React.useRef<TimelineClock | null>(null)
  if (!timelineClockRef.current) {
    timelineClockRef.current = createTimelineClock(0)
  }
  const timelineClock = timelineClockRef.current
  const [sourceDurationSec, setSourceDurationSec] = React.useState(() =>
    initialSourceDurationSec && initialSourceDurationSec > 0
      ? roundSec(initialSourceDurationSec)
      : DEFAULT_DEMO_DURATION_SEC
  )
  const [activeVideoSlot, setActiveVideoSlot] = React.useState<MediaSlot>('A')
  const [activeClipId, setActiveClipId] = React.useState<string>(() => {
    const first = getKeepClips(chapters, fullFidelity, sourceDurationSec)[0]
    return first?.chapter.id ?? chapters[0]?.id ?? ''
  })
  const [auditioningChapterId, setAuditioningChapterId] = React.useState<string | null>(null)

  // Stable refs for rAF loop and async media event handlers
  const chaptersRef = React.useRef(chapters)
  chaptersRef.current = chapters
  const fullFidelityRef = React.useRef(fullFidelity)
  fullFidelityRef.current = fullFidelity
  const sourceDurationSecRef = React.useRef(sourceDurationSec)
  sourceDurationSecRef.current = sourceDurationSec
  const isPlayingRef = React.useRef(isPlaying)
  isPlayingRef.current = isPlaying
  const activeClipIdRef = React.useRef(activeClipId)
  activeClipIdRef.current = activeClipId
  const activeVideoSlotRef = React.useRef<MediaSlot>(activeVideoSlot)
  const activeNarrationSlotRef = React.useRef<MediaSlot>('A')
  const getTimelineSec = React.useCallback(() => timelineClock.getTime(), [timelineClock])
  const setTimelineClockImmediate = React.useCallback(
    (sec: number, force = true) => {
      timelineClock.setTime(sec, { force })
    },
    [timelineClock]
  )
  const narrationVolumeRef = React.useRef(narrationVolume)
  narrationVolumeRef.current = narrationVolume
  const originalVolumeRef = React.useRef(originalVolume)
  originalVolumeRef.current = originalVolume
  const originalMutedRef = React.useRef(originalMuted)
  originalMutedRef.current = originalMuted
  const playbackRateRef = React.useRef(clampPlaybackRate(playbackRate))
  playbackRateRef.current = clampPlaybackRate(playbackRate)
  const onActiveClipChangeRef = React.useRef(onActiveClipChange)
  onActiveClipChangeRef.current = onActiveClipChange

  const lastUiSyncRef = React.useRef(0)
  const seekingTargetRef = React.useRef<Record<MediaSlot, number | null>>({ A: null, B: null })
  const videoPreloadRef = React.useRef<VideoPreloadState | null>(null)
  const preloadTokenRef = React.useRef(0)
  const preloadTimerRef = React.useRef<number | null>(null)
  const pendingSwapRef = React.useRef<PendingSwapState | null>(null)
  const narrationStateRef = React.useRef<Record<MediaSlot, NarrationSlotState>>({
    A: { src: '', ready: false, token: 0 },
    B: { src: '', ready: false, token: 0 },
  })
  const narrationTokenRef = React.useRef(0)
  const narrationFadeRafRef = React.useRef<Record<MediaSlot, number>>({ A: 0, B: 0 })
  const narrationFadingOutForRef = React.useRef<string | null>(null)
  const edlSigRef = React.useRef<string>('')
  const mountedRef = React.useRef(true)

  const keepClips = React.useMemo(
    () => getKeepClips(chapters, fullFidelity, sourceDurationSec),
    [chapters, fullFidelity, sourceDurationSec]
  )
  const keptTotalSec = keepClips.length > 0 ? keepClips[keepClips.length - 1].timelineEnd : 0

  const getVideoEl = React.useCallback((slot: MediaSlot) => {
    return slot === 'A' ? videoARef.current : videoBRef.current
  }, [])

  const getNarrationEl = React.useCallback((slot: MediaSlot) => {
    return slot === 'A' ? narrationARef.current : narrationBRef.current
  }, [])

  const applyVideoStack = React.useCallback(
    (activeSlot: MediaSlot, showStandbyBehind = false) => {
      const standbySlot = OTHER_SLOT[activeSlot]
      const activeEl = getVideoEl(activeSlot)
      const standbyEl = getVideoEl(standbySlot)
      if (activeEl) {
        activeEl.style.zIndex = '2'
        activeEl.style.opacity = '1'
        activeEl.style.pointerEvents = 'auto'
        activeEl.setAttribute('aria-hidden', 'false')
      }
      if (standbyEl) {
        standbyEl.style.zIndex = '1'
        // Keep standby composited behind the opaque active frame so WebKit/Chromium finish decoding promptly.
        const activeHasFrame = activeEl ? activeEl.readyState >= 2 : false
        standbyEl.style.opacity = showStandbyBehind && activeHasFrame ? '1' : '0'
        standbyEl.style.pointerEvents = 'none'
        standbyEl.setAttribute('aria-hidden', 'true')
      }
    },
    [getVideoEl]
  )

  const enforceSingleVideoAudio = React.useCallback(
    (activeSlot: MediaSlot) => {
      const activeClip = chaptersRef.current.find((c) => c.id === activeClipIdRef.current)
      const clipSpeed = activeClip ? getClipSpeed(activeClip) : 1
      const effRate = clampPlaybackRate(playbackRateRef.current * clipSpeed)
      const activeEl = getVideoEl(activeSlot)
      const standbyEl = getVideoEl(OTHER_SLOT[activeSlot])
      if (activeEl) {
        activeEl.muted = originalMutedRef.current
        activeEl.volume = clampUnit(originalVolumeRef.current / 100)
        activeEl.playbackRate = effRate
      }
      if (standbyEl) {
        // Strictly guarantee only the active video slot can emit audio.
        standbyEl.muted = true
        standbyEl.volume = 0
        standbyEl.playbackRate = effRate
      }
    },
    [getVideoEl]
  )

  const cancelNarrationFade = React.useCallback((slot: MediaSlot) => {
    const id = narrationFadeRafRef.current[slot]
    if (id) {
      window.cancelAnimationFrame(id)
      narrationFadeRafRef.current[slot] = 0
    }
  }, [])

  const fadeNarrationVolume = React.useCallback(
    (slot: MediaSlot, from: number, to: number, durationMs: number, onDone?: () => void) => {
      cancelNarrationFade(slot)
      const el = getNarrationEl(slot)
      if (!el) {
        onDone?.()
        return
      }
      const safeFrom = clampUnit(from)
      const safeTo = clampUnit(to)
      if (durationMs <= 0 || Math.abs(safeTo - safeFrom) < 0.005) {
        el.volume = safeTo
        onDone?.()
        return
      }
      const startedAt = performance.now()
      el.volume = safeFrom
      const step = () => {
        if (!mountedRef.current) return
        const progress = Math.min(1, (performance.now() - startedAt) / durationMs)
        el.volume = clampUnit(safeFrom + (safeTo - safeFrom) * progress)
        if (progress >= 1) {
          narrationFadeRafRef.current[slot] = 0
          onDone?.()
          return
        }
        narrationFadeRafRef.current[slot] = window.requestAnimationFrame(step)
      }
      narrationFadeRafRef.current[slot] = window.requestAnimationFrame(step)
    },
    [cancelNarrationFade, getNarrationEl]
  )

  const pauseAllNarration = React.useCallback(
    (withFade = false) => {
      narrationFadingOutForRef.current = null
      ;(['A', 'B'] as const).forEach((slot) => {
        const el = getNarrationEl(slot)
        // Bump token so pending metadata/canplay callbacks never resume playback after pause.
        narrationStateRef.current[slot].token = ++narrationTokenRef.current
        if (!el) return
        if (withFade && !el.paused && el.volume > 0.01) {
          const from = el.volume
          fadeNarrationVolume(slot, from, 0, 18, () => {
            el.pause()
            el.volume = clampUnit(narrationVolumeRef.current / 100)
          })
        } else {
          cancelNarrationFade(slot)
          el.pause()
          el.volume = clampUnit(narrationVolumeRef.current / 100)
        }
      })
    },
    [cancelNarrationFade, fadeNarrationVolume, getNarrationEl]
  )

  const pauseAllVideos = React.useCallback(() => {
    videoARef.current?.pause()
    videoBRef.current?.pause()
    if (videoBRef.current) {
      videoBRef.current.muted = true
    }
    enforceSingleVideoAudio(activeVideoSlotRef.current)
  }, [enforceSingleVideoAudio])

  const clearPreloadTimer = React.useCallback(() => {
    if (preloadTimerRef.current !== null) {
      window.clearTimeout(preloadTimerRef.current)
      preloadTimerRef.current = null
    }
  }, [])

  const invalidateVideoPreload = React.useCallback(() => {
    clearPreloadTimer()
    preloadTokenRef.current += 1
    videoPreloadRef.current = null
  }, [clearPreloadTimer])

  const setActiveClipImmediate = React.useCallback((id: string) => {
    if (activeClipIdRef.current !== id) {
      activeClipIdRef.current = id
      setActiveClipId(id)
      onActiveClipChangeRef.current?.(id)
    }
  }, [])

  const seekSlotTo = React.useCallback(
    (slot: MediaSlot, targetSrcTime: number, force = false) => {
      const video = getVideoEl(slot)
      if (!video) return
      const safe = Math.max(0, targetSrcTime)
      if (video.readyState < 1) {
        seekingTargetRef.current[slot] = safe
        return
      }
      const clamped = clampSeekTarget(safe, video.duration)
      if (force || Math.abs(video.currentTime - clamped) > 0.04) {
        seekingTargetRef.current[slot] = clamped
        try {
          video.currentTime = clamped
        } catch {
          seekingTargetRef.current[slot] = null
        }
      }
    },
    [getVideoEl]
  )

  const preloadNarrationForSlot = React.useCallback(
    (slot: MediaSlot, audioSrc: string | undefined) => {
      const el = getNarrationEl(slot)
      if (!el) return
      if (!audioSrc) {
        el.pause()
        narrationStateRef.current[slot] = { src: '', ready: false, token: ++narrationTokenRef.current }
        return
      }
      const resolved = resolveMediaSrc(audioSrc)
      const st = narrationStateRef.current[slot]
      if (st.src === resolved) {
        // Keep cached element ready at currentTime=0 if idle.
        el.playbackRate = playbackRateRef.current
        if (el.paused && el.readyState >= 1 && el.currentTime > 0.05) {
          try {
            el.currentTime = 0
          } catch {
            // ignore
          }
        }
        return
      }
      const token = ++narrationTokenRef.current
      narrationStateRef.current[slot] = { src: resolved, ready: false, token }
      cancelNarrationFade(slot)
      el.pause()
      el.src = resolved
      el.preload = 'auto'
      el.playbackRate = playbackRateRef.current
      el.volume = 0
      const markReady = () => {
        if (narrationStateRef.current[slot].token !== token) return
        narrationStateRef.current[slot].ready = true
        if (el.paused && el.currentTime > 0.02) {
          try {
            el.currentTime = 0
          } catch {
            // ignore
          }
        }
      }
      el.addEventListener('canplay', markReady, { once: true })
      el.addEventListener('loadedmetadata', markReady, { once: true })
      el.load()
    },
    [cancelNarrationFade, getNarrationEl]
  )

  const prepareStandbyVideo = React.useCallback(
    (clip: KeepClipSlice | null) => {
      const standbySlot = OTHER_SLOT[activeVideoSlotRef.current]
      const standby = getVideoEl(standbySlot)
      if (!standby) return

      if (!clip) {
        invalidateVideoPreload()
        standby.pause()
        standby.muted = true
        applyVideoStack(activeVideoSlotRef.current, false)
        return
      }

      const existing = videoPreloadRef.current
      if (
        existing &&
        existing.slot === standbySlot &&
        existing.clipId === clip.chapter.id &&
        Math.abs(existing.srcIn - clip.srcIn) <= 0.01 &&
        !existing.error
      ) {
        applyVideoStack(activeVideoSlotRef.current, true)
        return
      }

      const token = ++preloadTokenRef.current
      videoPreloadRef.current = {
        slot: standbySlot,
        clipId: clip.chapter.id,
        srcIn: clip.srcIn,
        ready: false,
        error: false,
        token,
      }
      standby.pause()
      standby.muted = true
      standby.volume = 0
      standby.playbackRate = playbackRateRef.current
      applyVideoStack(activeVideoSlotRef.current, true)

      const startSeek = () => {
        const cur = videoPreloadRef.current
        if (!cur || cur.token !== token) return
        if (standby.readyState < 1) return
        const target = clampSeekTarget(clip.srcIn, standby.duration)

        const markReadyIfCurrent = () => {
          const st = videoPreloadRef.current
          if (!st || st.token !== token) return
          if (standby.readyState >= 2 && !standby.seeking) {
            st.ready = true
          }
        }

        if (
          Math.abs(standby.currentTime - target) <= 0.04 &&
          standby.readyState >= 2 &&
          !standby.seeking
        ) {
          cur.ready = true
          return
        }

        const onSeeked = () => {
          const st = videoPreloadRef.current
          if (!st || st.token !== token) return
          if (standby.readyState >= 2) {
            st.ready = true
            return
          }
          const onData = () => markReadyIfCurrent()
          standby.addEventListener('loadeddata', onData, { once: true })
          standby.addEventListener('canplay', onData, { once: true })
        }

        standby.addEventListener('seeked', onSeeked, { once: true })
        try {
          standby.currentTime = target
        } catch {
          const st = videoPreloadRef.current
          if (st && st.token === token) {
            st.error = true
          }
          standby.removeEventListener('seeked', onSeeked)
        }
      }

      if (standby.readyState < 1) {
        standby.addEventListener('loadedmetadata', startSeek, { once: true })
      } else {
        startSeek()
      }
    },
    [applyVideoStack, getVideoEl, invalidateVideoPreload]
  )

  const schedulePreloadsForClip = React.useCallback(
    (clips: readonly KeepClipSlice[], currentIdx: number, immediate = false) => {
      clearPreloadTimer()
      if (currentIdx < 0 || currentIdx >= clips.length) {
        prepareStandbyVideo(null)
        return
      }
      const nextVideoClip = findNextPreloadClip(clips, currentIdx)
      const nextAudioClip = clips[currentIdx + 1] ?? null
      const standbyAudioSlot = OTHER_SLOT[activeNarrationSlotRef.current]

      const run = () => {
        preloadTimerRef.current = null
        if (!mountedRef.current) return
        prepareStandbyVideo(nextVideoClip)
        preloadNarrationForSlot(standbyAudioSlot, nextAudioClip?.chapter.audioSrc)
      }

      if (immediate) {
        run()
      } else {
        preloadTimerRef.current = window.setTimeout(run, PRELOAD_DEFER_MS)
      }
    },
    [clearPreloadTimer, preloadNarrationForSlot, prepareStandbyVideo]
  )

  const syncNarrationForClip = React.useCallback(
    (
      audioSrc: string | undefined,
      offsetSec: number,
      shouldPlay: boolean,
      opts?: { crossfade?: boolean }
    ) => {
      const targetVol = clampUnit(narrationVolumeRef.current / 100)
      const curSlot = activeNarrationSlotRef.current
      const otherSlot = OTHER_SLOT[curSlot]
      const curEl = getNarrationEl(curSlot)
      const otherEl = getNarrationEl(otherSlot)
      if (!curEl) return

      narrationFadingOutForRef.current = null

      if (!audioSrc) {
        if (shouldPlay && !curEl.paused && curEl.volume > 0.01) {
          const from = curEl.volume
          fadeNarrationVolume(curSlot, from, 0, NARRATION_FADE_OUT_MS, () => {
            curEl.pause()
            curEl.volume = targetVol
          })
        } else {
          cancelNarrationFade(curSlot)
          curEl.pause()
        }
        narrationStateRef.current[curSlot].token = ++narrationTokenRef.current
        if (otherEl) {
          cancelNarrationFade(otherSlot)
          otherEl.pause()
        }
        return
      }

      const resolved = resolveMediaSrc(audioSrc)
      const curState = narrationStateRef.current[curSlot]
      const otherState = narrationStateRef.current[otherSlot]

      let chosenSlot: MediaSlot = curSlot
      let switchingSlot = false

      if (curState.src === resolved) {
        chosenSlot = curSlot
      } else if (otherEl && otherState.src === resolved) {
        // Hot swap directly onto the preloaded standby narration element.
        chosenSlot = otherSlot
        switchingSlot = true
      } else if (otherEl && opts?.crossfade && !curEl.paused) {
        // Load onto the standby slot so the outgoing narration can fade out without an abrupt click.
        chosenSlot = otherSlot
        switchingSlot = true
      }

      if (switchingSlot) {
        const outgoingSlot = curSlot
        const outgoingEl = curEl
        narrationStateRef.current[outgoingSlot].token = ++narrationTokenRef.current
        if (!outgoingEl.paused && outgoingEl.volume > 0.01 && targetVol > 0) {
          fadeNarrationVolume(outgoingSlot, outgoingEl.volume, 0, NARRATION_FADE_OUT_MS, () => {
            outgoingEl.pause()
            outgoingEl.volume = 0
          })
        } else {
          cancelNarrationFade(outgoingSlot)
          outgoingEl.pause()
          outgoingEl.volume = 0
        }
        activeNarrationSlotRef.current = chosenSlot
      } else if (otherEl && !otherEl.paused) {
        cancelNarrationFade(otherSlot)
        otherEl.pause()
        otherEl.volume = 0
      }

      const targetEl = getNarrationEl(chosenSlot)
      if (!targetEl) return
      const targetState = narrationStateRef.current[chosenSlot]
      const changed = targetState.src !== resolved
      const token = ++narrationTokenRef.current
      targetState.token = token
      targetEl.playbackRate = playbackRateRef.current

      if (changed) {
        targetState.src = resolved
        targetState.ready = false
        cancelNarrationFade(chosenSlot)
        targetEl.pause()
        targetEl.src = resolved
        targetEl.preload = 'auto'
        targetEl.load()
      }

      const safeOffset = Math.max(0, offsetSec)
      const applyAndStart = () => {
        if (!mountedRef.current || narrationStateRef.current[chosenSlot].token !== token) return
        if (Number.isFinite(targetEl.duration) && targetEl.duration > 0) {
          if (safeOffset >= targetEl.duration - 0.05) {
            targetEl.pause()
            return
          }
          if (Math.abs(targetEl.currentTime - safeOffset) > 0.2) {
            try {
              targetEl.currentTime = safeOffset
            } catch {
              // ignore transient seek error
            }
          }
        } else if (safeOffset > 0.05) {
          try {
            targetEl.currentTime = safeOffset
          } catch {
            // metadata not ready yet
          }
        }

        if (!shouldPlay) {
          cancelNarrationFade(chosenSlot)
          targetEl.pause()
          targetEl.volume = targetVol
          return
        }

        if (opts?.crossfade && targetVol > 0) {
          targetEl.volume = 0
          targetEl
            .play()
            .then(() => {
              if (!mountedRef.current || narrationStateRef.current[chosenSlot].token !== token) return
              fadeNarrationVolume(chosenSlot, 0, targetVol, NARRATION_FADE_IN_MS)
            })
            .catch(() => {})
        } else {
          cancelNarrationFade(chosenSlot)
          targetEl.volume = targetVol
          targetEl.play().catch(() => {})
        }
      }

      if (changed && targetEl.readyState < 1) {
        targetEl.addEventListener('loadedmetadata', applyAndStart, { once: true })
      } else {
        applyAndStart()
      }
    },
    [cancelNarrationFade, fadeNarrationVolume, getNarrationEl]
  )

  const performVideoSwap = React.useCallback(
    (nextClip: KeepClipSlice, nextClipIdx: number, clips: readonly KeepClipSlice[]) => {
      const oldSlot = activeVideoSlotRef.current
      const newSlot = OTHER_SLOT[oldSlot]
      const oldVideo = getVideoEl(oldSlot)
      const newVideo = getVideoEl(newSlot)
      if (!newVideo) return false

      // Immediately mute old slot so two videos can never overlap audio.
      if (oldVideo) {
        oldVideo.muted = true
        oldVideo.volume = 0
      }

      // Activate preloaded slot synchronously before React re-renders.
      const effRate = clampPlaybackRate(playbackRateRef.current * nextClip.speed)
      activeVideoSlotRef.current = newSlot
      newVideo.playbackRate = effRate
      newVideo.muted = originalMutedRef.current
      newVideo.volume = clampUnit(originalVolumeRef.current / 100)
      applyVideoStack(newSlot, false)
      setActiveVideoSlot(newSlot)

      if (newVideo.paused) {
        newVideo.play().catch(() => {})
      }
      if (oldVideo) {
        oldVideo.pause()
      }

      pendingSwapRef.current = null
      videoPreloadRef.current = null
      preloadTokenRef.current += 1

      setTimelineClockImmediate(nextClip.timelineStart, true)
      lastUiSyncRef.current = performance.now()
      setActiveClipImmediate(nextClip.chapter.id)
      syncNarrationForClip(nextClip.chapter.audioSrc, 0, true, { crossfade: true })
      schedulePreloadsForClip(clips, nextClipIdx, false)
      return true
    },
    [
      applyVideoStack,
      getVideoEl,
      schedulePreloadsForClip,
      setActiveClipImmediate,
      setTimelineClockImmediate,
      syncNarrationForClip,
    ]
  )

  const stopAudition = React.useCallback(() => {
    const aud = auditionAudioRef.current
    if (aud) {
      aud.pause()
      aud.currentTime = 0
    }
    setAuditioningChapterId(null)
  }, [])

  const pause = React.useCallback(() => {
    clearPreloadTimer()
    pendingSwapRef.current = null
    setIsPlaying(false)
    isPlayingRef.current = false
    pauseAllVideos()
    pauseAllNarration(true)
  }, [clearPreloadTimer, pauseAllNarration, pauseAllVideos])

  const auditionChapterAudio = React.useCallback(
    (chapter: WorkbenchChapter) => {
      if (!chapter.audioSrc) return
      if (auditioningChapterId === chapter.id) {
        stopAudition()
        return
      }
      if (isPlayingRef.current) {
        pause()
      }
      let aud = auditionAudioRef.current
      if (!aud) {
        aud = new Audio()
        auditionAudioRef.current = aud
      }
      aud.pause()
      aud.src = resolveMediaSrc(chapter.audioSrc)
      aud.volume = clampUnit(narrationVolumeRef.current / 100)
      aud.onended = () => setAuditioningChapterId(null)
      aud.onerror = () => setAuditioningChapterId(null)
      setAuditioningChapterId(chapter.id)
      aud.play().catch(() => setAuditioningChapterId(null))
    },
    [auditioningChapterId, pause, stopAudition]
  )

  // Public seek function (in composed timeline seconds)
  const seekToTimeline = React.useCallback(
    (sec: number, opts?: { keepPlaying?: boolean }) => {
      const clips = getKeepClips(
        chaptersRef.current,
        fullFidelityRef.current,
        sourceDurationSecRef.current
      )
      const hit = mapTimelineToSource(
        chaptersRef.current,
        sec,
        fullFidelityRef.current,
        sourceDurationSecRef.current
      )
      pendingSwapRef.current = null
      if (!hit) {
        setTimelineClockImmediate(0, true)
        pauseAllVideos()
        pauseAllNarration(false)
        prepareStandbyVideo(null)
        return
      }
      const nextComposed = roundSec(hit.clip.timelineStart + hit.offsetInClip)
      setTimelineClockImmediate(nextComposed, true)
      lastUiSyncRef.current = performance.now()
      setActiveClipImmediate(hit.clip.chapter.id)

      const activeSlot = activeVideoSlotRef.current
      seekSlotTo(activeSlot, hit.srcTime)
      enforceSingleVideoAudio(activeSlot)
      const shouldPlay = opts?.keepPlaying ?? isPlayingRef.current
      const activeVideo = getVideoEl(activeSlot)
      if (activeVideo) {
        if (shouldPlay) {
          activeVideo.play().catch(() => {})
        } else {
          activeVideo.pause()
        }
      }
      syncNarrationForClip(hit.clip.chapter.audioSrc, hit.offsetInClip, shouldPlay, {
        crossfade: false,
      })
      schedulePreloadsForClip(clips, hit.clip.index, false)
    },
    [
      enforceSingleVideoAudio,
      getVideoEl,
      pauseAllNarration,
      pauseAllVideos,
      prepareStandbyVideo,
      schedulePreloadsForClip,
      seekSlotTo,
      setActiveClipImmediate,
      setTimelineClockImmediate,
      syncNarrationForClip,
    ]
  )

  const jumpToChapter = React.useCallback(
    (chapterId: string) => {
      const clips = getKeepClips(
        chaptersRef.current,
        fullFidelityRef.current,
        sourceDurationSecRef.current
      )
      const clip = clips.find((c) => c.chapter.id === chapterId)
      if (clip) {
        seekToTimeline(clip.timelineStart)
      } else {
        // Chapter is deleted: preview its source frame silently without moving composed timeline
        const raw = chaptersRef.current.find((c) => c.id === chapterId)
        if (raw) {
          pendingSwapRef.current = null
          clearPreloadTimer()
          setIsPlaying(false)
          isPlayingRef.current = false
          pauseAllVideos()
          pauseAllNarration(false)
          setActiveClipImmediate(raw.id)
          seekSlotTo(activeVideoSlotRef.current, raw.srcIn)
        }
      }
    },
    [
      clearPreloadTimer,
      pauseAllNarration,
      pauseAllVideos,
      seekSlotTo,
      seekToTimeline,
      setActiveClipImmediate,
    ]
  )

  const togglePlay = React.useCallback(() => {
    stopAudition()
    const clips = getKeepClips(
      chaptersRef.current,
      fullFidelityRef.current,
      sourceDurationSecRef.current
    )
    if (clips.length === 0) return

    if (isPlayingRef.current) {
      pause()
      return
    }

    const total = clips[clips.length - 1].timelineEnd
    let startSec = getTimelineSec()
    if (startSec >= total - 0.08) {
      startSec = 0
    }
    const hit = mapTimelineToSource(
      chaptersRef.current,
      startSec,
      fullFidelityRef.current,
      sourceDurationSecRef.current
    )
    if (!hit) return

    pendingSwapRef.current = null
    const startComposed = roundSec(hit.clip.timelineStart + hit.offsetInClip)
    setTimelineClockImmediate(startComposed, true)
    lastUiSyncRef.current = performance.now()
    setActiveClipImmediate(hit.clip.chapter.id)

    const activeSlot = activeVideoSlotRef.current
    const activeVideo = getVideoEl(activeSlot)
    const standbyVideo = getVideoEl(OTHER_SLOT[activeSlot])
    if (standbyVideo) {
      standbyVideo.pause()
      standbyVideo.muted = true
    }
    seekSlotTo(activeSlot, hit.srcTime)
    enforceSingleVideoAudio(activeSlot)
    applyVideoStack(activeSlot, false)

    setIsPlaying(true)
    isPlayingRef.current = true
    if (activeVideo) {
      activeVideo.play().catch(() => {
        setIsPlaying(false)
        isPlayingRef.current = false
      })
    }
    syncNarrationForClip(hit.clip.chapter.audioSrc, hit.offsetInClip, true, { crossfade: false })
    schedulePreloadsForClip(clips, hit.clip.index, false)
  }, [
    applyVideoStack,
    enforceSingleVideoAudio,
    getTimelineSec,
    getVideoEl,
    pause,
    schedulePreloadsForClip,
    seekSlotTo,
    setActiveClipImmediate,
    setTimelineClockImmediate,
    stopAudition,
    syncNarrationForClip,
  ])

  // Sync volumes and playbackRate to actual HTMLMediaElement instances
  React.useEffect(() => {
    enforceSingleVideoAudio(activeVideoSlotRef.current)
  }, [enforceSingleVideoAudio, originalMuted, originalVolume, playbackRate, activeVideoSlot, activeClipId, chapters])

  // Reset source duration, preloads, narration cache, and active slot cleanly when switching material videoSrc
  const prevVideoSrcRef = React.useRef<string | undefined>(videoSrc)
  React.useEffect(() => {
    if (initialSourceDurationSec && initialSourceDurationSec > 0) {
      setSourceDurationSec(roundSec(initialSourceDurationSec))
    }
    if (prevVideoSrcRef.current === videoSrc) return
    prevVideoSrcRef.current = videoSrc
    invalidateVideoPreload()
    pendingSwapRef.current = null
    edlSigRef.current = ''
    seekingTargetRef.current = { A: null, B: null }
    narrationStateRef.current = {
      A: { src: '', ready: false, token: ++narrationTokenRef.current },
      B: { src: '', ready: false, token: ++narrationTokenRef.current },
    }
    activeNarrationSlotRef.current = 'A'
    activeVideoSlotRef.current = 'A'
    setActiveVideoSlot('A')
    setIsPlaying(false)
    isPlayingRef.current = false
    setTimelineClockImmediate(0, true)
    stopAudition()
    pauseAllVideos()
    pauseAllNarration(false)
    ;(['A', 'B'] as const).forEach((slot) => {
      const v = getVideoEl(slot)
      if (v && videoSrc) {
        try {
          v.load()
        } catch {
          // ignore transient load error
        }
      }
      const n = getNarrationEl(slot)
      if (n) {
        try {
          n.removeAttribute('src')
          n.load()
        } catch {
          // ignore
        }
      }
    })
    applyVideoStack('A', false)
    if (!initialSourceDurationSec || initialSourceDurationSec <= 0) {
      setSourceDurationSec(DEFAULT_DEMO_DURATION_SEC)
    }
  }, [
    applyVideoStack,
    getNarrationEl,
    getVideoEl,
    initialSourceDurationSec,
    invalidateVideoPreload,
    pauseAllNarration,
    pauseAllVideos,
    setTimelineClockImmediate,
    stopAudition,
    videoSrc,
  ])

  React.useEffect(() => {
    const rate = clampPlaybackRate(playbackRate)
    const targetVol = clampUnit(narrationVolume / 100)
    const activeSlot = activeNarrationSlotRef.current
    const activeEl = getNarrationEl(activeSlot)
    const standbyEl = getNarrationEl(OTHER_SLOT[activeSlot])
    if (activeEl) {
      activeEl.playbackRate = rate
      if (!narrationFadeRafRef.current[activeSlot]) {
        activeEl.volume = targetVol
      }
    }
    if (standbyEl) {
      standbyEl.playbackRate = rate
    }
  }, [getNarrationEl, narrationVolume, playbackRate])

  // Handle loadedmetadata / seeked on both video slots
  React.useEffect(() => {
    const cleanups: Array<() => void> = []

    ;(['A', 'B'] as const).forEach((slot) => {
      const video = getVideoEl(slot)
      if (!video) return

      const handleLoadedMetadata = () => {
        if (Number.isFinite(video.duration) && video.duration > 0) {
          setSourceDurationSec(roundSec(video.duration))
        }
        const pending = seekingTargetRef.current[slot]
        if (pending !== null) {
          seekingTargetRef.current[slot] = null
          try {
            video.currentTime = clampSeekTarget(pending, video.duration)
          } catch {
            // ignore
          }
          return
        }
        if (slot === activeVideoSlotRef.current) {
          const hit = mapTimelineToSource(
            chaptersRef.current,
            getTimelineSec(),
            fullFidelityRef.current,
            sourceDurationSecRef.current
          )
          if (hit && Math.abs(video.currentTime - hit.srcTime) > 0.1) {
            try {
              video.currentTime = clampSeekTarget(hit.srcTime, video.duration)
            } catch {
              // ignore
            }
          }
        }
      }

      const handleLoadedData = () => {
        if (slot === activeVideoSlotRef.current && videoPreloadRef.current) {
          applyVideoStack(activeVideoSlotRef.current, true)
        }
      }

      const handleSeeked = () => {
        seekingTargetRef.current[slot] = null
        const preload = videoPreloadRef.current
        if (preload && preload.slot === slot && video.readyState >= 2) {
          preload.ready = true
        }
      }

      video.addEventListener('loadedmetadata', handleLoadedMetadata)
      video.addEventListener('loadeddata', handleLoadedData)
      video.addEventListener('seeked', handleSeeked)
      if (video.readyState >= 1) {
        handleLoadedMetadata()
      }
      cleanups.push(() => {
        video.removeEventListener('loadedmetadata', handleLoadedMetadata)
        video.removeEventListener('loadeddata', handleLoadedData)
        video.removeEventListener('seeked', handleSeeked)
      })
    })

    applyVideoStack(activeVideoSlotRef.current, false)
    enforceSingleVideoAudio(activeVideoSlotRef.current)

    return () => {
      cleanups.forEach((fn) => fn())
    }
  }, [applyVideoStack, enforceSingleVideoAudio, getTimelineSec, getVideoEl])

  // React to EDL edits (delete / reorder / trim / split / voice regenerate)
  React.useEffect(() => {
    const nextSig = getEdlSignature(keepClips)
    const prevSig = edlSigRef.current
    edlSigRef.current = nextSig

    if (keepClips.length === 0) {
      pendingSwapRef.current = null
      invalidateVideoPreload()
      setIsPlaying(false)
      isPlayingRef.current = false
      pauseAllVideos()
      pauseAllNarration(false)
      setTimelineClockImmediate(0, true)
      return
    }

    const maxEnd = keepClips[keepClips.length - 1].timelineEnd
    if (getTimelineSec() > maxEnd) {
      seekToTimeline(Math.max(0, maxEnd - 0.05), { keepPlaying: false })
      setIsPlaying(false)
      isPlayingRef.current = false
      return
    }

    if (prevSig && prevSig !== nextSig) {
      pendingSwapRef.current = null
      const curIdx = keepClips.findIndex((c) => c.chapter.id === activeClipIdRef.current)
      if (curIdx === -1) {
        // Active clip was deleted or replaced: reposition smoothly to the clip at the current timeline time.
        const hit = mapTimelineToSource(
          chaptersRef.current,
          getTimelineSec(),
          fullFidelityRef.current,
          sourceDurationSecRef.current
        )
        if (hit) {
          setActiveClipImmediate(hit.clip.chapter.id)
          if (isPlayingRef.current) {
            seekSlotTo(activeVideoSlotRef.current, hit.srcTime)
            syncNarrationForClip(hit.clip.chapter.audioSrc, hit.offsetInClip, true, {
              crossfade: true,
            })
            schedulePreloadsForClip(keepClips, hit.clip.index, true)
          } else {
            seekSlotTo(activeVideoSlotRef.current, hit.srcTime)
            schedulePreloadsForClip(keepClips, hit.clip.index, false)
          }
        }
      } else {
        const curClip = keepClips[curIdx]
        const activeVideo = getVideoEl(activeVideoSlotRef.current)
        if (
          activeVideo &&
          activeVideo.readyState >= 1 &&
          (activeVideo.currentTime < curClip.srcIn - 0.1 ||
            activeVideo.currentTime > curClip.srcOut + 0.05)
        ) {
          const target = Math.max(curClip.srcIn, Math.min(curClip.srcOut - 0.05, activeVideo.currentTime))
          seekSlotTo(activeVideoSlotRef.current, target)
        }
        // Invalidate & re-preload next clip after reorder/trim/delete/audio change.
        invalidateVideoPreload()
        schedulePreloadsForClip(keepClips, curIdx, isPlayingRef.current)
      }
    } else if (!prevSig) {
      // Initial mount or recovery from empty EDL: align active clip/frame to timelineSec and warm up standby.
      const hit = mapTimelineToSource(
        chaptersRef.current,
        getTimelineSec(),
        fullFidelityRef.current,
        sourceDurationSecRef.current
      )
      if (hit) {
        setActiveClipImmediate(hit.clip.chapter.id)
        const activeVideo = getVideoEl(activeVideoSlotRef.current)
        if (activeVideo && activeVideo.readyState >= 1 && Math.abs(activeVideo.currentTime - hit.srcTime) > 0.1) {
          seekSlotTo(activeVideoSlotRef.current, hit.srcTime)
        }
        schedulePreloadsForClip(keepClips, hit.clip.index, false)
      }
    }
  }, [
    getTimelineSec,
    getVideoEl,
    invalidateVideoPreload,
    keepClips,
    pauseAllNarration,
    pauseAllVideos,
    schedulePreloadsForClip,
    seekSlotTo,
    seekToTimeline,
    setActiveClipImmediate,
    setTimelineClockImmediate,
    syncNarrationForClip,
  ])

  // High-precision rAF EDL playback engine with dual-video zero-black-frame seam switching
  React.useEffect(() => {
    if (!isPlaying) return
    let rafId = 0

    const tick = (now: number) => {
      const activeSlot = activeVideoSlotRef.current
      const video = getVideoEl(activeSlot)
      const clips = getKeepClips(
        chaptersRef.current,
        fullFidelityRef.current,
        sourceDurationSecRef.current
      )
      if (!video || clips.length === 0) {
        setIsPlaying(false)
        isPlayingRef.current = false
        return
      }

      const rate = playbackRateRef.current
      const hasDualVideo = Boolean(videoARef.current && videoBRef.current)

      // Finish waiting on a pending seam swap while holding the outgoing frame visibly.
      const pendingSwap = pendingSwapRef.current
      if (pendingSwap) {
        const nextIdx = clips.findIndex((c) => c.chapter.id === pendingSwap.targetClipId)
        if (nextIdx === -1) {
          pendingSwapRef.current = null
        } else {
          const nextClip = clips[nextIdx]
          const standbySlot = pendingSwap.targetSlot
          const standby = standbySlot ? getVideoEl(standbySlot) : null
          const preload = videoPreloadRef.current
          const standbyReady =
            Boolean(standby) &&
            standby!.readyState >= 2 &&
            !standby!.seeking &&
            ((preload &&
              preload.slot === standbySlot &&
              preload.clipId === nextClip.chapter.id &&
              preload.ready) ||
              Math.abs(standby!.currentTime - nextClip.srcIn) <= PRELOAD_SEEK_TOLERANCE_SEC)

          if (standbyReady) {
            performVideoSwap(nextClip, nextIdx, clips)
            rafId = window.requestAnimationFrame(tick)
            return
          }

          // Fallback to single-video seek if standby errored or stalled beyond timeout.
          const timedOut = performance.now() - pendingSwap.startedAt > SWAP_FALLBACK_TIMEOUT_MS
          if (
            !pendingSwap.fallbackTried &&
            (!hasDualVideo || preload?.error || timedOut)
          ) {
            pendingSwap.fallbackTried = true
            pendingSwapRef.current = null
            setActiveClipImmediate(nextClip.chapter.id)
            setTimelineClockImmediate(nextClip.timelineStart, true)
            lastUiSyncRef.current = now
            seekSlotTo(activeSlot, nextClip.srcIn, true)
            syncNarrationForClip(nextClip.chapter.audioSrc, 0, true, { crossfade: true })
            if (video.paused) {
              video.play().catch(() => {})
            }
            schedulePreloadsForClip(clips, nextIdx, false)
          }

          rafId = window.requestAnimationFrame(tick)
          return
        }
      }

      // Skip frame while active video is actively seeking (single-video fallback / manual scrub)
      if (!video.seeking) {
        let clipIdx = clips.findIndex((c) => c.chapter.id === activeClipIdRef.current)
        if (clipIdx === -1) {
          clipIdx = 0
        }
        const clip = clips[clipIdx]
        const nextClip = clips[clipIdx + 1] ?? null
        const effRate = clampPlaybackRate(rate * clip.speed)
        if (Math.abs(video.playbackRate - effRate) > 0.01) {
          video.playbackRate = effRate
        }
        const curSrc = video.currentTime
        const seamLead = getSeamLeadSec(clip.rawDuration, effRate)
        const fadeLead = getNarrationFadeLeadSec(clip.rawDuration, effRate)

        // Ensure standby preload stays aligned if needed (e.g. after rapid transitions).
        if (hasDualVideo) {
          const preloadTarget = findNextPreloadClip(clips, clipIdx)
          const curPreload = videoPreloadRef.current
          if (
            preloadTarget &&
            (!curPreload ||
              curPreload.slot !== OTHER_SLOT[activeSlot] ||
              curPreload.clipId !== preloadTarget.chapter.id ||
              Math.abs(curPreload.srcIn - preloadTarget.srcIn) > 0.01)
          ) {
            prepareStandbyVideo(preloadTarget)
          }
        }

        // Pre-seam de-click fade-out on outgoing narration before cutting mid-speech.
        if (
          nextClip &&
          curSrc >= clip.srcOut - fadeLead &&
          curSrc < clip.srcOut - seamLead &&
          narrationFadingOutForRef.current !== clip.chapter.id
        ) {
          narrationFadingOutForRef.current = clip.chapter.id
          const nSlot = activeNarrationSlotRef.current
          const nEl = getNarrationEl(nSlot)
          if (nEl && !nEl.paused && nEl.volume > 0.01) {
            fadeNarrationVolume(nSlot, nEl.volume, 0, NARRATION_FADE_OUT_MS)
          }
        }

        if (curSrc < clip.srcIn - 0.25) {
          seekSlotTo(activeSlot, clip.srcIn)
          syncNarrationForClip(clip.chapter.audioSrc, 0, true, { crossfade: false })
        } else if (curSrc >= clip.srcOut - seamLead || video.ended) {
          if (nextClip) {
            // Contiguous clip: keep active video playing uninterrupted with zero seek or frame drop!
            if (isContiguousClip(clip, nextClip) && !video.ended) {
              const offset = Math.max(
                0,
                Math.min(nextClip.duration, (curSrc - nextClip.srcIn) / nextClip.speed)
              )
              const composed = roundSec(nextClip.timelineStart + offset)
              setActiveClipImmediate(nextClip.chapter.id)
              video.playbackRate = clampPlaybackRate(rate * nextClip.speed)
              setTimelineClockImmediate(composed, true)
              lastUiSyncRef.current = now
              syncNarrationForClip(nextClip.chapter.audioSrc, offset, true, { crossfade: true })
              schedulePreloadsForClip(clips, clipIdx + 1, false)
            } else if (hasDualVideo) {
              const standbySlot = OTHER_SLOT[activeSlot]
              const standby = getVideoEl(standbySlot)
              const preload = videoPreloadRef.current
              const target = clampSeekTarget(
                nextClip.srcIn,
                standby && Number.isFinite(standby.duration) ? standby.duration : undefined
              )
              const standbyMatches =
                Boolean(standby) &&
                Boolean(preload) &&
                preload!.slot === standbySlot &&
                preload!.clipId === nextClip.chapter.id &&
                !preload!.error
              const standbyReady =
                standbyMatches &&
                standby!.readyState >= 2 &&
                !standby!.seeking &&
                (preload!.ready || Math.abs(standby!.currentTime - target) <= PRELOAD_SEEK_TOLERANCE_SEC)

              if (standbyReady) {
                performVideoSwap(nextClip, clipIdx + 1, clips)
              } else {
                // Hold the outgoing last frame visibly (no black frame / no overshoot) until standby decodes.
                video.pause()
                if (!standbyMatches) {
                  prepareStandbyVideo(nextClip)
                }
                pendingSwapRef.current = {
                  targetClipId: nextClip.chapter.id,
                  targetSrcIn: nextClip.srcIn,
                  targetSlot: standbySlot,
                  startedAt: performance.now(),
                  fallbackTried: false,
                }
              }
            } else {
              // Single-video fallback: hold frame during seek and jump straight to nextClip.srcIn.
              setActiveClipImmediate(nextClip.chapter.id)
              setTimelineClockImmediate(nextClip.timelineStart, true)
              lastUiSyncRef.current = now
              seekSlotTo(activeSlot, nextClip.srcIn, true)
              syncNarrationForClip(nextClip.chapter.audioSrc, 0, true, { crossfade: true })
              if (video.paused) {
                video.play().catch(() => {})
              }
            }
          } else {
            // Reached end of composed timeline: stop BOTH videos and BOTH narration audios cleanly.
            clearPreloadTimer()
            pendingSwapRef.current = null
            pauseAllVideos()
            pauseAllNarration(true)
            setIsPlaying(false)
            isPlayingRef.current = false
            setTimelineClockImmediate(clip.timelineEnd, true)
            return
          }
        } else {
          const offset = Math.max(0, Math.min(clip.duration, (curSrc - clip.srcIn) / clip.speed))
          const composed = roundSec(clip.timelineStart + offset)
          if (now - lastUiSyncRef.current >= UI_SYNC_INTERVAL_MS) {
            lastUiSyncRef.current = now
            timelineClock.setTime(composed)
          }
        }
      }

      rafId = window.requestAnimationFrame(tick)
    }

    rafId = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(rafId)
  }, [
    clearPreloadTimer,
    fadeNarrationVolume,
    getNarrationEl,
    getVideoEl,
    isPlaying,
    pauseAllNarration,
    pauseAllVideos,
    performVideoSwap,
    prepareStandbyVideo,
    schedulePreloadsForClip,
    seekSlotTo,
    setActiveClipImmediate,
    setTimelineClockImmediate,
    syncNarrationForClip,
    timelineClock,
  ])

  // Cleanup all media handles, timers, and fade loops on unmount
  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      // Reset EDL signature so React 19 StrictMode remount re-schedules initial preloads cleanly.
      edlSigRef.current = ''
      clearPreloadTimer()
      preloadTokenRef.current += 1
      narrationTokenRef.current += 1
      cancelNarrationFade('A')
      cancelNarrationFade('B')
      videoARef.current?.pause()
      videoBRef.current?.pause()
      narrationARef.current?.pause()
      narrationBRef.current?.pause()
      auditionAudioRef.current?.pause()
    }
  }, [cancelNarrationFade, clearPreloadTimer])

  return {
    videoRef: videoARef,
    videoBRef,
    activeVideoSlot,
    narrationRef: narrationARef,
    narrationBRef,
    isPlaying,
    timelineClock,
    getTimelineSec,
    sourceDurationSec,
    keptTotalSec,
    keepClips,
    activeClipId,
    auditioningChapterId,
    togglePlay,
    pause,
    seekToTimeline,
    jumpToChapter,
    auditionChapterAudio,
    stopAudition,
  }
}
