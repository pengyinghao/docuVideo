import * as React from 'react'
import { FolderPlus, Plus, RefreshCw } from 'lucide-react'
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
} from '@/components/ui'
import { CategoryCard } from '@/components/features/categories/CategoryCard'
import { ClapperboardIllustration } from '@/components/features/categories/ClapperboardIllustration'
import { CreateCategoryDialog } from '@/components/features/categories/CreateCategoryDialog'
import type { CategoryItem } from '@/types/app'

interface CategoriesOverviewPageProps {
  categories: CategoryItem[]
  isLoading?: boolean
  errorMessage?: string | null
  onRetry?: () => void
  onEnterCategory: (categoryId: string) => void
  onCreateCategory: (name: string, subtitle: string) => Promise<boolean> | boolean | void
  onUpdateCategory?: (
    categoryId: string,
    patch: { name?: string; subtitle?: string; styleVersion?: string }
  ) => Promise<boolean>
  onDeleteCategory?: (categoryId: string) => Promise<boolean>
}

export function CategoriesOverviewPage({
  categories,
  isLoading = false,
  errorMessage = null,
  onRetry,
  onEnterCategory,
  onCreateCategory,
  onUpdateCategory,
  onDeleteCategory,
}: CategoriesOverviewPageProps) {
  const [dialogOpen, setDialogOpen] = React.useState(false)
  const [editing, setEditing] = React.useState<CategoryItem | null>(null)
  const [editName, setEditName] = React.useState('')
  const [editSubtitle, setEditSubtitle] = React.useState('')
  const [editVersion, setEditVersion] = React.useState('')
  const [saving, setSaving] = React.useState(false)
  const [deletingTarget, setDeletingTarget] = React.useState<CategoryItem | null>(null)
  const [deleting, setDeleting] = React.useState(false)

  const openEdit = (cat: CategoryItem) => {
    setEditing(cat)
    setEditName(cat.name)
    setEditSubtitle(cat.subtitle)
    setEditVersion(cat.styleVersion)
  }

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editing || !editName.trim() || !onUpdateCategory || saving) return
    setSaving(true)
    try {
      const ok = await onUpdateCategory(editing.id, {
        name: editName.trim(),
        subtitle: editSubtitle.trim(),
        styleVersion: editVersion.trim() || editing.styleVersion,
      })
      if (ok) setEditing(null)
    } finally {
      setSaving(false)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deletingTarget || !onDeleteCategory || deleting) return
    setDeleting(true)
    try {
      const ok = await onDeleteCategory(deletingTarget.id)
      if (ok) setDeletingTarget(null)
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="mx-auto max-w-[1440px]">
      <div className="relative mb-7 flex items-center justify-between gap-6">
        <div>
          <h1 className="text-[30px] font-bold tracking-tight text-[var(--foreground)]">分类总览</h1>
          <p className="mt-1.5 text-[15px] text-[var(--ink-secondary)]">
            管理您的视频分类，快速进入创作
          </p>
        </div>
        <ClapperboardIllustration />
      </div>

      {errorMessage && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#f2c6c6] bg-[#fff5f5] px-4 py-2.5 text-xs text-[#b33838]">
          <span>{errorMessage}</span>
          {onRetry && (
            <Button variant="outline" size="sm" onClick={onRetry}>
              <RefreshCw className="h-3.5 w-3.5" />
              重试加载
            </Button>
          )}
        </div>
      )}

      {isLoading && categories.length === 0 ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="h-[340px] animate-pulse rounded-[20px] border border-[var(--border)] bg-white/70 p-3"
            >
              <div className="aspect-[16/10] w-full rounded-[14px] bg-[#e2efe9]" />
              <div className="mt-4 h-5 w-2/3 rounded bg-[#e2efe9]" />
              <div className="mt-2 h-3 w-full rounded bg-[#ebf4f0]" />
              <div className="mt-8 h-10 w-full rounded-full bg-[#e2efe9]" />
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {categories.map((cat) => (
            <CategoryCard
              key={cat.id}
              category={cat}
              onEnter={onEnterCategory}
              onEdit={onUpdateCategory ? openEdit : undefined}
              onDelete={onDeleteCategory ? setDeletingTarget : undefined}
            />
          ))}

          {categories.length === 0 && (
            <div className="flex min-h-[260px] flex-col items-center justify-center rounded-[20px] border border-[var(--border)] bg-white/80 p-6 text-center sm:col-span-2 lg:col-span-2">
              <FolderPlus className="h-10 w-10 text-[var(--primary)]/70" />
              <h2 className="mt-3 text-base font-bold text-[var(--foreground)]">
                当前项目还没有视频分类
              </h2>
              <p className="mt-1 text-xs text-[var(--muted-foreground)]">
                先新建一个分类，再管理合集集数与风格档案。
              </p>
              <Button className="mt-4" onClick={() => setDialogOpen(true)}>
                <Plus className="h-4 w-4" />
                新建首个分类
              </Button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setDialogOpen(true)}
            className="group flex min-h-[340px] cursor-pointer flex-col items-center justify-center rounded-[20px] border-2 border-dashed border-[#bfe3d6] bg-[var(--surface-subtle)]/80 p-6 text-center outline-none transition-[border-color,background-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:border-[var(--primary)] hover:bg-white focus-visible:border-[var(--primary)] focus-visible:shadow-[var(--control-focus-shadow)]"
          >
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--primary)] text-white shadow-[0_8px_22px_rgba(14,159,138,0.28)] transition-transform duration-200 group-hover:scale-105">
              <Plus className="h-7 w-7 stroke-[2.4]" />
            </span>
            <span className="mt-5 text-[18px] font-bold text-[var(--foreground)]">新建分类</span>
            <span className="mt-2 max-w-[150px] text-xs leading-relaxed text-[var(--muted-foreground)]">
              创建新的分类
              <br />
              管理更多内容
            </span>
          </button>
        </div>
      )}

      <CreateCategoryDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onCreate={onCreateCategory}
      />

      <Dialog open={Boolean(editing)} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>编辑分类</DialogTitle>
            <DialogDescription>修改分类名称、定位标签或关联风格档案版本。</DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleSaveEdit(e)} className="mt-4 space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="edit-cat-name" className="text-xs font-semibold text-[#46616e]">
                分类名称
              </label>
              <Input
                id="edit-cat-name"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                autoFocus
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="edit-cat-sub" className="text-xs font-semibold text-[#46616e]">
                定位标签
              </label>
              <Input
                id="edit-cat-sub"
                value={editSubtitle}
                onChange={(e) => setEditSubtitle(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="edit-cat-ver" className="text-xs font-semibold text-[#46616e]">
                风格档案版本
              </label>
              <Input
                id="edit-cat-ver"
                value={editVersion}
                onChange={(e) => setEditVersion(e.target.value)}
                placeholder="如 v3.2"
              />
            </div>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" disabled={saving} />}>
                取消
              </DialogClose>
              <Button type="submit" disabled={!editName.trim() || saving}>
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
            <DialogTitle>确认删除分类「{deletingTarget?.name}」？</DialogTitle>
            <DialogDescription>
              为防止误删数据，如果该分类下仍有关联集数或素材，系统将拦截删除并提示先移动或清理。
            </DialogDescription>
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
