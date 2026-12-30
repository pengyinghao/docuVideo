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
import type { CategoryItem, EpisodeItem, EpisodeStatus, PageId } from '@/types/app'

interface CategoryVideosPageProps {
  category: CategoryItem | null
  categories: CategoryItem[]
  episodes: EpisodeItem[]
  onCreateEpisode: (title: string, description: string) => Promise<boolean> | boolean | void
  onUpdateEpisode?: (
    episodeId: string,
    patch: { title?: string; description?: string; numberLabel?: string; status?: EpisodeStatus }
  ) => Promise<boolean>
  onDeleteEpisode?: (episodeId: string) => Promise<boolean>
  onMoveEpisodes: (episodeIds: string[], targetCategoryId: string) => Promise<void> | void
  onBatchQueue: (episodeIds: string[]) => Promise<void> | void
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
  onCreateEpisode,
  onUpdateEpisode,
  onDeleteEpisode,
  onMoveEpisodes,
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
        onBatchQueue={() => {
          if (queueing || targetIds.length === 0) return
          setQueueing(true)
          void Promise.resolve(onBatchQueue(targetIds)).finally(() => {
            setSelectedIds([])
            setQueueing(false)
          })
        }}
        onMoveToCategory={(targetCategoryId) => {
          void Promise.resolve(onMoveEpisodes(targetIds, targetCategoryId)).finally(() => {
            setSelectedIds([])
          })
        }}
      />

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
