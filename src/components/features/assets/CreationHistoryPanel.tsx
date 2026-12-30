import * as React from 'react'
import {
  Check,
  Copy,
  ExternalLink,
  FolderOutput,
  History,
  Search,
  Trash2,
} from 'lucide-react'
import { Badge, Button, Card, Input } from '@/components/ui'
import { MediaThumb } from '@/components/shared/MediaThumb'
import {
  formatDurationMmSs,
  formatHistoryStatusLabel,
  formatShortHistoryDate,
} from '@/lib/tauriMappers'
import type { CreationHistoryRecord } from '@/lib/tauriBindings'

interface CreationHistoryPanelProps {
  records: CreationHistoryRecord[]
  loading?: boolean
  onSearch?: (query: string) => void
  onRemove?: (id: string) => void | Promise<void>
  onJumpProject?: (projectId: string) => void
  onCopy?: (text: string, label: string) => void
}

function statusVariant(status: string): 'default' | 'neutral' | 'danger' {
  if (status === 'exported') return 'default'
  if (status === 'discarded') return 'danger'
  return 'neutral'
}

export function CreationHistoryPanel({
  records,
  loading = false,
  onSearch,
  onRemove,
  onJumpProject,
  onCopy,
}: CreationHistoryPanelProps) {
  const [query, setQuery] = React.useState('')
  const [copiedId, setCopiedId] = React.useState<string | null>(null)

  const handleCopy = async (id: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      onCopy?.(text, label)
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur))
      }, 1600)
    } catch {
      onCopy?.(text, label)
    }
  }

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return records
    return records.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.canonicalUrl.toLowerCase().includes(q) ||
        (r.videoId ?? '').toLowerCase().includes(q) ||
        (r.lastProjectName ?? '').toLowerCase().includes(q) ||
        (r.lastExportPath ?? '').toLowerCase().includes(q)
    )
  }, [records, query])

  return (
    <Card className="space-y-3 border-[#dcebe4] bg-[#fbfefd] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-bold text-[#173342]">
          <History className="h-4 w-4 text-[#0e9f8a]" />
          <span>已做过的来源视频历史</span>
          <Badge variant="neutral" className="tabular-nums">
            {records.length} 条
          </Badge>
        </div>
        <div className="w-full sm:w-[260px]">
          <Input
            value={query}
            onChange={(e) => {
              const val = e.target.value
              setQuery(val)
              onSearch?.(val)
            }}
            placeholder="筛选标题、视频 ID、项目或路径"
            prefix={<Search />}
            allowClear
          />
        </div>
      </div>

      {loading && records.length === 0 ? (
        <div className="py-6 text-center text-xs text-[#617981]">正在加载制作历史…</div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#cde2d8] bg-white px-4 py-6 text-center text-xs text-[#617981]">
          {records.length === 0
            ? '暂无已做过的来源视频记录；素材进入使用/废弃或完成导出后会自动沉淀在此（不含风格参考视频）。'
            : '没有符合筛选条件的制作历史记录。'}
        </div>
      ) : (
        <div className="max-h-[280px] space-y-2 overflow-y-auto pr-1">
          {filtered.map((rec) => (
            <div
              key={rec.id}
              className="flex flex-col gap-2.5 rounded-xl border border-[#e3efe9] bg-white p-2.5 sm:flex-row sm:items-center"
            >
              <div className="relative h-14 w-24 shrink-0 overflow-hidden rounded-lg bg-[#162730]">
                <MediaThumb
                  src={rec.thumbnail}
                  alt={rec.title}
                  className="h-full w-full object-cover"
                  placeholderClassName="from-[#1b333f] to-[#12242d] text-white/45"
                  iconClassName="h-4 w-4"
                />
                {rec.durationSec > 0 && (
                  <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1 py-0.5 text-[9px] font-semibold text-white tabular-nums">
                    {formatDurationMmSs(rec.durationSec)}
                  </span>
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-xs font-bold text-[#173342]" title={rec.title}>
                    {rec.title}
                  </span>
                  <Badge variant={statusVariant(rec.status)} className="px-1.5 py-0 text-[10px]">
                    {formatHistoryStatusLabel(rec.status)}
                  </Badge>
                  {rec.exportCount > 0 && (
                    <Badge variant="default" className="px-1.5 py-0 text-[10px] tabular-nums">
                      导出 {rec.exportCount} 次
                    </Badge>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[#5a7280] tabular-nums">
                  <span>
                    项目：{rec.lastProjectName || rec.lastProjectId || '未关联'}
                  </span>
                  <span>最近使用：{formatShortHistoryDate(rec.lastUsedAt)}</span>
                  <span className="inline-flex min-w-0 items-center gap-1 font-mono text-[10px] text-[#46616e]">
                    <span className="max-w-[260px] truncate" title={rec.canonicalUrl}>
                      {rec.canonicalUrl}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopy(rec.id, rec.canonicalUrl, '来源地址')}
                      className="shrink-0 cursor-pointer rounded p-0.5 text-[#0e9f8a] hover:bg-[#e8f7f2]"
                      aria-label="复制来源地址"
                    >
                      {copiedId === rec.id ? (
                        <Check className="h-3 w-3" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </button>
                  </span>
                </div>

                {rec.lastExportPath && (
                  <div
                    className="flex items-center gap-1 truncate font-mono text-[10px] text-[#617981]"
                    title={rec.lastExportPath}
                  >
                    <FolderOutput className="h-3 w-3 shrink-0 text-[#0e9f8a]" />
                    <span className="truncate">最近导出：{rec.lastExportPath}</span>
                  </div>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5 sm:flex-col sm:items-end">
                {rec.lastProjectId && onJumpProject && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onJumpProject(rec.lastProjectId!)}
                  >
                    <ExternalLink className="h-3 w-3" />
                    打开项目
                  </Button>
                )}
                {onRemove && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-[#b33838] hover:bg-[#fff0f0]"
                    onClick={() => void onRemove(rec.id)}
                  >
                    <Trash2 className="h-3 w-3" />
                    移除
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}
