import * as React from 'react'
import { Clock, Download, Info, RefreshCw, ShieldAlert } from 'lucide-react'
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
} from '@/components/ui'
import {
  ExportChecklistCard,
  ExportPreviewCard,
} from '@/components/features/export/ExportPreviewSection'
import { ExportSettingsCard } from '@/components/features/export/ExportSettingsAndGate'
import { ExportProgressAndHistoryCard } from '@/components/features/export/ExportOutputSection'
import type {
  BudgetSummary,
  ExportOptionsInput,
  ExportQualityReport,
  ExportRecord,
  PublishMetadataInput,
  UpdateExportMetadataInput,
} from '@/lib/tauriBindings'
import { getEdlTotals } from '@/lib/edl'
import {
  buildExportChecklist,
  EXPORT_QUALITY_PRESET_MAP,
  type ExportCheckItem,
  type ExportQualityPreset,
} from '@/lib/tauriMappers'
import { detectDeAiFlags } from '@/lib/workbench'
import type { BatchTaskItem, PublishStatus, WorkbenchChapter, WorkbenchScriptLine } from '@/types/app'

interface ExportGatePageProps {
  projectName: string
  collectionName?: string
  episodeLabel?: string
  episodeTitle?: string
  fallbackThumbnail?: string
  materialRightsStatus?: 'unknown' | 'cc' | 'authorized' | 'restricted'
  chapters: WorkbenchChapter[]
  scripts: WorkbenchScriptLine[]
  rightsGateEnabled: boolean
  exportResolution: string
  exportSpeed?: number
  exportVertical?: boolean
  exportBurnSubtitles?: boolean
  fullFidelity?: boolean
  sourceDurationSec?: number
  bgmPath?: string
  bgmVolume?: number
  bgmFadeSec?: number
  bgmApproved?: boolean
  exportLoudnessNorm?: boolean
  exportBgmDucking?: boolean
  exportEncoder?: 'libx264' | 'h264_videotoolbox'
  exportQualityPreset?: ExportQualityPreset
  exportsList?: ExportRecord[]
  exportQuality?: ExportQualityReport | null
  budgetSummary?: BudgetSummary | null
  batchTasks?: BatchTaskItem[]
  isTauri?: boolean
  onRefreshQuality?: () => void
  onRunSubtitleCheck?: () => Promise<void>
  onPickFile?: (kind: 'video' | 'audio' | 'image') => Promise<string | null>
  onUpdateExportOptions?: (patch: {
    exportSpeed?: number
    exportVertical?: boolean
    exportBurnSubtitles?: boolean
    fullFidelity?: boolean
    bgmPath?: string
    bgmVolume?: number
    bgmFadeSec?: number
    bgmApproved?: boolean
    exportLoudnessNorm?: boolean
    exportBgmDucking?: boolean
    exportEncoder?: 'libx264' | 'h264_videotoolbox'
    exportQualityPreset?: ExportQualityPreset
  }) => void
  onConfirmExport?: (
    publishMeta?: PublishMetadataInput,
    exportOptions?: ExportOptionsInput
  ) => Promise<boolean>
  onUpdateExportMetadata?: (input: UpdateExportMetadataInput) => Promise<boolean>
  onChangeResolution: (val: string) => void
  onGoTasks: () => void
  onGoAssets?: () => void
  onGoWorkbench?: () => void
  onGoSettings?: () => void
  onNotify: (msg: string) => void
}

