import * as React from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Film,
  Mic,
  Music2,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  Rocket,
  Scissors,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { Badge, Button, Card, Slider } from '@/components/ui'
import { MediaThumb } from '@/components/shared/MediaThumb'
import { LiveTimecode } from '@/components/features/workbench/LiveTimecode'
import { WaveformCanvas } from '@/components/features/workbench/WaveformCanvas'
import {
  DEFAULT_DEMO_DURATION_SEC,
  formatPreciseTimecode,
  getClipDuration,
  type KeepClipSlice,
} from '@/lib/edl'
import { DEMO_AUDIO_SRC, DEMO_PEAKS_SRC } from '@/lib/media'
import type { TimelineClock } from '@/lib/timelinePlayback'
import { loadAudioPeaks, slicePeaksForRange, type AudioPeaksData } from '@/lib/waveform'
import { formatMmSs } from '@/lib/workbench'
import type { WorkbenchChapter } from '@/types/app'

interface MultiTrackTimelineProps {
  chapters: WorkbenchChapter[]
  keepClips: KeepClipSlice[]
  activeChapterId: string
  timelineClock: TimelineClock
  sourceTotalSec: number
  keptTotalSec: number
  sourceDurationSec: number
  sourceAudioSrc?: string
  materialId?: string
  isTauri?: boolean
  isDemoMedia?: boolean
  deletedCount: number
  compressionRatio: number
  isPlaying: boolean
  originalMuted: boolean
  auditioningChapterId: string | null
  canUndo: boolean
  canRedo: boolean
  undoCount: number
  redoCount: number
  onUndo: () => void
  onRedo: () => void
  onSeek: (sec: number) => void
  onSelectChapter: (id: string) => void
  onToggleChapter: (id: string) => void
  onSplitAtPlayhead: () => void
  onTrimPreview: (id: string, nextSrcIn: number, nextSrcOut: number) => void
  onTrimCommit: (id: string, nextSrcIn: number, nextSrcOut: number) => void
  onReorderChapters: (fromId: string, toId: string) => void
  onMoveChapterStep: (id: string, direction: -1 | 1) => void
  onToggleOriginalMuted: () => void
  onAuditionChapter: (ch: WorkbenchChapter) => void
  onReanalyze?: () => void | Promise<unknown>
  isAnalyzing?: boolean
  onNotify: (msg: string) => void
}

const LABEL_COL_PX = 96

function pickTickStep(pxPerSec: number): { major: number; minor: number } {
  if (pxPerSec >= 44) return { major: 2, minor: 1 }
  if (pxPerSec >= 24) return { major: 5, minor: 1 }
  if (pxPerSec >= 14) return { major: 10, minor: 2 }
  return { major: 15, minor: 5 }
}

