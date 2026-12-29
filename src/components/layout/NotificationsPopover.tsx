import { Bell } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui'
import type { PageId } from '@/types/app'

const NOTIFICATIONS: Array<{ title: string; desc: string; time: string; page: PageId }> = [
  {
    title: '风格档案 v3 训练完成',
    desc: '置信度 92%，可直接应用至巴铁维修分类',
    time: '5 分钟前',
    page: 'training-result',
  },
  {
    title: '非洲野生动物纪录片抓取完成',
    desc: '纯画面已就绪，可创建解说工作台',
    time: '18 分钟前',
    page: 'assets',
  },
  {
    title: '第27集导出待权利风险确认',
    desc: '检测到未知版权片段，请复核后继续导出',
    time: '26 分钟前',
    page: 'export',
  },
]

export function NotificationsPopover({ onNavigate }: { onNavigate: (page: PageId) => void }) {
  return (
    <Popover>
      <PopoverTrigger className="relative inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border border-[#d7e8e0] bg-white text-[#46616e] outline-none transition-[border-color,background-color,color,box-shadow] hover:border-[#26b8a0] hover:text-[#0b6b5c] focus-visible:border-[#0e9f8a] focus-visible:shadow-[0_0_0_2px_rgba(14,159,138,0.12)]">
        <Bell className="h-[18px] w-[18px]" />
        <span className="absolute right-2.5 top-2.5 h-2 w-2 rounded-full bg-[#e65a5a] ring-2 ring-white" />
        <span className="sr-only">系统通知</span>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-3.5">
        <div className="mb-2.5 flex items-center justify-between">
          <span className="text-sm font-semibold text-[#173342]">消息通知</span>
          <span className="text-xs text-[#0e9f8a]">{NOTIFICATIONS.length} 条未读</span>
        </div>
        <div className="space-y-2">
          {NOTIFICATIONS.map((item) => (
            <button
              key={item.title}
              type="button"
              onClick={() => onNavigate(item.page)}
              className="block w-full cursor-pointer rounded-xl bg-[#f5fbf8] p-2.5 text-left transition-colors hover:bg-[#e5f5ee]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#173342]">{item.title}</span>
                <span className="text-[11px] text-[#7a929e]">{item.time}</span>
              </div>
              <p className="mt-1 text-xs text-[#5a7280]">{item.desc}</p>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
