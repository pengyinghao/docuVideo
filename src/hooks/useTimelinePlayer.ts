import * as React from 'react'
import {
  DEFAULT_DEMO_DURATION_SEC,
  getKeepClips,
  mapTimelineToSource,
  roundSec,
} from '@/lib/edl'
import { resolveMediaSrc } from '@/lib/media'
import type { WorkbenchChapter } from '@/types/app'

interface UseTimelinePlayerOptions {
  chapters: WorkbenchChapter[]
  narrationVolume: number
  originalVolume: number
  originalMuted: boolean
  onActiveClipChange?: (chapterId: string) => void
}

export function useTimelinePlayer({
  chapters,
  narrationVolume,
  originalVolume,
  originalMuted,
  onActiveClipChange,
}: UseTimelinePlayerOptions) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null)
  const narrationRef = React.useRef<HTMLAudioElement | null>(null)
  const auditionAudioRef = React.useRef<HTMLAudioElement | null>(null)

  const [isPlaying, setIsPlaying] = React.useState(false)
  const [timelineSec, setTimelineSec] = React.useState(0)
  const [sourceDurationSec, setSourceDurationSec] = React.useState(DEFAULT_DEMO_DURATION_SEC)
  const [activeClipId, setActiveClipId] = React.useState<string>(() => {
    const first = getKeepClips(chapters)[0]
    return first?.chapter.id ?? chapters[0]?.id ?? ''
  })
  const [auditioningChapterId, setAuditioningChapterId] = React.useState<string | null>(null)

  // Stable refs for rAF loop so we never miss EDL updates or trigger stale closures
  const chaptersRef = React.useRef(chapters)
  chaptersRef.current = chapters
  const isPlayingRef = React.useRef(isPlaying)
  isPlayingRef.current = isPlaying
  const activeClipIdRef = React.useRef(activeClipId)
  activeClipIdRef.current = activeClipId
  const timelineSecRef = React.useRef(timelineSec)
  timelineSecRef.current = timelineSec
  const lastUiSyncRef = React.useRef(0)
  const seekingTargetRef = React.useRef<number | null>(null)
  const currentNarrationSrcRef = React.useRef<string>('')
  const onActiveClipChangeRef = React.useRef(onActiveClipChange)
  onActiveClipChangeRef.current = onActiveClipChange

  const keepClips = React.useMemo(() => getKeepClips(chapters), [chapters])
  const keptTotalSec = keepClips.length > 0 ? keepClips[keepClips.length - 1].timelineEnd : 0

  // Sync volumes to actual HTMLMediaElement instances
  React.useEffect(() => {
    const video = videoRef.current
    if (!video) return
    video.muted = originalMuted
    video.volume = Math.max(0, Math.min(1, originalVolume / 100))
  }, [originalMuted, originalVolume])

  React.useEffect(() => {
    const audio = narrationRef.current
    if (!audio) return
    audio.volume = Math.max(0, Math.min(1, narrationVolume / 100))
  }, [narrationVolume])

  const syncNarrationForClip = React.useCallback(
    (audioSrc: string | undefined, offsetSec: number, shouldPlay: boolean) => {
      const audio = narrationRef.current
      if (!audio) return
      if (!audioSrc) {
        audio.pause()
        currentNarrationSrcRef.current = ''
        return
      }
      const resolved = resolveMediaSrc(audioSrc)
      const changed = currentNarrationSrcRef.current !== resolved
      if (changed) {
        audio.src = resolved
        currentNarrationSrcRef.current = resolved
        audio.load()
      }
      const safeOffset = Math.max(0, offsetSec)
      const applyTime = () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          if (safeOffset >= audio.duration - 0.05) {
            audio.pause()
            return
          }
          if (Math.abs(audio.currentTime - safeOffset) > 0.25) {
            audio.currentTime = safeOffset
          }
        } else if (safeOffset > 0.1) {
          try {
            audio.currentTime = safeOffset
          } catch {
            // metadata not ready yet
          }
        }
        if (shouldPlay) {
          audio.play().catch(() => {})
        } else {
          audio.pause()
        }
      }
      if (changed && audio.readyState < 1) {
        audio.addEventListener('loadedmetadata', applyTime, { once: true })
      } else {
        applyTime()
      }
    },
    []
  )

  const setActiveClipImmediate = React.useCallback((id: string) => {
    if (activeClipIdRef.current !== id) {
      activeClipIdRef.current = id
      setActiveClipId(id)
      onActiveClipChangeRef.current?.(id)
    }
  }, [])

  const seekVideoTo = React.useCallback((targetSrcTime: number) => {
    const video = videoRef.current
    if (!video) return
    const safe = Math.max(0, targetSrcTime)
    if (video.readyState < 1) {
      seekingTargetRef.current = safe
      return
    }
    const max = Number.isFinite(video.duration) ? Math.max(0, video.duration - 0.04) : safe
    const clamped = Math.min(safe, max)
    if (Math.abs(video.currentTime - clamped) > 0.04) {
      seekingTargetRef.current = clamped
      try {
        video.currentTime = clamped
      } catch {
        seekingTargetRef.current = null
      }
    }
  }, [])

  const stopAudition = React.useCallback(() => {
    const aud = auditionAudioRef.current
    if (aud) {
      aud.pause()
      aud.currentTime = 0
    }
    setAuditioningChapterId(null)
  }, [])

  const auditionChapterAudio = React.useCallback(
    (chapter: WorkbenchChapter) => {
      if (!chapter.audioSrc) return
      if (auditioningChapterId === chapter.id) {
        stopAudition()
        return
      }
      // Pause main playback so audio doesn't clash
      if (isPlayingRef.current) {
        setIsPlaying(false)
        videoRef.current?.pause()
        narrationRef.current?.pause()
      }
      let aud = auditionAudioRef.current
      if (!aud) {
        aud = new Audio()
        auditionAudioRef.current = aud
      }
      aud.pause()
      aud.src = resolveMediaSrc(chapter.audioSrc)
      aud.volume = Math.max(0, Math.min(1, narrationVolume / 100))
      aud.onended = () => setAuditioningChapterId(null)
      aud.onerror = () => setAuditioningChapterId(null)
      setAuditioningChapterId(chapter.id)
      aud.play().catch(() => setAuditioningChapterId(null))
    },
    [auditioningChapterId, narrationVolume, stopAudition]
  )

  // Public seek function (in composed timeline seconds)
  const seekToTimeline = React.useCallback(
    (sec: number, opts?: { keepPlaying?: boolean }) => {
      const hit = mapTimelineToSource(chaptersRef.current, sec)
      if (!hit) {
        setTimelineSec(0)
        timelineSecRef.current = 0
        return
      }
      const nextComposed = roundSec(hit.clip.timelineStart + hit.offsetInClip)
      setTimelineSec(nextComposed)
      timelineSecRef.current = nextComposed
      setActiveClipImmediate(hit.clip.chapter.id)
      seekVideoTo(hit.srcTime)
      const shouldPlay = opts?.keepPlaying ?? isPlayingRef.current
      syncNarrationForClip(hit.clip.chapter.audioSrc, hit.offsetInClip, shouldPlay)
    },
    [seekVideoTo, setActiveClipImmediate, syncNarrationForClip]
  )

  const jumpToChapter = React.useCallback(
    (chapterId: string) => {
      const clips = getKeepClips(chaptersRef.current)
      const clip = clips.find((c) => c.chapter.id === chapterId)
      if (clip) {
        seekToTimeline(clip.timelineStart)
      } else {
        // Chapter is deleted: preview its source frame silently without moving composed timeline
        const raw = chaptersRef.current.find((c) => c.id === chapterId)
        if (raw) {
          setIsPlaying(false)
          videoRef.current?.pause()
          narrationRef.current?.pause()
          setActiveClipImmediate(raw.id)
          seekVideoTo(raw.srcIn)
        }
      }
    },
    [seekToTimeline, seekVideoTo, setActiveClipImmediate]
  )

  const togglePlay = React.useCallback(() => {
    stopAudition()
    const clips = getKeepClips(chaptersRef.current)
    if (clips.length === 0) return

    if (isPlayingRef.current) {
      setIsPlaying(false)
      videoRef.current?.pause()
      narrationRef.current?.pause()
      return
    }

    const total = clips[clips.length - 1].timelineEnd
    let startSec = timelineSecRef.current
    if (startSec >= total - 0.08) {
      startSec = 0
    }
    const hit = mapTimelineToSource(chaptersRef.current, startSec)
    if (!hit) return

    setTimelineSec(roundSec(hit.clip.timelineStart + hit.offsetInClip))
    timelineSecRef.current = roundSec(hit.clip.timelineStart + hit.offsetInClip)
    setActiveClipImmediate(hit.clip.chapter.id)
    seekVideoTo(hit.srcTime)

    setIsPlaying(true)
    const video = videoRef.current
    if (video) {
      video.play().catch(() => {
        setIsPlaying(false)
      })
    }
    syncNarrationForClip(hit.clip.chapter.audioSrc, hit.offsetInClip, true)
  }, [seekVideoTo, setActiveClipImmediate, stopAudition, syncNarrationForClip])

  const pause = React.useCallback(() => {
    setIsPlaying(false)
    videoRef.current?.pause()
    narrationRef.current?.pause()
  }, [])

  // Handle video loaded metadata and seeked completion
  React.useEffect(() => {
    const video = videoRef.current
    if (!video) return

    const handleLoadedMetadata = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        setSourceDurationSec(roundSec(video.duration))
      }
      if (seekingTargetRef.current !== null) {
        const target = seekingTargetRef.current
        seekingTargetRef.current = null
        video.currentTime = Math.min(target, Math.max(0, video.duration - 0.04))
      } else {
        const hit = mapTimelineToSource(chaptersRef.current, timelineSecRef.current)
        if (hit && Math.abs(video.currentTime - hit.srcTime) > 0.1) {
          video.currentTime = hit.srcTime
        }
      }
    }

    const handleSeeked = () => {
      seekingTargetRef.current = null
    }

    video.addEventListener('loadedmetadata', handleLoadedMetadata)
    video.addEventListener('seeked', handleSeeked)
    if (video.readyState >= 1) {
      handleLoadedMetadata()
    }
    return () => {
      video.removeEventListener('loadedmetadata', handleLoadedMetadata)
      video.removeEventListener('seeked', handleSeeked)
    }
  }, [])

  // Clamp timelineSec when chapters are deleted/trimmed/reordered
  React.useEffect(() => {
    if (keepClips.length === 0) {
      setIsPlaying(false)
      videoRef.current?.pause()
      narrationRef.current?.pause()
      setTimelineSec(0)
      timelineSecRef.current = 0
      return
    }
    const maxEnd = keepClips[keepClips.length - 1].timelineEnd
    if (timelineSecRef.current > maxEnd) {
      seekToTimeline(Math.max(0, maxEnd - 0.05), { keepPlaying: false })
      setIsPlaying(false)
    }
  }, [keepClips, seekToTimeline])

  // High-precision rAF EDL playback engine: automatically skips deleted clips & hops boundaries
  React.useEffect(() => {
    if (!isPlaying) return
    let rafId = 0

    const tick = (now: number) => {
      const video = videoRef.current
      const clips = getKeepClips(chaptersRef.current)
      if (!video || clips.length === 0) {
        setIsPlaying(false)
        return
      }

      // Skip frame while browser is actively seeking to avoid jumping backwards/forwards twice
      if (!video.seeking) {
        let clipIdx = clips.findIndex((c) => c.chapter.id === activeClipIdRef.current)
        if (clipIdx === -1) {
          clipIdx = 0
        }
        const clip = clips[clipIdx]
        const curSrc = video.currentTime

        // If outside current clip start (e.g. just switched or edited), snap in
        if (curSrc < clip.srcIn - 0.25) {
          seekVideoTo(clip.srcIn)
          syncNarrationForClip(clip.chapter.audioSrc, 0, true)
        } else if (curSrc >= clip.srcOut - 0.05 || video.ended) {
          // Reached boundary of current keep clip -> jump to next keep clip seamlessly
          const nextClip = clips[clipIdx + 1]
          if (nextClip) {
            setActiveClipImmediate(nextClip.chapter.id)
            timelineSecRef.current = nextClip.timelineStart
            setTimelineSec(nextClip.timelineStart)
            seekVideoTo(nextClip.srcIn)
            syncNarrationForClip(nextClip.chapter.audioSrc, 0, true)
            if (video.paused) {
              video.play().catch(() => {})
            }
          } else {
            // Reached end of composed timeline
            video.pause()
            narrationRef.current?.pause()
            setIsPlaying(false)
            timelineSecRef.current = clip.timelineEnd
            setTimelineSec(clip.timelineEnd)
            return
          }
        } else {
          const offset = Math.max(0, Math.min(clip.duration, curSrc - clip.srcIn))
          const composed = roundSec(clip.timelineStart + offset)
          timelineSecRef.current = composed
          if (now - lastUiSyncRef.current >= 50) {
            lastUiSyncRef.current = now
            setTimelineSec(composed)
          }
        }
      }

      rafId = window.requestAnimationFrame(tick)
    }

    rafId = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(rafId)
  }, [isPlaying, seekVideoTo, setActiveClipImmediate, syncNarrationForClip])

  // Cleanup audition audio on unmount
  React.useEffect(() => {
    return () => {
      auditionAudioRef.current?.pause()
    }
  }, [])

  return {
    videoRef,
    narrationRef,
    isPlaying,
    timelineSec,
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
