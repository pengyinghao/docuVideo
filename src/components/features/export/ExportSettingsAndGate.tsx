import * as React from 'react'
import {
  ChevronDown,
  ChevronUp,
  ImagePlus,
  Music2,
  Plus,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Checkbox,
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
  const [advancedOpen, setAdvancedOpen] = React.useState(false)
  const [coverPreviewUrl, setCoverPreviewUrl] = React.useState<string | null>(null)
  const coverInputRef = React.useRef<HTMLInputElement | null>(null)

  const bgmBlocked = Boolean(bgmPath.trim()) && !bgmApproved

  // Auto-open advanced section if BGM needs authorization confirmation
  React.useEffect(() => {
    if (bgmBlocked) setAdvancedOpen(true)
  }, [bgmBlocked])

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
    setCoverPreviewUrl(URL.createObjectURL(file))
    const anyFile = file as File & { path?: string }
    if (anyFile.path) onChangeCoverPath(anyFile.path)
    e.target.value = ''
  }

  const handlePickBgmClick = () => {
    if (!onPickBgm) return
    void onPickBgm().then((picked) => {
      if (!picked) return
      onChangeBgmPath(picked)
      onChangeBgmApproved(false)
    })
  }

  const bgmFileName = bgmPath ? bgmPath.split(/[\\/]/).pop() || bgmPath : ''
  const advancedSummary = [
    `${exportSpeed.toFixed(2)}×`,
    exportVertical ? '9:16' : '16:9',
    fullFidelity ? '完全保真' : '智能删减',
    encoder === 'h264_videotoolbox' ? '硬编' : 'libx264',
    loudnessNorm ? '−14 LUFS' : '原响度',
    bgmPath.trim() ? (bgmApproved ? '含BGM' : 'BGM待授权') : '无BGM',
    exportBurnSubtitles ? '硬字幕' : '外挂字幕',
  ].join(' · ')

  return (
    <Card className="flex flex-col border-[#dcece5] bg-white p-5">
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="text-base font-bold text-[#173342]">发布与导出设置</h2>
        {onSaveMeta && (
          <Button variant="outline" size="sm" disabled={savingMeta} onClick={onSaveMeta}>
            {savingMeta ? '保存中…' : '保存元数据'}
          </Button>
        )}
      </div>

      {/* Basic Settings — clean 2-column grid */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="space-y-1.5 md:col-span-2">
          <label htmlFor="export-publish-title" className="text-xs font-semibold text-[#46616e]">
            发布标题
          </label>
          <Input
            id="export-publish-title"
            value={publishTitle}
            onChange={(e) => onChangePublishTitle(e.target.value)}
            placeholder="输入导出成片发布标题"
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="export-resolution" className="text-xs font-semibold text-[#46616e]">
            输出分辨率
          </label>
          <Select value={resolution} onValueChange={(v) => onChangeResolution(v ?? resolution)}>
            <SelectTrigger id="export-resolution" className="w-full">
              <SelectValue>{resolution}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="1920 × 1080（跟随源视频 16:9）">1920 × 1080（跟随源 16:9）</SelectItem>
              <SelectItem value="1080 × 1920（竖屏裁切 9:16）">1080 × 1920（竖屏 9:16）</SelectItem>
              <SelectItem value="3840 × 2160（4K 横屏）">3840 × 2160（4K）</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="export-publish-status" className="text-xs font-semibold text-[#46616e]">
            发布状态
          </label>
          <Select
            value={publishStatus}
            onValueChange={(v) => onChangePublishStatus((v as PublishStatus) ?? 'ready')}
          >
            <SelectTrigger id="export-publish-status" className="w-full">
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

        <div className="space-y-1.5 md:col-span-2">
          <label htmlFor="export-cover-path" className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#46616e]">
            <ImagePlus className="h-3.5 w-3.5 text-[#7a929e]" />
            封面图片（可选）
          </label>
          <div className="flex items-center gap-2">
            <Input
              id="export-cover-path"
              value={coverPath}
              onChange={(e) => onChangeCoverPath(e.target.value)}
              placeholder="选择本地封面图或输入路径"
              className="flex-1 font-mono text-xs"
            />
            <input
              ref={coverInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handlePickCoverFile}
            />
            <Button type="button" variant="outline" size="sm" onClick={handlePickCoverClick}>
              选择封面
            </Button>
          </div>
          {(coverPreviewUrl || coverPath) && (
            <div className="flex items-center gap-2 rounded-xl bg-[#f5fbf8] px-2.5 py-1.5">
              <MediaThumb
                src={coverPreviewUrl ?? coverPath}
                alt="封面预览"
                className="h-8 w-14 rounded object-cover ring-1 ring-[#ddebe4]"
                iconClassName="h-3.5 w-3.5"
              />
              <span className="truncate font-mono text-[11px] text-[#617981]">{coverPath}</span>
            </div>
          )}
        </div>

        <div className="space-y-1.5 md:col-span-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 inline-flex items-center gap-1 text-xs font-semibold text-[#46616e]">
              <Tag className="h-3.5 w-3.5 text-[#7a929e]" />
              标签
            </span>
            {tags.map((tag) => (
              <Badge key={tag} variant="default" className="gap-1 px-2.5 py-0.5 text-[11px]">
                {tag}
                <button
                  type="button"
                  onClick={() => onRemoveTag(tag)}
                  className="inline-flex h-[34px] w-[34px] cursor-pointer items-center justify-center rounded-full opacity-80 hover:bg-black/10 hover:opacity-100"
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
                  className="h-9 w-28 text-[13px]"
                  autoFocus
                />
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setAddingTag(true)}
                className="inline-flex h-[38px] cursor-pointer items-center gap-1.5 rounded-full border border-[#cde2d8] bg-[#f7fcfa] px-4 text-[14px] font-medium text-[#0a7c6b] hover:bg-[#e1f5ee]"
                aria-label="添加标签"
              >
                <Plus className="h-3.5 w-3.5" />
                添加
              </button>
            )}
          </div>
        </div>

        <div className="space-y-2 rounded-xl bg-[#f7fcfa] px-3.5 py-3 md:col-span-2">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="export-ai-disclosure"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#173342]"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#0a7c6b]" />
              AI 生成声明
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

      {/* Collapsible Advanced Options */}
      <div className="mt-4 overflow-hidden rounded-2xl border border-[#dcece5] bg-[#fbfefd]">
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[#f2faf6]"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-bold text-[#173342]">
              <SlidersHorizontal className="h-3.5 w-3.5 text-[#0a7c6b]" />
              <span>进阶选项</span>
              {bgmBlocked && (
                <Badge variant="danger" className="px-1.5 py-0 text-[10px]">
                  BGM 待确认授权
                </Badge>
              )}
            </div>
            <div className="mt-0.5 truncate text-[11px] text-[#617981] tabular-nums">
              {advancedSummary}
            </div>
          </div>
          {advancedOpen ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-[#617981]" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-[#617981]" />
          )}
        </button>

        {advancedOpen && (
          <div className="grid grid-cols-1 gap-4 border-t border-[#e6efeb] p-4 md:grid-cols-2">
            {/* Speed */}
            <div className="space-y-2 md:col-span-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#173342]">成片倍速（0.5× – 2.0×）</span>
                <span className="font-mono font-semibold text-[#085e51] tabular-nums">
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
                    className={`cursor-pointer rounded-md px-2.5 py-0.5 text-[11px] font-medium tabular-nums transition-colors ${
                      Math.abs(exportSpeed - preset) < 0.01
                        ? 'bg-[#0a7c6b] text-white'
                        : 'bg-[#eef6f2] text-[#46616e] hover:bg-[#ddf0e8]'
                    }`}
                  >
                    {preset}×
                  </button>
                ))}
              </div>
            </div>

            {/* Toggles */}
            <label className="flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-xs">
              <span className="font-medium text-[#173342]">完全保真（保留全部源画面）</span>
              <Switch
                id="export-full-fidelity-switch"
                checked={fullFidelity}
                onCheckedChange={(checked) => onChangeFullFidelity(Boolean(checked))}
                aria-label="开启完全保真导出（保留全部源画面）"
              />
            </label>

            <label className="flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-[#173342]">
                <Smartphone className="h-3.5 w-3.5 text-[#7a929e]" />
                竖屏 9:16 居中裁切
              </span>
              <Switch
                id="export-vertical-switch"
                checked={exportVertical}
                onCheckedChange={(checked) => {
                  onChangeExportVertical(checked)
                  onChangeResolution(
                    checked
                      ? '1080 × 1920（竖屏裁切 9:16）'
                      : '1920 × 1080（跟随源视频 16:9）'
                  )
                }}
                aria-label="开启竖屏 9:16 裁切导出"
              />
            </label>

            <label className="flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-xs">
              <span className="font-medium text-[#173342]">烧录硬字幕到画面</span>
              <Switch
                id="export-burn-subtitles-switch"
                checked={exportBurnSubtitles}
                onCheckedChange={(checked) => onChangeExportBurnSubtitles(Boolean(checked))}
                aria-label="开启烧录字幕到画面（硬字幕）"
              />
            </label>

            <label className="flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-xs">
              <span className="font-medium text-[#173342]">响度规范化（−14 LUFS）</span>
              <Switch
                id="export-loudness-switch"
                checked={loudnessNorm}
                onCheckedChange={(checked) => onChangeLoudnessNorm(Boolean(checked))}
                aria-label="开启响度规范化（-14 LUFS）"
              />
            </label>

            <label className="flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-xs md:col-span-2">
              <span className="font-medium text-[#173342]">
                BGM 自动闪避（口播发声时压低背景音乐）
              </span>
              <Switch
                id="export-ducking-switch"
                checked={bgmDucking}
                onCheckedChange={(checked) => onChangeBgmDucking(Boolean(checked))}
                aria-label="开启 BGM 自动闪避"
              />
            </label>

            {/* Encoder & Quality */}
            <div className="space-y-1.5">
              <label htmlFor="export-encoder-select" className="text-xs font-semibold text-[#46616e]">
                视频编码器
              </label>
              <Select
                value={encoder}
                onValueChange={(v) =>
                  onChangeEncoder(v === 'h264_videotoolbox' ? 'h264_videotoolbox' : 'libx264')
                }
              >
                <SelectTrigger id="export-encoder-select" className="h-9 w-full text-xs">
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

            <div className="space-y-1.5">
              <label
                htmlFor="export-quality-preset-select"
                className="text-xs font-semibold text-[#46616e]"
              >
                编码质量档
              </label>
              <Select
                value={qualityPreset}
                onValueChange={(v) => onChangeQualityPreset(normalizeExportQualityPreset(v))}
              >
                <SelectTrigger id="export-quality-preset-select" className="h-9 w-full text-xs">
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

            {/* BGM picker */}
            <div className="space-y-2 rounded-xl border border-[#e3efe9] bg-white p-3 md:col-span-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#173342]">
                  <Music2 className="h-3.5 w-3.5 text-[#7a929e]" />
                  背景音乐（BGM，可选）
                </span>
                <div className="flex items-center gap-1.5">
                  {bgmPath && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-[38px] px-3 text-[13px] text-[#b33838]"
                      onClick={() => {
                        onChangeBgmPath('')
                        onChangeBgmApproved(false)
                      }}
                    >
                      <Trash2 className="h-3 w-3" />
                      清除
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-[36px] px-3.5 text-[13px]"
                    onClick={handlePickBgmClick}
                    disabled={!isTauri && !onPickBgm}
                  >
                    选择音频
                  </Button>
                </div>
              </div>

              {bgmPath && (
                <div className="space-y-2 pt-1 text-[11px]">
                  <div className="truncate font-mono text-[#173342]" title={bgmPath}>
                    {bgmFileName}
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <div className="flex justify-between text-[#46616e]">
                        <span>BGM 音量</span>
                        <span className="font-medium tabular-nums">
                          {Math.round(bgmVolume * 100)}%
                        </span>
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
                        className="h-9 w-28 text-right font-mono text-[13px]"
                      />
                    </div>
                  </div>
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg bg-[#f4fbf8] px-2.5 py-2 text-[11px] text-[#173342]">
                    <Checkbox
                      checked={bgmApproved}
                      onCheckedChange={(checked) => onChangeBgmApproved(Boolean(checked))}
                      aria-label="确认背景音乐使用授权"
                    />
                    <span>我已确认该背景音乐拥有合法使用/分发授权</span>
                  </label>
                  {bgmBlocked && (
                    <div className="rounded-lg bg-[#fff2f2] px-2.5 py-1.5 font-medium text-[#b33838]">
                      未确认音乐授权，已阻止导出（RIGHTS_BLOCKED）。
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </Card>
  )
}
