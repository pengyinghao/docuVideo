import {
  ArrowUpCircle,
  CheckCircle2,
  ChevronRight,
  History,
  PlusCircle,
  Trophy,
} from 'lucide-react'
import { Badge, Card } from '@/components/ui'
import { ConfidenceRing } from '@/components/charts'

interface TrainingSummaryPanelProps {
  confidence: number
  onOpenRollback: () => void
}

export function TrainingSummaryPanel({ confidence, onOpenRollback }: TrainingSummaryPanelProps) {
  return (
    <Card className="flex flex-col justify-between p-5 lg:col-span-4">
      <div>
        <div className="mb-5 flex items-center justify-between">
          <div className="flex items-center gap-2 text-base font-bold text-[#173342]">
            <Trophy className="h-4 w-4 text-[#0e9f8a]" />
            <span>训练结果</span>
          </div>
          <Badge variant="default" className="gap-1">
            <CheckCircle2 className="h-3.5 w-3.5" />
            训练完成
          </Badge>
        </div>

        <div className="flex items-center justify-around rounded-2xl bg-[#f6fcf9] px-4 py-5">
          <ConfidenceRing value={confidence} size={118} />
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-[#617981]">档案版本</div>
            <div className="text-3xl font-bold tracking-tight text-[#173342]">v3</div>
            <Badge variant="default">已生效</Badge>
          </div>
        </div>

        <div className="mt-5 space-y-3">
          <div className="text-sm font-semibold text-[#173342]">特征变化</div>
          <div className="flex items-start gap-2.5 text-xs leading-relaxed text-[#46616e]">
            <PlusCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#0e9f8a]" />
            <div>
              <span className="font-semibold text-[#0b6b5c]">新增</span>
              <span className="ml-2">巴基斯坦卡车维修特写、非洲运盐场景</span>
            </div>
          </div>
          <div className="flex items-start gap-2.5 text-xs leading-relaxed text-[#46616e]">
            <ArrowUpCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#2670d8]" />
            <div>
              <span className="font-semibold text-[#2670d8]">优化</span>
              <span className="ml-2">硬核机械、异域风情、真实纪实</span>
            </div>
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={onOpenRollback}
        className="mt-6 flex w-full cursor-pointer items-center justify-between rounded-2xl border border-[#dcece5] bg-[#f2f9f7] px-4 py-3.5 text-left transition-colors hover:border-[#9fd8c9] hover:bg-[#e7f5f0]"
      >
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white text-[#2670d8] shadow-xs">
            <History className="h-4 w-4" />
          </span>
          <div>
            <div className="text-sm font-semibold text-[#173342]">版本回滚</div>
            <div className="text-xs text-[#617981]">可回滚至 v2 / v1 版本</div>
          </div>
        </div>
        <ChevronRight className="h-4 w-4 text-[#7a929e]" />
      </button>
    </Card>
  )
}
