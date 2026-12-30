import { Bell } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui'
import type { BatchTaskItem, PageId } from '@/types/app'

interface NotificationsPopoverProps {
  onNavigate: (page: PageId) => void
  tasks?: BatchTaskItem[]
  isTauri?: boolean
}

export function NotificationsPopover({
  onNavigate,
  tasks = [],
  isTauri = false,
}: NotificationsPopoverProps) {
  const recentItems = tasks.slice(0, 5).map((t) => ({
    id: t.id,
    title: `${t.episodeLabel} · ${t.stageLabel ?? '任务'}`,
    desc: t.failureReason || t.statusText,
    time: t.progress !== null ? `${t.progress}%` : '--',
    page: (t.stage === 'export' ? 'export' : t.stage === 'crawl' ? 'style-training' : 'tasks') as PageId,
    isDemo: t.isDemo,
  }))

  return (
    <Popover>
      <PopoverTrigger className="relative inline-flex h-[34px] w-[34px] cursor-pointer items-center justify-center rounded-full border border-[#d7e8e0] bg-white text-[#46616e] outline-none transition-[border-color,background-color,color,box-shadow] hover:border-[#26b8a0] hover:text-[#0b6b5c] focus-visible:border-[#0e9f8a] focus-visible:shadow-[0_0_0_2px_rgba(14,159,138,0.12)]">
        <Bell className="h-[16px] w-[16px]" />
        {recentItems.length > 0 && (
          <span className="absolute right-[7px] top-[7px] h-[7px] w-[7px] rounded-full bg-[#e65a5a] ring-2 ring-white" />
        )}
        <span className="sr-only">系统通知</span>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-3.5">
        <div className="mb-2.5 flex items-center justify-between">
          <span className="text-sm font-semibold text-[#173342]">
            {isTauri ? '最近任务动态' : '消息通知（演示）'}
          </span>
          <span className="text-xs text-[#0e9f8a] tabular-nums">{recentItems.length} 条</span>
        </div>
        {recentItems.length === 0 ? (
          <div className="rounded-xl bg-[#f5fbf8] p-4 text-center text-xs text-[#7a929e]">
            暂无新任务动态
          </div>
        ) : (
          <div className="space-y-2">
            {recentItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.page)}
                className="block w-full cursor-pointer rounded-xl bg-[#f5fbf8] p-2.5 text-left transition-colors hover:bg-[#e5f5ee]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-semibold text-[#173342]">
                    {item.title}
                    {item.isDemo ? '（示例）' : ''}
                  </span>
                  <span className="shrink-0 text-[11px] text-[#7a929e] tabular-nums">{item.time}</span>
                </div>
                <p className="mt-1 line-clamp-2 text-xs text-[#5a7280]">{item.desc}</p>
              </button>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
