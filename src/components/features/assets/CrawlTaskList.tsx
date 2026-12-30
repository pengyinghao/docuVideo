import * as React from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Clapperboard,
  Clock,
  FolderOpen,
  Info,
  Loader2,
  Play,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Progress,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui'
import { MediaThumb } from '@/components/shared/MediaThumb'
import type { CategoryItem, CrawlTaskItem, CrawlTaskStatus } from '@/types/app'

interface CrawlTaskListProps {
  tasks: CrawlTaskItem[]
  categories?: CategoryItem[]
  onStartCrawl: (id: string) => void
  onRetry: (id: string) => void
  onSendToWorkbench: (task: CrawlTaskItem) => void
  onManualUpload: (id: string) => void
  onImportLocal?: (categoryId?: string) => void
  onGoUploadReference?: () => void
  onDiscard: (id: string) => void
  onRestore: (id: string) => void
  onDelete?: (task: CrawlTaskItem) => void
  onChangeCollection: (id: string, collection: string, categoryId?: string) => void
  onPreviewTask?: (task: CrawlTaskItem) => void
}

const STATUS_META: Record<
  CrawlTaskStatus,
  { label: string; variant: 'default' | 'info' | 'warning' | 'danger' | 'neutral' }
> = {
  candidate: { label: '候选', variant: 'neutral' },
  queued: { label: '等待抓取', variant: 'neutral' },
  crawling: { label: '抓取中', variant: 'info' },
  'waiting-upload': { label: '等待上传', variant: 'warning' },
  ready: { label: '已就绪', variant: 'default' },
  used: { label: '已使用', variant: 'info' },
  discarded: { label: '已废弃', variant: 'neutral' },
  failed: { label: '抓取失败', variant: 'danger' },
}

const FILTER_OPTIONS: Array<{ value: 'all' | CrawlTaskStatus; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'queued', label: '等待抓取' },
  { value: 'crawling', label: '抓取中' },
  { value: 'waiting-upload', label: '等待上传' },
  { value: 'ready', label: '已就绪' },
  { value: 'used', label: '已使用' },
  { value: 'failed', label: '失败' },
  { value: 'discarded', label: '已废弃' },
]

