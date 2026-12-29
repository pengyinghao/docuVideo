import { BarChart3, Flame, Play } from 'lucide-react'
import { PageBanner } from '@/components/shared/PageBanner'
import type { CategoryItem } from '@/types/app'

export function CategoryBanner({ category }: { category: CategoryItem }) {
  return (
    <PageBanner>
      <div className="flex items-center gap-4">
        <img loading="lazy" decoding="async"
          src={category.cover}
          alt={category.name}
          className="h-[72px] w-[124px] rounded-[14px] object-cover ring-2 ring-white/90"
        />
        <div>
          <h1 className="text-[28px] font-bold leading-tight tracking-tight text-[#173342]">
            {category.name}{' '}
            <span className="font-semibold text-[#0b6b5c] tabular-nums">
              {category.episodeCount}集
            </span>
          </h1>
          <p className="mt-1.5 text-sm text-[#5a7280]">{category.subtitle}</p>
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
            <BarChart3 className="h-5 w-5" />
          </span>
          <div>
            <div className="text-xs text-[#617981]">总播放量</div>
            <div className="text-base font-bold text-[#173342] tabular-nums">
              {category.totalViews}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/90 text-[#e67838] shadow-xs">
            <Flame className="h-5 w-5 fill-current" />
          </span>
          <div>
            <div className="text-xs text-[#617981]">平均完播率</div>
            <div className="text-base font-bold text-[#173342] tabular-nums">
              {category.avgCompletion}
            </div>
          </div>
        </div>
      </div>
    </PageBanner>
  )
}
