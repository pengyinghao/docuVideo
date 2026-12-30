import * as React from 'react'
import {
  AlertCircle,
  BarChart2,
  CheckCircle2,
  Clock,
  Cpu,
  ListChecks,
  Loader2,
  Pause,
  Play,
  RefreshCw,
} from 'lucide-react'
import { Badge, Button, Card, Progress } from '@/components/ui'
import { MediaThumb } from '@/components/shared/MediaThumb'
import type { BatchTaskItem, BatchTaskStage } from '@/types/app'

interface BatchQueueTableProps {
  tasks: BatchTaskItem[]
  onTogglePause: (id: string) => void
  onCancel: (id: string) => void
  onRetry: (id: string) => void
  onViewResult: (task: BatchTaskItem) => void
}

const STAGE_FILTERS: Array<{ value: 'all' | BatchTaskStage | 'failed'; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'crawl', label: '抓取画面' },
  { value: 'vision', label: '画面分析' },
  { value: 'cut-suggest', label: '删减建议' },
  { value: 'script', label: '文案' },
  { value: 'voice', label: '配音' },
  { value: 'export', label: '导出' },
  { value: 'failed', label: '失败' },
]

function TaskStatusCell({ task }: { task: BatchTaskItem }) {
  switch (task.status) {
    case 'crawling':
    case 'vision':
    case 'scripting':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#2670d8]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {task.statusText}
        </span>
      )
    case 'cutting':
    case 'scoring':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#d48b17]">
          <Clock className="h-3.5 w-3.5" />
          {task.statusText}
        </span>
      )
    case 'analyzing':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#6e56cf]">
          <BarChart2 className="h-3.5 w-3.5" />
          {task.statusText}
        </span>
      )
    case 'queued':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#617981]">
          <Clock className="h-3.5 w-3.5" />
          排队中
        </span>
      )
    case 'voiced':
    case 'exported':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0e9f8a]">
          <CheckCircle2 className="h-3.5 w-3.5" />
          {task.statusText}
        </span>
      )
    case 'paused':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#7a929e]">
          <Pause className="h-3.5 w-3.5" />
          已暂停
        </span>
      )
    case 'cancelled':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#7a929e]">
          已取消
        </span>
      )
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#dc4c4c]">
          <AlertCircle className="h-3.5 w-3.5" />
          {task.statusText}
        </span>
      )
  }
}

