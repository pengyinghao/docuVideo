import * as React from 'react'
import { AlertTriangle, CheckCircle2, Maximize2, Pause, Play, Scissors, Settings, Volume2 } from 'lucide-react'
import { Badge, Card } from '@/components/ui'
import { MediaThumb } from '@/components/shared/MediaThumb'
import { EXPORT_QUALITY_PRESET_MAP, type ExportQualityPreset } from '@/lib/tauriMappers'
import { formatMmSs } from '@/lib/workbench'

export function ExportPreviewCard({
  projectName,
  episodeLabel,
  thumbnail,
  keptTotalSec,
  exportSpeed = 1,
  exportVertical = false,
  fullFidelity = false,
}: {
  projectName: string
  episodeLabel?: string
  thumbnail?: string
  keptTotalSec: number
  exportSpeed?: number
  exportVertical?: boolean
  fullFidelity?: boolean
}) {
  const [playing, setPlaying] = React.useState(false)
  const outputSec = exportSpeed > 0 ? keptTotalSec / exportSpeed : keptTotalSec

  return (
    <Card className="p-5">
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-bold text-[#173342]">
          <Play className="h-4 w-4 fill-[#0e9f8a] text-[#0e9f8a]" />
          成片预览
        </h2>
        <div className="flex items-center gap-1.5">
          <Badge variant={fullFidelity ? 'default' : 'neutral'} className="text-[10px]">
            {fullFidelity ? '完全保真' : '智能删减'}
          </Badge>
          {exportVertical && (
            <Badge variant="info" className="text-[10px]">
              9:16 竖屏
            </Badge>
          )}
          {Math.abs(exportSpeed - 1) > 0.01 && (
            <Badge variant="default" className="text-[10px] tabular-nums">
              {exportSpeed.toFixed(2)}×
            </Badge>
          )}
        </div>
      </div>
      <div className="relative overflow-hidden rounded-2xl bg-[#10222c]">
        <MediaThumb
          src={thumbnail}
          alt={`${projectName} 成片预览`}
          fallbackLabel="暂无封面"
          className="aspect-video w-full object-cover"
          placeholderClassName="from-[#132934] to-[#0d1c24] text-white/55"
          iconClassName="h-8 w-8 opacity-60"
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-black/55 via-black/15 to-transparent p-5">
          <div
            className="text-2xl font-black leading-tight text-[#ffe24a]"
            style={{ textShadow: '0 2px 10px rgba(0,0,0,0.75)' }}
          >
            {projectName}
          </div>
          {episodeLabel && (
            <div
              className="mt-1 text-xl font-black text-white"
              style={{ textShadow: '0 2px 10px rgba(0,0,0,0.75)' }}
            >
              {episodeLabel}
            </div>
          )}
          <div className="mt-3 inline-block rounded bg-[#f5d32c] px-2.5 py-0.5 text-xs font-extrabold text-[#173342]">
            纯画面原创中文解说
          </div>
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

        <div className="flex items-center justify-between bg-black/75 px-3.5 py-2 text-xs text-white">
          <span className="tabular-nums">00:00 / {formatMmSs(outputSec)}</span>
          <div className="flex items-center gap-2.5 text-white/85">
            <Volume2 className="h-3.5 w-3.5" />
            <Maximize2 className="h-3.5 w-3.5" />
            <Settings className="h-3.5 w-3.5" />
          </div>
        </div>
      </div>
    </Card>
  )
}

interface QualityChecklistCardProps {
  sourceTotalSec: number
  keptTotalSec: number
  deletedCount: number
  deAiHitCount: number
  originalityAvg: number | null
  naturalnessScore?: number | null
  naturalnessStatus?: string | null
  subtitleSyncMaxErrorMs?: number | null
  subtitleSyncChecked?: boolean
  subtitleAnchoredCount?: number | null
  subtitleFallbackCount?: number | null
  exportSpeed?: number
  exportVertical?: boolean
  fullFidelity?: boolean
  bgmEnabled?: boolean
  bgmApproved?: boolean
  loudnessNorm?: boolean
  bgmDucking?: boolean
  encoder?: 'libx264' | 'h264_videotoolbox'
  qualityPreset?: ExportQualityPreset
}

export function QualityChecklistCard({
  sourceTotalSec,
  keptTotalSec,
  deletedCount,
  deAiHitCount,
  originalityAvg,
  naturalnessScore = null,
  naturalnessStatus = null,
  subtitleSyncMaxErrorMs = null,
  subtitleSyncChecked = false,
  subtitleAnchoredCount = null,
  subtitleFallbackCount = null,
  exportSpeed = 1,
  exportVertical = false,
  fullFidelity = false,
  bgmEnabled = false,
  bgmApproved = false,
  loudnessNorm = true,
  bgmDucking = true,
  encoder = 'libx264',
  qualityPreset = 'balanced',
}: QualityChecklistCardProps) {
  const presetMeta = EXPORT_QUALITY_PRESET_MAP[qualityPreset]
  const outputSec = exportSpeed > 0 ? keptTotalSec / exportSpeed : keptTotalSec
  const compressionRatio =
    sourceTotalSec > 0
      ? Math.round(((sourceTotalSec - keptTotalSec) / sourceTotalSec) * 100)
      : 0

  const rows: Array<{
    label: string
    detail: string
    status: 'pass' | 'warn' | 'pending'
  }> = [
    {
      label: '文案原创性',
      detail:
        originalityAvg === null
          ? '未检测到已保存文案，待撰写/生成'
          : `均值 ${originalityAvg}%（纯画面原创撰写）`,
      status: originalityAvg === null ? 'pending' : originalityAvg >= 85 ? 'pass' : 'warn',
    },
    {
      label: '去 AI 味检测',
      detail: deAiHitCount === 0 ? '0 处套话命中' : `命中 ${deAiHitCount} 处套话，建议返回工作台一键替换`,
      status: deAiHitCount === 0 ? 'pass' : 'warn',
    },
    {
      label: '配音自然度',
      detail:
        naturalnessScore === null
          ? '未检测（请在工作台完成配音合成后自动写入）'
          : `${naturalnessScore.toFixed(1)} 分 · ${naturalnessStatus === 'needsWork' ? '需优化' : '建议试听复核'}`,
      status:
        naturalnessScore === null
          ? 'pending'
          : naturalnessScore >= 70
            ? 'pass'
            : 'warn',
    },
    {
      label: '字幕同步误差',
      detail:
        !subtitleSyncChecked || subtitleSyncMaxErrorMs === null
          ? '待检测（尚未执行 ASR 强制对齐）'
          : `最大误差 ${Math.round(subtitleSyncMaxErrorMs)}ms${
              subtitleAnchoredCount !== null
                ? `（锚定 ${subtitleAnchoredCount} / 回退 ${subtitleFallbackCount ?? 0}）`
                : ''
            }`,
      status:
        !subtitleSyncChecked || subtitleSyncMaxErrorMs === null
          ? 'pending'
          : subtitleSyncMaxErrorMs <= 300
            ? 'pass'
            : 'warn',
    },
    {
      label: '输出规格与配乐',
      detail: `${exportVertical ? '1080×1920（9:16 竖屏裁切）' : '1920×1080（16:9 横屏）'} · ${exportSpeed.toFixed(2)}× · ${encoder} (${presetMeta.preset}/CRF ${presetMeta.crf})${
        loudnessNorm ? ' · −14 LUFS 响度规范' : ' · 原始响度'
      } · ${
        bgmEnabled
          ? `${bgmApproved ? 'BGM 已授权' : 'BGM 未确认授权'}${bgmDucking ? '（自动闪避开）' : '（自动闪避关）'}`
          : '无 BGM'
      }`,
      status: bgmEnabled && !bgmApproved ? 'warn' : 'pass',
    },
  ]

  return (
    <Card className="p-5">
      <h2 className="mb-3.5 flex items-center gap-2 text-base font-bold text-[#173342]">
        <CheckCircle2 className="h-4 w-4 text-[#0e9f8a]" />
        质量检查清单
      </h2>

      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#d4ebe2] bg-[#edf9f4] px-3.5 py-2.5 text-xs tabular-nums">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[#173342]">
          <Scissors className="h-3.5 w-3.5 text-[#0e9f8a]" />
          成片摘要
        </span>
        <span className="font-semibold text-[#0b6b5c]">
          {fullFidelity
            ? `完全保真：原片 ${formatMmSs(sourceTotalSec)} → 成片 ${formatMmSs(outputSec)}（保留全部源画面 / ${exportSpeed.toFixed(2)}×）`
            : `原片 ${formatMmSs(sourceTotalSec)} → 剪辑 ${formatMmSs(keptTotalSec)} → 成片 ${formatMmSs(outputSec)}（删 ${deletedCount} 段 / 省 ${compressionRatio}% / ${exportSpeed.toFixed(2)}×）`}
        </span>
      </div>

      <ul className="space-y-2.5 text-sm text-[#35515e]">
        {rows.map((row) => (
          <li key={row.label} className="flex items-start justify-between gap-2">
            <span className="flex items-start gap-2">
              {row.status === 'pass' ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#0e9f8a]" />
              ) : (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#d48b17]" />
              )}
              <span>
                <span className="font-semibold text-[#173342]">{row.label}：</span>
                <span className="text-xs text-[#526c78]">{row.detail}</span>
              </span>
            </span>
            <Badge
              variant={
                row.status === 'pass'
                  ? 'default'
                  : row.status === 'pending'
                    ? 'neutral'
                    : 'warning'
              }
              className="shrink-0 px-2 py-0 text-[10px]"
            >
              {row.status === 'pass' ? '通过' : row.status === 'pending' ? '未检测' : '待优化'}
            </Badge>
          </li>
        ))}
      </ul>
    </Card>
  )
}
