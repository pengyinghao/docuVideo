import * as React from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileCode2,
  FileText,
  Film,
  Pause,
  Play,
  Scissors,
  ShieldAlert,
} from 'lucide-react'
import { Badge, Button, Card } from '@/components/ui'
import { MediaThumb } from '@/components/shared/MediaThumb'
import type { ExportCheckItem } from '@/lib/tauriMappers'
import { formatMmSs } from '@/lib/workbench'

export function ExportPreviewCard({
  projectName,
  episodeLabel,
  thumbnail,
  sourceTotalSec,
  keptTotalSec,
  deletedCount,
  exportSpeed = 1,
  exportVertical = false,
  fullFidelity = false,
  needsAttribution = false,
  collectionName = '合集',
  tags = [],
}: {
  projectName: string
  episodeLabel?: string
  thumbnail?: string
  sourceTotalSec: number
  keptTotalSec: number
  deletedCount: number
  exportSpeed?: number
  exportVertical?: boolean
  fullFidelity?: boolean
  needsAttribution?: boolean
  collectionName?: string
  tags?: string[]
}) {
  const [playing, setPlaying] = React.useState(false)
  const outputSec = exportSpeed > 0 ? keptTotalSec / exportSpeed : keptTotalSec
  const safeProj = projectName.replace(/[\s<>:"/\\|?*]+/g, '_') || 'docuvideo'
  const safeColl = collectionName.replace(/[\s<>:"/\\|?*]+/g, '_') || '默认合集'
  const epCode = episodeLabel
    ? episodeLabel.startsWith('E')
      ? episodeLabel
      : `E${String(episodeLabel).padStart(3, '0')}`
    : 'E001'
  const packageDir = `${safeProj}-${safeColl}-${epCode}-r01`

  return (
    <Card className="flex flex-col overflow-hidden border-[#dcece5] bg-white">
      <div className="relative bg-[#10222c]">
        <MediaThumb
          src={thumbnail}
          alt={`${projectName} 成片预览`}
          fallbackLabel=""
          className="aspect-video w-full object-cover"
          placeholderClassName="from-[#173342] to-[#0f222d] text-white/30"
          iconClassName="h-9 w-9 opacity-25"
        />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/75 to-transparent" />

        <div className="pointer-events-none absolute left-3 top-3 flex flex-wrap items-center gap-1.5">
          <Badge variant={fullFidelity ? 'default' : 'neutral'} className="bg-black/55 text-[10px] text-white backdrop-blur-xs">
            {fullFidelity ? '完全保真' : '智能删减'}
          </Badge>
          <Badge variant="neutral" className="bg-black/55 text-[10px] text-white backdrop-blur-xs">
            {exportVertical ? '9:16 竖屏' : '16:9 横屏'}
          </Badge>
          {Math.abs(exportSpeed - 1) > 0.01 && (
            <Badge variant="default" className="text-[10px] tabular-nums">
              {exportSpeed.toFixed(2)}×
            </Badge>
          )}
        </div>

        <button
          type="button"
          onClick={() => setPlaying((p) => !p)}
          className="absolute left-1/2 top-1/2 flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-black/55 text-white ring-2 ring-white/80 backdrop-blur-xs transition-transform hover:scale-105"
          aria-label="播放成片预览"
        >
          {playing ? (
            <Pause className="h-5 w-5" />
          ) : (
            <Play className="h-5 w-5 fill-current pl-0.5" />
          )}
        </button>

        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between px-3.5 py-2.5 text-xs text-white">
          <span className="truncate font-semibold">{episodeLabel ? `${projectName} · ${episodeLabel}` : projectName}</span>
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-white/90">
            {formatMmSs(outputSec)} · {exportVertical ? '1080×1920' : '1920×1080'}
          </span>
        </div>
      </div>

      {/* Compact key stats */}
      <div className="grid grid-cols-3 divide-x divide-[#edf5f1] border-b border-[#edf5f1] bg-[#f8fcfa] text-center">
        <div className="px-3 py-3">
          <div className="text-[11px] text-[#617981]">源片时长</div>
          <div className="mt-0.5 text-sm font-bold text-[#173342] tabular-nums">
            {formatMmSs(sourceTotalSec)}
          </div>
        </div>
        <div className="px-3 py-3">
          <div className="text-[11px] text-[#617981]">预计成片</div>
          <div className="mt-0.5 text-sm font-bold text-[#0a7c6b] tabular-nums">
            {formatMmSs(outputSec)}
          </div>
        </div>
        <div className="px-3 py-3">
          <div className="text-[11px] text-[#617981]">剪辑模式</div>
          <div className="mt-0.5 inline-flex items-center gap-1 text-xs font-semibold text-[#173342]">
            <Scissors className="h-3 w-3 text-[#0a7c6b]" />
            {fullFidelity ? '完整保留' : `删 ${deletedCount} 段`}
          </div>
        </div>
      </div>

      {/* Compact package manifest */}
      <div className="space-y-2 p-4">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-[#173342]">导出包内容</span>
          <span className="truncate font-mono text-[10px] text-[#7a929e]" title={packageDir}>
            {packageDir}/
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          <span className="inline-flex items-center gap-1 rounded-lg bg-[#eef8f4] px-2 py-1 font-medium text-[#085e51]">
            <Film className="h-3 w-3" />
            video.mp4
          </span>
          <span className="inline-flex items-center gap-1 rounded-lg bg-[#eef4ff] px-2 py-1 font-medium text-[#245db8]">
            <FileText className="h-3 w-3" />
            zh-Hans.srt
          </span>
          <span className="inline-flex items-center gap-1 rounded-lg bg-[#fdf6e2] px-2 py-1 font-medium text-[#946200]">
            <FileCode2 className="h-3 w-3" />
            meta.json
          </span>
          {needsAttribution && (
            <span className="inline-flex items-center gap-1 rounded-lg bg-[#eef8f4] px-2 py-1 font-medium text-[#085e51]">
              <FileText className="h-3 w-3" />
              attribution.txt
            </span>
          )}
        </div>
        {tags.length > 0 && (
          <div className="truncate text-[11px] text-[#617981]">
            标签：{tags.join(' / ')}
          </div>
        )}
      </div>
    </Card>
  )
}

export function ExportChecklistCard({
  items,
  checkingQuality = false,
  onFixAction,
}: {
  items: ExportCheckItem[]
  checkingQuality?: boolean
  onFixAction?: (action: NonNullable<ExportCheckItem['fixAction']>) => void
}) {
  const blockCount = items.filter((i) => i.status === 'block').length
  const warnCount = items.filter((i) => i.status === 'warn').length
  const passCount = items.filter((i) => i.status === 'pass').length

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-bold text-[#173342]">
          {blockCount > 0 ? (
            <ShieldAlert className="h-4 w-4 text-[#b33838]" />
          ) : (
            <CheckCircle2 className="h-4 w-4 text-[#0a7c6b]" />
          )}
          导出前检查
        </h2>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
          <Badge variant="default">通过 {passCount}</Badge>
          {warnCount > 0 && <Badge variant="warning">警告 {warnCount}</Badge>}
          {blockCount > 0 && <Badge variant="danger">阻断 {blockCount}</Badge>}
        </div>
      </div>

      <div className="divide-y divide-[#edf5f1] overflow-hidden rounded-2xl border border-[#e3efe9] bg-[#fbfefd]">
        {items.map((item) => (
          <div
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              {item.status === 'pass' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[#0a7c6b]" />
              ) : item.status === 'block' ? (
                <ShieldAlert className="h-4 w-4 shrink-0 text-[#b33838]" />
              ) : item.status === 'warn' ? (
                <AlertTriangle className="h-4 w-4 shrink-0 text-[#c98410]" />
              ) : (
                <Clock className="h-4 w-4 shrink-0 text-[#88a0a8]" />
              )}
              <span className="w-20 shrink-0 font-semibold text-[#173342]">{item.label}</span>
              <span className="min-w-0 truncate text-[#526c78]" title={item.detail}>
                {item.detail}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {item.fixAction && item.fixLabel && onFixAction && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-[38px] px-3 text-[13px] text-[#0a7c6b] hover:bg-[#e8f6f0]"
                  disabled={item.fixAction === 'subtitle-check' && checkingQuality}
                  onClick={() => onFixAction(item.fixAction!)}
                >
                  {item.fixAction === 'subtitle-check' && checkingQuality
                    ? '检测中…'
                    : item.fixLabel}
                </Button>
              )}
              <Badge
                variant={
                  item.status === 'pass'
                    ? 'default'
                    : item.status === 'block'
                      ? 'danger'
                      : item.status === 'warn'
                        ? 'warning'
                        : 'neutral'
                }
                className="w-12 justify-center px-1.5 py-0 text-[10px]"
              >
                {item.status === 'pass'
                  ? '通过'
                  : item.status === 'block'
                    ? '阻断'
                    : item.status === 'warn'
                      ? '警告'
                      : '待检'}
              </Badge>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
