import * as React from 'react'
import {
  CheckCircle2,
  FileText,
  Gauge,
  ImagePlus,
  Info,
  Music2,
  Plus,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Tag,
  Trash2,
  Tv,
  X,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Checkbox,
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
  Slider,
  Switch,
} from '@/components/ui'
import { MediaThumb } from '@/components/shared/MediaThumb'
import {
  EXPORT_QUALITY_PRESET_MAP,
  normalizeExportQualityPreset,
  type ExportQualityPreset,
} from '@/lib/tauriMappers'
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
  exportSpeed: number
  exportVertical: boolean
  exportBurnSubtitles: boolean
  fullFidelity: boolean
  bgmPath: string
  bgmVolume: number
  bgmFadeSec: number
  bgmApproved: boolean
  loudnessNorm: boolean
  bgmDucking: boolean
  encoder: 'libx264' | 'h264_videotoolbox'
  qualityPreset: ExportQualityPreset
  isTauri?: boolean
  onPickCover?: () => Promise<string | null>
  onPickBgm?: () => Promise<string | null>
  onChangeResolution: (val: string) => void
  onChangePublishTitle: (val: string) => void
  onChangeCoverPath: (val: string) => void
  onChangeAiDisclosure: (val: boolean) => void
  onChangeAiDisclosureText: (val: string) => void
  onChangePublishStatus: (val: PublishStatus) => void
  onChangeExportSpeed: (val: number) => void
  onChangeExportVertical: (val: boolean) => void
  onChangeExportBurnSubtitles: (val: boolean) => void
  onChangeFullFidelity: (val: boolean) => void
  onChangeBgmPath: (val: string) => void
  onChangeBgmVolume: (val: number) => void
  onChangeBgmFadeSec: (val: number) => void
  onChangeBgmApproved: (val: boolean) => void
  onChangeLoudnessNorm: (val: boolean) => void
  onChangeBgmDucking: (val: boolean) => void
  onChangeEncoder: (val: 'libx264' | 'h264_videotoolbox') => void
  onChangeQualityPreset: (val: ExportQualityPreset) => void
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
  exportSpeed,
  exportVertical,
  exportBurnSubtitles,
  fullFidelity,
  bgmPath,
  bgmVolume,
  bgmFadeSec,
  bgmApproved,
  loudnessNorm,
  bgmDucking,
  encoder,
  qualityPreset,
  isTauri = false,
  onPickCover,
  onPickBgm,
  onChangeResolution,
  onChangePublishTitle,
  onChangeCoverPath,
  onChangeAiDisclosure,
  onChangeAiDisclosureText,
  onChangePublishStatus,
  onChangeExportSpeed,
  onChangeExportVertical,
  onChangeExportBurnSubtitles,
  onChangeFullFidelity,
  onChangeBgmPath,
  onChangeBgmVolume,
  onChangeBgmFadeSec,
  onChangeBgmApproved,
  onChangeLoudnessNorm,
  onChangeBgmDucking,
  onChangeEncoder,
  onChangeQualityPreset,
  onAddTag,
  onRemoveTag,
  onSaveMeta,
  savingMeta = false,
}: ExportSettingsCardProps) {
  const [addingTag, setAddingTag] = React.useState(false)
  const [newTag, setNewTag] = React.useState('')
  const [coverPreviewUrl, setCoverPreviewUrl] = React.useState<string | null>(null)
  const coverInputRef = React.useRef<HTMLInputElement | null>(null)

  React.useEffect(() => {
    return () => {
      if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl)
    }
  }, [coverPreviewUrl])

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault()
    if (newTag.trim()) onAddTag(newTag.trim())
    setNewTag('')
    setAddingTag(false)
  }

  const handlePickCoverClick = () => {
    if (isTauri && onPickCover) {
      void onPickCover().then((picked) => {
        if (!picked) return
        if (coverPreviewUrl) {
          URL.revokeObjectURL(coverPreviewUrl)
          setCoverPreviewUrl(null)
        }
        onChangeCoverPath(picked)
      })
      return
    }
    coverInputRef.current?.click()
  }

  const handlePickCoverFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl)
    const previewUrl = URL.createObjectURL(file)
    setCoverPreviewUrl(previewUrl)
    const anyFile = file as File & { path?: string }
    if (anyFile.path) {
      onChangeCoverPath(anyFile.path)
    }
    e.target.value = ''
  }

  const handlePickBgmClick = () => {
    if (onPickBgm) {
      void onPickBgm().then((picked) => {
        if (!picked) return
        onChangeBgmPath(picked)
        onChangeBgmApproved(false)
      })
    }
  }

  const bgmBlocked = Boolean(bgmPath.trim()) && !bgmApproved
  const bgmFileName = bgmPath ? bgmPath.split(/[\\/]/).pop() || bgmPath : ''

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
              placeholder="本地封面路径 / 选择图片"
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
              onClick={handlePickCoverClick}
            >
              选择封面
            </Button>
          </div>
          {(coverPreviewUrl || coverPath) && (
            <div className="flex items-center gap-2 rounded-lg bg-[#f5fbf8] p-2">
              <MediaThumb
                src={coverPreviewUrl ?? coverPath}
                alt="封面预览"
                className="h-10 w-16 rounded object-cover ring-1 ring-[#ddebe4]"
                iconClassName="h-4 w-4"
              />
              <span className="truncate font-mono text-[11px] text-[#617981]">
                {coverPreviewUrl && !coverPath.startsWith('/Users') && !coverPath.startsWith('/Volumes')
                  ? '仅浏览器预览（桌面端使用原生文件选择持久化）'
                  : coverPath}
              </span>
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

        {/* ED-03 Advanced Export Options */}
        <div className="space-y-3 rounded-xl border border-[#dcece5] bg-[#fbfefd] p-3.5">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#173342]">
              <Gauge className="h-3.5 w-3.5 text-[#0e9f8a]" />
              进阶选项（变速 / 竖屏 / 背景音乐）
            </span>
            <Badge variant="neutral" className="text-[10px]">
              ED-03
            </Badge>
          </div>

          {/* Full fidelity toggle */}
          <div className="flex items-start justify-between gap-2 border-b border-[#ebf3ef] pb-2.5">
            <div className="space-y-0.5">
              <label
                htmlFor="export-full-fidelity-switch"
                className="text-xs font-medium text-[#173342]"
              >
                完全保真（保留全部源画面，不删减）
              </label>
              <p className="text-[10px] text-[#7a929e]">
                开启后忽略删减、裁边、重排与单段变速，导出完整源时长；原有编辑方案不会丢失。
              </p>
            </div>
            <Switch
              id="export-full-fidelity-switch"
              checked={fullFidelity}
              onCheckedChange={(checked) => onChangeFullFidelity(Boolean(checked))}
              aria-label="开启完全保真导出（保留全部源画面）"
            />
          </div>

          {/* Speed control */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-[#46616e]">成片倍速（0.5× – 2.0×）</span>
              <span className="font-mono font-semibold text-[#0b6b5c] tabular-nums">
                {exportSpeed.toFixed(2)}×
              </span>
            </div>
            <Slider
              min={0.5}
              max={2.0}
              step={0.05}
              value={exportSpeed}
              onValueChange={(v) => {
                const num = Array.isArray(v) ? v[0] : v
                if (typeof num === 'number' && Number.isFinite(num)) {
                  onChangeExportSpeed(Math.round(Math.max(0.5, Math.min(2.0, num)) * 100) / 100)
                }
              }}
              aria-label="成片倍速"
            />
            <div className="flex flex-wrap gap-1.5">
              {[0.75, 1.0, 1.25, 1.5, 2.0].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onChangeExportSpeed(preset)}
                  className={`cursor-pointer rounded-md px-2 py-0.5 text-[10px] font-medium tabular-nums transition-colors ${
                    Math.abs(exportSpeed - preset) < 0.01
                      ? 'bg-[#0e9f8a] text-white'
                      : 'bg-[#eef6f2] text-[#46616e] hover:bg-[#ddf0e8]'
                  }`}
                >
                  {preset}×
                </button>
              ))}
            </div>
          </div>

          {/* Vertical 9:16 toggle */}
          <div className="flex items-center justify-between gap-2 border-t border-[#ebf3ef] pt-2.5">
            <label
              htmlFor="export-vertical-switch"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#46616e]"
            >
              <Smartphone className="h-3.5 w-3.5 text-[#7a929e]" />
              竖屏 9:16 居中裁切（1080×1920）
            </label>
            <Switch
              id="export-vertical-switch"
              checked={exportVertical}
              onCheckedChange={(checked) => {
                onChangeExportVertical(checked)
                if (checked) {
                  onChangeResolution('1080 × 1920（竖屏裁切 9:16）')
                } else {
                  onChangeResolution('1920 × 1080（跟随源视频 16:9）')
                }
              }}
              aria-label="开启竖屏 9:16 裁切导出"
            />
          </div>

          {/* BGM selection & rights gate */}
          <div className="space-y-2 border-t border-[#ebf3ef] pt-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#46616e]">
                <Music2 className="h-3.5 w-3.5 text-[#7a929e]" />
                背景音乐（BGM，可选）
              </span>
              <div className="flex items-center gap-1.5">
                {bgmPath && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-1.5 text-[11px] text-[#b33838]"
                    onClick={() => {
                      onChangeBgmPath('')
                      onChangeBgmApproved(false)
                    }}
                    aria-label="清除背景音乐"
                  >
                    <Trash2 className="h-3 w-3" />
                    清除
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-[11px]"
                  onClick={handlePickBgmClick}
                  disabled={!isTauri && !onPickBgm}
                >
                  选择音频
                </Button>
              </div>
            </div>

            {!isTauri && !bgmPath && (
              <p className="text-[10px] text-[#7a929e]">
                桌面端点击「选择音频」可弹出系统文件选择器并复制到应用受控目录；当前为浏览器预览模式。
              </p>
            )}

            {bgmPath && (
              <div className="space-y-2.5 rounded-lg border border-[#e3efe9] bg-[#f4fbf8] p-2.5 text-[11px]">
                <div className="truncate font-mono text-[#173342]" title={bgmPath}>
                  {bgmFileName}
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[#46616e]">
                    <span>BGM 音量</span>
                    <span className="tabular-nums font-medium">{Math.round(bgmVolume * 100)}%</span>
                  </div>
                  <Slider
                    min={0}
                    max={1}
                    step={0.01}
                    value={bgmVolume}
                    onValueChange={(v) => {
                      const num = Array.isArray(v) ? v[0] : v
                      if (typeof num === 'number' && Number.isFinite(num)) {
                        onChangeBgmVolume(Math.max(0, Math.min(1, num)))
                      }
                    }}
                    aria-label="BGM 音量"
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="export-bgm-fade" className="text-[#46616e]">
                    首尾淡变（秒）
                  </label>
                  <Input
                    id="export-bgm-fade"
                    type="number"
                    min={0}
                    max={30}
                    step={0.5}
                    value={bgmFadeSec}
                    onChange={(e) => {
                      const val = Number(e.target.value)
                      onChangeBgmFadeSec(Number.isFinite(val) && val >= 0 ? val : 0)
                    }}
                    className="h-7 w-24 text-right font-mono text-xs"
                  />
                </div>
                <label className="flex cursor-pointer items-start gap-2 rounded-md border border-[#d4ebe2] bg-white px-2.5 py-2 text-[11px] text-[#173342]">
                  <Checkbox
                    checked={bgmApproved}
                    onCheckedChange={(checked) => onChangeBgmApproved(Boolean(checked))}
                    aria-label="确认背景音乐使用授权"
                  />
                  <span>我已确认该背景音乐拥有合法使用/分发授权</span>
                </label>
                {bgmBlocked && (
                  <div className="rounded-md bg-[#fff2f2] px-2.5 py-1.5 text-[11px] font-medium text-[#b33838]">
                    未勾选音乐授权确认，已阻止导出（RIGHTS_BLOCKED）。
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Subtitle hard burn toggle */}
          <div className="flex items-start justify-between gap-2 border-t border-[#ebf3ef] pt-2.5">
            <div className="space-y-0.5">
              <label
                htmlFor="export-burn-subtitles-switch"
                className="text-xs font-medium text-[#46616e]"
              >
                烧录字幕到画面（硬字幕，默认关）
              </label>
              <p className="text-[10px] text-[#7a929e]">
                开启后将字幕直接渲染压制进 video.mp4 画面（硬字幕，不可关闭）；关闭时仅输出外挂 zh-Hans.srt（软字幕，推荐）。
              </p>
            </div>
            <Switch
              id="export-burn-subtitles-switch"
              checked={exportBurnSubtitles}
              onCheckedChange={(checked) => onChangeExportBurnSubtitles(Boolean(checked))}
              aria-label="开启烧录字幕到画面（硬字幕）"
            />
          </div>

          {/* Loudness normalization */}
          <div className="flex items-start justify-between gap-2 border-t border-[#ebf3ef] pt-2.5">
            <div className="space-y-0.5">
              <label
                htmlFor="export-loudness-switch"
                className="text-xs font-medium text-[#46616e]"
              >
                响度规范化（默认开）
              </label>
              <p className="text-[10px] text-[#7a929e]">
                按 −14 LUFS 统一成片音量，适配主流短视频/中视频平台播放。
              </p>
            </div>
            <Switch
              id="export-loudness-switch"
              checked={loudnessNorm}
              onCheckedChange={(checked) => onChangeLoudnessNorm(Boolean(checked))}
              aria-label="开启响度规范化（-14 LUFS）"
            />
          </div>

          {/* BGM auto ducking */}
          <div className="flex items-start justify-between gap-2 border-t border-[#ebf3ef] pt-2.5">
            <div className="space-y-0.5">
              <label
                htmlFor="export-ducking-switch"
                className="text-xs font-medium text-[#46616e]"
              >
                BGM 自动闪避（默认开）
              </label>
              <p className="text-[10px] text-[#7a929e]">
                {bgmPath.trim()
                  ? '口播发声时自动压低背景音乐音量，停顿后恢复。'
                  : '仅在启用背景音乐（BGM）时生效，当前无 BGM。'}
              </p>
            </div>
            <Switch
              id="export-ducking-switch"
              checked={bgmDucking}
              onCheckedChange={(checked) => onChangeBgmDucking(Boolean(checked))}
              aria-label="开启 BGM 自动闪避"
            />
          </div>

          {/* Video encoder selection */}
          <div className="space-y-1.5 border-t border-[#ebf3ef] pt-2.5">
            <div className="flex items-center justify-between gap-3">
              <label
                htmlFor="export-encoder-select"
                className="shrink-0 text-xs font-medium text-[#46616e]"
              >
                视频编码器
              </label>
              <Select
                value={encoder}
                onValueChange={(v) =>
                  onChangeEncoder(v === 'h264_videotoolbox' ? 'h264_videotoolbox' : 'libx264')
                }
              >
                <SelectTrigger id="export-encoder-select" className="h-8 w-52 text-xs">
                  <SelectValue>
                    {encoder === 'h264_videotoolbox'
                      ? 'h264_videotoolbox（硬件加速）'
                      : 'libx264（兼容推荐）'}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="libx264">libx264（兼容推荐）</SelectItem>
                  <SelectItem value="h264_videotoolbox">h264_videotoolbox（硬件加速）</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <p className="text-[10px] text-[#7a929e]">
              选择 Apple 硬件加速（h264_videotoolbox）若不可用或编码失败，sidecar 将自动回退至 libx264 并记录于 meta.json。
            </p>
          </div>

          {/* x264 quality preset selection */}
          <div className="space-y-1.5 border-t border-[#ebf3ef] pt-2.5">
            <div className="flex items-center justify-between gap-3">
              <label
                htmlFor="export-quality-preset-select"
                className="shrink-0 text-xs font-medium text-[#46616e]"
              >
                编码质量档
              </label>
              <Select
                value={qualityPreset}
                onValueChange={(v) => onChangeQualityPreset(normalizeExportQualityPreset(v))}
              >
                <SelectTrigger id="export-quality-preset-select" className="h-8 w-52 text-xs">
                  <SelectValue>{EXPORT_QUALITY_PRESET_MAP[qualityPreset].label}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="fast">{EXPORT_QUALITY_PRESET_MAP.fast.label}</SelectItem>
                  <SelectItem value="balanced">
                    {EXPORT_QUALITY_PRESET_MAP.balanced.label}
                  </SelectItem>
                  <SelectItem value="high">{EXPORT_QUALITY_PRESET_MAP.high.label}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <p className="text-[10px] text-[#7a929e]">
              {EXPORT_QUALITY_PRESET_MAP[qualityPreset].hint}（x264 编码及硬件加速回退时透传 preset / crf 并写入 meta.json）。
            </p>
          </div>
        </div>
      </div>
    </Card>
  )
}

interface RightsGatePanelProps {
  confirmed: boolean
  hardBlocked?: boolean
  blockReason?: string
  blockers?: string[]
  softWarnings?: string[]
  rightsStatusLabel?: string
  planConfirmed: boolean
  qualityApproved: boolean
  canConfirmQuality: boolean
  budgetLabel?: string
  budgetOver?: boolean
  checkingQuality?: boolean
  dialogOpen: boolean
  onDialogOpenChange: (open: boolean) => void
  onChangePlanConfirmed: (val: boolean) => void
  onChangeQualityApproved: (val: boolean) => void
  onRefreshQuality?: () => void
  onRunSubtitleCheck?: () => void
  onConfirm: () => void
  onGoFixRights?: () => void
  onGoWorkbench?: () => void
  onGoSettings?: () => void
}

export function RightsGatePanel({
  confirmed,
  hardBlocked = false,
  blockReason,
  blockers = [],
  softWarnings = [],
  rightsStatusLabel,
  planConfirmed,
  qualityApproved,
  canConfirmQuality,
  budgetLabel,
  budgetOver = false,
  checkingQuality = false,
  dialogOpen,
  onDialogOpenChange,
  onChangePlanConfirmed,
  onChangeQualityApproved,
  onRefreshQuality,
  onRunSubtitleCheck,
  onConfirm,
  onGoFixRights,
  onGoWorkbench,
  onGoSettings,
}: RightsGatePanelProps) {
  const readyToExport = !hardBlocked && !budgetOver && planConfirmed && qualityApproved
  return (
    <>
      <Card
        className={`bg-white p-5 ${
          hardBlocked
            ? 'border-[#f0c2c2] shadow-[0_14px_34px_rgba(204,61,61,0.1)]'
            : 'border-[#b7e2d4] shadow-[0_14px_34px_rgba(14,159,138,0.1)]'
        }`}
      >
        <div className="flex items-center gap-2.5">
          <span
            className={`flex h-9 w-9 items-center justify-center rounded-xl ${
              hardBlocked ? 'bg-[#ffeaea] text-[#b33838]' : 'bg-[#ddf3ec] text-[#0e9f8a]'
            }`}
          >
            <ShieldAlert className="h-5 w-5" />
          </span>
          <div>
            <h3 className="text-base font-bold text-[#173342]">导出门禁（权利 / 质量 / 预算）</h3>
            <p className="text-xs text-[#617981]">
              {hardBlocked
                ? `已阻断导出 · ${rightsStatusLabel ?? '待修复'}`
                : confirmed
                  ? '已完成门禁核验并提交导出'
                  : '需完成实测质检、预算核验与人工确认'}
            </p>
          </div>
        </div>

        <p className="mt-3 text-sm leading-relaxed text-[#46616e]">
          {blockReason
            ? blockReason
            : hardBlocked
              ? '当前存在未通过的硬门禁项，禁止跳过导出。请根据下方阻断项完成修复或重新检测。'
              : '已通过权利与硬同步检测，请核对预算并勾选方案与质量确认后发起导出。'}
        </p>

        {budgetLabel && (
          <div
            className={`mt-2.5 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[11px] tabular-nums ${
              budgetOver
                ? 'border-[#f0c2c2] bg-[#fff2f2] text-[#9e2b2b]'
                : 'border-[#d8ebe3] bg-[#f7fcfa] text-[#35515e]'
            }`}
          >
            <span>{budgetLabel}</span>
            <Badge variant={budgetOver ? 'danger' : 'default'} className="px-2 py-0 text-[10px]">
              {budgetOver ? 'BUDGET_BLOCKED' : '预算内'}
            </Badge>
          </div>
        )}

        {blockers.length > 0 && (
          <ul className="mt-2.5 space-y-1 rounded-lg border border-[#f0c2c2] bg-[#fff6f6] px-3 py-2 text-[11px] text-[#9e2b2b]">
            {blockers.map((msg, idx) => (
              <li key={idx}>• {msg}</li>
            ))}
          </ul>
        )}

        {softWarnings.length > 0 && blockers.length === 0 && (
          <ul className="mt-2.5 space-y-1 rounded-lg border border-[#f2dca8] bg-[#fffaf0] px-3 py-2 text-[11px] text-[#8a5d10]">
            {softWarnings.map((msg, idx) => (
              <li key={idx}>• 提醒：{msg}</li>
            ))}
          </ul>
        )}

        <div className="mt-3 space-y-2 text-[11px] text-[#173342]">
          <label className="flex cursor-pointer items-start gap-2 rounded-md border border-[#d4ebe2] bg-[#fbfefd] px-2.5 py-2">
            <Checkbox
              checked={planConfirmed}
              onCheckedChange={(checked) => onChangePlanConfirmed(Boolean(checked))}
              aria-label="确认剪辑方案与成片摘要"
            />
            <span>我已核对当前剪辑方案、模式与预计成片时长（planConfirmed）</span>
          </label>
          <label
            className={`flex items-start gap-2 rounded-md border px-2.5 py-2 ${
              canConfirmQuality
                ? 'cursor-pointer border-[#d4ebe2] bg-[#fbfefd]'
                : 'cursor-not-allowed border-[#e6ece9] bg-[#f4f7f6] opacity-65'
            }`}
          >
            <Checkbox
              checked={qualityApproved}
              disabled={!canConfirmQuality}
              onCheckedChange={(checked) => onChangeQualityApproved(Boolean(checked))}
              aria-label="确认质量报告允许导出"
            />
            <span>我已复核实测质量报告与软门禁提示，确认允许导出（quality.approved）</span>
          </label>
        </div>

        {(onRefreshQuality || onRunSubtitleCheck || onGoWorkbench || onGoSettings) && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {onRefreshQuality && (
              <Button variant="outline" size="sm" className="h-7 px-2.5 text-[11px]" onClick={onRefreshQuality}>
                刷新质检状态
              </Button>
            )}
            {onRunSubtitleCheck && (
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2.5 text-[11px]"
                disabled={checkingQuality}
                onClick={onRunSubtitleCheck}
              >
                {checkingQuality ? '提交检测中...' : '执行字幕对齐检测'}
              </Button>
            )}
            {onGoWorkbench && (
              <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px]" onClick={onGoWorkbench}>
                返回工作台修复
              </Button>
            )}
            {budgetOver && onGoSettings && (
              <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px]" onClick={onGoSettings}>
                调整预算额度
              </Button>
            )}
          </div>
        )}

        <div className="mt-4 flex items-center gap-2.5">
          {hardBlocked ? (
            <>
              <Button variant="outline" className="flex-1" onClick={() => onDialogOpenChange(true)}>
                查看阻断详情
              </Button>
              {onGoFixRights ? (
                <Button variant="destructiveSolid" className="flex-1" onClick={onGoFixRights}>
                  前往素材中心修复
                </Button>
              ) : (
                <Button className="flex-1" disabled>
                  已阻断导出
                </Button>
              )}
            </>
          ) : !confirmed ? (
            <>
              <Button variant="outline" className="flex-1" onClick={() => onDialogOpenChange(true)}>
                弹窗复核
              </Button>
              <Button className="flex-1" disabled={!readyToExport} onClick={onConfirm}>
                确认并导出
              </Button>
            </>
          ) : (
            <Button variant="secondary" className="w-full" onClick={() => onDialogOpenChange(true)}>
              查看门禁核验详情
            </Button>
          )}
        </div>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={onDialogOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2.5 text-lg">
              <span
                className={`flex h-8 w-8 items-center justify-center rounded-xl ${
                  hardBlocked ? 'bg-[#ffeaea] text-[#b33838]' : 'bg-[#ddf3ec] text-[#0e9f8a]'
                }`}
              >
                <ShieldAlert className="h-5 w-5" />
              </span>
              {hardBlocked ? '权利硬门禁拦截' : '权利风险确认'}
            </DialogTitle>
            <DialogDescription className="pt-2">
              {hardBlocked
                ? '素材权利状态为 UNKNOWN 或 RESTRICTED，按合规要求禁止绕过门禁直接导出。请补充授权证明或更换 CC/已授权素材。'
                : '请确认已核验所有画面与配音授权、字幕同步误差 ≤ 300ms、并按要求填写 CC 署名信息。'}
            </DialogDescription>
          </DialogHeader>
          <div
            className={`mt-4 flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs font-medium ${
              hardBlocked ? 'bg-[#fff2f2] text-[#9e2b2b]' : 'bg-[#edf9f4] text-[#0b6b5c]'
            }`}
          >
            <Info className={`h-4 w-4 shrink-0 ${hardBlocked ? 'text-[#cc3d3d]' : 'text-[#0e9f8a]'}`} />
            <span>{hardBlocked ? '请修复素材权利状态后再试' : '确认后将提交导出任务'}</span>
          </div>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>关闭</DialogClose>
            {hardBlocked ? (
              onGoFixRights ? (
                <Button
                  variant="destructiveSolid"
                  onClick={() => {
                    onDialogOpenChange(false)
                    onGoFixRights()
                  }}
                >
                  前往素材中心修复
                </Button>
              ) : (
                <Button disabled>已阻断导出</Button>
              )
            ) : (
              <Button onClick={onConfirm}>确认并导出</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
