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
} from '@/components/ui'
import type { CategoryItem } from '@/types/app'

interface CreateEpisodeDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  category: CategoryItem
  onCreate: (title: string, description: string) => Promise<boolean> | boolean | void
}

export function CreateEpisodeDialog({
  open,
  onOpenChange,
  category,
  onCreate,
}: CreateEpisodeDialogProps) {
  const [title, setTitle] = React.useState('')
  const [desc, setDesc] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim() || submitting) return
    setSubmitting(true)
    try {
      const ok = await onCreate(title.trim(), desc.trim() || `${category.name}：新建待制作视频集数`)
      if (ok !== false) {
        setTitle('')
        setDesc('')
        onOpenChange(false)
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>新建视频集数</DialogTitle>
          <DialogDescription>
            将自动归档至「{category.name}」分类，并关联当前风格档案 {category.styleVersion}。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="ep-title" className="text-xs font-semibold text-[#46616e]">
              集数标题
            </label>
            <Input
              id="ep-title"
              placeholder={`例如：第${category.episodeCount + 1}集 离合器总成修复`}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              autoFocus
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="ep-desc" className="text-xs font-semibold text-[#46616e]">
              内容简介
            </label>
            <Input
              id="ep-desc"
              placeholder="简述核心看点或素材来源"
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
            />
          </div>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" disabled={submitting} />}>
              取消
            </DialogClose>
            <Button type="submit" disabled={!title.trim() || submitting}>
              {submitting ? '创建中...' : '创建集数'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
