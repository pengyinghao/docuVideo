import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Eye,
  Flame,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Tv,
} from 'lucide-react'
import { Badge, Button, Card } from '@/components/ui'
import { MediaThumb } from '@/components/shared/MediaThumb'
import type { CandidateVideoItem } from '@/types/app'

interface CandidateVideoCardProps {
  candidates: CandidateVideoItem[]
  loading?: boolean
  errorMessage?: string | null
  onRetry?: () => void
  onRefresh: () => void
  onAddToPool: (candidateId: string) => void
  onSwitchToPool: () => void
}

function rightsBadge(status: CandidateVideoItem['rightsStatus']) {
  if (status === 'cc') {
    return (
      <Badge variant="default" className="gap-1">
        <ShieldCheck className="h-3 w-3" />
        CC 可二创
      </Badge>
    )
  }
  if (status === 'restricted') {
    return (
      <Badge variant="warning" className="gap-1">
        <ShieldAlert className="h-3 w-3" />
        需人工复核
      </Badge>
    )
  }
  return (
    <Badge variant="danger" className="gap-1">
      <ShieldAlert className="h-3 w-3" />
      权利未知
    </Badge>
  )
}

export function CandidateVideoCard({
  candidates,
  loading = false,
  errorMessage = null,
  onRetry,
  onRefresh,
  onAddToPool,
  onSwitchToPool,
}: CandidateVideoCardProps) {
  return (
    <Card className="p-5">
      <div className="mb-3.5 flex items-center justify-between">
        <div className="flex items-center gap-2 text-base font-bold text-[#173342]">
          <Flame className="h-4 w-4 fill-[#ea6a35] text-[#ea6a35]" />
          <span>候选长视频区</span>
          <Badge variant="neutral" className="tabular-nums">
            {candidates.length} 条
          </Badge>
        </div>
        <div className="flex items-center gap-3 text-xs text-[#617981]">
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex cursor-pointer items-center gap-1 font-medium text-[#46616e] hover:text-[#0e9f8a] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新候选
          </button>
        </div>
      </div>

      {errorMessage && (
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#f2c6c6] bg-[#fff5f5] px-3.5 py-2.5 text-xs text-[#b33838]">
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{errorMessage}</span>
          </span>
          {onRetry && (
            <Button variant="outline" size="sm" onClick={onRetry}>
              重试
            </Button>
          )}
        </div>
      )}

      {loading && candidates.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 py-12 text-sm text-[#5a7280]">
          <Loader2 className="h-6 w-6 animate-spin text-[#0e9f8a]" />
          <span>正在通过本地 sidecar / yt-dlp 检索候选视频...</span>
        </div>
      ) : candidates.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-[#cde2d8] bg-[#f8fcfa] py-12 text-center">
          <div className="text-sm font-semibold text-[#173342]">暂无候选视频</div>
          <p className="text-xs text-[#617981]">
            输入关键词搜索 YouTube 或粘贴视频 URL 解析，发现结果将显示在此处。
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {candidates.map((item) => (
            <div
              key={item.id}
              className="flex flex-col gap-4 rounded-2xl border border-[#e5f1eb] bg-[#fbfefd] p-3.5 md:flex-row md:items-center"
            >
              <div className="relative aspect-video w-full shrink-0 overflow-hidden rounded-xl bg-[#162730] md:w-[228px]">
                <MediaThumb
                  src={item.thumbnail}
                  alt={item.title}
                  className="h-full w-full object-cover"
                  placeholderClassName="from-[#172f3b] to-[#10222c] text-white/45"
                  iconClassName="h-7 w-7"
                />
                <span className="absolute bottom-2 right-2 rounded-md bg-black/75 px-2 py-0.5 text-[11px] font-semibold text-white tabular-nums">
                  {item.duration}
                </span>
                {item.isDemo && (
                  <span className="absolute left-2 top-2 rounded-md bg-[#b45309]/85 px-1.5 py-0.5 text-[10px] font-medium text-white">
                    演示
                  </span>
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-bold leading-snug text-[#173342]">{item.title}</h3>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs text-[#5a7280] tabular-nums">
                  <span className="font-medium text-[#35515e]">{item.channel}</span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5 text-[#7a929e]" />
                    {item.duration}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Eye className="h-3.5 w-3.5 text-[#7a929e]" />
                    {item.viewsLabel}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Tv className="h-3.5 w-3.5 text-[#7a929e]" />
                    {item.resolution}
                  </span>
                  {rightsBadge(item.rightsStatus)}
                </div>

                <p className="break-all text-xs leading-relaxed text-[#617981]">{item.summary}</p>

                {item.dedupHint && (
                  <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#eef8f4] px-2.5 py-1 text-[11px] text-[#0b6b5c]">
                    <CheckCircle2 className="h-3 w-3 shrink-0 text-[#0e9f8a]" />
                    <span>去重提示：{item.dedupHint}</span>
                  </div>
                )}
              </div>

              <div className="flex shrink-0 flex-col gap-2 md:items-end">
                {item.addedToPool ? (
                  <>
                    <Badge variant="default" className="gap-1 px-3 py-1">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      已加入素材池
                    </Badge>
                    <Button variant="outline" size="sm" onClick={onSwitchToPool}>
                      前往素材池查看
                    </Button>
                  </>
                ) : (
                  <Button onClick={() => onAddToPool(item.id)} className="min-w-[136px]">
                    <Plus className="h-4 w-4" />
                    加入素材池
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}
