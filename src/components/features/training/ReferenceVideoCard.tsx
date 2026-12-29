import { ChevronRight, Clock, XCircle } from 'lucide-react'
import { Badge, Switch } from '@/components/ui'
import type { ReferenceVideo } from '@/types/app'

interface ReferenceVideoCardProps {
  video: ReferenceVideo
  onToggle: (id: string, included: boolean) => void
  onOpenDetail: (video: ReferenceVideo) => void
}

export function ReferenceVideoCard({ video, onToggle, onOpenDetail }: ReferenceVideoCardProps) {
  const badgeVariant =
    video.tier === 'high' ? 'solid' : video.tier === 'medium' ? 'warning' : 'neutral'

  return (
    <div className="rounded-2xl border border-[#e3efe9] bg-[#f9fdfb] p-3.5 transition-colors hover:border-[#b7dfd2]">
      <div className="flex gap-3">
        <img loading="lazy" decoding="async"
          src={video.thumbnail}
          alt={video.title}
          className="h-[68px] w-[92px] shrink-0 rounded-xl object-cover ring-1 ring-[#ddebe4]"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1.5">
            <Badge variant={badgeVariant} className="px-2 py-0.5 text-[11px]">
              {video.tierLabel}
            </Badge>
            <Switch
              checked={video.included}
              onCheckedChange={(checked) => onToggle(video.id, Boolean(checked))}
              aria-label={`是否纳入 ${video.title}`}
            />
          </div>
          <h3 className="mt-2 line-clamp-2 text-sm font-semibold leading-snug text-[#173342]">
            {video.title}
          </h3>
        </div>
      </div>

      <div className="mt-3 flex items-center justify-between border-t border-[#eaf3ef] pt-2.5 text-xs">
        <div className="flex items-center gap-2.5 text-[#7a929e] tabular-nums">
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3.5 w-3.5" />
            {video.duration}
          </span>
          {!video.included && (
            <span className="inline-flex items-center gap-1 font-medium text-[#cc3d3d]">
              <XCircle className="h-3.5 w-3.5" />
              不纳入模型
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => onOpenDetail(video)}
          className="inline-flex cursor-pointer items-center gap-0.5 font-medium text-[#46616e] transition-colors hover:text-[#0e9f8a]"
        >
          评分详情
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
}
