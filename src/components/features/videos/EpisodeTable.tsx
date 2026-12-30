import * as React from 'react'
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Loader2,
  MoreHorizontal,
  Send,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui'
import { Sparkline } from '@/components/charts'
import { MediaThumb } from '@/components/shared/MediaThumb'
import type { EpisodeItem, EpisodeStatus, PageId } from '@/types/app'

const STATUS_META: Record<
  EpisodeStatus,
  { label: string; variant: 'info' | 'default' | 'warning' | 'neutral'; icon: React.ReactNode }
> = {
  crawling: {
    label: '抓取中',
    variant: 'info',
    icon: <Loader2 className="h-3 w-3 animate-spin" />,
  },
  exported: {
    label: '已导出',
    variant: 'default',
    icon: <CheckCircle2 className="h-3 w-3" />,
  },
  published: {
    label: '已发布',
    variant: 'warning',
    icon: <Send className="h-3 w-3" />,
  },
  pending: {
    label: '待制作',
    variant: 'neutral',
    icon: <Clock className="h-3 w-3" />,
  },
}

interface EpisodeTableProps {
  episodes: EpisodeItem[]
  selectedIds: string[]
  pageSize: string
  onToggleAll: (checked: boolean) => void
  onToggleOne: (id: string, checked: boolean) => void
  onPageSizeChange: (val: string) => void
  onOpenEpisode: (episode: EpisodeItem, targetPage: PageId) => void
  onEditEpisode?: (episode: EpisodeItem) => void
  onDeleteEpisode?: (episode: EpisodeItem) => void
}

