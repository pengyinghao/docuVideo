import * as React from 'react'
import {
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Clock,
  Loader2,
  Plus,
  Trash2,
} from 'lucide-react'
import { Badge, Button, Card } from '@/components/ui'
import { MediaThumb } from '@/components/shared/MediaThumb'
import type { WorkbenchMaterialEntry } from '@/lib/workbenchMaterials'

interface WorkbenchMaterialBarProps {
  entries: WorkbenchMaterialEntry[]
  addableCount: number
  isExpanded?: boolean
  onSelectMaterial: (materialId: string) => void
  onOpenAddDialog: () => void
  onDeleteMaterial: (entry: WorkbenchMaterialEntry) => void
}

export const WorkbenchMaterialBar = React.memo(function WorkbenchMaterialBar({
  entries,
  addableCount,
  isExpanded: defaultExpanded = true,
  onSelectMaterial,
  onOpenAddDialog,
  onDeleteMaterial,
}: WorkbenchMaterialBarProps) {
  const [expanded, setExpanded] = React.useState(defaultExpanded)
  const busyCount = React.useMemo(
    () => entries.filter((e) => e.status.isBusy).length,
    [entries]
  )

  return (
    <Card className="min-w-0 max-w-full overflow-hidden px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-1.5 py-0.5 text-xs font-bold text-[#173342] transition-colors hover:bg-[#eff7f3]"
            aria-expanded={expanded}
            aria-label={expanded ? '收起工作台视频列表' : '展开工作台视频列表'}
          >
            <Clapperboard className="h-3.5 w-3.5 text-[#0e9f8a]" />
            <span>工作台视频</span>
            <Badge variant="neutral" className="px-1.5 py-0 text-[10px] tabular-nums">
              {entries.length} 部
            </Badge>
            {busyCount > 0 && (
              <Badge variant="info" className="inline-flex items-center gap-1 px-1.5 py-0 text-[10px] tabular-nums">
                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                {busyCount} 项后台处理中
              </Badge>
            )}
            {expanded ? (
              <ChevronUp className="h-3.5 w-3.5 text-[#7a929e]" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-[#7a929e]" />
            )}
          </button>

          {!expanded && entries.length > 0 && (
            <span className="hidden truncate text-[11px] text-[#617981] sm:inline">
              当前：{entries.find((e) => e.isActive)?.title ?? entries[0]?.title}
            </span>
          )}
        </div>

        <Button
          size="sm"
          variant="outline"
          className="h-7 shrink-0 gap-1 border-[#bfe3d6] bg-[#f4fbf8] px-2.5 text-[11px] font-semibold text-[#0b6b5c] hover:bg-[#e2f5ee]"
          onClick={onOpenAddDialog}
        >
          <Plus className="h-3.5 w-3.5" />
          添加视频
          {addableCount > 0 && (
            <span className="ml-0.5 rounded-full bg-[#0e9f8a]/15 px-1.5 text-[10px] tabular-nums text-[#0b6b5c]">
              {addableCount}
            </span>
          )}
        </Button>
      </div>

      {expanded && (
        <div
          className="mt-2 flex min-w-0 max-w-full gap-2 overflow-x-auto pb-1"
          role="list"
          aria-label="工作台多视频列表"
        >
          {entries.length === 0 && (
            <div className="flex w-full items-center justify-between gap-3 rounded-xl border border-dashed border-[#cde4da] bg-[#f8fcfa] px-3 py-2 text-xs text-[#617981]">
              <span>工作台暂无视频，点击右侧「添加视频」从素材池加入，或导入本地视频开始剪辑。</span>
              <Button size="sm" className="h-7 shrink-0 px-2.5 text-[11px]" onClick={onOpenAddDialog}>
                <Plus className="h-3 w-3" />
                添加视频
              </Button>
            </div>
          )}

          {entries.map((entry) => {
            const active = entry.isActive
            const pct = entry.status.isBusy ? entry.status.progress ?? 0 : null
            return (
              <div
                key={entry.id}
                role="listitem"
                data-material-id={entry.id}
                data-active={active ? 'true' : 'false'}
                className={`group relative flex w-[224px] shrink-0 items-center gap-2 rounded-xl border p-1.5 transition-colors ${
                  active
                    ? 'border-[#0e9f8a] bg-[#eaf8f3] ring-1 ring-[#0e9f8a]/25'
                    : 'border-[#e1eee8] bg-[#fbfefd] hover:border-[#b9dfd2] hover:bg-[#f4fbf8]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectMaterial(entry.id)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                  title={entry.title}
                >
                  <div className="relative h-10 w-16 shrink-0 overflow-hidden rounded-lg bg-[#dfece6] ring-1 ring-black/5">
                    <MediaThumb
                      src={entry.thumbnail}
                      alt={entry.title}
                      className="h-full w-full object-cover"
                      iconClassName="h-3.5 w-3.5"
                    />
                    <span className="absolute bottom-0.5 right-0.5 rounded bg-black/70 px-1 py-0 text-[9px] font-medium leading-tight text-white tabular-nums">
                      {entry.durationLabel}
                    </span>
                  </div>

                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-1 pr-5">
                      <span
                        className={`truncate text-[11px] font-semibold leading-tight ${
                          active ? 'text-[#085c4f]' : 'text-[#173342]'
                        }`}
                      >
                        {entry.title}
                      </span>
                    </div>

                    <div className="flex items-center gap-1">
                      <Badge
                        variant={entry.status.variant}
                        className="inline-flex shrink-0 items-center gap-0.5 px-1.5 py-0 text-[9px] leading-[15px]"
                      >
                        {entry.status.isBusy && (
                          <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        )}
                        {entry.status.label}
                      </Badge>
                      {entry.isDemo && (
                        <Badge variant="warning" className="shrink-0 px-1 py-0 text-[9px] leading-[15px]">
                          演示
                        </Badge>
                      )}
                      {!entry.status.isBusy && (
                        <span className="truncate text-[10px] text-[#617981] tabular-nums">
                          {entry.summaryText}
                        </span>
                      )}
                    </div>

                    {entry.status.isBusy && (
                      <div className="flex items-center gap-1.5 pt-0.5">
                        <div className="h-1 flex-1 overflow-hidden rounded-full bg-[#d8ede6]">
                          <div
                            className="h-full rounded-full bg-[#0e9f8a] transition-all"
                            style={{ width: `${Math.max(4, pct ?? 0)}%` }}
                          />
                        </div>
                        <span className="text-[9px] font-medium text-[#0b6b5c] tabular-nums">
                          {pct !== null && pct > 0 ? `${pct}%` : '排队'}
                        </span>
                      </div>
                    )}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onDeleteMaterial(entry)
                  }}
                  aria-label={`删除 ${entry.title}`}
                  title="删除此视频"
                  className="absolute right-1 top-1 flex h-5 w-5 cursor-pointer items-center justify-center rounded-md text-[#8aa3ad] opacity-75 transition-opacity hover:bg-[#ffeaea] hover:text-[#b33838] group-hover:opacity-100"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            )
          })}

          {entries.length > 0 && (
            <button
              type="button"
              onClick={onOpenAddDialog}
              className="flex w-[112px] shrink-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-[#bfe3d6] bg-[#f8fcfa] px-2 py-1.5 text-[11px] font-semibold text-[#0b6b5c] transition-colors hover:border-[#0e9f8a] hover:bg-[#e8f7f2]"
              aria-label="添加视频到工作台"
            >
              <Plus className="h-4 w-4 text-[#0e9f8a]" />
              <span>添加视频</span>
              {addableCount > 0 && (
                <span className="inline-flex items-center gap-0.5 text-[9px] font-normal text-[#617981] tabular-nums">
                  <Clock className="h-2.5 w-2.5" />
                  {addableCount} 条就绪
                </span>
              )}
            </button>
          )}
        </div>
      )}
    </Card>
  )
})
