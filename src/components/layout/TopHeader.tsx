import {
  ChevronDown,
  Clapperboard,
  Crown,
  FolderKanban,
  ListChecks,
  Settings,
  User,
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Progress,
} from '@/components/ui'
import { cn } from '@/lib/utils'
import { ProjectSwitcher } from './ProjectSwitcher'
import { NotificationsPopover } from './NotificationsPopover'
import type { BatchTaskItem, CategoryItem, PageId, ProjectAccount, UserProfile } from '@/types/app'

interface TopHeaderProps {
  activePage: PageId
  onNavigate: (page: PageId) => void
  projects: ProjectAccount[]
  activeProject: ProjectAccount
  onSelectProject: (projectId: string) => void
  onOpenCreateProject: () => void
  categories: CategoryItem[]
  activeCategory: CategoryItem
  onSelectCategory: (categoryId: string) => void
  userProfile: UserProfile
  budgetUsed: number
  budgetLimit: number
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
  userProfile,
  budgetUsed,
  budgetLimit,
  tasks = [],
  isTauri = false,
}: TopHeaderProps) {
  const budgetPct = Math.min(100, Math.round((budgetUsed / Math.max(budgetLimit, 0.01)) * 100))

  return (
    <header
      data-tauri-drag-region
      className="flex h-[64px] shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] bg-white/80 px-4 select-none backdrop-blur-md xl:h-[68px] xl:gap-4 xl:px-7"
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
            <DropdownMenuTrigger className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-full border border-[#d7e8e0] bg-white px-3.5 text-sm font-medium text-[#173342] outline-none transition-[border-color,background-color,box-shadow] hover:border-[#26b8a0] hover:bg-[#f7fcfa] focus-visible:border-[#0e9f8a] focus-visible:shadow-[0_0_0_2px_rgba(14,159,138,0.12)]">
              <FolderKanban className="h-4 w-4 text-[#0e9f8a]" />
              <span>
                {activeCategory.name} {activeCategory.episodeCount}集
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
          <div className="ml-1 inline-flex items-center rounded-full border border-[#d7e8e0] bg-[#f4faf7] p-1">
            <button
              type="button"
              onClick={() => onNavigate('style-training')}
              className={cn(
                'cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-colors',
                activePage === 'style-training'
                  ? 'bg-white text-[#0b6b5c] shadow-xs'
                  : 'text-[#5a7280] hover:text-[#173342]'
              )}
            >
              风格训练 · 带评分
            </button>
            <button
              type="button"
              onClick={() => onNavigate('training-result')}
              className={cn(
                'cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-colors',
                activePage === 'training-result'
                  ? 'bg-white text-[#0b6b5c] shadow-xs'
                  : 'text-[#5a7280] hover:text-[#173342]'
              )}
            >
              训练结果 · v3
            </button>
          </div>
        )}

        {activePage === 'export' && (
          <span className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[#d7e8e0] bg-white px-3.5 text-sm font-medium text-[#173342]">
            <Clapperboard className="h-4 w-4 text-[#0e9f8a]" />
            第27集
          </span>
        )}
      </div>

      <div data-tauri-drag-region className="flex shrink-0 items-center gap-3">
        <div className="hidden items-center gap-3 rounded-full border border-[#ddebe4] bg-[#f7fcfa] px-4 py-1.5 lg:flex">
          <Crown className="h-4 w-4 fill-[#e7b84b] text-[#e7b84b]" />
          <div className="flex flex-col">
            <span className="text-[11px] leading-tight text-[#617981]">
              预算用量（单集上限 ${budgetLimit.toFixed(2)}）
            </span>
            <Progress value={budgetPct} className="mt-1 w-28" trackClassName="h-1.5" />
          </div>
          <span className="text-sm font-bold text-[#173342] tabular-nums">
            ${budgetUsed.toFixed(2)}{' '}
            <span className="font-normal text-[#7a929e]">/ ${budgetLimit.toFixed(2)}</span>
          </span>
        </div>

        <NotificationsPopover onNavigate={onNavigate} tasks={tasks} isTauri={isTauri} />

        <DropdownMenu>
          <DropdownMenuTrigger
            className={cn(
              'inline-flex h-10 cursor-pointer items-center gap-2 rounded-full border pl-1.5 pr-3 text-sm font-medium text-[#173342] outline-none transition-[border-color,background-color,box-shadow] hover:border-[#26b8a0] focus-visible:border-[#0e9f8a] focus-visible:shadow-[0_0_0_2px_rgba(14,159,138,0.12)]',
              activePage === 'profile'
                ? 'border-[#0e9f8a] bg-[#eaf8f3] text-[#0b6b5c]'
                : 'border-[#d7e8e0] bg-white'
            )}
          >
            <img
              src={userProfile.avatar}
              alt={userProfile.nickname}
              className="h-7 w-7 rounded-full object-cover ring-1 ring-[#cde2d8]"
            />
            <span className="hidden max-w-[96px] truncate sm:inline">{userProfile.nickname}</span>
            <ChevronDown className="h-3.5 w-3.5 text-[#617981]" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuGroup>
              <DropdownMenuLabel>账号 · {userProfile.planName}</DropdownMenuLabel>
              <DropdownMenuItem onClick={() => onNavigate('profile')}>
                <User className="h-4 w-4 text-[#0e9f8a]" />
                <span>个人中心</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onNavigate('settings')}>
                <Settings className="h-4 w-4 text-[#0e9f8a]" />
                <span>系统偏好设置</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onNavigate('tasks')}>
                <ListChecks className="h-4 w-4 text-[#0e9f8a]" />
                <span>查看批量任务</span>
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  )
}
