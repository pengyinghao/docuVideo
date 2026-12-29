import { Cpu, HardDrive } from 'lucide-react'
import { Badge, Progress } from '@/components/ui'
import { PageBanner } from '@/components/shared/PageBanner'

interface TaskBudgetBannerProps {
  budgetUsed: number
  budgetLimit: number
  cloudApiEnabled: boolean
  memoryUsedGb: number
  memoryTotalGb: number
}

export function TaskBudgetBanner({
  budgetUsed,
  budgetLimit,
  cloudApiEnabled,
  memoryUsedGb,
  memoryTotalGb,
}: TaskBudgetBannerProps) {
  const memPct = Math.min(100, Math.round((memoryUsedGb / Math.max(memoryTotalGb, 1)) * 100))

  return (
    <PageBanner className="px-6 py-4">
      <div className="flex items-center gap-4">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#ddf3ec] text-[#0e9f8a] shadow-xs">
          <Cpu className="h-6 w-6" />
        </span>
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-[#5a7280]">
            <span>本机推理内存占用</span>
            <Badge variant="default" className="px-2 py-0 text-[10px]">
              macOS 统一内存
            </Badge>
          </div>
          <div className="mt-0.5 flex items-baseline gap-1 tabular-nums">
            <span className="text-2xl font-extrabold text-[#173342]">
              {memoryUsedGb.toFixed(1)} GB
            </span>
            <span className="text-sm text-[#7a929e]">/ {memoryTotalGb} GB</span>
          </div>
        </div>
      </div>

      <div className="min-w-[220px] max-w-md flex-1 space-y-1.5">
        <div className="flex justify-between text-xs text-[#5a7280] tabular-nums">
          <span>单机串行调度防换页</span>
          <span>{memPct}% 已用</span>
        </div>
        <Progress value={memPct} trackClassName="h-2.5 bg-white/80" />
      </div>

      <div className="border-l border-[#cce3d9] pl-6 text-right">
        <div className="inline-flex items-center gap-1 text-xs font-medium text-[#5a7280]">
          <HardDrive className="h-3.5 w-3.5 text-[#0e9f8a]" />
          云端 API 预算（可选）
        </div>
        <div className="mt-0.5 text-lg font-extrabold text-[#173342] tabular-nums">
          {cloudApiEnabled ? (
            <>
              <span className="text-[#0e9f8a]">${budgetUsed.toFixed(2)}</span>
              <span className="text-xs font-normal text-[#7a929e]">
                {' '}
                / ${budgetLimit.toFixed(2)}
              </span>
            </>
          ) : (
            <span className="text-sm font-semibold text-[#5a7280]">默认关闭 · 本地 ¥0</span>
          )}
        </div>
      </div>
    </PageBanner>
  )
}
