import * as React from 'react'
import { AlertTriangle, FileVideo, Loader2, Trash2 } from 'lucide-react'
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
import type { MaterialRelatedCounts } from '@/lib/tauriBindings'

export interface DeleteMaterialTarget {
  id: string
  title: string
  statusLabel: string
  filePath?: string
  isDemo?: boolean
}

interface DeleteMaterialDialogProps {
  target: DeleteMaterialTarget | null
  counts: MaterialRelatedCounts | null
  loadingCounts?: boolean
  deleting?: boolean
  error?: string | null
  onClose: () => void
  onConfirm: (opts: { materialId: string; deleteFiles: boolean; force: boolean }) => void | Promise<void>
}

export function DeleteMaterialDialog({
  target,
  counts,
  loadingCounts = false,
  deleting = false,
  error = null,
  onClose,
  onConfirm,
}: DeleteMaterialDialogProps) {
  const [deleteFiles, setDeleteFiles] = React.useState(true)

  React.useEffect(() => {
    if (target) {
      setDeleteFiles(true)
    }
  }, [target?.id])

  const hasExports = (counts?.exportsCount ?? 0) > 0
  const hasActiveTasks = (counts?.activeTasksCount ?? 0) > 0
  const canDeleteFile = Boolean(target?.filePath && !target.isDemo)

  const handleConfirm = () => {
    if (!target || deleting) return
    void onConfirm({
      materialId: target.id,
      deleteFiles: canDeleteFile ? deleteFiles : false,
      force: hasExports,
    })
  }

  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => !open && !deleting && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2.5 text-lg">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#ffeaea] text-[#b33838]">
              <Trash2 className="h-4 w-4" />
            </span>
            删除项目视频 / 素材
          </DialogTitle>
          <DialogDescription className="pt-1.5">
            确认删除后，该条目将从项目素材池、风格分析列表与相似推荐中移除。制作历史记录不会自动删除。
          </DialogDescription>
        </DialogHeader>

        {target && (
          <div className="mt-3 space-y-3">
            <div className="flex items-center gap-2.5 rounded-xl border border-[#e3efe9] bg-[#f7fcfa] px-3 py-2.5">
              <FileVideo className="h-4 w-4 shrink-0 text-[#0a7c6b]" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold text-[#173342]" title={target.title}>
                  {target.title}
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[#617981]">
                  <Badge variant="neutral" className="px-1.5 py-0 text-[10px]">
                    {target.statusLabel}
                  </Badge>
                  {target.isDemo && (
                    <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                      示例素材
                    </Badge>
                  )}
                </div>
              </div>
            </div>

            {loadingCounts ? (
              <div className="flex items-center gap-2 rounded-xl bg-[#f4faf7] px-3 py-2.5 text-xs text-[#5a7280]">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0e9f8a]" />
                正在检查关联片段、任务与导出记录…
              </div>
            ) : counts ? (
              <div className="rounded-xl border border-[#e6efeb] bg-[#fbfefd] px-3 py-2.5 text-xs text-[#46616e]">
                <div className="mb-1.5 font-semibold text-[#173342]">将同步处理的关联内容</div>
                <ul className="space-y-1 text-[11px]">
                  <li>
                    • 剪辑片段 {counts.segmentsCount} 段、文案 {counts.scriptsCount} 条（将随素材删除）
                  </li>
                  <li>
                    • 关联任务 {counts.tasksCount} 个
                    {hasActiveTasks ? `（其中 ${counts.activeTasksCount} 个活跃任务将先取消）` : ''}
                  </li>
                  {counts.episodesCount > 0 && (
                    <li>• 关联剧集 {counts.episodesCount} 集（保留剧集，仅解除素材关联）</li>
                  )}
                  {hasExports && (
                    <li className="font-semibold text-[#9a5b00]">
                      • 关联导出记录 {counts.exportsCount} 条（保留导出记录与文件，仅解除关联）
                    </li>
                  )}
                </ul>
              </div>
            ) : null}

            {hasExports && (
              <div className="flex items-start gap-2 rounded-xl border border-[#f2dca8] bg-[#fffaf0] px-3 py-2.5 text-xs text-[#8a5d10]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  该素材已生成导出记录。确认删除将<strong>保留已导出的记录与成片文件</strong>，仅移除素材并解除关联。
                </span>
              </div>
            )}

            {canDeleteFile && (
              <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-[#dcece5] bg-white px-3 py-2.5 text-xs text-[#173342]">
                <Checkbox
                  checked={deleteFiles}
                  onCheckedChange={(checked) => setDeleteFiles(Boolean(checked))}
                  disabled={deleting}
                  aria-label="同时删除本地导入文件"
                />
                <span className="leading-snug">
                  同时删除本地视频文件（仅删除应用受控目录内、且未被其他素材引用的文件）
                </span>
              </label>
            )}

            {error && (
              <div className="rounded-xl border border-[#f2c6c6] bg-[#fff5f5] px-3 py-2 text-xs text-[#b33838]">
                {error}
              </div>
            )}
          </div>
        )}

        <DialogFooter className="mt-4">
          <DialogClose render={<Button variant="outline" disabled={deleting} />}>取消</DialogClose>
          <Button
            variant="destructiveSolid"
            onClick={handleConfirm}
            disabled={deleting || loadingCounts}
          >
            {deleting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {hasExports ? '确认删除并保留导出' : '确认删除'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
