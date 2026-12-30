import {
  ChevronDown,
  Clapperboard,
  FolderKanban,
  ListChecks,
  Settings,
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui'
import { cn } from '@/lib/utils'
import { ProjectSwitcher } from './ProjectSwitcher'
import { NotificationsPopover } from './NotificationsPopover'
import type { BatchTaskItem, CategoryItem, PageId, ProjectAccount } from '@/types/app'

interface TopHeaderProps {
  activePage: PageId
  onNavigate: (page: PageId) => void
  projects: ProjectAccount[]
  activeProject: ProjectAccount | null
  onSelectProject: (projectId: string) => void
  onOpenCreateProject: () => void
  categories: CategoryItem[]
  activeCategory: CategoryItem | null
  onSelectCategory: (categoryId: string) => void
  activeEpisodeLabel?: string
  selectedStyleVersion?: number
  tasks?: BatchTaskItem[]
  isTauri?: boolean
}

export function TopHeader({
  activePage,
  onNavigate,
  projects,
  activeProject,
  onSelectProject,
  onOpenCreateProject,
  categories,
  activeCategory,
  onSelectCategory,
  activeEpisodeLabel,
  selectedStyleVersion,
  tasks = [],
  isTauri = false,
}: TopHeaderProps) {
  return (
    <header
      data-tauri-drag-region
      className="flex h-[56px] shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] bg-white/80 px-4 select-none backdrop-blur-md xl:h-[60px] xl:gap-4 xl:px-7"
    >
      <div data-tauri-drag-region className="flex min-w-0 flex-1 items-center gap-2.5">
        <ProjectSwitcher
          projects={projects}
          activeProject={activeProject}
          onSelectProject={onSelectProject}
          onOpenCreate={onOpenCreateProject}
        />

        {(activePage === 'category-videos' || activePage === 'export') && (
          <DropdownMenu>
            <DropdownMenuTrigger className="inline-flex h-[34px] cursor-pointer items-center gap-2 rounded-full border border-[#d7e8e0] bg-white px-3 text-[13px] font-medium text-[#173342] outline-none transition-[border-color,background-color,box-shadow] hover:border-[#26b8a0] hover:bg-[#f7fcfa] focus-visible:border-[#0e9f8a] focus-visible:shadow-[0_0_0_2px_rgba(14,159,138,0.12)]">
              <FolderKanban className="h-4 w-4 text-[#0e9f8a]" />
              <span>
                {activeCategory ? `${activeCategory.name} ${activeCategory.episodeCount}集` : '暂无分类'}
              </span>
              <ChevronDown className="h-3.5 w-3.5 text-[#617981]" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuGroup>
                <DropdownMenuLabel>切换分类</DropdownMenuLabel>
                {categories.map((cat) => (
                  <DropdownMenuItem key={cat.id} onClick={() => onSelectCategory(cat.id)}>
                    <span className="flex-1">{cat.name}</span>
                    <span className="text-xs text-[#7a929e] tabular-nums">{cat.episodeCount}集</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => onNavigate('categories')}>
                查看全部分类总览
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        {(activePage === 'style-training' || activePage === 'training-result') && (
          <div className="ml-1 inline-flex items-center rounded-full border border-[#d7e8e0] bg-[#f4faf7] p-[3px]">
            <button
              type="button"
              onClick={() => onNavigate('style-training')}
              className={cn(
                'inline-flex h-[28px] cursor-pointer items-center rounded-full px-3 text-[12.5px] font-medium transition-colors',
                activePage === 'style-training'
                  ? 'bg-white text-[#0b6b5c] shadow-[0_1px_2px_rgba(23,51,66,0.08)]'
                  : 'text-[#5a7280] hover:text-[#173342]'
              )}
            >
              风格训练
            </button>
            <button
              type="button"
              onClick={() => onNavigate('training-result')}
              className={cn(
                'inline-flex h-[28px] cursor-pointer items-center rounded-full px-3 text-[12.5px] font-medium transition-colors',
                activePage === 'training-result'
                  ? 'bg-white text-[#0b6b5c] shadow-[0_1px_2px_rgba(23,51,66,0.08)]'
                  : 'text-[#5a7280] hover:text-[#173342]'
              )}
            >
              {selectedStyleVersion ? `训练结果 · v${selectedStyleVersion}` : '训练结果'}
            </button>
          </div>
        )}

        {activePage === 'export' && activeEpisodeLabel && (
          <span className="inline-flex h-[34px] items-center gap-1.5 rounded-full border border-[#d7e8e0] bg-white px-3 text-[13px] font-medium text-[#173342]">
            <Clapperboard className="h-[15px] w-[15px] text-[#0e9f8a]" />
            {activeEpisodeLabel}
          </span>
        )}
      </div>

      <div data-tauri-drag-region className="flex shrink-0 items-center gap-2">
        <NotificationsPopover onNavigate={onNavigate} tasks={tasks} isTauri={isTauri} />

        <button
          type="button"
          onClick={() => onNavigate('tasks')}
          aria-label="前往任务中心"
          className={cn(
            'inline-flex h-[34px] w-[34px] cursor-pointer items-center justify-center rounded-full border text-[#5a7280] outline-none transition-[border-color,background-color,color] hover:border-[#26b8a0] hover:bg-[#f2faf7] hover:text-[#0b6b5c] focus-visible:shadow-[var(--control-focus-shadow)]',
            activePage === 'tasks'
              ? 'border-[#0e9f8a] bg-[#eaf8f3] text-[#0b6b5c]'
              : 'border-[#d7e8e0] bg-white'
          )}
        >
          <ListChecks className="h-[16px] w-[16px]" />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('settings')}
          aria-label="前往系统设置"
          className={cn(
            'inline-flex h-[34px] w-[34px] cursor-pointer items-center justify-center rounded-full border text-[#5a7280] outline-none transition-[border-color,background-color,color] hover:border-[#26b8a0] hover:bg-[#f2faf7] hover:text-[#0b6b5c] focus-visible:shadow-[var(--control-focus-shadow)]',
            activePage === 'settings'
              ? 'border-[#0e9f8a] bg-[#eaf8f3] text-[#0b6b5c]'
              : 'border-[#d7e8e0] bg-white'
          )}
        >
          <Settings className="h-[16px] w-[16px]" />
        </button>
      </div>
    </header>
  )
}
