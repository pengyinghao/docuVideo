import { Check, ChevronDown, FolderKanban, Plus, Star } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui'
import { MediaThumb } from '@/components/shared/MediaThumb'
import { cn } from '@/lib/utils'
import type { ProjectAccount } from '@/types/app'

interface ProjectSwitcherProps {
  projects: ProjectAccount[]
  activeProject: ProjectAccount | null
  onSelectProject: (projectId: string) => void
  onOpenCreate: () => void
}

export function ProjectSwitcher({
  projects,
  activeProject,
  onSelectProject,
  onOpenCreate,
}: ProjectSwitcherProps) {
  const recentProjects = projects.filter((p) => p.group === 'recent')
  const favoriteProjects = projects.filter((p) => p.group === 'favorite')

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="inline-flex h-[34px] cursor-pointer items-center gap-2 rounded-full border border-[#d7e8e0] bg-[#f7fcfa] pl-1 pr-3 text-[13px] font-semibold text-[#173342] outline-none transition-[border-color,background-color,box-shadow] duration-200 hover:border-[#26b8a0] hover:bg-white focus-visible:border-[#0e9f8a] focus-visible:shadow-[0_0_0_2px_rgba(14,159,138,0.12)]">
        <MediaThumb
          src={activeProject?.avatar}
          alt={activeProject?.name ?? '项目'}
          className="h-[26px] w-[26px] rounded-full object-cover ring-1 ring-[#cde2d8]"
          icon={<FolderKanban className="h-3.5 w-3.5 opacity-75" />}
        />
        <span className="max-w-[160px] truncate">{activeProject?.name ?? '暂无项目'}</span>
        <ChevronDown className="h-3.5 w-3.5 text-[#617981]" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[236px]">
        <DropdownMenuGroup>
          <DropdownMenuLabel>最近使用</DropdownMenuLabel>
          {recentProjects.map((project) => (
            <DropdownMenuItem
              key={project.id}
              onClick={() => onSelectProject(project.id)}
              className={cn(
                project.id === activeProject?.id && 'bg-[#e5f6f0] font-semibold text-[#0b6b5c]'
              )}
            >
              <MediaThumb
                src={project.avatar}
                alt={project.name}
                className="h-6 w-6 rounded-full object-cover"
                icon={<FolderKanban className="h-3 w-3 opacity-75" />}
              />
              <span className="flex-1 truncate">{project.name}</span>
              {project.id === activeProject?.id && (
                <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#0e9f8a] text-white">
                  <Check className="h-2.5 w-2.5 stroke-[3]" />
                </span>
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>收藏</DropdownMenuLabel>
          {favoriteProjects.map((project) => (
            <DropdownMenuItem
              key={project.id}
              onClick={() => onSelectProject(project.id)}
              className={cn(
                project.id === activeProject?.id && 'bg-[#e5f6f0] font-semibold text-[#0b6b5c]'
              )}
            >
              <Star className="h-4 w-4 fill-[#e7b84b] text-[#e7b84b]" />
              <span className="flex-1 truncate">{project.name}</span>
              {project.id === activeProject?.id && <Check className="h-4 w-4 text-[#0e9f8a]" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onOpenCreate} className="font-medium text-[#0b6b5c]">
          <Plus className="h-4 w-4 text-[#0e9f8a]" />
          <span>新建项目</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