export function ExportGatePage({
  projectName,
  collectionName,
  episodeLabel,
  episodeTitle,
  fallbackThumbnail,
  materialRightsStatus = 'cc',
  chapters,
  scripts,
  rightsGateEnabled,
  exportResolution,
  exportSpeed = 1.0,
  exportVertical = false,
  exportBurnSubtitles = false,
  fullFidelity = false,
  sourceDurationSec,
  bgmPath = '',
  bgmVolume = 0.15,
  bgmFadeSec = 0,
  bgmApproved = false,
  exportLoudnessNorm = true,
  exportBgmDucking = true,
  exportEncoder = 'libx264',
  exportQualityPreset = 'balanced',
  exportsList = [],
  exportQuality = null,
  budgetSummary = null,
  batchTasks = [],
  isTauri = false,
  onRefreshQuality,
  onRunSubtitleCheck,
  onPickFile,
  onUpdateExportOptions,
  onConfirmExport,
  onUpdateExportMetadata,
  onChangeResolution,
  onGoTasks,
  onGoAssets,
  onGoWorkbench,
  onGoSettings,
  onNotify,
}: ExportGatePageProps) {
  const latestExport = exportsList[0]
  const bgmBlocked = Boolean(bgmPath.trim()) && !bgmApproved
  const materialBlocked =
    rightsGateEnabled &&
    (materialRightsStatus === 'unknown' || materialRightsStatus === 'restricted')
  const budgetOver = Boolean(
    budgetSummary &&
      budgetSummary.monthlyBudgetLimit > 0 &&
      budgetSummary.monthlyUsed + budgetSummary.monthlyReserved >
        budgetSummary.monthlyBudgetLimit + 1e-6
  )

  const [publishTitle, setPublishTitle] = React.useState(
    latestExport?.title || episodeTitle || projectName
  )
  const [tags, setTags] = React.useState<string[]>(
    latestExport?.tags?.length
      ? latestExport.tags
      : [projectName, ...(episodeLabel ? [episodeLabel] : [])]
  )
  const [coverPath, setCoverPath] = React.useState(latestExport?.coverPath || '')
  const [aiDisclosure, setAiDisclosure] = React.useState(latestExport?.aiDisclosure ?? true)
  const [aiDisclosureText, setAiDisclosureText] = React.useState(
    latestExport?.aiDisclosureText || '本视频包含 AI 辅助生成的解说配音与文案'
  )
  const [publishStatus, setPublishStatus] = React.useState<PublishStatus>(
    latestExport?.publishStatus ?? 'ready'
  )
  const [savingMeta, setSavingMeta] = React.useState(false)
  const [gateOpen, setGateOpen] = React.useState(false)
  const [planConfirmed, setPlanConfirmed] = React.useState(false)
  const [qualityApproved, setQualityApproved] = React.useState(false)
  const [checkingQuality, setCheckingQuality] = React.useState(false)
  const [demoProgress, setDemoProgress] = React.useState(0)

  const activeExportTask = latestExport?.taskId
    ? batchTasks.find((t) => t.id === latestExport.taskId)
    : undefined
  const progress = isTauri
    ? latestExport?.status === 'completed'
      ? 100
      : (activeExportTask?.progress ?? 0)
    : demoProgress

  React.useEffect(() => {
    if (isTauri && onRefreshQuality) onRefreshQuality()
  }, [isTauri])

  React.useEffect(() => {
    if (!latestExport) return
    if (latestExport.title) setPublishTitle(latestExport.title)
    if (latestExport.tags?.length) setTags(latestExport.tags)
    if (latestExport.coverPath) setCoverPath(latestExport.coverPath)
    setAiDisclosure(latestExport.aiDisclosure)
    if (latestExport.aiDisclosureText) setAiDisclosureText(latestExport.aiDisclosureText)
    setPublishStatus(latestExport.publishStatus)
  }, [latestExport?.id])

  const keptChapters = React.useMemo(
    () => chapters.filter((c) => c.status === 'keep'),
    [chapters]
  )
  const cutStats = React.useMemo(
    () => getEdlTotals(chapters, sourceDurationSec, fullFidelity),
    [chapters, sourceDurationSec, fullFidelity]
  )
  const deAiHitCount = React.useMemo(() => {
    const texts = keptChapters.some((c) => c.scriptText)
      ? keptChapters.map((c) => c.scriptText ?? '')
      : scripts.map((s) => s.text)
    return texts.reduce((acc, t) => acc + detectDeAiFlags(t).length, 0)
  }, [keptChapters, scripts])
  const originalityAvg = React.useMemo(() => {
    if (exportQuality) return exportQuality.originalityChecked ? exportQuality.originalityScore : null
    const scores = keptChapters.some((c) => c.scriptText)
      ? keptChapters.map((c) => c.originalityScore).filter((s): s is number => typeof s === 'number')
      : scripts.map((s) => s.originalityScore).filter((s): s is number => typeof s === 'number')
    if (scores.length === 0) return null
    return Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
  }, [exportQuality, keptChapters, scripts])

  const checklistItems = React.useMemo(
    () =>
      buildExportChecklist({
        isTauri,
        rightsGateEnabled,
        materialRightsStatus,
        bgmEnabled: Boolean(bgmPath.trim()),
        bgmApproved,
        budgetOver,
        budgetSummary,
        deAiHitCount,
        originalityAvg,
        exportQuality,
      }),
    [
      isTauri,
      rightsGateEnabled,
      materialRightsStatus,
      bgmPath,
      bgmApproved,
      budgetOver,
      budgetSummary,
      deAiHitCount,
      originalityAvg,
      exportQuality,
    ]
  )

  const qualityHardBlocked = checklistItems.some(
    (item) => (item.id === 'originality' || item.id === 'subtitle') && item.status === 'block'
  )
  const hardBlocked = materialBlocked || bgmBlocked || budgetOver || qualityHardBlocked
  const readyToExport = !hardBlocked && planConfirmed && qualityApproved

  const buildPublishMeta = (): PublishMetadataInput => ({
    title: publishTitle.trim(),
    tags,
    coverPath: coverPath.trim(),
    aiDisclosure,
    aiDisclosureText: aiDisclosureText.trim(),
    publishStatus,
  })

  const buildExportOptions = (): ExportOptionsInput => {
    const presetCfg = EXPORT_QUALITY_PRESET_MAP[exportQualityPreset]
    return {
      speed: exportSpeed,
      vertical: exportVertical,
      burnSubtitles: exportBurnSubtitles,
      fullFidelity,
      planConfirmed,
      budgetApproved: !budgetOver,
      qualityApproved,
      loudnessNorm: exportLoudnessNorm,
      bgmDucking: exportBgmDucking,
      encoder: exportEncoder,
      qualityPreset: exportQualityPreset,
      preset: presetCfg.preset,
      crf: presetCfg.crf,
      ...(bgmPath.trim()
        ? {
            bgmPath: bgmPath.trim(),
            bgmVolume,
            bgmFadeSec,
            bgmApproved,
          }
        : {}),
      timing: 'output',
    }
  }

  const handleSaveMeta = () => {
    if (!latestExport || !onUpdateExportMetadata || savingMeta) {
      onNotify('元数据已暂存，确认导出时将一并写入记录')
      return
    }
    setSavingMeta(true)
    void onUpdateExportMetadata({
      exportId: latestExport.id,
      ...buildPublishMeta(),
    }).finally(() => setSavingMeta(false))
  }

  const handleRunSubtitleCheck = () => {
    if (!onRunSubtitleCheck || checkingQuality) return
    setCheckingQuality(true)
    void onRunSubtitleCheck().finally(() => setCheckingQuality(false))
  }

  const handleFixAction = (action: NonNullable<ExportCheckItem['fixAction']>) => {
    if (action === 'assets') onGoAssets?.()
    else if (action === 'workbench') onGoWorkbench?.()
    else if (action === 'settings') onGoSettings?.()
    else if (action === 'refresh') onRefreshQuality?.()
    else if (action === 'subtitle-check') handleRunSubtitleCheck()
  }

  const handleConfirmRights = () => {
    if (bgmBlocked) {
      onNotify('请先在进阶选项中勾选确认背景音乐使用授权，或清除 BGM 后再导出')
      return
    }
    if (materialBlocked) {
      onNotify('当前素材权利状态为 UNKNOWN / RESTRICTED，硬门禁禁止导出，请先前往素材池补充授权')
      return
    }
    if (budgetOver) {
      onNotify('当前月度预算已超限，请先前往系统设置调整预算额度')
      return
    }
    if (qualityHardBlocked) {
      onNotify('质量硬门禁未通过，请先完成文案保存与字幕对齐检测')
      return
    }
    if (!planConfirmed) {
      onNotify('请先勾选确认剪辑方案与预计成片时长')
      return
    }
    if (!qualityApproved) {
      onNotify('请先复核导出前检查并勾选确认允许导出')
      return
    }
    const run = async () => {
      if (isTauri && onConfirmExport) {
        const ok = await onConfirmExport(buildPublishMeta(), buildExportOptions())
        setGateOpen(false)
        if (!ok) return
        return
      }
      setGateOpen(false)
      setDemoProgress(100)
      onNotify(`演示模式：已模拟提交导出（${exportSpeed.toFixed(2)}×${exportVertical ? ' · 竖屏' : ''}）`)
    }
    void run()
  }

  return (
    <div className="mx-auto max-w-[1440px] space-y-5">
      {/* Clean Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-[28px] font-bold tracking-tight text-[#173342]">导出成片</h1>
            <Badge variant="default" className="text-xs">
              {projectName}
            </Badge>
            {episodeLabel && (
              <Badge variant="neutral" className="text-xs">
                {episodeLabel}
              </Badge>
            )}
          </div>
          <p className="mt-1 text-xs text-[#5a7280]">
            核对预览与发布元数据，完成导出前检查后即可生成 mp4 / zh-Hans.srt / meta.json 成片包
          </p>
        </div>
        <div className="flex items-center gap-2">
          {onRefreshQuality && (
            <Button variant="outline" size="sm" onClick={onRefreshQuality}>
              <RefreshCw className="h-3.5 w-3.5" />
              刷新质检
            </Button>
          )}
          <Button variant="secondary" size="sm" onClick={onGoTasks}>
            <Clock className="h-3.5 w-3.5" />
            任务中心
          </Button>
        </div>
      </div>

      {/* Balanced 2-column hero workspace */}
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <ExportPreviewCard
            projectName={projectName}
            episodeLabel={episodeLabel}
            collectionName={collectionName ?? projectName}
            thumbnail={coverPath.trim() || chapters[0]?.thumbnail || fallbackThumbnail}
            sourceTotalSec={cutStats.sourceTotalSec}
            keptTotalSec={cutStats.keptTotalSec}
            deletedCount={cutStats.deletedCount}
            exportSpeed={exportSpeed}
            exportVertical={exportVertical}
            fullFidelity={fullFidelity}
            needsAttribution={materialRightsStatus === 'cc'}
            tags={tags}
          />
        </div>

        <div className="lg:col-span-7">
          <ExportSettingsCard
            resolution={exportResolution}
            tags={tags}
            publishTitle={publishTitle}
            coverPath={coverPath}
            aiDisclosure={aiDisclosure}
            aiDisclosureText={aiDisclosureText}
            publishStatus={publishStatus}
            exportSpeed={exportSpeed}
            exportVertical={exportVertical}
            exportBurnSubtitles={exportBurnSubtitles}
            fullFidelity={fullFidelity}
            bgmPath={bgmPath}
            bgmVolume={bgmVolume}
            bgmFadeSec={bgmFadeSec}
            bgmApproved={bgmApproved}
            loudnessNorm={exportLoudnessNorm}
            bgmDucking={exportBgmDucking}
            encoder={exportEncoder}
            qualityPreset={exportQualityPreset}
            isTauri={isTauri}
            onPickCover={onPickFile ? () => onPickFile('image') : undefined}
            onPickBgm={onPickFile ? () => onPickFile('audio') : undefined}
            onChangeResolution={onChangeResolution}
            onChangePublishTitle={setPublishTitle}
            onChangeCoverPath={setCoverPath}
            onChangeAiDisclosure={setAiDisclosure}
            onChangeAiDisclosureText={setAiDisclosureText}
            onChangePublishStatus={setPublishStatus}
            onChangeExportSpeed={(val) => onUpdateExportOptions?.({ exportSpeed: val })}
            onChangeExportVertical={(val) => onUpdateExportOptions?.({ exportVertical: val })}
            onChangeExportBurnSubtitles={(val) =>
              onUpdateExportOptions?.({ exportBurnSubtitles: val })
            }
            onChangeFullFidelity={(val) => onUpdateExportOptions?.({ fullFidelity: val })}
            onChangeBgmPath={(val) => onUpdateExportOptions?.({ bgmPath: val })}
            onChangeBgmVolume={(val) => onUpdateExportOptions?.({ bgmVolume: val })}
            onChangeBgmFadeSec={(val) => onUpdateExportOptions?.({ bgmFadeSec: val })}
            onChangeBgmApproved={(val) => onUpdateExportOptions?.({ bgmApproved: val })}
            onChangeLoudnessNorm={(val) => onUpdateExportOptions?.({ exportLoudnessNorm: val })}
            onChangeBgmDucking={(val) => onUpdateExportOptions?.({ exportBgmDucking: val })}
            onChangeEncoder={(val) => onUpdateExportOptions?.({ exportEncoder: val })}
            onChangeQualityPreset={(val) => onUpdateExportOptions?.({ exportQualityPreset: val })}
            onAddTag={(tag) => setTags((prev) => (prev.includes(tag) ? prev : [...prev, tag]))}
            onRemoveTag={(tag) => setTags((prev) => prev.filter((t) => t !== tag))}
            onSaveMeta={isTauri ? handleSaveMeta : undefined}
            savingMeta={savingMeta}
          />
        </div>
      </div>

      {/* Pre-flight Check + Single Prominent Primary CTA */}
      <Card
        className={`space-y-4 bg-white p-5 ${
          hardBlocked ? 'border-[#efc7c7]' : 'border-[#cce6dc]'
        }`}
      >
        <ExportChecklistCard
          items={checklistItems}
          checkingQuality={checkingQuality}
          onFixAction={handleFixAction}
        />

        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[#edf5f1] pt-4">
          <div className="flex flex-wrap items-center gap-4 text-xs text-[#173342]">
            <label className="flex cursor-pointer items-center gap-2">
              <Checkbox
                checked={planConfirmed}
                onCheckedChange={(checked) => setPlanConfirmed(Boolean(checked))}
                aria-label="确认剪辑方案与成片摘要"
              />
              <span>我已核对剪辑方案与成片时长</span>
            </label>
            <label
              className={`flex items-center gap-2 ${
                !hardBlocked ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'
              }`}
            >
              <Checkbox
                checked={qualityApproved}
                disabled={hardBlocked}
                onCheckedChange={(checked) => setQualityApproved(Boolean(checked))}
                aria-label="确认质量报告允许导出"
              />
              <span>我已复核检查项，允许导出</span>
            </label>
          </div>

          <div className="flex items-center gap-2.5">
            <Button variant="outline" onClick={() => setGateOpen(true)}>
              {hardBlocked ? '查看阻断说明' : '复核确认'}
            </Button>
            <Button
              size="lg"
              disabled={!readyToExport}
              onClick={handleConfirmRights}
              className="min-w-[168px]"
            >
              <Download className="h-4 w-4" />
              导出成片
            </Button>
          </div>
        </div>
      </Card>

      {/* Progress & Recent Exports */}
      <ExportProgressAndHistoryCard
        progress={progress}
        exportsList={exportsList}
        isTauri={isTauri}
      />

      {/* Gate confirmation dialog */}
      <Dialog open={gateOpen} onOpenChange={setGateOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2.5 text-lg">
              <span
                className={`flex h-8 w-8 items-center justify-center rounded-xl ${
                  hardBlocked ? 'bg-[#ffeaea] text-[#b33838]' : 'bg-[#ddf3ec] text-[#0a7c6b]'
                }`}
              >
                <ShieldAlert className="h-5 w-5" />
              </span>
              {hardBlocked ? '导出硬门禁拦截' : '确认提交导出任务'}
            </DialogTitle>
            <DialogDescription className="pt-2">
              {hardBlocked
                ? '存在未通过的硬门禁项（权利、BGM 授权、预算或字幕/文案检测），请先按导出前检查提示修复后再试。'
                : '确认已核验所有画面与配音授权、字幕同步误差 ≤ 300ms、并按要求保留 CC 署名信息。'}
            </DialogDescription>
          </DialogHeader>
          <div
            className={`mt-3 flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs font-medium ${
              hardBlocked ? 'bg-[#fff2f2] text-[#9e2b2b]' : 'bg-[#edf9f4] text-[#085e51]'
            }`}
          >
            <Info className={`h-4 w-4 shrink-0 ${hardBlocked ? 'text-[#cc3d3d]' : 'text-[#0a7c6b]'}`} />
            <span>
              {hardBlocked
                ? '硬门禁无法绕过，请修复上方阻断项'
                : `预计输出：${exportVertical ? '1080×1920' : '1920×1080'} · ${exportSpeed.toFixed(2)}×`}
            </span>
          </div>
          <DialogFooter className="mt-4">
            <DialogClose render={<Button variant="outline" />}>关闭</DialogClose>
            {hardBlocked && materialBlocked && onGoAssets ? (
              <Button
                variant="destructiveSolid"
                onClick={() => {
                  setGateOpen(false)
                  onGoAssets()
                }}
              >
                前往素材池修复
              </Button>
            ) : !hardBlocked ? (
              <Button
                disabled={!planConfirmed || !qualityApproved}
                onClick={handleConfirmRights}
              >
                导出成片
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
