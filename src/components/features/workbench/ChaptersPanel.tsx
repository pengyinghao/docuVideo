import * as React from 'react'
import { CheckCheck, CheckCircle2, Plus, RotateCcw, Scissors, Trash2 } from 'lucide-react'
import { Badge, Button, Card } from '@/components/ui'
import { getClipDuration, getClipSpeed, SEGMENT_SPEED_PRESETS } from '@/lib/edl'
import { resolveMediaSrc } from '@/lib/media'
import { CUT_REASON_META, formatMmSs } from '@/lib/workbench'
import type { WorkbenchChapter } from '@/types/app'

interface ChaptersPanelProps {
  chapters: WorkbenchChapter[]
  activeChapterId: string
  suggestedCount: number
  suggestedSavedSec: number
  deletedCount: number
  deletedSec: number
  onSelectChapter: (id: string) => void
  onToggleChapter: (id: string) => void
  onChangeChapterSpeed?: (id: string, speed: number) => void
  onApplyAllCuts: () => void
  onRestoreAll: () => void
  onAddChapter: () => void
}

export const ChaptersPanel = React.memo(function ChaptersPanel({
  chapters,
  activeChapterId,
  suggestedCount,
  suggestedSavedSec,
  deletedCount,
  deletedSec,
  onSelectChapter,
  onToggleChapter,
  onChangeChapterSpeed,
  onApplyAllCuts,
  onRestoreAll,
  onAddChapter,
}: ChaptersPanelProps) {
  return (
    <Card className="flex min-w-0 flex-col overflow-hidden p-2.5 xl:col-span-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-bold text-[#173342]">
          <Scissors className="h-4 w-4 text-[#0e9f8a]" />
          删减建议
        </h2>
        <button
          type="button"
          onClick={onAddChapter}
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[#edf8f4] px-2 py-1 text-[11px] font-medium text-[#0b6b5c] transition-colors hover:bg-[#d9f1e8]"
          title="在播放头位置分割或新增分段"
        >
          <Plus className="h-3 w-3" />
          添加分段
        </button>
      </div>

      <div className="mb-2.5 rounded-xl border border-[#d6ebe2] bg-[#f4fbf8] p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-1 text-xs font-semibold text-[#173342] tabular-nums">
          <span>
            建议删除 {suggestedCount} 段 · 可省 {formatMmSs(suggestedSavedSec)}
          </span>
          <span className="text-[11px] font-medium text-[#0e9f8a]">
            已删 {deletedCount} 段（省 {formatMmSs(deletedSec)}）
          </span>
        </div>
        <div className="mt-2 flex items-center gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            className="h-7 flex-1 text-[11px]"
            onClick={onApplyAllCuts}
          >
            <CheckCheck className="h-3 w-3" />
            全部采纳
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 flex-1 text-[11px]"
            onClick={onRestoreAll}
          >
            <RotateCcw className="h-3 w-3" />
            全部恢复
          </Button>
        </div>
      </div>

      <div className="max-h-[196px] space-y-1.5 overflow-y-auto pr-0.5 xl:max-h-[210px]">
        {chapters.map((ch) => {
          const keep = ch.status === 'keep'
          const selected = ch.id === activeChapterId
          const meta = CUT_REASON_META[ch.reasonType]
          const segSec = getClipDuration(ch)
          const clipSpeed = getClipSpeed(ch)
          const thumbSrc = resolveMediaSrc(ch.thumbnail)
          return (
            <div
              key={ch.id}
              onClick={() => onSelectChapter(ch.id)}
              className={`cursor-pointer rounded-xl border p-2 transition-colors ${
                selected
                  ? 'border-[#0e9f8a] bg-[#eefaf5] ring-1 ring-[#0e9f8a]/20'
                  : keep
                    ? 'border-[#e3f0ea] bg-[#fafefd] hover:border-[#cde5dc]'
                    : 'border-[#f4dddd] bg-[#fff9f9] opacity-85 hover:opacity-100'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <img
                    loading="lazy"
                    decoding="async"
                    src={thumbSrc || '/demo/frames/ch-1.jpg'}
                    onError={(e) => {
                      const img = e.currentTarget
                      if (!img.dataset.fallback) {
                        img.dataset.fallback = '1'
                        img.src = '/demo/frames/ch-1.jpg'
                      }
                    }}
                    alt={ch.title}
                    className="h-9 w-12 shrink-0 rounded-lg bg-[#dfece6] object-cover ring-1 ring-black/5"
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="truncate text-xs font-semibold text-[#173342]">
                        {ch.title}
                      </span>
                      <Badge variant={meta.badgeVariant} className="px-1.5 py-0 text-[10px]">
                        {meta.label}
                      </Badge>
                      {Math.abs(clipSpeed - 1) > 0.01 && (
                        <Badge variant="info" className="px-1.5 py-0 text-[10px] tabular-nums">
                          {clipSpeed}×
                        </Badge>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-[#7a929e] tabular-nums">
                      <span>{ch.range}</span>
                      <span>·</span>
                      <span>{segSec.toFixed(1)}s</span>
                      <span>·</span>
                      <span>置信 {ch.confidence}%</span>
                      {!keep && (
                        <span className="font-semibold text-[#cc3d3d]">已剔除</span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <p className="mt-1.5 text-[11px] leading-snug text-[#5a7280]">
                <span className="font-semibold text-[#35515e]">判定：</span>
                {ch.reason}
              </p>
              <p className="mt-1 line-clamp-2 rounded-lg bg-white/80 px-2 py-1 text-[11px] leading-snug text-[#617981]">
                <span className="font-medium text-[#0b6b5c]">画面简述：</span>
                {ch.sceneSummary}
              </p>

              <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-[10px] text-[#7a929e]">
                  {keep
                    ? `成片 @ ${formatMmSs(ch.timelineStart)}`
                    : ch.aiSuggestedDelete
                      ? 'AI 建议删减段'
                      : '已手动删除'}
                </span>
                <div className="flex items-center gap-1">
                  {onChangeChapterSpeed && (selected || Math.abs(clipSpeed - 1) > 0.01) && (
                    <div
                      className="inline-flex items-center rounded-full bg-white p-0.5 ring-1 ring-[#dce9e3]"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {SEGMENT_SPEED_PRESETS.map((preset) => {
                        const active = Math.abs(clipSpeed - preset) < 0.01
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => onChangeChapterSpeed(ch.id, preset)}
                            className={`cursor-pointer rounded-full px-1.5 py-0 text-[10px] font-semibold tabular-nums transition-colors ${
                              active
                                ? 'bg-[#0e9f8a] text-white'
                                : 'text-[#5a7280] hover:bg-[#eff7f3]'
                            }`}
                            title={`设置本段倍速为 ${preset}×`}
                          >
                            {preset}×
                          </button>
                        )
                      })}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      onToggleChapter(ch.id)
                    }}
                    className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${
                      keep
                        ? 'bg-[#fdecec] text-[#cc3d3d] hover:bg-[#fad8d8]'
                        : 'bg-[#ddf3ec] text-[#0b6b5c] hover:bg-[#cbece1]'
                    }`}
                  >
                    {keep ? (
                      <>
                        <Trash2 className="h-3 w-3" />
                        删除（可恢复）
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="h-3 w-3" />
                        恢复保留
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </Card>
  )
})
