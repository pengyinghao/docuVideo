import * as React from 'react'
import {
  Captions,
  Eye,
  Maximize2,
  Pause,
  Play,
  Volume2,
  VolumeX,
} from 'lucide-react'
import {
  Badge,
  Card,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Slider,
} from '@/components/ui'
import { DEMO_VIDEO_SRC, resolveMediaSrc } from '@/lib/media'
import { formatPreciseTimecode } from '@/lib/edl'

interface VideoPreviewStageProps {
  videoRef: React.RefObject<HTMLVideoElement | null>
  narrationRef: React.RefObject<HTMLAudioElement | null>
  videoSrc?: string
  subtitle: string
  sceneSummary: string
  activeChapterTitle: string
  activeChapterRange: string
  isActiveChapterDeleted: boolean
  timelineSec: number
  keptTotalSec: number
  isPlaying: boolean
  showSubtitles: boolean
  narrationVolume: number
  originalMuted: boolean
  originalVolume: number
  aspectRatio: string
  onTogglePlay: () => void
  onToggleSubtitles: () => void
  onNarrationVolumeChange: (val: number) => void
  onToggleOriginalMuted: () => void
  onOriginalVolumeChange: (val: number) => void
  onAspectRatioChange: (val: string) => void
}

const ASPECT_LABELS: Record<string, string> = {
  source: '跟随源视频（16:9）',
  '9:16': '竖屏裁切 9:16',
}

