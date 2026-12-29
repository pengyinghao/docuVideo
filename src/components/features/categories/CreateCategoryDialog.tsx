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

interface CreateCategoryDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreate: (name: string, subtitle: string) => Promise<boolean> | boolean | void
}

export function CreateCategoryDialog({ open, onOpenChange, onCreate }: CreateCategoryDialogProps) {
  const [name, setName] = React.useState('')
  const [subtitle, setSubtitle] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim() || submitting) return
    setSubmitting(true)
    try {
      const ok = await onCreate(name.trim(), subtitle.trim() || '原创二创 · 深度解说')
      if (ok !== false) {
        setName('')
        setSubtitle('')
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
          <DialogTitle>新建视频分类</DialogTitle>
          <DialogDescription>
            为不同赛道建立独立分类，便于分别维护风格档案、视频集数与数据表现。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="cat-name" className="text-xs font-semibold text-[#46616e]">
              分类名称
            </label>
            <Input
              id="cat-name"
              placeholder="例如：科技评测、户外露营"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="cat-subtitle" className="text-xs font-semibold text-[#46616e]">
              定位标签
            </label>
            <Input
              id="cat-subtitle"
              placeholder="例如：深度开箱 · 真实对比 · 硬核评测"
              value={subtitle}
              onChange={(e) => setSubtitle(e.target.value)}
            />
          </div>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" disabled={submitting} />}>
              取消
            </DialogClose>
            <Button type="submit" disabled={!name.trim() || submitting}>
              {submitting ? '创建中...' : '确认新建'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
