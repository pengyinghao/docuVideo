import * as React from 'react'
import {
  Clapperboard,
  Download,
  Film,
  Home,
  ListChecks,
  Play,
  Settings,
  Wand2,
} from 'lucide-react'
import { SidebarQuotaPanel } from './SidebarQuotaPanel'
import type { CliQuotasResponse } from '@/lib/tauriBindings'
import { isMacTauriWindow } from '@/lib/platform'
import { cn } from '@/lib/utils'
import type { PageId } from '@/types/app'

interface NavItemConfig {
  id: PageId
  label: string
  icon: React.ComponentType<{ className?: string }>
  matchPages: PageId[]
}

const NAV_ITEMS: NavItemConfig[] = [
  { id: 'categories', label: '项目', icon: Home, matchPages: ['categories', 'category-videos'] },
  {
    id: 'style-training',
    label: '风格训练',
    icon: Wand2,
    matchPages: ['style-training', 'training-result'],
  },
  { id: 'assets', label: '素材中心', icon: Film, matchPages: ['assets'] },
  {
    id: 'workbench',
    label: '解说配音工作台',
    icon: Clapperboard,
    matchPages: ['workbench'],
  },
  { id: 'export', label: '导出', icon: Download, matchPages: ['export'] },
  { id: 'tasks', label: '任务中心', icon: ListChecks, matchPages: ['tasks'] },
  { id: 'settings', label: '设置', icon: Settings, matchPages: ['settings'] },
]

interface SidebarNavProps {
  activePage: PageId
  onNavigate: (page: PageId) => void
  taskCount: number
  showCodexQuota: boolean
  showGeminiQuota: boolean
  cliQuotas: CliQuotasResponse | null
  quotasLoading: boolean
  isTauri: boolean
  onRefreshQuotas: () => void
}

export function SidebarNav({
  activePage,
  onNavigate,
  taskCount,
  showCodexQuota,
  showGeminiQuota,
  cliQuotas,
  quotasLoading,
  isTauri,
  onRefreshQuotas,
}: SidebarNavProps) {
  const isMacOverlay = React.useMemo(() => isMacTauriWindow(), [])

  return (
    <aside className="relative flex w-[216px] shrink-0 flex-col justify-between border-r border-[var(--border)] bg-[var(--card)] xl:w-[256px]">
      <svg
        viewBox="0 0 264 140"
        className="pointer-events-none absolute bottom-0 left-0 w-full opacity-65"
        aria-hidden="true"
      >
        <path d="M0 78 C64 42, 138 112, 264 60 L264 140 L0 140 Z" fill="#dcf3ea" />
        <path d="M0 104 C84 78, 172 132, 264 92 L264 140 L0 140 Z" fill="#c6ecdf" opacity="0.65" />
      </svg>

      <div className="relative z-10 flex flex-col">
        {isMacOverlay && (
          <div
            data-tauri-drag-region="deep"
            className="h-[38px] w-full shrink-0 select-none"
            aria-hidden="true"
          />
        )}
        <div
          data-tauri-drag-region
          className="flex h-[68px] items-center gap-3 px-5 select-none"
        >
          <button
            type="button"
            onClick={() => onNavigate('categories')}
            aria-label="返回项目总览"
            className="flex cursor-pointer items-center gap-3 rounded-xl text-left outline-none focus-visible:shadow-[var(--control-focus-shadow)]"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#0e9f8a] to-[#085e51] text-white shadow-[0_6px_16px_rgba(10,124,107,0.28)]">
              <Play className="h-5 w-5 fill-current pl-0.5" />
            </span>
            <span className="flex flex-col">
              <span className="text-[16px] font-bold leading-tight tracking-tight text-[#173342]">
                AI视频二次创作系统
              </span>
              <span className="mt-0.5 text-[11px] font-medium text-[var(--ink-subtle)]">
                让好内容更有价值
              </span>
            </span>
          </button>
        </div>

        <nav className="mt-2 flex flex-col gap-1 px-3.5" aria-label="主导航">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon
            const isActive = item.matchPages.includes(activePage)
            return (
              <button
                key={item.id}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => onNavigate(item.id)}
                className={cn(
                  'group flex h-11 w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 text-[13.5px] font-medium outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:shadow-[var(--control-focus-shadow)] xl:gap-3 xl:px-3.5 xl:text-[14px]',
                  isActive
                    ? 'bg-[var(--secondary)] font-semibold text-[var(--secondary-foreground)] shadow-[inset_0_0_0_1px_rgba(14,159,138,0.14)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[#f2faf7] hover:text-[var(--foreground)]'
                )}
              >
                <Icon
                  className={cn(
                    'h-[18px] w-[18px] transition-colors',
                    isActive ? 'text-[#0e9f8a]' : 'text-[#718b96] group-hover:text-[#0e9f8a]'
                  )}
                />
                <span>{item.label}</span>
                {item.id === 'tasks' && (
                  <span className="ml-auto rounded-full bg-[#e6f5ef] px-2 py-0.5 text-[11px] font-semibold text-[#0b6b5c] tabular-nums">
                    {taskCount}
                  </span>
                )}
              </button>
            )
          })}
        </nav>
      </div>

      <SidebarQuotaPanel
        showCodex={showCodexQuota}
        showGemini={showGeminiQuota}
        quotas={cliQuotas}
        loading={quotasLoading}
        isTauri={isTauri}
        onRefresh={onRefreshQuotas}
      />
    </aside>
  )
}