export function BatchQueueTable({
  tasks,
  onTogglePause,
  onCancel,
  onRetry,
  onViewResult,
}: BatchQueueTableProps) {
  const [stageFilter, setStageFilter] = React.useState<'all' | BatchTaskStage | 'failed'>('all')

  const filtered = React.useMemo(() => {
    if (stageFilter === 'all') return tasks
    if (stageFilter === 'failed') return tasks.filter((t) => t.status === 'failed')
    return tasks.filter((t) => t.stage === stageFilter)
  }, [tasks, stageFilter])

  return (
    <Card className="overflow-hidden xl:col-span-9">
      <div className="space-y-3 border-b border-[#edf5f1] px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <ListChecks className="h-5 w-5 text-[#0e9f8a]" />
            <h2 className="text-base font-bold text-[#173342]">本机推理与处理队列</h2>
            <span className="text-xs text-[#617981] tabular-nums">共 {tasks.length} 个任务</span>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs text-[#617981] tabular-nums">
            <RefreshCw className="h-3.5 w-3.5 text-[#0e9f8a]" />
            自动刷新 · 5s
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {STAGE_FILTERS.map((opt) => {
            const active = stageFilter === opt.value
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setStageFilter(opt.value)}
                className={`cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[#0e9f8a] text-white'
                    : 'bg-[#f2f8f5] text-[#526c78] hover:bg-[#e1f2eb]'
                }`}
              >
                {opt.label}
              </button>
            )
          })}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-[#edf5f1] bg-[#f8fcfb] text-xs font-semibold text-[var(--ink-subtle)]">
              <th className="min-w-[230px] py-3 pl-5 pr-3">任务信息</th>
              <th className="w-48 px-3 py-3 whitespace-nowrap">阶段 / 本地模型</th>
              <th className="w-28 px-3 py-3 whitespace-nowrap">状态</th>
              <th className="w-36 px-3 py-3 whitespace-nowrap">进度</th>
              <th className="w-20 px-3 py-3 whitespace-nowrap">开销</th>
              <th className="w-36 py-3 pl-3 pr-5 text-right whitespace-nowrap">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#edf5f1]">
            {filtered.map((task) => {
              const isRunning =
                task.status === 'crawling' ||
                task.status === 'vision' ||
                task.status === 'cutting' ||
                task.status === 'scripting' ||
                task.status === 'scoring' ||
                task.status === 'analyzing'
              return (
                <tr key={task.id} className="transition-colors hover:bg-[#f7fcfa]">
                  <td className="py-3.5 pl-5 pr-3">
                    <div className="flex items-start gap-3">
                      <MediaThumb
                        src={task.thumbnail}
                        alt={task.episodeLabel}
                        className="h-11 w-16 shrink-0 rounded-xl object-cover ring-1 ring-[#ddebe4]"
                        iconClassName="h-4 w-4 opacity-65"
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-bold text-[#173342]">{task.episodeLabel}</span>
              {task.isDemo && (
                <Badge variant="warning" className="px-1.5 py-0 text-[9px]">
                  示例
                </Badge>
              )}
            </div>
                        <div className="text-xs text-[var(--ink-subtle)]">{task.projectLabel}</div>
                        {task.failureReason && (
                          <div className="mt-1 max-w-[240px] break-words text-[11px] leading-snug text-[#b33838]">
                            {task.failureReason}
                          </div>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-3.5">
                    <div className="space-y-1">
                      <Badge variant="neutral" className="px-2 py-0 text-[10px]">
                        {task.stageLabel ?? '处理中'}
                      </Badge>
                      <div className="flex items-center gap-1 text-[11px] text-[#5a7280]">
                        <Cpu className="h-3 w-3 shrink-0 text-[#0e9f8a]" />
                        <span className="truncate">{task.modelName ?? '本地默认管线'}</span>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-3.5">
                    <TaskStatusCell task={task} />
                  </td>
                  <td className="px-3 py-3.5">
                    <div className="flex items-center gap-2.5">
                      <Progress
                        value={task.progress ?? 42}
                        className="flex-1"
                        indicatorClassName={task.status === 'failed' ? 'bg-[#e35b5b]' : undefined}
                      />
                      <span className="w-9 text-right text-xs font-semibold text-[#46616e] tabular-nums">
                        {task.progress === null ? '--' : `${task.progress}%`}
                      </span>
                    </div>
                  </td>
                  <td className="px-3 py-3.5 text-xs font-semibold text-[#0b6b5c] tabular-nums">
                    {task.cost > 0 ? `$${task.cost.toFixed(2)}` : '本地 ¥0'}
                  </td>
                  <td className="py-3.5 pl-3 pr-5">
                    <div className="flex items-center justify-end gap-1.5">
                      {task.status === 'queued' && (
                        <>
                          <Button variant="secondary" size="sm" onClick={() => onTogglePause(task.id)}>
                            <Pause className="h-3 w-3" />
                            暂停
                          </Button>
                          <Button variant="outline" size="sm" onClick={() => onCancel(task.id)}>
                            取消
                          </Button>
                        </>
                      )}
                      {task.status === 'paused' && (
                        <>
                          <Button variant="secondary" size="sm" onClick={() => onTogglePause(task.id)}>
                            <Play className="h-3 w-3 fill-current" />
                            继续
                          </Button>
                          <Button variant="outline" size="sm" onClick={() => onCancel(task.id)}>
                            取消
                          </Button>
                        </>
                      )}
                      {isRunning && (
                        <>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled
                            title="暂停仅适用于排队中任务；运行中任务暂不支持原地暂停，请先取消后重试"
                          >
                            <Pause className="h-3 w-3" />
                            不可暂停
                          </Button>
                          <Button variant="outline" size="sm" onClick={() => onCancel(task.id)}>
                            取消
                          </Button>
                        </>
                      )}
                      {task.status === 'voiced' && (
                        <Button variant="secondary" size="sm" disabled className="min-w-[80px]">
                          已完成
                        </Button>
                      )}
                      {task.status === 'exported' && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => onViewResult(task)}
                          className="min-w-[80px]"
                        >
                          查看结果
                        </Button>
                      )}
                      {(task.status === 'failed' || task.status === 'cancelled') && (
                        <Button size="sm" onClick={() => onRetry(task.id)} className="min-w-[80px]">
                          重试
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={6} className="py-12 text-center text-sm text-[#7a929e]">
                  当前暂无真实队列任务，在素材中心抓取、工作台分析/配音或导出页发起任务后会在此显示。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  )
}
