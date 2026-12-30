import { Pencil, Play, Trash2 } from 'lucide-react'
import { Badge, Button, Card } from '@/components/ui'
import { MediaThumb } from '@/components/shared/MediaThumb'
import type { CategoryItem } from '@/types/app'

interface CategoryCardProps {
  category: CategoryItem
  onEnter: (categoryId: string) => void
  onEdit?: (category: CategoryItem) => void
  onDelete?: (category: CategoryItem) => void
}

export function CategoryCard({ category, onEnter, onEdit, onDelete }: CategoryCardProps) {
  return (
    <Card className="group flex min-w-0 flex-col overflow-hidden p-3 transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:border-[#9fd8c9] hover:shadow-[0_14px_34px_rgba(14,159,138,0.1)]">
      <div className="relative aspect-[16/10] w-full overflow-hidden rounded-[14px] bg-[#e8f4ef]">
        <MediaThumb
          src={category.cover}
          alt={category.name}
          fallbackLabel="暂无封面"
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          iconClassName="h-7 w-7 opacity-60"
        />
        <Badge variant="dark" className="absolute left-2.5 top-2.5 gap-1 px-2.5 py-1 text-[12px]">
          <Play className="h-3 w-3 fill-current" />
          <span className="tabular-nums">{category.episodeCount} 集</span>
        </Badge>
        {(onEdit || onDelete) && (
          <div className="absolute right-2 top-2 flex items-center gap-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
            {onEdit && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onEdit(category)
                }}
                aria-label={`编辑分类 ${category.name}`}
                title="编辑分类"
                className="flex h-[30px] w-[30px] cursor-pointer items-center justify-center rounded-[7px] bg-[#173342]/75 text-white backdrop-blur-xs transition-colors hover:bg-[var(--primary)]"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
            )}
            {onDelete && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onDelete(category)
                }}
                aria-label={`删除分类 ${category.name}`}
                title="删除分类"
                className="flex h-[30px] w-[30px] cursor-pointer items-center justify-center rounded-[7px] bg-[#173342]/75 text-white backdrop-blur-xs transition-colors hover:bg-[var(--destructive)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col px-1.5 pt-4">
        <h2 className="text-[20px] font-bold tracking-tight text-[var(--foreground)]">{category.name}</h2>
        <p className="mt-1 line-clamp-1 text-xs text-[var(--ink-subtle)]">{category.subtitle}</p>

        <div className="mt-5 grid grid-cols-3 gap-2 border-t border-[#edf5f1] pt-4">
          <div>
            <div className="text-[11px] text-[var(--ink-subtle)]">素材</div>
            <div className="mt-1 text-[15px] font-bold text-[var(--foreground)] tabular-nums">
              {category.materialCount ?? 0}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[var(--ink-subtle)]">已导出</div>
            <div className="mt-1 text-[15px] font-bold text-[var(--primary)] tabular-nums">
              {category.exportedCount ?? category.publishedCount}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[var(--ink-subtle)]">最新 / 风格</div>
            <div className="mt-1 truncate text-[13px] font-bold text-[var(--foreground)] tabular-nums" title={`${category.latestEpisode} · ${category.styleVersion}`}>
              {category.latestEpisode}
            </div>
          </div>
        </div>

        <Button
          variant="pill"
          size="default"
          onClick={() => onEnter(category.id)}
          className="mt-5 w-full"
        >
          进入分类
        </Button>
      </div>
    </Card>
  )
}
