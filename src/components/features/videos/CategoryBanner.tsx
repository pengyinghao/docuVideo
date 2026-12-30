import { CheckCircle2, FolderOpen, Play } from 'lucide-react'
import { PageBanner } from '@/components/shared/PageBanner'
import { MediaThumb } from '@/components/shared/MediaThumb'
import type { CategoryItem } from '@/types/app'

export function CategoryBanner({ category }: { category: CategoryItem }) {
  const exportedCount = category.exportedCount ?? category.publishedCount
  const materialCount = category.materialCount ?? 0
  return (
    <PageBanner>
      <div className="flex items-center gap-4">
        <MediaThumb
          src={category.cover}
          alt={category.name}
          className="h-[72px] w-[124px] rounded-[14px] object-cover ring-2 ring-white/90"
          iconClassName="h-6 w-6 opacity-60"
        />
        <div>
          <h1 className="text-[28px] font-bold leading-tight tracking-tight text-[#173342]">
            {category.name}{' '}
            <span className="font-semibold text-[#0b6b5c] tabular-nums">
              {category.episodeCount}集
            </span>
          </h1>
          <p className="mt-1.5 text-sm text-[#5a7280]">
            {category.subtitle} · 风格 {category.styleVersion}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-7 pr-2">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/90 text-[#0e9f8a] shadow-xs">
            <Play className="h-5 w-5 fill-current pl-0.5" />
          </span>
          <div>
            <div className="text-base font-bold text-[#173342] tabular-nums">
              共 {category.episodeCount} 集
            </div>
            <div className="text-xs text-[#617981] tabular-nums">
              已发布 {category.publishedCount} 集
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/90 text-[#0e9f8a] shadow-xs">
            <FolderOpen className="h-5 w-5" />
          </span>
          <div>
            <div className="text-xs text-[#617981]">关联素材</div>
            <div className="text-base font-bold text-[#173342] tabular-nums">
              {materialCount} 条
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/90 text-[#0e9f8a] shadow-xs">
            <CheckCircle2 className="h-5 w-5" />
          </span>
          <div>
            <div className="text-xs text-[#617981]">已导出 / 发布</div>
            <div className="text-base font-bold text-[#173342] tabular-nums">
              {exportedCount} 集
            </div>
          </div>
        </div>
      </div>
    </PageBanner>
  )
}