export function VideoPreviewStage({
  videoRef,
  narrationRef,
  videoSrc = DEMO_VIDEO_SRC,
  subtitle,
  sceneSummary,
  activeChapterTitle,
  activeChapterRange,
  isActiveChapterDeleted,
  timelineSec,
  keptTotalSec,
  isPlaying,
  showSubtitles,
  narrationVolume,
  originalMuted,
  originalVolume,
  aspectRatio,
  onTogglePlay,
  onToggleSubtitles,
  onNarrationVolumeChange,
  onToggleOriginalMuted,
  onOriginalVolumeChange,
  onAspectRatioChange,
}: VideoPreviewStageProps) {
  const isPortraitCrop = aspectRatio === '9:16'
  const stageRef = React.useRef<HTMLDivElement | null>(null)

  const handleFullscreen = () => {
    const el = stageRef.current
    if (!el) return
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {})
    } else if (typeof el.requestFullscreen === 'function') {
      el.requestFullscreen().catch(() => {})
    }
  }

  return (
    <Card className="flex min-w-0 flex-col justify-between overflow-hidden p-3.5 xl:col-span-5">
      <audio ref={narrationRef} preload="auto" className="hidden" />

      <div className="space-y-2.5">
        <div
          ref={stageRef}
          className="relative flex min-h-[268px] items-center justify-center overflow-hidden rounded-[14px] bg-[#0d1c24]"
        >
          <div
            className={`relative overflow-hidden transition-all duration-200 ${
              isPortraitCrop
                ? 'h-[312px] w-[176px] rounded-xl shadow-lg ring-2 ring-[#0e9f8a]'
                : 'aspect-video w-full'
            }`}
          >
            <video
              ref={videoRef}
              src={resolveMediaSrc(videoSrc)}
              playsInline
              preload="metadata"
              onClick={onTogglePlay}
              className={`h-full w-full cursor-pointer object-cover ${
                isPortraitCrop ? 'scale-105' : ''
              }`}
            />

            {isPortraitCrop && (
              <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold text-[#7ae7d3]">
                9:16 竖屏裁切
              </span>
            )}

            {isActiveChapterDeleted && (
              <span className="pointer-events-none absolute left-2.5 top-2.5 rounded-md bg-[#cc3d3d]/90 px-2 py-0.5 text-[10px] font-semibold text-white shadow-xs">
                已删除段预览（成片自动跳过）
              </span>
            )}

            {!isPlaying && (
              <button
                type="button"
                onClick={onTogglePlay}
                className="absolute left-1/2 top-1/2 flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-black/45 text-white ring-2 ring-white/75 backdrop-blur-xs transition-transform hover:scale-105 hover:bg-[#0e9f8a]/85"
                aria-label="播放视频"
              >
                <Play className="h-5 w-5 fill-current pl-0.5" />
              </button>
            )}

            {showSubtitles && subtitle.trim().length > 0 && (
              <div className="pointer-events-none absolute inset-x-3 bottom-3 text-center">
                <span
                  className={`inline-block max-w-full rounded-lg bg-black/55 px-2.5 py-1 font-bold leading-snug tracking-wide text-white ${
                    isPortraitCrop ? 'text-[11px]' : 'text-[14px]'
                  }`}
                  style={{
                    textShadow: '0 2px 6px rgba(0,0,0,0.9)',
                  }}
                >
                  {subtitle}
                </span>
              </div>
            )}
          </div>

          <span className="pointer-events-none absolute right-2.5 top-2.5 rounded-md bg-black/60 px-2 py-0.5 text-[10px] font-medium text-white/90">
            纯画面模式 · EDL 动态预览
          </span>
        </div>

        <div className="rounded-xl border border-[#e0efe8] bg-[#f4fbf8] p-2.5">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#173342]">
              <Eye className="h-3.5 w-3.5 text-[#0e9f8a]" />
              当前分段画面简述：{activeChapterTitle}
            </span>
            <Badge variant="neutral" className="px-2 py-0 text-[10px] tabular-nums">
              源 {activeChapterRange}
            </Badge>
          </div>
          <p className="text-xs leading-relaxed text-[#526c78]">{sceneSummary}</p>
        </div>
      </div>

      <div className="mt-2.5 space-y-2 rounded-xl bg-[#f5fbf8] px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onTogglePlay}
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[#173342] text-white transition-colors hover:bg-[#0e9f8a]"
              aria-label={isPlaying ? '暂停' : '播放'}
            >
              {isPlaying ? (
                <Pause className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5 fill-current pl-0.5" />
              )}
            </button>
            <span className="text-xs font-semibold text-[#173342] tabular-nums">
              {formatPreciseTimecode(timelineSec)}{' '}
              <span className="font-normal text-[#7a929e]">
                / {formatPreciseTimecode(keptTotalSec)}
              </span>
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleSubtitles}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                showSubtitles
                  ? 'bg-[#ddf3ec] text-[#0b6b5c]'
                  : 'bg-white text-[#7a929e] ring-1 ring-[#d7e6df]'
              }`}
            >
              <Captions className="h-3.5 w-3.5" />
              字幕{showSubtitles ? '开' : '关'}
            </button>

            <Select value={aspectRatio} onValueChange={(v) => onAspectRatioChange(v ?? 'source')}>
              <SelectTrigger size="small" className="min-w-[144px] text-xs">
                <SelectValue>{ASPECT_LABELS[aspectRatio] ?? aspectRatio}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="source">跟随源视频（16:9）</SelectItem>
                <SelectItem value="9:16">竖屏裁切 9:16</SelectItem>
              </SelectContent>
            </Select>

            <button
              type="button"
              onClick={handleFullscreen}
              className="cursor-pointer rounded-lg p-1 text-[#5a7280] hover:bg-white hover:text-[#173342]"
              aria-label="全屏预览"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 border-t border-[#e1efe8] pt-2 sm:grid-cols-2">
          <div className="flex items-center gap-2">
            <Volume2 className="h-3.5 w-3.5 shrink-0 text-[#0e9f8a]" />
            <span className="shrink-0 text-[11px] font-medium text-[#46616e]">解说</span>
            <div className="flex-1">
              <Slider
                value={narrationVolume}
                min={0}
                max={100}
                onValueChange={(v) => onNarrationVolumeChange(Array.isArray(v) ? v[0] : v)}
              />
            </div>
            <span className="w-8 text-right text-[11px] text-[#5a7280] tabular-nums">
              {narrationVolume}%
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleOriginalMuted}
              className="shrink-0 cursor-pointer text-[#5a7280] hover:text-[#0e9f8a]"
              aria-label={originalMuted ? '开启原声' : '静音原声'}
            >
              {originalMuted ? (
                <VolumeX className="h-3.5 w-3.5 text-[#cc3d3d]" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" />
              )}
            </button>
            <span className="shrink-0 text-[11px] font-medium text-[#46616e]">原声</span>
            <div className="flex-1">
              <Slider
                value={originalMuted ? 0 : originalVolume}
                min={0}
                max={100}
                onValueChange={(v) => {
                  const next = Array.isArray(v) ? v[0] : v
                  if (originalMuted && next > 0) onToggleOriginalMuted()
                  onOriginalVolumeChange(next)
                }}
              />
            </div>
            <span className="w-8 text-right text-[11px] text-[#5a7280] tabular-nums">
              {originalMuted ? '静音' : `${originalVolume}%`}
            </span>
          </div>
        </div>
      </div>
    </Card>
  )
}
