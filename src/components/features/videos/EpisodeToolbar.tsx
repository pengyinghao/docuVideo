import { ArrowLeftRight, ChevronDown, Folder, ListPlus, Plus, Search } from 'lucide-react'
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui'
import type { CategoryItem, EpisodeStatus } from '@/types/app'

const FOLDER_COLORS = ['text-[#0e9f8a]', 'text-[#e0932d]', 'text-[#7c65e0]', 'text-[#df5d73]']
const STATUS_LABELS: Record<EpisodeStatus, string> = {
  crawling: '抓取中',
  exported: '已导出',
  published: '已发布',
  pending: '待制作',
}

interface EpisodeToolbarProps {
  currentCategoryId: string
  categories: CategoryItem[]
  search: string
  statusFilter: string
  sortBy: string
  onSearchChange: (val: string) => void
  onStatusFilterChange: (val: string) => void
  onSortByChange: (val: string) => void
  onOpenCreate: () => void
  onBatchQueue: () => void
  onMoveToCategory: (targetCategoryId: string) => void
}

export function EpisodeToolbar({
  currentCategoryId,
  categories,
  search,
  statusFilter,
  sortBy,
  onSearchChange,
  onStatusFilterChange,
  onSortByChange,
  onOpenCreate,
  onBatchQueue,
  onMoveToCategory,
}: EpisodeToolbarProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={onOpenCreate}>
          <Plus className="h-4 w-4" />
          新建集数
        </Button>
        <Button variant="outline" onClick={onBatchQueue}>
          <ListPlus className="h-4 w-4 text-[#0e9f8a]" />
          批量加入队列
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger className="inline-flex h-[36px] cursor-pointer items-center gap-2 rounded-[8px] border border-[#d5e5de] bg-white px-3.5 text-[13.5px] font-medium text-[#173342] outline-none transition-[border-color,background-color,color,box-shadow] duration-200 hover:border-[#26b8a0] hover:text-[#0b6b5c] focus-visible:border-[#0e9f8a] focus-visible:shadow-[0_0_0_2px_rgba(14,159,138,0.12)] data-[popup-open]:border-[#0e9f8a] data-[popup-open]:shadow-[0_0_0_2px_rgba(14,159,138,0.12)]">
            <ArrowLeftRight className="h-3.5 w-3.5 text-[#0e9f8a]" />
            <span>跨分类移动</span>
            <ChevronDown className="h-3.5 w-3.5 text-[#7a929e]" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-48">
            {categories.map((cat, idx) => (
              <DropdownMenuItem
                key={cat.id}
                disabled={cat.id === currentCategoryId}
                onClick={() => onMoveToCategory(cat.id)}
              >
                <Folder className={`h-4 w-4 ${FOLDER_COLORS[idx % FOLDER_COLORS.length]}`} />
                <span className="flex-1">{cat.name}</span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onOpenCreate}>
              <Plus className="h-4 w-4 text-[#0e9f8a]" />
              <span>新建集数...</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="搜索集数、标题或关键词..."
          prefix={<Search />}
          allowClear
          className="w-64"
        />

        <Select value={statusFilter} onValueChange={(v) => onStatusFilterChange(v ?? 'all')}>
          <SelectTrigger aria-label="按集数状态筛选">
            <SelectValue>
              {statusFilter === 'all' ? '全部状态' : STATUS_LABELS[statusFilter as EpisodeStatus]}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部状态</SelectItem>
            <SelectItem value="crawling">抓取中</SelectItem>
            <SelectItem value="exported">已导出</SelectItem>
            <SelectItem value="published">已发布</SelectItem>
            <SelectItem value="pending">待制作</SelectItem>
          </SelectContent>
        </Select>

        <Select value={sortBy} onValueChange={(v) => onSortByChange(v ?? 'publishedAt')}>
          <SelectTrigger aria-label="集数排序方式">
            <SelectValue>{sortBy === 'publishedAt' ? '发布时间' : '视频时长'}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="publishedAt">发布时间</SelectItem>
            <SelectItem value="duration">视频时长</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  )
}
