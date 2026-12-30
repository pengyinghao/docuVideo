import * as React from 'react'
import { AlertTriangle, CheckCircle2, Cpu, HardDrive, Minus, Moon, Plus, Zap } from 'lucide-react'
import { Badge, Button, Card, Progress, Switch } from '@/components/ui'
import type { ModelStatusSummary } from '@/lib/tauriBindings'

interface ConcurrencySidebarProps {
  runningCount: number
  queuedCount: number
  memoryUsedGb: number
  memoryTotalGb: number
  modelStatus?: ModelStatusSummary | null
  sidecarHealthy?: boolean | null
  onGoSettings?: () => void
}

export function ConcurrencySidebar({
  runningCount,
  queuedCount,
  memoryUsedGb,
  memoryTotalGb,
  modelStatus,
  sidecarHealthy,
  onGoSettings,
}: ConcurrencySidebarProps) {
  const [nightBatch, setNightBatch] = React.useState(true)
  // Single-slot scheduler enforced by Rust/Python backend (RV-04 / docs/11).
  const concurrency = 1
  const memPct = Math.min(100, Math.round((memoryUsedGb / Math.max(memoryTotalGb, 1)) * 100))
  const allReady = modelStatus?.allRequiredReady ?? false
  const requiredInstalled = modelStatus?.requiredInstalled ?? 0
  const requiredTotal = modelStatus?.requiredTotal ?? 0

  return (
    <div className="space-y-5 xl:col-span-3">
      {modelStatus && (
        <Card className="space-y-3 p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {allReady ? (
                <CheckCircle2 className="h-4 w-4 text-[#0e9f8a]" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-[#c97e0a]" />
              )}
              <span className="text-sm font-bold text-[#173342]">本地模型状态</span>
            </div>
            <Badge
              variant={allReady ? 'default' : 'warning'}
              className="text-[10px] tabular-nums"
            >
              {requiredInstalled}/{requiredTotal} 就绪
            </Badge>
          </div>
          <p className="text-xs leading-relaxed text-[#617981]">{modelStatus.message}</p>
          <div className="flex items-center justify-between text-[11px] text-[#617981]">
            <span>推理服务：{sidecarHealthy ? '在线' : modelStatus.sidecarAvailable ? '已连接' : '未启动'}</span>
            {onGoSettings && (
              <Button
                size="xs"
                variant={allReady ? 'ghost' : 'secondary'}
                className={allReady ? 'text-[#0a7c6b] hover:bg-[#e5f5ef]' : undefined}
                onClick={onGoSettings}
              >
                {allReady ? '管理模型' : '前往下载'}
              </Button>
            )}
          </div>
        </Card>
      )}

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
          <div className="text-xs font-medium text-[#5a7280]">同时执行本地推理任务数（单槽锁定）</div>
          <div className="mt-2 flex items-center justify-between rounded-2xl border border-[#dcece5] bg-[#f7fcfa] p-1.5">
            <button
              type="button"
              disabled
              className="flex h-[32px] w-[32px] cursor-not-allowed items-center justify-center rounded-[8px] bg-white text-[#9cb0b8] shadow-xs"
              aria-label="减少并发数（单槽调度不可调）"
            >
              <Minus className="h-4 w-4" />
            </button>
            <span className="text-xl font-bold text-[#173342] tabular-nums">{concurrency}</span>
            <button
              type="button"
              disabled
              className="flex h-[32px] w-[32px] cursor-not-allowed items-center justify-center rounded-[8px] bg-white text-[#9cb0b8] shadow-xs"
              aria-label="增加并发数（单槽调度已锁定）"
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
