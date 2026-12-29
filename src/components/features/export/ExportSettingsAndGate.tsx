import * as React from 'react'
import {
  CheckCircle2,
  FileText,
  ImagePlus,
  Info,
  Plus,
  ShieldAlert,
  Sparkles,
  Tag,
  Tv,
  X,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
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
  Switch,
} from '@/components/ui'
import type { PublishStatus } from '@/types/app'

const PUBLISH_STATUS_LABELS: Record<PublishStatus, string> = {
  draft: '草稿',
  ready: '待导出',
  exported: '已导出',
  published: '已发布',
}

interface ExportSettingsCardProps {
  resolution: string
  tags: string[]
  publishTitle: string
  coverPath: string
  aiDisclosure: boolean
  aiDisclosureText: string
  publishStatus: PublishStatus
  onChangeResolution: (val: string) => void
  onChangePublishTitle: (val: string) => void
  onChangeCoverPath: (val: string) => void
  onChangeAiDisclosure: (val: boolean) => void
  onChangeAiDisclosureText: (val: string) => void
  onChangePublishStatus: (val: PublishStatus) => void
  onAddTag: (tag: string) => void
  onRemoveTag: (tag: string) => void
  onSaveMeta?: () => void
  savingMeta?: boolean
}

export function ExportSettingsCard({
  resolution,
  tags,
  publishTitle,
  coverPath,
  aiDisclosure,
  aiDisclosureText,
  publishStatus,
  onChangeResolution,
  onChangePublishTitle,
  onChangeCoverPath,
  onChangeAiDisclosure,
  onChangeAiDisclosureText,
  onChangePublishStatus,
  onAddTag,
  onRemoveTag,
  onSaveMeta,
  savingMeta = false,
}: ExportSettingsCardProps) {
  const [addingTag, setAddingTag] = React.useState(false)
  const [newTag, setNewTag] = React.useState('')
  const coverInputRef = React.useRef<HTMLInputElement | null>(null)

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault()
    if (newTag.trim()) onAddTag(newTag.trim())
    setNewTag('')
    setAddingTag(false)
  }

  const handlePickCoverFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const anyFile = file as File & { path?: string }
    const resolvedPath = anyFile.path || `/covers/${file.name}`
    onChangeCoverPath(resolvedPath)
    e.target.value = ''
  }

  return (
    <Card className="p-5">
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-bold text-[#173342]">
          <CheckCircle2 className="h-4 w-4 text-[#0e9f8a]" />
          导出与发布元数据
        </h2>
        {onSaveMeta && (
          <Button variant="outline" size="sm" disabled={savingMeta} onClick={onSaveMeta}>
            {savingMeta ? '保存中...' : '保存元数据'}
          </Button>
        )}
      </div>

      <div className="space-y-4">
        <div className="space-y-1.5">
          <label
            htmlFor="export-publish-title"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#46616e]"
          >
            <FileText className="h-3.5 w-3.5 text-[#7a929e]" />
            发布标题
          </label>
          <Input
            id="export-publish-title"
            value={publishTitle}
            onChange={(e) => onChangePublishTitle(e.target.value)}
            placeholder="输入导出成片发布标题"
          />
        </div>

        <div className="flex items-center justify-between gap-3">
          <label
            htmlFor="export-resolution"
            className="inline-flex shrink-0 items-center gap-2 text-sm font-medium text-[#46616e]"
          >
            <Tv className="h-4 w-4 text-[#7a929e]" />
            分辨率
          </label>
          <Select value={resolution} onValueChange={(v) => onChangeResolution(v ?? resolution)}>
            <SelectTrigger id="export-resolution" className="w-52">
              <SelectValue>{resolution}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="1920 × 1080（跟随源视频 16:9）">1920 × 1080（跟随源 16:9）</SelectItem>
              <SelectItem value="1080 × 1920（竖屏裁切 9:16）">1080 × 1920（竖屏 9:16）</SelectItem>
              <SelectItem value="3840 × 2160（4K 横屏）">3840 × 2160（4K）</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center justify-between gap-3">
          <label
            htmlFor="export-publish-status"
            className="inline-flex shrink-0 items-center gap-2 text-sm font-medium text-[#46616e]"
          >
            发布状态
          </label>
          <Select
            value={publishStatus}
            onValueChange={(v) => onChangePublishStatus((v as PublishStatus) ?? 'ready')}
          >
            <SelectTrigger id="export-publish-status" className="w-52">
              <SelectValue>{PUBLISH_STATUS_LABELS[publishStatus]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="draft">草稿</SelectItem>
              <SelectItem value="ready">待导出</SelectItem>
              <SelectItem value="exported">已导出</SelectItem>
              <SelectItem value="published">已发布</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="export-cover-path"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#46616e]"
          >
            <ImagePlus className="h-3.5 w-3.5 text-[#7a929e]" />
            封面路径（支持本地图片）
          </label>
          <div className="flex items-center gap-2">
            <Input
              id="export-cover-path"
              value={coverPath}
              onChange={(e) => onChangeCoverPath(e.target.value)}
              placeholder="/demo/frames/ch-1.jpg"
              className="flex-1 font-mono text-xs"
            />
            <input
              ref={coverInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handlePickCoverFile}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => coverInputRef.current?.click()}
            >
              选择封面
            </Button>
          </div>
          {coverPath && (
            <div className="flex items-center gap-2 rounded-lg bg-[#f5fbf8] p-2">
              <img
                src={coverPath.startsWith('/') && !coverPath.startsWith('/Users') ? coverPath : '/demo/frames/ch-1.jpg'}
                alt="封面预览"
                loading="lazy"
                decoding="async"
                className="h-10 w-16 rounded object-cover ring-1 ring-[#ddebe4]"
              />
              <span className="truncate font-mono text-[11px] text-[#617981]">{coverPath}</span>
            </div>
          )}
        </div>

        <div className="flex items-start justify-between gap-3">
          <span className="mt-1 inline-flex shrink-0 items-center gap-2 text-sm font-medium text-[#46616e]">
            <Tag className="h-4 w-4 text-[#7a929e]" />
            标题标签
          </span>
          <div className="flex flex-1 flex-wrap items-center justify-end gap-1.5">
            {tags.map((tag) => (
              <Badge key={tag} variant="default" className="gap-1 px-2.5 py-1">
                {tag}
                <button
                  type="button"
                  onClick={() => onRemoveTag(tag)}
                  className="cursor-pointer opacity-70 hover:opacity-100"
                  aria-label={`移除标签 ${tag}`}
                >
                  <X className="h-3 w-3" />
                </button>
              </Badge>
            ))}
            {addingTag ? (
              <form onSubmit={handleAdd} className="inline-flex">
                <Input
                  size="small"
                  value={newTag}
                  onChange={(e) => setNewTag(e.target.value)}
                  onBlur={() => setAddingTag(false)}
                  placeholder="新标签"
                  aria-label="输入新标签"
                  className="w-24"
                  autoFocus
                />
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setAddingTag(true)}
                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border border-[#cde2d8] bg-[#f7fcfa] text-[#0e9f8a] hover:bg-[#e1f5ee]"
                aria-label="添加标签"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="space-y-2 rounded-xl border border-[#e3f0ea] bg-[#f7fcfa] p-3">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="export-ai-disclosure"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#173342]"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#0e9f8a]" />
              AI 生成标注与声明
            </label>
            <Switch
              id="export-ai-disclosure"
              checked={aiDisclosure}
              onCheckedChange={onChangeAiDisclosure}
              aria-label="启用 AI 生成标注与声明"
            />
          </div>
          {aiDisclosure && (
            <Input
              aria-label="AI 生成声明内容"
              value={aiDisclosureText}
              onChange={(e) => onChangeAiDisclosureText(e.target.value)}
              placeholder="例如：本视频包含 AI 辅助生成的解说配音与文案"
              className="text-xs"
            />
          )}
        </div>
      </div>
    </Card>
  )
}

interface RightsGatePanelProps {
  confirmed: boolean
  dialogOpen: boolean
  onDialogOpenChange: (open: boolean) => void
  onConfirm: () => void
}

export function RightsGatePanel({
  confirmed,
  dialogOpen,
  onDialogOpenChange,
  onConfirm,
}: RightsGatePanelProps) {
  return (
    <>
      <Card className="border-[#b7e2d4] bg-white p-5 shadow-[0_14px_34px_rgba(14,159,138,0.1)]">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#ddf3ec] text-[#0e9f8a]">
            <ShieldAlert className="h-5 w-5" />
          </span>
          <div>
            <h3 className="text-base font-bold text-[#173342]">权利风险确认</h3>
            <p className="text-xs text-[#617981]">
              {confirmed ? '已完成版权与第三方片段授权确认' : '导出门禁拦截 · 需人工复核'}
            </p>
          </div>
        </div>

        <p className="mt-3.5 text-sm leading-relaxed text-[#46616e]">
          当前视频包含未知素材（如第三方片段），请确认已获得相关授权后再导出。
        </p>

        <div className="mt-3.5 flex items-center gap-2 rounded-xl bg-[#edf9f4] px-3.5 py-2.5 text-xs font-medium text-[#0b6b5c]">
          <Info className="h-4 w-4 shrink-0 text-[#0e9f8a]" />
          <span>{confirmed ? '权利风险已确认，可安全继续导出成片包' : '已确认后，方可继续导出'}</span>
        </div>

        <div className="mt-4 flex items-center gap-2.5">
          {!confirmed ? (
            <>
              <Button variant="outline" className="flex-1" onClick={() => onDialogOpenChange(true)}>
                弹窗复核
              </Button>
              <Button className="flex-1" onClick={onConfirm}>
                我已确认
              </Button>
            </>
          ) : (
            <Button variant="secondary" className="w-full" onClick={() => onDialogOpenChange(true)}>
              查看权利风险确认详情
            </Button>
          )}
        </div>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={onDialogOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2.5 text-lg">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#ddf3ec] text-[#0e9f8a]">
                <ShieldAlert className="h-5 w-5" />
              </span>
              权利风险确认
            </DialogTitle>
            <DialogDescription className="pt-2">
              当前视频包含未知素材（如第三方片段），请确认已获得相关授权后再导出。
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4 flex items-center gap-2 rounded-xl bg-[#edf9f4] px-3.5 py-2.5 text-xs font-medium text-[#0b6b5c]">
            <Info className="h-4 w-4 shrink-0 text-[#0e9f8a]" />
            <span>已确认后，方可继续导出</span>
          </div>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>取消</DialogClose>
            <Button onClick={onConfirm}>我已确认</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
