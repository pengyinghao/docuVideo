import * as React from 'react'
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui'
import { CategoryBanner } from '@/components/features/videos/CategoryBanner'
import { EpisodeToolbar } from '@/components/features/videos/EpisodeToolbar'
import { EpisodeTable } from '@/components/features/videos/EpisodeTable'
import { CreateEpisodeDialog } from '@/components/features/videos/CreateEpisodeDialog'
import { BatchProgressPanel } from '@/components/features/videos/BatchProgressPanel'
import { mapApprovalStateLabel, mapBatchStageLabel } from '@/lib/tauriMappers'
import type { BatchEpisodeCheck, BatchItem, BatchSummary } from '@/lib/tauriBindings'
import type { CategoryItem, EpisodeItem, EpisodeStatus, PageId } from '@/types/app'

interface CategoryVideosPageProps {
  category: CategoryItem | null
  categories: CategoryItem[]
  episodes: EpisodeItem[]
  batchItems?: BatchItem[]
  batchSummary?: BatchSummary | null
  onRefreshBatchItems?: () => void
  onApproveBatchCutPlan?: (batchItemId: string) => Promise<void> | void
  onApproveBatchScript?: (batchItemId: string) => Promise<void> | void
  onPauseBatchItem?: (batchItemId: string) => Promise<void> | void
  onContinueBatchItem?: (batchItemId: string) => Promise<void> | void
  onRetryBatchItem?: (batchItemId: string) => Promise<void> | void
  onSkipBatchItem?: (batchItemId: string) => Promise<void> | void
  onCancelBatchItem?: (batchItemId: string) => Promise<void> | void
  onCreateEpisode: (title: string, description: string) => Promise<boolean> | boolean | void
  onUpdateEpisode?: (
    episodeId: string,
    patch: { title?: string; description?: string; numberLabel?: string; status?: EpisodeStatus }
  ) => Promise<boolean>
  onDeleteEpisode?: (episodeId: string) => Promise<boolean>
  onMoveEpisodes: (episodeIds: string[], targetCategoryId: string) => Promise<void> | void
  onPreviewBatchQueue?: (episodeIds: string[]) => Promise<BatchEpisodeCheck[]>
  onBatchQueue: (episodeIds: string[], opts?: { skipBlocked?: boolean }) => Promise<void> | void
  onOpenEpisode: (episode: EpisodeItem, targetPage: PageId) => void
}

const EP_STATUS_LABELS: Record<EpisodeStatus, string> = {
  pending: '待制作',
  crawling: '抓取中',
  exported: '已导出',
  published: '已发布',
}