export function EpisodeTable({
  episodes,
  selectedIds,
  pageSize,
  onToggleAll,
  onToggleOne,
  onPageSizeChange,
  onOpenEpisode,
  onEditEpisode,
  onDeleteEpisode,
}: EpisodeTableProps) {
  const allSelected = episodes.length > 0 && episodes.every((ep) => selectedIds.includes(ep.id))

  return (
    <Card className="overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-[#e5f1eb] bg-[#f7fcfa] text-xs font-semibold text-[#5a7280]">
              <th className="w-12 py-3.5 pl-5 pr-2">
                <Checkbox
                  checked={allSelected}
                  onCheckedChange={(checked) => onToggleAll(Boolean(checked))}
                  aria-label="全选集数"
                />
              </th>
              <th className="py-3.5 pr-4">集数信息</th>
              <th className="w-32 px-3 py-3.5">状态</th>
              <th className="w-24 px-3 py-3.5">时长</th>
              <th className="w-36 px-3 py-3.5">发布时间</th>
              <th className="w-40 px-3 py-3.5">发布 / 数据统计</th>
              <th className="w-36 py-3.5 pl-3 pr-5 text-right">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#edf5f1]">
            {episodes.map((ep) => {
              const status = STATUS_META[ep.status]
              const isSelected = selectedIds.includes(ep.id)
              return (
                <tr key={ep.id} className="transition-colors duration-150 hover:bg-[#f6fcf9]">
                  <td className="py-4 pl-5 pr-2">
                    <Checkbox
                      checked={isSelected}
                      onCheckedChange={(checked) => onToggleOne(ep.id, Boolean(checked))}
                      aria-label={`选择 ${ep.title}`}
                    />
                  </td>
                  <td className="py-4 pr-4">
                    <div className="flex items-center gap-3.5">
                      <MediaThumb
                        src={ep.thumbnail}
                        alt={ep.title}
                        className="h-14 w-24 shrink-0 rounded-xl object-cover ring-1 ring-[#ddebe4]"
                        iconClassName="h-5 w-5 opacity-65"
                      />
                      <div className="min-w-0">
                        <div className="truncate text-[15px] font-semibold text-[#173342]">
                          {ep.title}
                        </div>
                        <div className="mt-1 truncate text-xs text-[#7a929e]">{ep.description}</div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-4">
                    <Badge variant={status.variant}>
                      {status.icon}
                      {status.label}
                    </Badge>
                  </td>
                  <td className="px-3 py-4 text-sm font-medium text-[#46616e] tabular-nums">
                    {ep.duration}
                  </td>
                  <td className="px-3 py-4 text-sm text-[#617981] tabular-nums">
                    {ep.publishedAt}
                  </td>
                  <td className="px-3 py-4">
                    <div className="flex items-center gap-2 whitespace-nowrap">
                      <span className="text-xs font-medium text-[#617981] tabular-nums">
                        {ep.metricLabel && !ep.metricLabel.includes('播放') && !ep.metricLabel.includes('完播')
                          ? ep.metricLabel
                          : '— / 未统计'}
                      </span>
                      {ep.sparkline.length > 1 &&
                        ep.metricLabel &&
                        !ep.metricLabel.includes('播放') &&
                        !ep.metricLabel.includes('完播') && (
                          <Sparkline
                            data={ep.sparkline}
                            color={ep.metricTrend === 'up' ? '#0e9f8a' : '#9eb8b0'}
                          />
                        )}
                    </div>
                  </td>
                  <td className="py-4 pl-3 pr-5">
                    <div className="flex items-center justify-end gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        className="px-3 font-semibold"
                        onClick={() =>
                          onOpenEpisode(ep, ep.status === 'pending' ? 'workbench' : 'export')
                        }
                      >
                        {ep.status === 'pending' ? '编辑' : '查看'}
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          aria-label={`更多操作：${ep.title}`}
                          className="inline-flex h-[32px] w-[32px] cursor-pointer items-center justify-center rounded-[8px] border border-[#d5e5de] bg-white text-[#5a7280] outline-none transition-[border-color,color,box-shadow] duration-150 hover:border-[#26b8a0] hover:text-[#0b6b5c] focus-visible:border-[#0e9f8a] focus-visible:shadow-[0_0_0_2px_rgba(14,159,138,0.12)]"
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-48">
                          <DropdownMenuItem onClick={() => onOpenEpisode(ep, 'workbench')}>
                            进入解说配音工作台
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => onOpenEpisode(ep, 'export')}>
                            导出与质检门禁
                          </DropdownMenuItem>
                          {onEditEpisode && (
                            <DropdownMenuItem onClick={() => onEditEpisode(ep)}>
                              编辑集数信息
                            </DropdownMenuItem>
                          )}
                          {onDeleteEpisode && (
                            <DropdownMenuItem
                              onClick={() => onDeleteEpisode(ep)}
                              className="text-[#cc3d3d]"
                            >
                              删除此集
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </td>
                </tr>
              )
            })}

            {episodes.length === 0 && (
              <tr>
                <td colSpan={7} className="py-12 text-center text-sm text-[#7a929e]">
                  暂无符合条件的集数，试试切换筛选条件或点击“新建集数”。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#edf5f1] bg-[#fafdfb] px-5 py-3.5 text-xs text-[#617981]">
        <span className="tabular-nums">
          共 {episodes.length} 集，已选 {selectedIds.length} 集
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="inline-flex h-[32px] w-[32px] cursor-pointer items-center justify-center rounded-[8px] border border-[#d5e5de] bg-white text-[#617981] transition-colors hover:border-[#26b8a0] hover:text-[#0b6b5c]"
            aria-label="上一页"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="inline-flex h-[32px] min-w-[32px] items-center justify-center rounded-[8px] bg-[#0e9f8a] px-2 font-semibold text-white tabular-nums">
            1
          </span>
          <button
            type="button"
            className="inline-flex h-[32px] w-[32px] cursor-pointer items-center justify-center rounded-[8px] border border-[#d5e5de] bg-white text-[#617981] transition-colors hover:border-[#26b8a0] hover:text-[#0b6b5c]"
            aria-label="下一页"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <Select value={pageSize} onValueChange={(v) => onPageSizeChange(v ?? '20')}>
            <SelectTrigger size="small" className="min-w-[88px]" aria-label="每页显示条数">
              <SelectValue>{pageSize} 条/页</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="10">10 条/页</SelectItem>
              <SelectItem value="20">20 条/页</SelectItem>
              <SelectItem value="50">50 条/页</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
    </Card>
  )
}
