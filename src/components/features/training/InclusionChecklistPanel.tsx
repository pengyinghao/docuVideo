import { CheckCircle2, Info, MinusCircle, Sparkles } from 'lucide-react'
import { Card } from '@/components/ui'

export function InclusionChecklistPanel() {
  return (
    <Card className="p-5 lg:col-span-4">
      <h2 className="mb-4 flex items-center gap-2 text-base font-bold text-[#173342]">
        <Sparkles className="h-4 w-4 text-[#0e9f8a]" />
        纳入排除清单
      </h2>
      <div className="space-y-3.5">
        <div className="flex items-center gap-3.5 rounded-2xl border border-[#cdece1] bg-[#edf9f4] p-3.5">
          <div className="relative h-16 w-20 shrink-0 overflow-hidden rounded-xl">
            <img loading="lazy" decoding="async" src="/images/train-banner.webp" alt="92分 优质纳入" className="h-full w-full object-cover" />
            <span className="absolute right-1 top-1 rounded-full bg-[#0e9f8a] px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
              92分
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-base font-bold text-[#173342]">92分 优质纳入</div>
            <div className="mt-1 text-xs text-[#5a7280]">符合风格特征，纳入模型</div>
          </div>
          <CheckCircle2 className="h-5 w-5 shrink-0 text-[#0e9f8a]" />
        </div>

        <div className="flex items-center gap-3.5 rounded-2xl border border-[#e3efe9] bg-[#f8fcfa] p-3.5">
          <div className="relative h-16 w-20 shrink-0 overflow-hidden rounded-xl">
            <img loading="lazy" decoding="async" src="/images/ep-25.webp" alt="78分 可用降权" className="h-full w-full object-cover" />
            <span className="absolute right-1 top-1 rounded-full bg-[#4e6a77] px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
              78分
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-base font-bold text-[#173342]">78分 可用降权</div>
            <div className="mt-1 text-xs text-[#5a7280]">部分特征不完整，降权使用</div>
          </div>
          <Info className="h-5 w-5 shrink-0 text-[#7a929e]" />
        </div>

        <div className="flex items-center gap-3.5 rounded-2xl border border-[#e7eeea] bg-[#f4f7f6] p-3.5 opacity-85">
          <div className="relative h-16 w-20 shrink-0 overflow-hidden rounded-xl grayscale">
            <img loading="lazy" decoding="async" src="/images/cat-africa.webp" alt="52分 已排除" className="h-full w-full object-cover" />
            <span className="absolute right-1 top-1 rounded-full bg-[#7a929e] px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
              52分
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-base font-bold text-[#46616e]">52分 已排除</div>
            <div className="mt-1 text-xs text-[#7a929e]">低分不纳入模型</div>
          </div>
          <MinusCircle className="h-5 w-5 shrink-0 text-[#8aa3ad]" />
        </div>
      </div>
    </Card>
  )
}
