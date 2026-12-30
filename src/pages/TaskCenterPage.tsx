import { Badge } from '@/components/ui'
import { TaskBudgetBanner } from '@/components/features/tasks/TaskBudgetBanner'
import { BatchQueueTable, type TaskHistoryClearFilter } from '@/components/features/tasks/BatchQueueTable'
import { ConcurrencySidebar } from '@/components/features/tasks/ConcurrencySidebar'
import type { ModelStatusSummary } from '@/lib/tauriBindings'
import type { BatchTaskItem } from '@/types/app'

interface TaskCenterPageProps {
  tasks: BatchTaskItem[]
  budgetUsed: number
  budgetLimit: number
  cloudApiEnabled: boolean
  modelStatus?: ModelStatusSummary | null
  sidecarHealthy?: boolean | null
  onGoSettings?: () => void
  onTogglePauseTask: (id: string) => void
  onCancelTask: (id: string) => void
  onRetryTask: (id: string) => void
  onDeleteTask?: (id: string) => void | Promise<void>
  onClearTaskHistory?: (filter: TaskHistoryClearFilter) => void | Promise<void>
  onViewTaskResult: (task: BatchTaskItem) => void
}

export function TaskCenterPage({
  tasks,
  budgetUsed,
  budgetLimit,
  cloudApiEnabled,
  modelStatus,
  sidecarHealthy,
  onGoSettings,
  onTogglePauseTask,
  onCancelTask,
  onRetryTask,
  onDeleteTask,
  onClearTaskHistory,
  onViewTaskResult,
}: TaskCenterPageProps) {
  const runningTasks = tasks.filter(
    (t) =>
      t.status === 'crawling' ||
      t.status === 'vision' ||
      t.status === 'cutting' ||
      t.status === 'scripting' ||
      t.status === 'scoring' ||
      t.status === 'analyzing'
  )
  const queuedCount = tasks.filter((t) => t.status === 'queued').length
  const memoryTotalGb = 36
  const memoryUsedGb = Math.min(
    memoryTotalGb,
    runningTasks.reduce((acc, t) => acc + (t.memoryGb ?? 0), 4.2)
  )

  return (
    <div className="mx-auto max-w-[1440px] space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[30px] font-bold tracking-tight text-[#173342]">任务中心</h1>
        <Badge variant="default" className="px-3 py-1 text-xs font-medium">
          本机单机调度 · 画面分析 / 删减 / 文案 / 配音 / 导出
        </Badge>
      </div>

      <TaskBudgetBanner
        budgetUsed={budgetUsed}
        budgetLimit={budgetLimit}
        cloudApiEnabled={cloudApiEnabled}
        memoryUsedGb={memoryUsedGb}
        memoryTotalGb={memoryTotalGb}
      />

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <BatchQueueTable
          tasks={tasks}
          onTogglePause={onTogglePauseTask}
          onCancel={onCancelTask}
          onRetry={onRetryTask}
          onDelete={onDeleteTask}
          onClearHistory={onClearTaskHistory}
          onViewResult={onViewTaskResult}
        />
        <ConcurrencySidebar
          runningCount={runningTasks.length}
          queuedCount={queuedCount}
          memoryUsedGb={memoryUsedGb}
          memoryTotalGb={memoryTotalGb}
          modelStatus={modelStatus}
          sidecarHealthy={sidecarHealthy}
          onGoSettings={onGoSettings}
        />
      </div>
    </div>
  )
}