export function CrawlTaskList({
  tasks,
  categories = [],
  onStartCrawl,
  onRetry,
  onSendToWorkbench,
  onManualUpload,
  onImportLocal: _onImportLocal,
  onGoUploadReference,
  onDiscard,
  onRestore,
  onDelete,
  onChangeCollection,
  onPreviewTask,
}: CrawlTaskListProps) {
  const [filter, setFilter] = React.useState<'all' | CrawlTaskStatus>('all')

  const collectionOptions = React.useMemo(
    () => categories.map((c) => ({ id: c.id, name: c.name })),
    [categories]
  )

  const filtered = React.useMemo(
    () => (filter === 'all' ? tasks : tasks.filter((t) => t.status === filter)),
    [tasks, filter]
  )

  return (
    <Card className="p-5">
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <FolderOpen className="h-4 w-4 text-[#0e9f8a]" />
          <h2 className="text-base font-bold text-[#173342]">项目素材池</h2>
          <Badge variant="neutral" className="tabular-nums">
            共 {tasks.length} 条
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onGoUploadReference && (
            <Button size="sm" variant="outline" onClick={onGoUploadReference}>
              <Upload className="h-3.5 w-3.5" />
              导入训练参考视频
            </Button>
          )}
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#edf9f4] px-3 py-1 text-[11px] font-medium text-[#0b6b5c]">
            <Info className="h-3.5 w-3.5 text-[#0e9f8a]" />
            仅获取视频画面，不抓取源站字幕/文案
          </span>
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        {FILTER_OPTIONS.map((opt) => {
          const active = filter === opt.value
          const count =
            opt.value === 'all'
              ? tasks.length
              : tasks.filter((t) => t.status === opt.value).length
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => setFilter(opt.value)}
              className={`inline-flex h-[30px] cursor-pointer items-center rounded-full px-3 text-[12px] font-medium transition-colors ${
                active
                  ? 'bg-[#0e9f8a] text-white'
                  : 'bg-[#f2f8f5] text-[#526c78] hover:bg-[#e1f2eb]'
              }`}
            >
              {opt.label}
              <span className="ml-1 opacity-80 tabular-nums">{count}</span>
            </button>
          )
        })}
      </div>

      <div className="divide-y divide-[#edf5f1]">
        {filtered.length === 0 && (
          <div className="py-10 text-center text-sm text-[#7a929e]">
            从相似推荐/手动搜索选择 YouTube 视频加入素材池并抓取后，可进入工作台剪辑。
            <div className="mt-1 text-xs text-[#8fa4ae]">
              你上传的本地参考视频仅保存在「训练参考视频」中用于风格分析与推荐，不会进入此素材池。
            </div>
          </div>
        )}

        {filtered.map((task) => {
          const meta = STATUS_META[task.status]
          return (
            <div
              key={task.id}
              className={`flex flex-wrap items-center justify-between gap-4 py-4 first:pt-2 last:pb-1 ${
                task.status === 'discarded' ? 'opacity-65' : ''
              }`}
            >
              <div className="flex min-w-[260px] items-center gap-3.5">
                {task.filePath && !task.isDemo && (task.status === 'ready' || task.status === 'used') && onPreviewTask ? (
                  <button
                    type="button"
                    onClick={() => onPreviewTask(task)}
                    aria-label={`播放 ${task.title}`}
                    title="点击预览播放本地视频"
                    className="group relative h-12 w-20 shrink-0 cursor-pointer overflow-hidden rounded-xl ring-1 ring-[#ddebe4]"
                  >
                    <MediaThumb
                      src={task.thumbnail}
                      alt={task.title}
                      className="h-full w-full object-cover"
                      iconClassName="h-4 w-4"
                    />
                    <span className="absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 transition-opacity group-hover:opacity-100">
                      <Play className="h-4 w-4 fill-white text-white" />
                    </span>
                  </button>
                ) : (
                  <MediaThumb
                    src={task.thumbnail}
                    alt={task.title}
                    className="h-12 w-20 shrink-0 rounded-xl object-cover ring-1 ring-[#ddebe4]"
                    iconClassName="h-4 w-4"
                  />
                )}
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-[#173342]">{task.title}</span>
                    <Badge variant={meta.variant} className="text-[10px]">
                      {meta.label}
                    </Badge>
                    {task.isDemo && (
                      <Badge variant="warning" className="text-[10px]">
                        示例素材·仅演示
                      </Badge>
                    )}
                  </div>
                  <div
                    className={`mt-0.5 text-xs ${
                      task.status === 'failed' ? 'text-[#cc3d3d]' : 'text-[#7a929e]'
                    }`}
                  >
                    {task.subtitle}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2.5 text-[11px] text-[#617981] tabular-nums">
                    {task.duration && (
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {task.duration}
                      </span>
                    )}
                    {task.viewsLabel && <span>{task.viewsLabel}</span>}
                    {(task.collection || collectionOptions.length > 0) && (
                      <div className="inline-flex items-center gap-1">
                        <span className="text-[#7a929e]">归属合集：</span>
                        <Select
                          value={task.collection ?? collectionOptions[0]?.name ?? ''}
                          onValueChange={(v) => {
                            const nextName = v ?? task.collection ?? collectionOptions[0]?.name ?? ''
                            const matched = collectionOptions.find((o) => o.name === nextName)
                            onChangeCollection(task.id, nextName, matched?.id)
                          }}
                        >
                          <SelectTrigger
                            size="small"
                            aria-label={`${task.title} 归属合集`}
                            className="h-[32px] min-w-[120px] text-[12px]"
                          >
                            <SelectValue>{task.collection ?? '未归属'}</SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {collectionOptions.map((opt) => (
                              <SelectItem key={opt.id} value={opt.name}>
                                {opt.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="min-w-[230px] flex-1">
                {task.status === 'crawling' && (
                  <div className="max-w-md space-y-2">
                    <div className="flex items-center gap-3">
                      <Progress value={task.progress} className="flex-1" />
                      <span className="text-sm font-bold text-[#0e9f8a] tabular-nums">
                        {task.progress}%
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#5a7280]">
                      <span className="inline-flex items-center gap-1 text-[#0e9f8a]">
                        <CheckCircle2 className="h-3 w-3" />
                        解析链接
                      </span>
                      <span className="text-[#c0d6cd]">→</span>
                      <span className="inline-flex items-center gap-1 font-medium text-[#2670d8]">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        仅取视频画面
                      </span>
                      <span className="text-[#c0d6cd]">→</span>
                      <span className="text-[#8aa3ad]">校验文件</span>
                    </div>
                  </div>
                )}

                {task.status === 'ready' && (
                  <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0b6b5c]">
                    <CheckCircle2 className="h-4 w-4 text-[#0e9f8a]" />
                    纯视频画面已就绪，未含源字幕
                  </div>
                )}

                {task.status === 'waiting-upload' && (
                  <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#9a5b00]">
                    <Upload className="h-4 w-4 text-[#d48b17]" />
                    等待本地手动上传兜底文件
                  </div>
                )}

                {task.status === 'failed' && (
                  <span className="inline-flex items-start gap-1.5 text-xs font-medium text-[#cc3d3d]">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{task.failureReason ?? '网络连接超时，请重试或改用本地上传'}</span>
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(task.status === 'queued' || task.status === 'candidate') && (
                  <>
                    <Button size="sm" onClick={() => onStartCrawl(task.id)}>
                      <Play className="h-3.5 w-3.5 fill-current" />
                      抓取画面
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => onDiscard(task.id)}>
                      废弃
                    </Button>
                  </>
                )}

                {task.status === 'crawling' && (
                  <Button variant="secondary" size="sm" disabled className="rounded-full px-4">
                    抓取中...
                  </Button>
                )}

                {task.status === 'waiting-upload' && (
                  <>
                    <Button size="sm" onClick={() => onManualUpload(task.id)}>
                      <Upload className="h-3.5 w-3.5" />
                      手动上传兜底
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => onRetry(task.id)}>
                      重试抓取
                    </Button>
                  </>
                )}

                {task.status === 'ready' && (
                  <>
                    {task.filePath && onPreviewTask && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onPreviewTask(task)}
                      >
                        <Play className="h-3.5 w-3.5 fill-current" />
                        播放
                      </Button>
                    )}
                    <Button
                      variant="pill"
                      size="sm"
                      onClick={() => onSendToWorkbench(task)}
                      className="px-3.5"
                    >
                      <Clapperboard className="h-3.5 w-3.5" />
                      进入工作台
                    </Button>
                  </>
                )}

                {task.status === 'used' && (
                  <>
                    {task.filePath && onPreviewTask && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onPreviewTask(task)}
                      >
                        <Play className="h-3.5 w-3.5 fill-current" />
                        播放
                      </Button>
                    )}
                    <Button variant="outline" size="sm" onClick={() => onSendToWorkbench(task)}>
                      打开工作台
                    </Button>
                  </>
                )}

                {task.status === 'failed' && (
                  <>
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => onRetry(task.id)}
                      className="rounded-full px-3.5"
                    >
                      重试
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onManualUpload(task.id)}
                      className="rounded-full px-3.5"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      手动上传兜底
                    </Button>
                  </>
                )}

                {task.status === 'discarded' && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => onRestore(task.id)}
                    title="已废弃为终态，点击将展示后端状态机校验结果"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    已废弃
                  </Button>
                )}

                {onDelete ? (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-[#7a929e] hover:bg-[#fff0f0] hover:text-[#b33838]"
                    onClick={() => onDelete(task)}
                    aria-label={`删除 ${task.title}`}
                    title="删除此素材"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                ) : task.status === 'ready' ? (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-[#7a929e] hover:text-[#cc3d3d]"
                    onClick={() => onDiscard(task.id)}
                    aria-label="标记废弃"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>
    </Card>
  )
}
