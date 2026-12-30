import * as React from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SkipForward,
  Sparkles,
  X,
} from 'lucide-react'
import { Badge, Button, Card, Progress } from '@/components/ui'
import {
  getBatchItemAvailableActions,
  mapBatchItemStatusLabel,
  mapBatchStageLabel,
} from '@/lib/tauriMappers'
import type { BatchItem, BatchSummary } from '@/lib/tauriBindings'

interface BatchProgressPanelProps {
  items: BatchItem[]
  summary: BatchSummary | null
  onRefresh?: () => void
  onApproveCutPlan: (batchItemId: string) => Promise<void> | void
  onApproveScript: (batchItemId: string) => Promise<void> | void
  onPause: (batchItemId: string) => Promise<void> | void
  onContinue: (batchItemId: string) => Promise<void> | void
  onRetry: (batchItemId: string) => Promise<void> | void
  onSkip: (batchItemId: string) => Promise<void> | void
  onCancel: (batchItemId: string) => Promise<void> | void
  onOpenEpisode?: (episodeId: string, page: 'workbench' | 'export') => void
}

function stageBadgeVariant(stage: BatchItem['currentStage'], status: BatchItem['status']) {
  if (status === 'failed' || status === 'blocked') return 'danger' as const
  if (status === 'awaiting_approval') return 'warning' as const
  if (status === 'completed' || stage === 'done') return 'default' as const
  if (status === 'running') return 'info' as const
  return 'neutral' as const
}

