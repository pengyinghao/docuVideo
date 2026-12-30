import { CheckCircle2, Clock, Rocket } from 'lucide-react'
import { Badge, Card, Progress } from '@/components/ui'
import type { ExportRecord } from '@/lib/tauriBindings'

export function ExportProgressAndHistoryCard({
  progress,
  exportsList,
  isTauri,
}: {
  progress: number
  exportsList: ExportRecord[]
  isTauri: boolean
}) {
  const stageText =
    progress >= 100
      ? '成片包已导出至本地输出目录'
      : progress >= 90
        ? '正在写入 zh-Hans.srt 与 meta.json 清单…'
        : progress > 0
          ? '正在执行 FFmpeg 渲染与音画封装…'
          : '待提交导出任务'

  return (
    <Card className="space-y-4 border-[#dcece5] bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {progress >= 100 ? (
            <CheckCircle2 className="h-4 w-4 text-[#0a7c6b]" />
          ) : (
            <Rocket className="h-4 w-4 text-[#0a7c6b]" />
          )}
          <h2 className="text-base font-bold text-[#173342]">导出进度与最近记录</h2>
          <Badge variant="neutral" className="text-[10px] tabular-nums">
            {exportsList.length} 条记录
          </Badge>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <span className="text-[#617981]">{stageText}</span>
          <span className="font-mono text-sm font-bold text-[#0a7c6b] tabular-nums">
            {progress}%
          </span>
        </div>
      </div>

      {progress > 0 && (
        <Progress value={progress} trackClassName="h-2" />
      )}

      {!isTauri || exportsList.length === 0 ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-[#d6e7df] bg-[#f8fcfa] px-4 py-6 text-xs text-[#617981]">
          <Clock className="h-4 w-4 text-[#8fb4a7]" />
          <span>暂无导出记录；完成上方导出前检查后点击「导出成片」，结果将实时显示在这里。</span>
        </div>
      ) : (
        <div className="divide-y divide-[#edf5f1] overflow-hidden rounded-xl border border-[#e6efeb]">
          {exportsList.map((rec) => {
            const materialDeleted = Boolean(rec.metadata?.materialDeleted)
            return (
              <div
                key={rec.id}
                className="flex flex-wrap items-center justify-between gap-3 bg-[#fbfefd] px-4 py-3 text-xs hover:bg-[#f4fbf8]"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[#173342]">
                      {rec.title || '未命名导出'}
                    </span>
                    <Badge variant="neutral" className="text-[10px]">
                      {rec.publishStatus}
                    </Badge>
                    {rec.aiDisclosure && (
                      <Badge variant="info" className="text-[10px]">
                        AI 声明
                      </Badge>
                    )}
                    {materialDeleted && (
                      <Badge variant="warning" className="text-[10px]">
                        源素材已删
                      </Badge>
                    )}
                  </div>
                  <div className="truncate font-mono text-[11px] text-[#5a7280]">
                    {rec.packagePath}
                  </div>
                  <div className="text-[10px] text-[#7a929e]">
                    {rec.format} · 标签：{rec.tags?.join(' / ') || '无'} · {rec.createdAt}
                  </div>
                </div>
                <Badge
                  variant={rec.status === 'completed' ? 'default' : 'warning'}
                  className="shrink-0 text-[10px]"
                >
                  {rec.status}
                </Badge>
              </div>
            )
          })}
        </div>
      )}
    </Card>
  )
}