export const MultiTrackTimeline = React.memo(function MultiTrackTimeline({
  chapters,
  keepClips,
  activeChapterId,
  timelineClock,
  sourceTotalSec,
  keptTotalSec,
  sourceDurationSec,
  sourceAudioSrc,
  materialId,
  isTauri = false,
  isDemoMedia = true,
  deletedCount,
  compressionRatio,
  isPlaying,
  originalMuted,
  auditioningChapterId,
  canUndo,
  canRedo,
  undoCount,
  redoCount,
  onUndo,
  onRedo,
  onSeek,
  onSelectChapter,
  onToggleChapter,
  onSplitAtPlayhead,
  onTrimPreview,
  onTrimCommit,
  onReorderChapters,
  onMoveChapterStep,
  onToggleOriginalMuted,
  onAuditionChapter,
  onReanalyze,
  isAnalyzing = false,
  onNotify,
}: MultiTrackTimelineProps) {
  const [pxPerSec, setPxPerSec] = React.useState(24)
  const [autoScroll, setAutoScroll] = React.useState(true)
  const [ambientMuted, setAmbientMuted] = React.useState(false)
  const [draggingId, setDraggingId] = React.useState<string | null>(null)
  const [dragOverId, setDragOverId] = React.useState<string | null>(null)
  const [sourcePeaks, setSourcePeaks] = React.useState<AudioPeaksData | null>(null)
  const [narrationPeaks, setNarrationPeaks] = React.useState<Record<string, AudioPeaksData>>({})
  const [trimState, setTrimState] = React.useState<{
    id: string
    edge: 'left' | 'right'
    startX: number
    origIn: number
    origOut: number
    curIn: number
    curOut: number
  } | null>(null)

  const scrollContainerRef = React.useRef<HTMLDivElement | null>(null)
  const playheadRef = React.useRef<HTMLDivElement | null>(null)
  const narrationPlayedRefs = React.useRef<Map<string, HTMLDivElement>>(new Map())
  const originalPlayedRefs = React.useRef<Map<string, HTMLDivElement>>(new Map())
  const scrubbingRef = React.useRef(false)
  const attemptedPeaksRef = React.useRef<Set<string>>(new Set())
  const maxSrcOut = React.useMemo(
    () => chapters.reduce((acc, ch) => Math.max(acc, ch.srcOut), 0),
    [chapters]
  )
  const maxDuration = Math.max(
    sourceDurationSec || 0,
    maxSrcOut,
    isDemoMedia ? DEFAULT_DEMO_DURATION_SEC : 1
  )
  const deletedChapters = React.useMemo(
    () => chapters.filter((c) => c.status === 'delete'),
    [chapters]
  )

  // Load real source audio waveform via WebAudio decodeAudioData (demo-peaks.json fallback only for demo media)
  React.useEffect(() => {
    let active = true
    const targetSrc = sourceAudioSrc || (isDemoMedia ? DEMO_AUDIO_SRC : '')
    if (!targetSrc) {
      setSourcePeaks(null)
      return () => {
        active = false
      }
    }
    const fallbackJson = isDemoMedia ? DEMO_PEAKS_SRC : undefined
    loadAudioPeaks(targetSrc, fallbackJson, 320, {
      materialId: !isDemoMedia ? materialId : undefined,
      isTauri,
      durationHintSec: maxDuration,
    }).then((data) => {
      if (active) setSourcePeaks(data)
    })
    return () => {
      active = false
    }
  }, [isDemoMedia, isTauri, materialId, maxDuration, sourceAudioSrc])

  // Load real narration audio waveforms for each clip's audioSrc (attempted cache prevents retry storms)
  React.useEffect(() => {
    let active = true
    const uniqueSrcs = Array.from(
      new Set(chapters.map((c) => c.audioSrc).filter((s): s is string => Boolean(s)))
    )
    uniqueSrcs.forEach((src) => {
      if (narrationPeaks[src] || attemptedPeaksRef.current.has(src)) return
      attemptedPeaksRef.current.add(src)
      const matched = chapters.find((c) => c.audioSrc === src)
      const hintDuration = matched ? Math.max(0.1, matched.srcOut - matched.srcIn) : 0
      loadAudioPeaks(src, undefined, 96, {
        materialId: !isDemoMedia ? materialId : undefined,
        audioPath: !isDemoMedia && !src.startsWith('http') && !src.startsWith('/demo/') ? src : undefined,
        isTauri,
        durationHintSec: hintDuration,
      }).then((data) => {
        if (!active || data.peaks.length === 0) return
        setNarrationPeaks((prev) => (prev[src] ? prev : { ...prev, [src]: data }))
      })
    })
    return () => {
      active = false
    }
  }, [chapters, isDemoMedia, isTauri, materialId, narrationPeaks])

  const trackWidthPx = Math.max(560, Math.ceil(Math.max(keptTotalSec, 8) * pxPerSec) + 28)

  // Fit timeline neatly inside visible container width
  const handleFit = React.useCallback(() => {
    const el = scrollContainerRef.current
    if (!el || keptTotalSec <= 0) return
    const avail = Math.max(320, el.clientWidth - LABEL_COL_PX - 32)
    const next = Math.max(10, Math.min(80, Math.floor(avail / keptTotalSec)))
    setPxPerSec(next)
  }, [keptTotalSec])

  // Imperatively sync playhead GPU transform, active-clip played progress overlays, and auto-scroll
  // directly from TimelineClock so 60fps playback produces ZERO React re-renders.
  const keepClipsRef = React.useRef(keepClips)
  keepClipsRef.current = keepClips
  const trackWidthPxRef = React.useRef(trackWidthPx)
  trackWidthPxRef.current = trackWidthPx
  const isPlayingRef = React.useRef(isPlaying)
  isPlayingRef.current = isPlaying
  const autoScrollRef = React.useRef(autoScroll)
  autoScrollRef.current = autoScroll

  React.useEffect(() => {
    const applyTime = (sec: number) => {
      const px = pxPerSecRef.current
      const maxX = Math.max(0, trackWidthPxRef.current - 2)
      const x = Math.min(maxX, Math.max(0, sec * px))
      if (playheadRef.current) {
        playheadRef.current.style.transform = `translate3d(${x}px, 0, 0)`
      }

      const playing = isPlayingRef.current
      const clips = keepClipsRef.current
      for (const clip of clips) {
        const id = clip.chapter.id
        const ratio =
          playing && sec >= clip.timelineStart && sec <= clip.timelineEnd
            ? Math.max(0, Math.min(1, (sec - clip.timelineStart) / Math.max(0.1, clip.duration)))
            : 0
        const transform = ratio > 0 ? `scaleX(${ratio})` : 'scaleX(0)'
        const opacity = ratio > 0 ? '1' : '0'
        const nEl = narrationPlayedRefs.current.get(id)
        if (nEl) {
          nEl.style.transform = transform
          nEl.style.opacity = opacity
        }
        const oEl = originalPlayedRefs.current.get(id)
        if (oEl) {
          oEl.style.transform = transform
          oEl.style.opacity = opacity
        }
      }

      if (playing && autoScrollRef.current) {
        const el = scrollContainerRef.current
        if (el) {
          const playheadX = LABEL_COL_PX + sec * px
          const left = el.scrollLeft + LABEL_COL_PX
          const right = el.scrollLeft + el.clientWidth - 36
          if (playheadX < left || playheadX > right) {
            el.scrollLeft = Math.max(0, playheadX - el.clientWidth * 0.35)
          }
        }
      }
    }

    applyTime(timelineClock.getTime())
    return timelineClock.subscribe((sec) => {
      applyTime(sec)
    })
  }, [timelineClock, pxPerSec, trackWidthPx, keepClips, isPlaying, autoScroll])

  // Keyboard shortcuts for Undo / Redo (Cmd+Z / Cmd+Shift+Z)
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) {
          if (canRedo) onRedo()
        } else if (canUndo) {
          onUndo()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [canUndo, canRedo, onUndo, onRedo])

  const seekFromClientX = React.useCallback(
    (clientX: number, targetEl: HTMLElement) => {
      const rect = targetEl.getBoundingClientRect()
      const x = Math.max(0, clientX - rect.left)
      const sec = Math.max(0, Math.min(keptTotalSec, x / pxPerSec))
      onSeek(sec)
    },
    [keptTotalSec, onSeek, pxPerSec]
  )

  // Pointer scrubbing on ruler / playhead track area (safe try/catch for pointer capture)
  const handleScrubDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.stopPropagation()
    scrubbingRef.current = true
    const el = e.currentTarget
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      // Fallback for synthetic events / WKWebView edge cases
    }
    seekFromClientX(e.clientX, el)
  }

  const handleScrubMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return
    seekFromClientX(e.clientX, e.currentTarget)
  }

  const handleScrubUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return
    scrubbingRef.current = false
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      // ignore
    }
  }

  // Trim handle drag logic backed by window pointer listeners so drag never gets stuck
  const trimStateRef = React.useRef(trimState)
  trimStateRef.current = trimState
  const onTrimPreviewRef = React.useRef(onTrimPreview)
  onTrimPreviewRef.current = onTrimPreview
  const onTrimCommitRef = React.useRef(onTrimCommit)
  onTrimCommitRef.current = onTrimCommit
  const pxPerSecRef = React.useRef(pxPerSec)
  pxPerSecRef.current = pxPerSec
  const maxDurationRef = React.useRef(maxDuration)
  maxDurationRef.current = maxDuration

  React.useEffect(() => {
    if (!trimState) return

    const onWindowMove = (e: PointerEvent) => {
      const st = trimStateRef.current
      if (!st) return
      const deltaSec = (e.clientX - st.startX) / pxPerSecRef.current
      let nextIn = st.origIn
      let nextOut = st.origOut
      if (st.edge === 'left') {
        nextIn = Math.max(0, Math.min(st.origOut - 0.5, st.origIn + deltaSec))
      } else {
        nextOut = Math.max(st.origIn + 0.5, Math.min(maxDurationRef.current, st.origOut + deltaSec))
      }
      const next = { ...st, curIn: nextIn, curOut: nextOut }
      trimStateRef.current = next
      setTrimState(next)
      onTrimPreviewRef.current(st.id, nextIn, nextOut)
    }

    const onWindowUp = () => {
      const st = trimStateRef.current
      if (!st) return
      trimStateRef.current = null
      setTrimState(null)
      if (Math.abs(st.curIn - st.origIn) >= 0.05 || Math.abs(st.curOut - st.origOut) >= 0.05) {
        onTrimCommitRef.current(st.id, st.curIn, st.curOut)
      }
    }

    window.addEventListener('pointermove', onWindowMove)
    window.addEventListener('pointerup', onWindowUp)
    window.addEventListener('pointercancel', onWindowUp)
    return () => {
      window.removeEventListener('pointermove', onWindowMove)
      window.removeEventListener('pointerup', onWindowUp)
      window.removeEventListener('pointercancel', onWindowUp)
    }
  }, [Boolean(trimState)])

  const handleTrimDown = (
    e: React.PointerEvent<HTMLDivElement>,
    clip: KeepClipSlice,
    edge: 'left' | 'right'
  ) => {
    e.stopPropagation()
    e.preventDefault()
    onSelectChapter(clip.chapter.id)
    const next = {
      id: clip.chapter.id,
      edge,
      startX: e.clientX,
      origIn: clip.srcIn,
      origOut: clip.srcOut,
      curIn: clip.srcIn,
      curOut: clip.srcOut,
    }
    trimStateRef.current = next
    setTrimState(next)
  }

  const { major, minor } = pickTickStep(pxPerSec)
  const ticks: number[] = []
  const maxTick = Math.ceil(Math.max(keptTotalSec, 8))
  for (let s = 0; s <= maxTick; s += minor) {
    ticks.push(s)
  }

  const activeChapter = chapters.find((c) => c.id === activeChapterId) ?? null
  const activeKeepIdx = keepClips.findIndex((c) => c.chapter.id === activeChapterId)

  return (
    <Card className="p-3.5">
      {/* Top Toolbar */}
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2.5 border-b border-[#edf5f1] pb-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            className="inline-flex h-[30px] cursor-pointer items-center gap-1 rounded-[7px] px-2.5 text-[12px] font-medium text-[#5a7280] hover:bg-[#eff7f3] hover:text-[#173342] disabled:cursor-not-allowed disabled:opacity-40"
            title="撤销（Cmd/Ctrl + Z）"
          >
            <Undo2 className="h-3.5 w-3.5" />
            撤销
            {undoCount > 0 && <span className="text-[10px] text-[#0e9f8a] tabular-nums">({undoCount})</span>}
          </button>

          <button
            type="button"
            disabled={!canRedo}
            onClick={onRedo}
            className="inline-flex h-[30px] cursor-pointer items-center gap-1 rounded-[7px] px-2.5 text-[12px] font-medium text-[#5a7280] hover:bg-[#eff7f3] hover:text-[#173342] disabled:cursor-not-allowed disabled:opacity-40"
            title="重做（Cmd/Ctrl + Shift + Z）"
          >
            <Redo2 className="h-3.5 w-3.5" />
            重做
            {redoCount > 0 && <span className="text-[10px] text-[#0e9f8a] tabular-nums">({redoCount})</span>}
          </button>

          <span className="h-4 w-px bg-[#e1efe8]" />

          <button
            type="button"
            onClick={onSplitAtPlayhead}
            className="inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-[7px] bg-[#edf8f4] px-2.5 text-[12px] font-semibold text-[#0b6b5c] hover:bg-[#d7f0e6]"
            title="在播放头位置将当前片段拆分为两段"
          >
            <Scissors className="h-3.5 w-3.5" />
            分割
          </button>

          {activeChapter && (
            <button
              type="button"
              onClick={() => onToggleChapter(activeChapter.id)}
              className={`inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium transition-colors ${
                activeChapter.status === 'keep'
                  ? 'bg-[#fdecec] text-[#cc3d3d] hover:bg-[#fadada]'
                  : 'bg-[#ddf3ec] text-[#0b6b5c] hover:bg-[#caeade]'
              }`}
            >
              {activeChapter.status === 'keep' ? (
                <>
                  <Trash2 className="h-3.5 w-3.5" />
                  删除当前段
                </>
              ) : (
                <>
                  <RotateCcw className="h-3.5 w-3.5" />
                  恢复当前段
                </>
              )}
            </button>
          )}

          {activeKeepIdx !== -1 && (
            <div className="hidden items-center gap-0.5 rounded-lg border border-[#dfede7] bg-[#f8fcfa] p-0.5 sm:inline-flex">
              <button
                type="button"
                disabled={activeKeepIdx <= 0}
                onClick={() => onMoveChapterStep(activeChapterId, -1)}
                className="inline-flex h-[28px] w-[28px] cursor-pointer items-center justify-center rounded-[7px] text-[#5a7280] hover:bg-white hover:text-[#0e9f8a] disabled:cursor-not-allowed disabled:opacity-35"
                title="前移当前片段顺序"
                aria-label="前移片段"
              >
                <ArrowLeft className="h-3 w-3" />
              </button>
              <button
                type="button"
                disabled={activeKeepIdx >= keepClips.length - 1}
                onClick={() => onMoveChapterStep(activeChapterId, 1)}
                className="inline-flex h-[28px] w-[28px] cursor-pointer items-center justify-center rounded-[7px] text-[#5a7280] hover:bg-white hover:text-[#0e9f8a] disabled:cursor-not-allowed disabled:opacity-35"
                title="后移当前片段顺序"
                aria-label="后移片段"
              >
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          )}

          <Badge variant="solid" className="px-2.5 py-0.5 text-[11px] tabular-nums">
            <LiveTimecode clock={timelineClock} />
          </Badge>

          {sourcePeaks && (
            <span className="hidden rounded-full bg-[#f0f7f4] px-2 py-0.5 text-[10px] text-[#617981] lg:inline">
              波形源：{sourcePeaks.source === 'webaudio' ? 'WebAudio 实时解码' : 'Peaks 数据'}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoScroll((v) => !v)}
            className={`inline-flex h-[28px] cursor-pointer items-center rounded-full px-2.5 text-[11.5px] font-medium transition-colors ${
              autoScroll
                ? 'bg-[#ddf3ec] text-[#0b6b5c]'
                : 'bg-[#f4f7f6] text-[#7a929e]'
            }`}
          >
            播放跟随
          </button>

          <button
            type="button"
            disabled={isAnalyzing}
            onClick={() => {
              if (onReanalyze) {
                void onReanalyze()
              } else {
                onNotify('当前环境未接入画面分析接口')
              }
            }}
            className="inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-full bg-[#f4fbf8] px-2.5 text-[11.5px] font-medium text-[#46616e] ring-1 ring-[#d7e8e0] hover:text-[#0e9f8a] disabled:opacity-60"
          >
            <Sparkles className={`h-3 w-3 text-[#0e9f8a] ${isAnalyzing ? 'animate-pulse' : ''}`} />
            {isAnalyzing ? '分析中...' : '重新分析'}
          </button>

          <span className="text-xs text-[#617981]">缩放</span>
          <div className="w-24">
            <Slider
              value={pxPerSec}
              min={10}
              max={80}
              onValueChange={(v) => setPxPerSec(Array.isArray(v) ? v[0] : v)}
            />
          </div>
          <Button
            variant="outline"
            size="sm"
            className="px-3"
            onClick={handleFit}
          >
            适配
          </Button>
        </div>
      </div>

      {/* Tracks + Summary Card */}
      <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-12">
        <div className="min-w-0 xl:col-span-9">
          <div
            ref={scrollContainerRef}
            className="overflow-x-auto overflow-y-hidden rounded-xl border border-[#e3efe9] bg-[#fbfefd] pb-1.5"
          >
            <div style={{ width: `${LABEL_COL_PX + trackWidthPx}px` }} className="relative">
              {/* Sticky track headers column inside scrolling area */}
              <div className="flex">
                <div
                  style={{ width: `${LABEL_COL_PX}px` }}
                  className="sticky left-0 z-20 shrink-0 border-r border-[#e4f0ea] bg-[#f7fcfa]"
                >
                  <div className="h-7 border-b border-[#e4f0ea] px-2 text-[10px] leading-7 font-medium text-[#7a929e]">
                    秒级标尺
                  </div>
                  <div className="flex h-12 items-center gap-1.5 border-b border-[#eef5f2] px-2 text-xs font-semibold text-[#46616e]">
                    <Film className="h-3.5 w-3.5 text-[#3b7de0]" />
                    画面
                  </div>
                  <div className="flex h-10 items-center gap-1.5 border-b border-[#eef5f2] px-2 text-xs font-semibold text-[#46616e]">
                    <Mic className="h-3.5 w-3.5 text-[#0e9f8a]" />
                    解说
                  </div>
                  <div className="flex h-9 items-center gap-1.5 border-b border-[#eef5f2] px-2 text-xs font-semibold text-[#46616e]">
                    <Type className="h-3.5 w-3.5 text-[#4f7ce5]" />
                    字幕
                  </div>
                  <div className="flex h-10 items-center justify-between gap-1 border-b border-[#eef5f2] px-2 text-xs font-semibold text-[#46616e]">
                    <span className="flex items-center gap-1">
                      <Volume2 className="h-3.5 w-3.5 text-[#0b8a78]" />
                      原声
                    </span>
                    <button
                      type="button"
                      onClick={onToggleOriginalMuted}
                      className="inline-flex h-[28px] w-[28px] cursor-pointer items-center justify-center rounded-[7px] text-[#7a929e] hover:bg-white/60 hover:text-[#cc3d3d]"
                      title={originalMuted ? '取消原声静音' : '静音原声轨'}
                      aria-label={originalMuted ? '开启原声' : '静音原声'}
                    >
                      {originalMuted ? (
                        <VolumeX className="h-3 w-3 text-[#cc3d3d]" />
                      ) : (
                        <Volume2 className="h-3 w-3" />
                      )}
                    </button>
                  </div>
                  <div className="flex h-9 items-center justify-between gap-1 whitespace-nowrap px-2 text-xs font-semibold text-[#46616e]">
                    <span className="flex items-center gap-1 whitespace-nowrap">
                      <Music2 className="h-3.5 w-3.5 shrink-0 text-[#7c65e0]" />
                      环境声
                    </span>
                    <button
                      type="button"
                      onClick={() => setAmbientMuted((m) => !m)}
                      className="inline-flex h-[28px] w-[28px] cursor-pointer items-center justify-center rounded-[7px] text-[#7a929e] hover:bg-white/60 hover:text-[#7c65e0]"
                      title={ambientMuted ? '开启环境声示意' : '静音环境声'}
                      aria-label={ambientMuted ? '开启环境声' : '静音环境声'}
                    >
                      {ambientMuted ? (
                        <VolumeX className="h-3 w-3 text-[#cc3d3d]" />
                      ) : (
                        <Music2 className="h-3 w-3" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Right timeline tracks canvas */}
                <div style={{ width: `${trackWidthPx}px` }} className="relative shrink-0">
                  {/* Ruler (clickable & draggable to scrub playhead) */}
                  <div
                    onPointerDown={handleScrubDown}
                    onPointerMove={handleScrubMove}
                    onPointerUp={handleScrubUp}
                    onPointerCancel={handleScrubUp}
                    className="relative h-7 cursor-ew-resize select-none border-b border-[#e4f0ea] bg-[#f4faf7]"
                    title="点击或拖动标尺定位播放头"
                  >
                    {ticks.map((s) => {
                      const isMajor = s % major === 0
                      return (
                        <div
                          key={s}
                          style={{ left: `${s * pxPerSec}px` }}
                          className="pointer-events-none absolute bottom-0 flex flex-col items-start"
                        >
                          {isMajor && (
                            <span
                              className={`${
                                s === 0 ? 'translate-x-0.5' : '-translate-x-1/2'
                              } pb-0.5 text-[10px] font-medium text-[var(--ink-subtle)] tabular-nums`}
                            >
                              {formatMmSs(s)}
                            </span>
                          )}
                          <span
                            className={`w-px ${isMajor ? 'h-2.5 bg-[#8eb0a6]' : 'h-1.5 bg-[#c9ddd6]'}`}
                          />
                        </div>
                      )
                    })}
                  </div>

                  {/* Track 1: Video Clips (trim edges + drag reorder + select) */}
                  <div
                    onPointerDown={handleScrubDown}
                    onPointerMove={handleScrubMove}
                    onPointerUp={handleScrubUp}
                    onPointerCancel={handleScrubUp}
                    className="relative h-12 border-b border-[#eef5f2] bg-[#f2f7f5]"
                  >
                    {keepClips.length === 0 ? (
                      <div className="flex h-full items-center px-3 text-xs text-[#7a929e]">
                        当前已删除全部片段，请点击「全部恢复」或下方已删除标签恢复。
                      </div>
                    ) : (
                      keepClips.map((clip) => {
                        const ch = clip.chapter
                        const widthPx = Math.max(26, clip.duration * pxPerSec)
                        const isSelected = ch.id === activeChapterId
                        const isDragOver = dragOverId === ch.id && draggingId !== ch.id
                        return (
                          <div
                            key={ch.id}
                            draggable
                            onPointerDown={(e) => e.stopPropagation()}
                            onDragStart={(e) => {
                              setDraggingId(ch.id)
                              e.dataTransfer.effectAllowed = 'move'
                              e.dataTransfer.setData('text/plain', ch.id)
                            }}
                            onDragEnd={() => {
                              setDraggingId(null)
                              setDragOverId(null)
                            }}
                            onDragOver={(e) => {
                              e.preventDefault()
                              if (draggingId && draggingId !== ch.id) {
                                setDragOverId(ch.id)
                              }
                            }}
                            onDragLeave={() => {
                              if (dragOverId === ch.id) setDragOverId(null)
                            }}
                            onDrop={(e) => {
                              e.preventDefault()
                              const fromId = draggingId || e.dataTransfer.getData('text/plain')
                              if (fromId && fromId !== ch.id) {
                                onReorderChapters(fromId, ch.id)
                              }
                              setDraggingId(null)
                              setDragOverId(null)
                            }}
                            onClick={() => onSelectChapter(ch.id)}
                            style={{
                              left: `${clip.timelineStart * pxPerSec}px`,
                              width: `${widthPx}px`,
                            }}
                            className={`group absolute top-1 bottom-1 flex cursor-pointer select-none overflow-hidden rounded-lg border transition-shadow ${
                              isSelected
                                ? 'z-10 border-[#0e9f8a] bg-[#0e9f8a]/10 ring-2 ring-[#0e9f8a]/30'
                                : 'border-[#b9d6cc] bg-[#e3f1ec] hover:border-[#0e9f8a]/70'
                            } ${isDragOver ? 'ring-2 ring-[#3b7de0]' : ''} ${
                              draggingId === ch.id ? 'opacity-50' : ''
                            }`}
                            title={`${ch.title}（源 ${ch.range} · ${clip.duration.toFixed(1)}s${Math.abs(clip.speed - 1) > 0.01 ? ` · ${clip.speed}×` : ''}）— 拖左右边缘裁边，拖主体重排`}
                          >
                            {/* Background thumbnail tile */}
                            <MediaThumb
                              src={ch.thumbnail}
                              alt=""
                              draggable={false}
                              className="pointer-events-none h-full w-full object-cover opacity-85"
                              placeholderClassName="from-[#1e3c47] to-[#152d36] text-white/35"
                              iconClassName="h-4 w-4"
                            />
                            <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-black/75 via-black/45 to-black/65" />

                            <div className="pointer-events-none absolute inset-x-2.5 inset-y-0 flex items-center justify-between gap-1 text-white">
                              <span className="truncate text-[11px] font-semibold drop-shadow">
                                {ch.title}
                              </span>
                              {widthPx >= 74 && (
                                <span className="shrink-0 rounded bg-black/55 px-1 py-0.5 text-[9px] font-medium tabular-nums">
                                  {Math.abs(clip.speed - 1) > 0.01 ? `${clip.speed}× · ` : ''}
                                  {clip.duration.toFixed(1)}s
                                </span>
                              )}
                            </div>

                            {/* Left Trim Handle */}
                            <div
                              onPointerDown={(e) => handleTrimDown(e, clip, 'left')}
                              className="absolute inset-y-0 left-0 w-2 cursor-col-resize bg-[#0e9f8a]/0 transition-colors hover:bg-[#0e9f8a]/80 group-hover:bg-[#0e9f8a]/40"
                              title="拖动左边缘裁剪入点 srcIn（最小 0.5s）"
                            >
                              <span className="absolute left-0.5 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded bg-white/90" />
                            </div>

                            {/* Right Trim Handle */}
                            <div
                              onPointerDown={(e) => handleTrimDown(e, clip, 'right')}
                              className="absolute inset-y-0 right-0 w-2 cursor-col-resize bg-[#0e9f8a]/0 transition-colors hover:bg-[#0e9f8a]/80 group-hover:bg-[#0e9f8a]/40"
                              title="拖动右边缘裁剪出点 srcOut（最小 0.5s）"
                            >
                              <span className="absolute right-0.5 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded bg-white/90" />
                            </div>
                          </div>
                        )
                      })
                    )}
                  </div>

                  {/* Track 2: Narration Audio (real decoded waveform + click to audition) */}
                  <div
                    onPointerDown={handleScrubDown}
                    onPointerMove={handleScrubMove}
                    onPointerUp={handleScrubUp}
                    onPointerCancel={handleScrubUp}
                    className="relative h-10 border-b border-[#eef5f2] bg-[#f6fbf9]"
                  >
                    {keepClips.map((clip) => {
                      const ch = clip.chapter
                      const widthPx = Math.max(24, clip.duration * pxPerSec)
                      const isActive = ch.id === activeChapterId
                      const isAuditioning = auditioningChapterId === ch.id
                      const np = ch.audioSrc ? narrationPeaks[ch.audioSrc] : null
                      const bars = Math.max(12, Math.min(72, Math.round(widthPx / 5)))
                      const peaks = np
                        ? slicePeaksForRange(np, 0, np.durationSec, bars)
                        : slicePeaksForRange(sourcePeaks, clip.srcIn, clip.srcOut, bars)

                      return (
                        <div
                          key={ch.id}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={() => onSelectChapter(ch.id)}
                          style={{
                            left: `${clip.timelineStart * pxPerSec}px`,
                            width: `${widthPx}px`,
                          }}
                          className={`absolute top-1 bottom-1 flex cursor-pointer items-center gap-1 overflow-hidden rounded-lg border px-1.5 transition-colors ${
                            isAuditioning
                              ? 'border-[#0e9f8a] bg-[#d3f2e8] ring-1 ring-[#0e9f8a]'
                              : isActive
                                ? 'border-[#6ec5b4] bg-[#e2f5ef]'
                                : 'border-[#cceae0] bg-[#edf9f4] hover:border-[#8cd0c0]'
                          }`}
                          title={`解说音频：${ch.title}（点击试听按钮可单独播放）`}
                        >
                          <div
                            ref={(node) => {
                              if (node) narrationPlayedRefs.current.set(ch.id, node)
                              else narrationPlayedRefs.current.delete(ch.id)
                            }}
                            style={{ transform: 'scaleX(0)', transformOrigin: 'left center', opacity: 0 }}
                            className="pointer-events-none absolute inset-0 bg-[#0a7565]/18 will-change-transform"
                          />
                          {ch.audioSrc && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                onAuditionChapter(ch)
                              }}
                              className={`flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors ${
                                isAuditioning
                                  ? 'bg-[#0e9f8a] text-white'
                                  : 'bg-white/90 text-[#0b6b5c] hover:bg-[#0e9f8a] hover:text-white'
                              }`}
                              aria-label={isAuditioning ? '停止试听' : `试听${ch.title}解说`}
                            >
                              {isAuditioning ? (
                                <Pause className="h-2.5 w-2.5" />
                              ) : (
                                <Play className="h-2.5 w-2.5 fill-current pl-0.5" />
                              )}
                            </button>
                          )}
                          <div className="relative h-6 min-w-0 flex-1">
                            <WaveformCanvas
                              peaks={peaks}
                              color="#26a994"
                            />
                          </div>
                        </div>
                      )
                    })}
                  </div>

                  {/* Track 3: Subtitle Clips (synced live with scriptText) */}
                  <div
                    onPointerDown={handleScrubDown}
                    onPointerMove={handleScrubMove}
                    onPointerUp={handleScrubUp}
                    onPointerCancel={handleScrubUp}
                    className="relative h-9 border-b border-[#eef5f2] bg-[#f8fbff]"
                  >
                    {keepClips.map((clip) => {
                      const ch = clip.chapter
                      const widthPx = Math.max(24, clip.duration * pxPerSec)
                      const isActive = ch.id === activeChapterId
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={() => onSelectChapter(ch.id)}
                          style={{
                            left: `${clip.timelineStart * pxPerSec}px`,
                            width: `${widthPx}px`,
                          }}
                          className={`absolute top-1 bottom-1 cursor-pointer truncate rounded-lg border px-2 text-left text-[11px] font-medium transition-colors ${
                            isActive
                              ? 'border-[#4f7ce5] bg-[#bdd4ff] text-[#173342]'
                              : 'border-[#c6dbff] bg-[#dce9ff] text-[#2c4b75] hover:bg-[#cbddff]'
                          }`}
                          title={ch.scriptText || ch.title}
                        >
                          {ch.scriptText || ch.title}
                        </button>
                      )
                    })}
                  </div>

                  {/* Track 4: Original Video Audio Waveform (real decoded demo-source.wav) */}
                  <div
                    onPointerDown={handleScrubDown}
                    onPointerMove={handleScrubMove}
                    onPointerUp={handleScrubUp}
                    onPointerCancel={handleScrubUp}
                    className="relative h-10 border-b border-[#eef5f2] bg-[#f6fbfa]"
                  >
                    {keepClips.map((clip) => {
                      const widthPx = Math.max(24, clip.duration * pxPerSec)
                      const bars = Math.max(12, Math.min(80, Math.round(widthPx / 4.5)))
                      const peaks = slicePeaksForRange(sourcePeaks, clip.srcIn, clip.srcOut, bars)
                      return (
                        <div
                          key={clip.chapter.id}
                          style={{
                            left: `${clip.timelineStart * pxPerSec}px`,
                            width: `${widthPx}px`,
                          }}
                          className="pointer-events-none absolute top-1 bottom-1 overflow-hidden rounded-lg border border-[#d6e9e3] bg-[#edf7f4] px-1.5"
                        >
                          <div
                            ref={(node) => {
                              if (node) originalPlayedRefs.current.set(clip.chapter.id, node)
                              else originalPlayedRefs.current.delete(clip.chapter.id)
                            }}
                            style={{ transform: 'scaleX(0)', transformOrigin: 'left center', opacity: 0 }}
                            className="pointer-events-none absolute inset-0 bg-[#0b6b5c]/16 will-change-transform"
                          />
                          <WaveformCanvas
                            peaks={peaks}
                            color="#0e9f8a"
                            muted={originalMuted}
                          />
                        </div>
                      )
                    })}
                  </div>

                  {/* Track 5: Ambient Bed (scaled energy from real audio peaks) */}
                  <div
                    onPointerDown={handleScrubDown}
                    onPointerMove={handleScrubMove}
                    onPointerUp={handleScrubUp}
                    onPointerCancel={handleScrubUp}
                    className="relative h-9 bg-[#faf9ff]"
                  >
                    {keepClips.map((clip) => {
                      const widthPx = Math.max(24, clip.duration * pxPerSec)
                      const bars = Math.max(10, Math.min(60, Math.round(widthPx / 6)))
                      const peaks = slicePeaksForRange(sourcePeaks, clip.srcIn, clip.srcOut, bars).map(
                        (v) => Math.max(0.1, v * 0.55)
                      )
                      return (
                        <div
                          key={clip.chapter.id}
                          style={{
                            left: `${clip.timelineStart * pxPerSec}px`,
                            width: `${widthPx}px`,
                          }}
                          className="pointer-events-none absolute top-1 bottom-1 overflow-hidden rounded-lg border border-[#dfd8fa] bg-[#f2eeff] px-1.5"
                        >
                          <WaveformCanvas
                            peaks={peaks}
                            color="#8a74e8"
                            muted={ambientMuted}
                          />
                        </div>
                      )
                    })}
                  </div>

                  {/* Draggable Playhead Overlay (GPU-composited translate3d, zero React re-renders) */}
                  <div
                    ref={playheadRef}
                    style={{
                      left: 0,
                      transform: `translate3d(${Math.min(trackWidthPx - 2, Math.max(0, timelineClock.getTime() * pxPerSec))}px, 0, 0)`,
                    }}
                    className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-[#0e9f8a] will-change-transform"
                  >
                    <div
                      onPointerDown={(e) => {
                        e.stopPropagation()
                        const rulerParent = e.currentTarget.parentElement?.parentElement
                        if (!rulerParent) return
                        scrubbingRef.current = true
                        const el = e.currentTarget
                        try {
                          el.setPointerCapture(e.pointerId)
                        } catch {
                          // fallback
                        }
                      }}
                      onPointerMove={(e) => {
                        if (!scrubbingRef.current) return
                        const parent = e.currentTarget.parentElement?.parentElement
                        if (parent) seekFromClientX(e.clientX, parent)
                      }}
                      onPointerUp={handleScrubUp}
                      onPointerCancel={handleScrubUp}
                      className="pointer-events-auto absolute -left-2 -top-0.5 h-3.5 w-4 cursor-ew-resize rounded-b-sm border border-white bg-[#0e9f8a] shadow-sm"
                      title="拖动播放头"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Deleted Segments Recovery Strip */}
          {deletedChapters.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-xl border border-dashed border-[#ebd0d0] bg-[#fff9f9] px-2.5 py-1.5 text-[11px]">
              <span className="font-semibold text-[#b34444]">
                已从成片跳过（{deletedChapters.length} 段）：
              </span>
              {deletedChapters.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => onToggleChapter(ch.id)}
                  className="inline-flex min-h-[28px] cursor-pointer items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#7a4b4b] ring-1 ring-[#eccfcf] hover:bg-[#edf9f4] hover:text-[#0b6b5c] hover:ring-[#b7e2d4]"
                  title="点击恢复该段到成片时间轴"
                >
                  <RotateCcw className="h-2.5 w-2.5" />
                  {ch.title} ({getClipDuration(ch).toFixed(1)}s)
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right Summary Card */}
        <div className="flex flex-col items-center justify-center rounded-2xl border border-[#cceae0] bg-gradient-to-b from-[#eaf8f3] to-[#f4fbf8] p-3.5 text-center xl:col-span-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-[#0e9f8a] shadow-xs">
            <Rocket className="h-4 w-4" />
          </span>
          <div className="mt-2 text-sm font-bold text-[#173342] tabular-nums">
            原片 {formatMmSs(sourceTotalSec)} → 成片 {formatMmSs(keptTotalSec)}
          </div>
          <Badge variant="solid" className="mt-1.5 px-3 py-0.5 text-xs font-bold tabular-nums">
            压缩比 {compressionRatio}% ↓ · 已删 {deletedCount} 段
          </Badge>
          <ul className="mt-2.5 space-y-1 text-left text-xs text-[#46616e]">
            <li className="flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-[#0e9f8a]" />
              EDL 动态跳段 · 零空隙贴合
            </li>
            <li className="flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-[#0e9f8a]" />
              支持裁边 / 分割 / 重排 / 撤销
            </li>
            <li className="flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-[#0e9f8a]" />
              真实音频波形解码对齐
            </li>
          </ul>
          {trimState && (
            <div className="mt-2 rounded-lg bg-[#0e9f8a] px-2 py-0.5 text-[10px] font-semibold text-white tabular-nums">
              裁边中：{formatPreciseTimecode(trimState.curIn)} - {formatPreciseTimecode(trimState.curOut)}
            </div>
          )}
        </div>
      </div>
    </Card>
  )
})
