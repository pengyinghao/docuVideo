import * as React from 'react'
import { Clock, FolderOpen, Plus, Upload } from 'lucide-react'
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui'
import { MediaThumb } from '@/components/shared/MediaThumb'
import type { AddablePoolMaterialEntry } from '@/lib/workbenchMaterials'

interface AddToWorkbenchDialogProps {
  open: boolean
  candidates: AddablePoolMaterialEntry[]
  submitting?: boolean
  onOpenChange: (open: boolean) => void
  onConfirmAdd: (materialIds: string[]) => void | Promise<void>
  onOpenSingle: (materialId: string) => void | Promise<void>
  onImportLocal?: () => void
  onGoPool?: () => void
}

export function AddToWorkbenchDialog({
  open,
  candidates,
  submitting = false,
  onOpenChange,
  onConfirmAdd,
  onOpenSingle,
  onImportLocal,
  onGoPool,
}: AddToWorkbenchDialogProps) {
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(new Set())

  React.useEffect(() => {
    if (!open) {
      setSelectedIds(new Set())
    }
  }, [open])

  const toggleId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAll = () => {
    if (selectedIds.size === candidates.length) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(candidates.map((c) => c.id)))
    }
  }

  const handleConfirm = async () => {
    if (selectedIds.size === 0 || submitting) return
    await onConfirmAdd(Array.from(selectedIds))
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#e7f7f2] text-[#0e9f8a]">
              <Plus className="h-4 w-4" />
            </span>
            添加视频到工作台
          </DialogTitle>
          <DialogDescription className="pt-1">
            从当前项目素材池选择已就绪的真实视频加入工作台，可同时保留多部视频独立编辑与后台分析。
          </DialogDescription>
        </DialogHeader>

        <div className="mt-3">
          {candidates.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#cde4da] bg-[#f8fcfa] px-4 py-8 text-center">
              <p className="text-sm font-semibold text-[#173342]">
                当前素材池没有可添加的「已就绪」真实视频
              </p>
              <p className="mt-1 text-xs text-[#617981]">
                你可以直接导入新的本地视频，或前往素材池抓取 / 管理已有视频。
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                {onImportLocal && (
                  <Button
                    size="sm"
                    onClick={() => {
                      onOpenChange(false)
                      onImportLocal()
                    }}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    导入本地视频
                  </Button>
                )}
                {onGoPool && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      onOpenChange(false)
                      onGoPool()
                    }}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    去素材池
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-[#617981]">
                <button
                  type="button"
                  onClick={toggleAll}
                  className="cursor-pointer font-medium text-[#0b6b5c] hover:underline"
                >
                  {selectedIds.size === candidates.length ? '取消全选' : `全选（${candidates.length}）`}
                </button>
                <span className="tabular-nums">已选 {selectedIds.size} 部</span>
              </div>

              <div className="max-h-[300px] space-y-2 overflow-y-auto pr-1">
                {candidates.map((item) => {
                  const checked = selectedIds.has(item.id)
                  return (
                    <div
                      key={item.id}
                      className={`flex items-center gap-3 rounded-xl border p-2.5 transition-colors ${
                        checked
                          ? 'border-[#0e9f8a] bg-[#eefaf5]'
                          : 'border-[#e3efe9] bg-white hover:border-[#c3e2d6]'
                      }`}
                    >
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() => toggleId(item.id)}
                        aria-label={`选择 ${item.title}`}
                      />
                      <MediaThumb
                        src={item.thumbnail}
                        alt={item.title}
                        className="h-11 w-[72px] shrink-0 rounded-lg object-cover ring-1 ring-[#ddebe4]"
                        iconClassName="h-4 w-4"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold text-[#173342]" title={item.title}>
                          {item.title}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[#617981] tabular-nums">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3 w-3" />
                            {item.durationLabel}
                          </span>
                          {item.hasWorkbenchContent ? (
                            <Badge variant="info" className="px-1.5 py-0 text-[10px]">
                              已有 {item.segmentsCount} 段
                            </Badge>
                          ) : (
                            <Badge variant="neutral" className="px-1.5 py-0 text-[10px]">
                              待画面分析
                            </Badge>
                          )}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 shrink-0 px-2.5 text-[11px]"
                        disabled={submitting}
                        onClick={() => {
                          onOpenChange(false)
                          void onOpenSingle(item.id)
                        }}
                      >
                        直接打开
                      </Button>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="mt-4">
          <DialogClose render={<Button variant="outline" disabled={submitting} />}>
            取消
          </DialogClose>
          {candidates.length > 0 && (
            <Button
              disabled={selectedIds.size === 0 || submitting}
              onClick={() => void handleConfirm()}
            >
              <Plus className="h-3.5 w-3.5" />
              加入工作台{selectedIds.size > 0 ? `（${selectedIds.size}）` : ''}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
