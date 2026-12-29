import { CheckCircle2, Info, MinusCircle, Sparkles } from 'lucide-react'
import { Card } from '@/components/ui'
import type { ReferenceVideo } from '@/types/app'

interface InclusionChecklistPanelProps {
  videos: ReferenceVideo[]
}

export function InclusionChecklistPanel({ videos }: InclusionChecklistPanelProps) {
  return (
    <Card className="p-5 lg:col-span-4">
      <h2 className="mb-4 flex items-center gap-2 text-base font-bold text-[#173342]">
        <Sparkles className="h-4 w-4 text-[var(--primary)]" />
        纳入排除清单
      </h2>
      <div className="space-y-3.5">
        {videos.map((v) => {
          const isHigh = v.tier === 'high'
          const isMedium = v.tier === 'medium'
          return (
            <div
              key={v.id}
              className={`flex items-center gap-3.5 rounded-2xl border p-3.5 ${
                isHigh
                  ? 'border-[#cdece1] bg-[#edf9f4]'
                  : isMedium
                    ? 'border-[#e3efe9] bg-[#f8fcfa]'
                    : 'border-[#e7eeea] bg-[#f4f7f6] opacity-90'
              }`}
            >
              <div className="relative h-16 w-20 shrink-0 overflow-hidden rounded-xl">
                <img
                  loading="lazy"
                  decoding="async"
                  src={v.thumbnail}
                  alt={v.tierLabel}
                  className={`h-full w-full object-cover ${!v.included ? 'grayscale' : ''}`}
                />
                <span
                  className={`absolute right-1 top-1 rounded-full px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums ${
                    isHigh
                      ? 'bg-[var(--primary)]'
                      : isMedium
                        ? 'bg-[#4e6a77]'
                        : 'bg-[#546b77]'
                  }`}
                >
                  {v.score}分
                </span>
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-bold text-[#173342]">{v.tierLabel}</div>
                <div className="mt-1 line-clamp-1 text-xs text-[var(--ink-secondary)]">
                  {v.title}
                </div>
              </div>
              {isHigh && v.included ? (
                <CheckCircle2 className="h-5 w-5 shrink-0 text-[var(--primary)]" />
              ) : isMedium && v.included ? (
                <Info className="h-5 w-5 shrink-0 text-[var(--ink-subtle)]" />
              ) : (
                <MinusCircle className="h-5 w-5 shrink-0 text-[var(--ink-subtle)]" />
              )}
            </div>
          )
        })}
      </div>
    </Card>
  )
}