export function CategoryVideosPage({
  category,
  categories,
  episodes,
  batchItems = [],
  batchSummary = null,
  onRefreshBatchItems,
  onApproveBatchCutPlan,
  onApproveBatchScript,
  onPauseBatchItem,
  onContinueBatchItem,
  onRetryBatchItem,
  onSkipBatchItem,
  onCancelBatchItem,
  onCreateEpisode,
  onUpdateEpisode,
  onDeleteEpisode,
  onMoveEpisodes,
  onPreviewBatchQueue,
  onBatchQueue,
  onOpenEpisode,
}: CategoryVideosPageProps) {
  const [search, setSearch] = React.useState('')
  const [statusFilter, setStatusFilter] = React.useState<string>('all')
  const [sortBy, setSortBy] = React.useState<string>('publishedAt')
  const [pageSize, setPageSize] = React.useState<string>('20')
  const [selectedIds, setSelectedIds] = React.useState<string[]>([])
  const [createOpen, setCreateOpen] = React.useState(false)
  const [queueing, setQueueing] = React.useState(false)
  const [batchPreviewOpen, setBatchPreviewOpen] = React.useState(false)
  const [batchPreviewChecks, setBatchPreviewChecks] = React.useState<BatchEpisodeCheck[]>([])
  const [batchPreviewLoading, setBatchPreviewLoading] = React.useState(false)

  const [editing, setEditing] = React.useState<EpisodeItem | null>(null)
  const [editTitle, setEditTitle] = React.useState('')
  const [editDesc, setEditDesc] = React.useState('')
  const [editLabel, setEditLabel] = React.useState('')
  const [editStatus, setEditStatus] = React.useState<EpisodeStatus>('pending')
  const [saving, setSaving] = React.useState(false)
  const [deletingTarget, setDeletingTarget] = React.useState<EpisodeItem | null>(null)
  const [deleting, setDeleting] = React.useState(false)

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = episodes.filter((ep) => {
      if (statusFilter !== 'all' && ep.status !== statusFilter) return false
      if (!q) return true
      return (
        ep.title.toLowerCase().includes(q) ||
        ep.description.toLowerCase().includes(q) ||
        ep.numberLabel.toLowerCase().includes(q)
      )
    })
    return sortBy === 'duration'
      ? [...list].sort((a, b) => b.duration.localeCompare(a.duration))
      : list
  }, [episodes, search, statusFilter, sortBy])

  const targetIds = selectedIds.length > 0 ? selectedIds : filtered.slice(0, 1).map((e) => e.id)

  const openBatchPreview = async () => {
    if (queueing || targetIds.length === 0) return
    if (!onPreviewBatchQueue) {
      setQueueing(true)
      void Promise.resolve(onBatchQueue(targetIds)).finally(() => {
        setSelectedIds([])
        setQueueing(false)
      })
      return
    }
    setBatchPreviewOpen(true)
    setBatchPreviewLoading(true)
    try {
      const checks = await onPreviewBatchQueue(targetIds)
      setBatchPreviewChecks(checks)
    } finally {
      setBatchPreviewLoading(false)
    }
  }

  const readyBatchChecks = batchPreviewChecks.filter((c) => c.ready)
  const blockedBatchChecks = batchPreviewChecks.filter((c) => !c.ready)

  const confirmBatchQueue = (skipBlocked: boolean) => {
    if (queueing || readyBatchChecks.length === 0) return
    setQueueing(true)
    void Promise.resolve(onBatchQueue(targetIds, { skipBlocked })).finally(() => {
      setSelectedIds([])
      setQueueing(false)
      setBatchPreviewOpen(false)
    })
  }

  const openEdit = (ep: EpisodeItem) => {
    setEditing(ep)
    setEditTitle(ep.title)
    setEditDesc(ep.description)
    setEditLabel(ep.numberLabel)
    setEditStatus(ep.status)
  }

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editing || !editTitle.trim() || !onUpdateEpisode || saving) return
    setSaving(true)
    try {
      const ok = await onUpdateEpisode(editing.id, {
        title: editTitle.trim(),
        description: editDesc.trim(),
        numberLabel: editLabel.trim() || editing.numberLabel,
        status: editStatus,
      })
      if (ok) setEditing(null)
    } finally {
      setSaving(false)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deletingTarget || !onDeleteEpisode || deleting) return
    setDeleting(true)
    try {
      const ok = await onDeleteEpisode(deletingTarget.id)
      if (ok) {
        setSelectedIds((prev) => prev.filter((id) => id !== deletingTarget.id))
        setDeletingTarget(null)
      }
    } finally {
      setDeleting(false)
    }
  }

  if (!category) {
    return (
      <div className="mx-auto max-w-[1440px] rounded-2xl border border-dashed border-[#cde2d8] bg-white/80 px-6 py-16 text-center text-sm text-[#617981]">
        暂无选中的分类，请先返回分类总览创建或选择一个分类。
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-[1440px] space-y-5">
      <CategoryBanner category={category} />

      <EpisodeToolbar
        currentCategoryId={category.id}
        categories={categories}
        search={search}
        statusFilter={statusFilter}
        sortBy={sortBy}
        onSearchChange={setSearch}
        onStatusFilterChange={setStatusFilter}
        onSortByChange={setSortBy}
        onOpenCreate={() => setCreateOpen(true)}
        onBatchQueue={() => void openBatchPreview()}
        onMoveToCategory={(targetCategoryId) => {
          void Promise.resolve(onMoveEpisodes(targetIds, targetCategoryId)).finally(() => {
            setSelectedIds([])
          })
        }}
      />

      {batchItems.length > 0 &&
        onApproveBatchCutPlan &&
        onApproveBatchScript &&
        onPauseBatchItem &&
        onContinueBatchItem &&
        onRetryBatchItem &&
        onSkipBatchItem &&
        onCancelBatchItem && (
          <BatchProgressPanel
            items={batchItems}
            summary={batchSummary}
            onRefresh={onRefreshBatchItems}
            onApproveCutPlan={onApproveBatchCutPlan}
            onApproveScript={onApproveBatchScript}
            onPause={onPauseBatchItem}
            onContinue={onContinueBatchItem}
            onRetry={onRetryBatchItem}
            onSkip={onSkipBatchItem}
            onCancel={onCancelBatchItem}
            onOpenEpisode={(episodeId, page) => {
              const found = episodes.find((e) => e.id === episodeId)
              if (found) onOpenEpisode(found, page)
            }}
          />
        )}

      <EpisodeTable
        episodes={filtered}
        selectedIds={selectedIds}
        pageSize={pageSize}
        onToggleAll={(checked) => setSelectedIds(checked ? filtered.map((e) => e.id) : [])}
        onToggleOne={(id, checked) =>
          setSelectedIds((prev) => (checked ? [...prev, id] : prev.filter((item) => item !== id)))
        }
        onPageSizeChange={setPageSize}
        onOpenEpisode={onOpenEpisode}
        onEditEpisode={onUpdateEpisode ? openEdit : undefined}
        onDeleteEpisode={onDeleteEpisode ? setDeletingTarget : undefined}
      />

      <CreateEpisodeDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        category={category}
        onCreate={onCreateEpisode}
      />

      <Dialog open={Boolean(editing)} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>编辑集数信息</DialogTitle>
            <DialogDescription>更新标题、简介、集号或当前制作状态。</DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleSaveEdit(e)} className="mt-4 space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="edit-ep-label" className="text-xs font-semibold text-[#46616e]">
                  集号
                </label>
                <Input
                  id="edit-ep-label"
                  value={editLabel}
                  onChange={(e) => setEditLabel(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="edit-ep-status" className="text-xs font-semibold text-[#46616e]">
                  状态
                </label>
                <Select
                  value={editStatus}
                  onValueChange={(v) => setEditStatus((v as EpisodeStatus) ?? 'pending')}
                >
                  <SelectTrigger id="edit-ep-status" className="w-full">
                    <SelectValue>{EP_STATUS_LABELS[editStatus]}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pending">待制作</SelectItem>
                    <SelectItem value="crawling">抓取中</SelectItem>
                    <SelectItem value="exported">已导出</SelectItem>
                    <SelectItem value="published">已发布</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="edit-ep-title" className="text-xs font-semibold text-[#46616e]">
                标题
              </label>
              <Input
                id="edit-ep-title"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="edit-ep-desc" className="text-xs font-semibold text-[#46616e]">
                简介
              </label>
              <Input
                id="edit-ep-desc"
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
              />
            </div>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" disabled={saving} />}>
                取消
              </DialogClose>
              <Button type="submit" disabled={!editTitle.trim() || saving}>
                {saving ? '保存中...' : '保存修改'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={batchPreviewOpen}
        onOpenChange={(open) => !open && !queueing && setBatchPreviewOpen(false)}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>批量入队前置校验（共 {batchPreviewChecks.length || targetIds.length} 集）</DialogTitle>
            <DialogDescription>
              将逐集创建画面分析任务并生成待确认删减计划，不跳过逐集审批与写稿确认；失败重跑仅重跑失败步骤。
            </DialogDescription>
          </DialogHeader>
          <div className="mt-3 max-h-64 space-y-2 overflow-y-auto pr-1 text-xs">
            {batchPreviewLoading ? (
              <div className="py-6 text-center text-[#7a929e]">正在校验各集素材前置条件...</div>
            ) : (
              batchPreviewChecks.map((item) => (
                <div
                  key={item.episodeId}
                  className={`flex items-start justify-between gap-3 rounded-lg border px-3 py-2 ${
                    item.ready
                      ? 'border-[#cfe9df] bg-[#f5fbf8] text-[#173342]'
                      : 'border-[#f0c2c2] bg-[#fff5f5] text-[#9e2b2b]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-semibold">
                      {item.episodeLabel} · {item.title}
                    </div>
                    <div className="mt-0.5 text-[11px] opacity-85">
                      {item.ready
                        ? `素材就绪（${item.materialStatus ?? 'ready'}） · 预计预留 $${item.estimatedCost.toFixed(2)}${
                            item.currentStage ? ` · 阶段：${mapBatchStageLabel(item.currentStage)}` : ''
                          }${
                            item.approvalState ? ` · ${mapApprovalStateLabel(item.approvalState)}` : ''
                          }${item.cacheHitAvailable ? ' · 可复用分析缓存' : ''}`
                        : `阻断：${item.blockReason ?? '前置条件不满足'}`}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      item.ready ? 'bg-[#dcf3ea] text-[#0b6b5c]' : 'bg-[#ffe4e4] text-[#b33838]'
                    }`}
                  >
                    {item.ready ? '可入队' : '阻断'}
                  </span>
                </div>
              ))
            )}
          </div>
          <DialogFooter className="mt-4">
            <DialogClose render={<Button type="button" variant="outline" disabled={queueing} />}>
              取消
            </DialogClose>
            <Button
              disabled={queueing || batchPreviewLoading || readyBatchChecks.length === 0}
              onClick={() => confirmBatchQueue(blockedBatchChecks.length > 0)}
            >
              {queueing
                ? '入队中...'
                : blockedBatchChecks.length > 0
                  ? `跳过阻断，仅入队 ${readyBatchChecks.length} 集`
                  : `确认入队 ${readyBatchChecks.length} 集`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(deletingTarget)}
        onOpenChange={(open) => !open && setDeletingTarget(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>确认删除「{deletingTarget?.title}」？</DialogTitle>
            <DialogDescription>删除后将同步更新所在分类的集数统计。</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" disabled={deleting} />}>
              取消
            </DialogClose>
            <Button
              variant="destructive"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {deleting ? '删除中...' : '确认删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
