import * as React from 'react'
import { Cpu, HardDrive, Minus, Moon, Plus, Zap } from 'lucide-react'
import { Card, Progress, Switch } from '@/components/ui'

interface ConcurrencySidebarProps {
  runningCount: number
  queuedCount: number
  memoryUsedGb: number
  memoryTotalGb: number
}

export function ConcurrencySidebar({
  runningCount,
  queuedCount,
  memoryUsedGb,
  memoryTotalGb,
}: ConcurrencySidebarProps) {
  const [nightBatch, setNightBatch] = React.useState(true)
  const [concurrency, setConcurrency] = React.useState(1)
  const memPct = Math.min(100, Math.round((memoryUsedGb / Math.max(memoryTotalGb, 1)) * 100))

  return (
    <div className="space-y-5 xl:col-span-3">
      <Card className="p-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#eef3ff] text-[#4c6ef5]">
              <Moon className="h-4 w-4 fill-current" />
            </span>
            <span className="text-base font-bold text-[#173342]">夜间离线批量</span>
          </div>
          <Switch
            checked={nightBatch}
            onCheckedChange={(checked) => setNightBatch(Boolean(checked))}
            aria-label="开启夜间离线批量"
          />
        </div>
        <p className="mt-3 text-xs text-[#617981] tabular-nums">
          22:00 - 08:00 自动在本机空闲时段执行推理队列
        </p>
      </Card>

      <Card className="space-y-4 p-5">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#e6f6f0] text-[#0e9f8a]">
            <Cpu className="h-4 w-4" />
          </span>
          <div>
            <div className="text-base font-bold text-[#173342]">本地推理并发</div>
            <div className="text-[11px] text-[#7a929e]">受本机统一内存/显存约束</div>
          </div>
        </div>

        <div>
          <div className="text-xs font-medium text-[#5a7280]">同时执行本地推理任务数</div>
          <div className="mt-2 flex items-center justify-between rounded-2xl border border-[#dcece5] bg-[#f7fcfa] p-1.5">
            <button
              type="button"
              onClick={() => setConcurrency((c) => Math.max(1, c - 1))}
              className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl bg-white text-[#173342] shadow-xs transition-colors hover:bg-[#ddf3ec] hover:text-[#0b6b5c]"
              aria-label="减少并发数"
            >
              <Minus className="h-4 w-4" />
            </button>
            <span className="text-xl font-bold text-[#173342] tabular-nums">{concurrency}</span>
            <button
              type="button"
              onClick={() => setConcurrency((c) => Math.min(2, c + 1))}
              className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl bg-white text-[#173342] shadow-xs transition-colors hover:bg-[#ddf3ec] hover:text-[#0b6b5c]"
              aria-label="增加并发数"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 text-center text-xs tabular-nums">
          <div className="rounded-xl bg-[#f5fbf8] p-2.5">
            <div className="text-[#617981]">执行中</div>
            <div className="mt-0.5 text-lg font-extrabold text-[#0e9f8a]">{runningCount}</div>
          </div>
          <div className="rounded-xl bg-[#f5fbf8] p-2.5">
            <div className="text-[#617981]">排队中</div>
            <div className="mt-0.5 text-lg font-extrabold text-[#173342]">{queuedCount}</div>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs text-[#5a7280] tabular-nums">
            <span className="inline-flex items-center gap-1">
              <HardDrive className="h-3.5 w-3.5 text-[#0e9f8a]" />
              统一内存占用
            </span>
            <span className="font-semibold text-[#173342]">
              {memoryUsedGb.toFixed(1)} / {memoryTotalGb} GB
            </span>
          </div>
          <Progress value={memPct} trackClassName="h-2" />
        </div>

        <div className="flex items-start gap-2.5 rounded-2xl bg-[#edf8f4] p-3 text-xs leading-relaxed text-[#46616e]">
          <Zap className="mt-0.5 h-4 w-4 shrink-0 text-[#0e9f8a]" />
          <div>
            <div className="font-semibold text-[#173342]">推荐：1 个推理任务</div>
            <div className="mt-0.5 text-[#617981]">
              避免同时加载 VLM 与 LLM 导致统一内存交换卡顿
            </div>
          </div>
        </div>
      </Card>
    </div>
  )
}
