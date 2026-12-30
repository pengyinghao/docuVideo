import * as React from 'react'
import { Clock, Info } from 'lucide-react'
import { Badge, Button, Card } from '@/components/ui'
import {
  ExportPreviewCard,
  QualityChecklistCard,
} from '@/components/features/export/ExportPreviewSection'
import {
  ExportSettingsCard,
  RightsGatePanel,
} from '@/components/features/export/ExportSettingsAndGate'
import {
  ExportPackageCard,
  ExportProgressCard,
} from '@/components/features/export/ExportOutputSection'
import type {
  BudgetSummary,
  ExportOptionsInput,
  ExportQualityReport,
  ExportRecord,
  PublishMetadataInput,
  UpdateExportMetadataInput,
} from '@/lib/tauriBindings'
import { getEdlTotals } from '@/lib/edl'
import { EXPORT_QUALITY_PRESET_MAP, type ExportQualityPreset } from '@/lib/tauriMappers'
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
  const qualityBlockers = React.useMemo(() => {
    if (!isTauri) return []
    const list: string[] = []
    if (!exportQuality) {
      list.push('尚未加载实测质量报告，请点击「刷新质检状态」')
      return list
    }
    if (!exportQuality.originalityChecked) {
      list.push('尚未检测到已保存的解说文案（原创性未检测），请先在工作台保存文案')
    }
    if (!exportQuality.subtitleSyncChecked || exportQuality.subtitleSyncMaxErrorMs === null) {
      list.push('尚未执行字幕同步检测（ASR 强制对齐），请点击「执行字幕对齐检测」')
    } else {
      if (exportQuality.subtitleSyncMaxErrorMs > 300) {
        list.push(
          `字幕同步最大误差 ${Math.round(exportQuality.subtitleSyncMaxErrorMs)}ms 超过硬门禁阈值 300ms`
        )
      }
      if (exportQuality.subtitleSyncCrossSegment !== false) {
        list.push('字幕存在跨剪辑段问题或尚未核验')
      }
      if (exportQuality.subtitleSyncOverlap !== false) {
        list.push('字幕存在时间重叠问题或尚未核验')
      }
    }
    return list
  }, [isTauri, exportQuality])
  const softWarnings = React.useMemo(() => {
    if (!isTauri || !exportQuality) return []
    const list: string[] = []
    if (exportQuality.deAiHitCount > 0) {
      list.push(`去 AI 味命中 ${exportQuality.deAiHitCount} 处套话，建议返回工作台修改`)
    }
    if (exportQuality.naturalnessScore === null) {
      list.push('配音自然度未检测，请确认已人工试听')
    } else if (exportQuality.naturalnessScore < 70) {
      list.push(`配音自然度评分偏低（${exportQuality.naturalnessScore.toFixed(1)} 分）`)
    }
    if ((exportQuality.subtitleFallbackCount ?? 0) > 0) {
      list.push(`有 ${exportQuality.subtitleFallbackCount} 条字幕依赖时长分摊回退，建议复核`)
    }
    return list
  }, [isTauri, exportQuality])
  const qualityHardBlocked = isTauri && qualityBlockers.length > 0
  const hardBlocked = materialBlocked || bgmBlocked || budgetOver || qualityHardBlocked
  const blockReason = materialBlocked
    ? '当前素材权利状态为 UNKNOWN / RESTRICTED，硬门禁禁止导出，请先前往素材中心补充授权。'
    : bgmBlocked
      ? '已选择背景音乐 (BGM)，必须勾选确认「拥有合法使用/分发授权」后才能提交导出（RIGHTS_BLOCKED）。'
      : budgetOver
        ? '当前月度预算已超限，请前往系统设置调整额度或释放队列预留后再导出（BUDGET_BLOCKED）。'
        : qualityHardBlocked
          ? '实测质量门禁未通过（QUALITY_BLOCKED），请先完成下方阻断项检测或修复。'
          : undefined
  const rightsStatusLabel = materialBlocked
    ? materialRightsStatus.toUpperCase()
    : bgmBlocked
      ? 'BGM 未授权'
      : budgetOver
        ? 'BUDGET_BLOCKED'
        : qualityHardBlocked
          ? 'QUALITY_BLOCKED'
          : '通过'
  const budgetLabel = budgetSummary
    ? `月度预算：已用 $${budgetSummary.monthlyUsed.toFixed(2)} + 预留 $${budgetSummary.monthlyReserved.toFixed(2)} / 上限 $${budgetSummary.monthlyBudgetLimit.toFixed(2)}`
    : undefined
  const [publishTitle, setPublishTitle] = React.useState(
    latestExport?.title || episodeTitle || projectName
  )
  const [tags, setTags] = React.useState<string[]>(
    latestExport?.tags?.length
      ? latestExport.tags
      : [projectName, ...(episodeLabel ? [episodeLabel] : [])]
  )
  const [coverPath, setCoverPath] = React.useState(
    latestExport?.coverPath || ''
  )
  const [aiDisclosure, setAiDisclosure] = React.useState(
    latestExport?.aiDisclosure ?? true
  )
  const [aiDisclosureText, setAiDisclosureText] = React.useState(
    latestExport?.aiDisclosureText || '本视频包含 AI 辅助生成的解说配音与文案'
  )
  const [publishStatus, setPublishStatus] = React.useState<PublishStatus>(
    latestExport?.publishStatus ?? 'ready'
  )
  const [savingMeta, setSavingMeta] = React.useState(false)
  const [gateOpen, setGateOpen] = React.useState(false)
  const [gateConfirmed, setGateConfirmed] = React.useState(false)
  const [planConfirmed, setPlanConfirmed] = React.useState(false)
  const [qualityApproved, setQualityApproved] = React.useState(false)
  const [checkingQuality, setCheckingQuality] = React.useState(false)
  const activeExportTask = latestExport?.taskId
    ? batchTasks.find((t) => t.id === latestExport.taskId)
    : undefined
  const [demoProgress, setDemoProgress] = React.useState(0)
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

  const handleConfirmRights = () => {
    if (bgmBlocked) {
      onNotify('请先勾选确认背景音乐使用授权，或清除 BGM 后再导出')
      return
    }
    if (materialBlocked) {
      onNotify('当前素材权利状态为 UNKNOWN / RESTRICTED，硬门禁禁止导出，请先前往素材中心补充授权')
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
      onNotify('请先勾选确认剪辑方案与预计成片时长（planConfirmed）')
      return
    }
    if (!qualityApproved) {
      onNotify('请先复核质量报告并勾选确认允许导出（quality.approved）')
      return
    }
    const run = async () => {
      if (isTauri && onConfirmExport) {
        const ok = await onConfirmExport(buildPublishMeta(), buildExportOptions())
        if (!ok) {
          setGateOpen(false)
          return
        }
        setGateConfirmed(true)
        setGateOpen(false)
        return
      }
      setGateConfirmed(true)
      setGateOpen(false)
      onNotify(
        `演示模式：已确认权利并模拟导出（${exportSpeed.toFixed(2)}×${
          exportVertical ? ' · 竖屏 9:16' : ''
        }${bgmPath.trim() ? ' · 含 BGM' : ''}）`
      )
      setDemoProgress(100)
    }
    void run()
  }

  return (
    <div className="mx-auto max-w-[1440px] space-y-5">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="space-y-5 lg:col-span-5">
          <ExportPreviewCard
            projectName={projectName}
            episodeLabel={episodeLabel}
            thumbnail={coverPath.trim() || chapters[0]?.thumbnail || fallbackThumbnail}
            keptTotalSec={cutStats.keptTotalSec}
            exportSpeed={exportSpeed}
            exportVertical={exportVertical}
            fullFidelity={fullFidelity}
          />
          <QualityChecklistCard
            sourceTotalSec={cutStats.sourceTotalSec}
            keptTotalSec={cutStats.keptTotalSec}
            deletedCount={cutStats.deletedCount}
            deAiHitCount={exportQuality?.deAiHitCount ?? deAiHitCount}
            originalityAvg={originalityAvg}
            naturalnessScore={exportQuality?.naturalnessScore ?? null}
            naturalnessStatus={exportQuality?.naturalnessStatus ?? null}
            subtitleSyncMaxErrorMs={exportQuality?.subtitleSyncMaxErrorMs ?? null}
            subtitleSyncChecked={exportQuality?.subtitleSyncChecked ?? false}
            subtitleAnchoredCount={exportQuality?.subtitleAnchoredCount ?? null}
            subtitleFallbackCount={exportQuality?.subtitleFallbackCount ?? null}
            exportSpeed={exportSpeed}
            exportVertical={exportVertical}
            fullFidelity={fullFidelity}
            bgmEnabled={Boolean(bgmPath.trim())}
            bgmApproved={bgmApproved}
            loudnessNorm={exportLoudnessNorm}
            bgmDucking={exportBgmDucking}
            encoder={exportEncoder}
            qualityPreset={exportQualityPreset}
          />
        </div>

        <div className="space-y-5 lg:col-span-4">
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
          <RightsGatePanel
            confirmed={gateConfirmed}
            hardBlocked={hardBlocked}
            blockReason={blockReason}
            blockers={qualityBlockers}
            softWarnings={softWarnings}
            rightsStatusLabel={rightsStatusLabel}
            planConfirmed={planConfirmed}
            qualityApproved={qualityApproved}
            canConfirmQuality={!qualityHardBlocked}
            budgetLabel={budgetLabel}
            budgetOver={budgetOver}
            checkingQuality={checkingQuality}
            dialogOpen={gateOpen}
            onDialogOpenChange={setGateOpen}
            onChangePlanConfirmed={setPlanConfirmed}
            onChangeQualityApproved={setQualityApproved}
            onRefreshQuality={onRefreshQuality}
            onRunSubtitleCheck={isTauri && onRunSubtitleCheck ? handleRunSubtitleCheck : undefined}
            onConfirm={handleConfirmRights}
            onGoFixRights={materialBlocked ? onGoAssets : undefined}
            onGoWorkbench={onGoWorkbench}
            onGoSettings={onGoSettings}
          />
        </div>

        <div className="space-y-5 lg:col-span-3">
          <ExportPackageCard
            tags={tags}
            projectName={projectName}
            collectionName={collectionName ?? projectName}
            needsAttribution={materialRightsStatus === 'cc'}
          />
          <ExportProgressCard progress={progress} />
        </div>
      </div>

      {isTauri && (
        <Card className="p-4">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#173342]">导出历史记录（SQLite）</h3>
            <Badge variant="neutral" className="tabular-nums text-[10px]">
              共 {exportsList.length} 条
            </Badge>
          </div>
          {exportsList.length === 0 ? (
            <div className="py-3 text-xs text-[#7a929e]">
              暂无导出记录，确认权利门禁后将写入导出占位记录与封面/发布元数据。
            </div>
          ) : (
            <div className="divide-y divide-[#edf5f1]">
              {exportsList.map((rec) => (
                <div
                  key={rec.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[#173342]">
                        {rec.title || '未命名导出'}
                      </span>
                      <Badge variant="neutral" className="text-[10px]">
                        {rec.publishStatus}
                      </Badge>
                      {rec.aiDisclosure && (
                        <Badge variant="info" className="text-[10px]">
                          已标注 AI 生成
                        </Badge>
                      )}
                    </div>
                    <div className="truncate font-mono text-[11px] text-[#5a7280]">
                      {rec.packagePath}
                    </div>
                    <div className="text-[10px] text-[#7a929e]">
                      {rec.format} · 封面：{rec.coverPath || '未设置'} · 标签：
                      {rec.tags?.join(' / ') || '无'} · {rec.createdAt}
                    </div>
                  </div>
                  <Badge
                    variant={rec.status === 'completed' ? 'default' : 'warning'}
                    className="text-[10px]"
                  >
                    {rec.status}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      <Card className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5">
        <div className="flex items-center gap-2 text-sm text-[#5a7280]">
          <Info className="h-4 w-4 text-[#0e9f8a]" />
          <span>导出后可在任务中心查看结果，或直接打开本地输出目录获取 mp4 / srt / meta.json。</span>
        </div>
        <Button variant="secondary" onClick={onGoTasks}>
          <Clock className="h-4 w-4" />
          查看任务中心
        </Button>
      </Card>
    </div>
  )
}