export function BatchProgressPanel({
  items,
  summary,
  onRefresh,
  onApproveCutPlan,
  onApproveScript,
  onPause,
  onContinue,
  onRetry,
  onSkip,
  onCancel,
  onOpenEpisode,
}: BatchProgressPanelProps) {
  const [busyId, setBusyId] = React.useState<string | null>(null)

  const runAction = async (id: string, fn: (batchItemId: string) => Promise<void> | void) => {
    setBusyId(id)
    try {
      await Promise.resolve(fn(id))
    } finally {
      setBusyId(null)
    }
  }

  if (items.length === 0) {
    return null
  }

  const total = summary?.total ?? items.length
  const completed = summary?.completed ?? items.filter((i) => i.status === 'completed').length
  const awaitingCut =
    summary?.awaitingCutApproval ??
    items.filter(
      (i) => i.currentStage === 'awaiting-cut-approval' && i.status === 'awaiting_approval'
    ).length
  const awaitingScript =
    summary?.awaitingScriptApproval ??
    items.filter(
      (i) => i.currentStage === 'awaiting-script-approval' && i.status === 'awaiting_approval'
    ).length
  const failed = summary?.failed ?? items.filter((i) => i.status === 'failed').length
  const cacheHits = summary?.cacheHits ?? items.filter((i) => i.cacheHit).length
  const progressPct = summary?.progressPct ?? (total > 0 ? Math.round((completed / total) * 100) : 0)

  return (
    <Card className="overflow-hidden border-[#cde4db]">
      <div className="space-y-3 border-b border-[#edf5f1] bg-[#f7fcfa] px-4 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#0e9f8a]" />
            <h2 className="text-sm font-bold text-[#173342]">合集批量生产进度</h2>
            <Badge variant="neutral" className="text-[10px] tabular-nums">
              共 {total} 集
            </Badge>
            {awaitingCut > 0 && (
              <Badge variant="warning" className="text-[10px] tabular-nums">
                待审批删减 {awaitingCut}
              </Badge>
            )}
            {awaitingScript > 0 && (
              <Badge variant="warning" className="text-[10px] tabular-nums">
                待审批文案 {awaitingScript}
              </Badge>
            )}
            {failed > 0 && (
              <Badge variant="danger" className="text-[10px] tabular-nums">
                失败 {failed}
              </Badge>
            )}
            {cacheHits > 0 && (
              <Badge variant="info" className="text-[10px] tabular-nums">
                复用分析缓存 {cacheHits}
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-[#0b6b5c] tabular-nums">
              总体进度 {progressPct}%
            </span>
            {onRefresh && (
              <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" onClick={onRefresh}>
                <RefreshCw className="h-3 w-3" />
                刷新
              </Button>
            )}
          </div>
        </div>
        <Progress value={progressPct} trackClassName="h-1.5" />
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[#edf5f1] bg-white text-[11px] font-semibold text-[#617981]">
              <th className="min-w-[180px] py-2.5 pl-4 pr-2">集数</th>
              <th className="w-32 px-2 py-2.5 whitespace-nowrap">当前阶段</th>
              <th className="w-28 px-2 py-2.5 whitespace-nowrap">状态</th>
              <th className="min-w-[140px] px-2 py-2.5">说明 / 缓存</th>
              <th className="min-w-[260px] py-2.5 pl-2 pr-4 text-right whitespace-nowrap">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#edf5f1]">
            {items.map((item) => {
              const actions = getBatchItemAvailableActions(item)
              const busy = busyId === item.id
              return (
                <tr key={item.id} className="hover:bg-[#f9fdfb]">
                  <td className="py-2.5 pl-4 pr-2">
                    <div className="font-semibold text-[#173342]">
                      {item.episodeLabel || item.episodeId}
                    </div>
                    <div className="max-w-[220px] truncate text-[11px] text-[#617981]">
                      {item.episodeTitle || '—'}
                    </div>
                  </td>
                  <td className="px-2 py-2.5 whitespace-nowrap">
                    <Badge variant={stageBadgeVariant(item.currentStage, item.status)} className="text-[10px]">
                      {mapBatchStageLabel(item.currentStage)}
                    </Badge>
                  </td>
                  <td className="px-2 py-2.5 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#35515e]">
                      {item.status === 'completed' ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-[#0e9f8a]" />
                      ) : item.status === 'failed' || item.status === 'blocked' ? (
                        <AlertCircle className="h-3.5 w-3.5 text-[#dc4c4c]" />
                      ) : item.status === 'paused' ? (
                        <Pause className="h-3.5 w-3.5 text-[#7a929e]" />
                      ) : (
                        <Clock className="h-3.5 w-3.5 text-[#d48b17]" />
                      )}
                      {mapBatchItemStatusLabel(item.status)}
                    </span>
                  </td>
                  <td className="px-2 py-2.5 text-[11px] text-[#5a7280]">
                    {item.errorMessage ? (
                      <span className="line-clamp-2 text-[#b33838]" title={item.errorMessage}>
                        {item.errorMessage}
                      </span>
                    ) : item.cacheHit ? (
                      <span className="text-[#0b6b5c]">命中跨集分析缓存（仍需人工审批删减）</span>
                    ) : item.cutApprovedAt && item.scriptApprovedAt ? (
                      <span>删减与文案均已确认</span>
                    ) : item.cutApprovedAt ? (
                      <span>删减已确认</span>
                    ) : (
                      <span className="text-[#88a0a8]">等待推进</span>
                    )}
                  </td>
                  <td className="py-2.5 pl-2 pr-4">
                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                      {actions.canApproveCut && (
                        <>
                          {onOpenEpisode && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-[11px]"
                              onClick={() => onOpenEpisode(item.episodeId, 'workbench')}
                            >
                              去工作台
                            </Button>
                          )}
                          <Button
                            size="sm"
                            className="h-7 px-2.5 text-[11px]"
                            disabled={busy}
                            onClick={() => void runAction(item.id, onApproveCutPlan)}
                          >
                            确认删减方案
                          </Button>
                        </>
                      )}
                      {actions.canApproveScript && (
                        <>
                          {onOpenEpisode && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-[11px]"
                              onClick={() => onOpenEpisode(item.episodeId, 'workbench')}
                            >
                              审阅文案
                            </Button>
                          )}
                          <Button
                            size="sm"
                            className="h-7 px-2.5 text-[11px]"
                            disabled={busy}
                            onClick={() => void runAction(item.id, onApproveScript)}
                          >
                            确认文案
                          </Button>
                        </>
                      )}
                      {actions.canRetry && (
                        <Button
                          size="sm"
                          className="h-7 px-2 text-[11px]"
                          disabled={busy}
                          onClick={() => void runAction(item.id, onRetry)}
                        >
                          <RotateCcw className="h-3 w-3" />
                          重试失败步
                        </Button>
                      )}
                      {actions.canPause && (
                        <Button
                          variant="secondary"
                          size="sm"
                          className="h-7 px-2 text-[11px]"
                          disabled={busy}
                          onClick={() => void runAction(item.id, onPause)}
                        >
                          <Pause className="h-3 w-3" />
                          暂停
                        </Button>
                      )}
                      {actions.canResume && (
                        <Button
                          variant="secondary"
                          size="sm"
                          className="h-7 px-2 text-[11px]"
                          disabled={busy}
                          onClick={() => void runAction(item.id, onContinue)}
                        >
                          <Play className="h-3 w-3 fill-current" />
                          继续
                        </Button>
                      )}
                      {actions.canSkip && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 px-2 text-[11px]"
                          disabled={busy}
                          onClick={() => void runAction(item.id, onSkip)}
                        >
                          <SkipForward className="h-3 w-3" />
                          跳过
                        </Button>
                      )}
                      {actions.canCancel && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-[11px] text-[#b33838]"
                          disabled={busy}
                          onClick={() => void runAction(item.id, onCancel)}
                        >
                          <X className="h-3 w-3" />
                          取消
                        </Button>
                      )}
                      {item.status === 'completed' && onOpenEpisode && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 px-2 text-[11px]"
                          onClick={() => onOpenEpisode(item.episodeId, 'export')}
                        >
                          查看导出
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </Card>
  )
}
