import * as React from 'react'
import { AlertTriangle, FolderOpen, Loader2, Plus, Sparkles, Upload } from 'lucide-react'
import { WorkbenchHeader } from '@/components/features/workbench/WorkbenchHeader'
import { WorkbenchMaterialBar } from '@/components/features/workbench/WorkbenchMaterialBar'
import { AddToWorkbenchDialog } from '@/components/features/workbench/AddToWorkbenchDialog'
import { ChaptersPanel } from '@/components/features/workbench/ChaptersPanel'
import { VideoPreviewStage } from '@/components/features/workbench/VideoPreviewStage'
import { ScriptVoicePanel } from '@/components/features/workbench/ScriptVoicePanel'
import { MultiTrackTimeline } from '@/components/features/workbench/MultiTrackTimeline'
import {
  DeleteMaterialDialog,
  type DeleteMaterialTarget,
} from '@/components/shared/DeleteMaterialDialog'
import { Button, Card, Progress } from '@/components/ui'
import { useTimelinePlayer } from '@/hooks/useTimelinePlayer'
import { getEdlTotals } from '@/lib/edl'
import { resolveMediaSrc } from '@/lib/media'
import type {
  MaterialRelatedCounts,
  ModelStatusSummary,
  ScriptCandidatesResult,
  TaskRecord,
} from '@/lib/tauriBindings'
import type {
  AddablePoolMaterialEntry,
  WorkbenchMaterialEntry,
} from '@/lib/workbenchMaterials'
import type { ToastNotice, VoicePresetItem, WorkbenchChapter } from '@/types/app'

interface WorkbenchPageProps {
  projectName: string
  categoryName: string
  episodeTitle?: string
  thumbnail?: string
  materialId?: string
  videoSrc?: string
  sourceDurationSec?: number
  isDemoMedia?: boolean
  workbenchMaterials?: WorkbenchMaterialEntry[]
  addablePoolMaterials?: AddablePoolMaterialEntry[]
  isWorkbenchLoading?: boolean
  workbenchLoadError?: string | null
  analyzeError?: string | null
  analyzeProgress?: number | null
  onSelectMaterial?: (materialId: string) => void | Promise<void>
  onAddMaterials?: (materialIds: string[]) => void | Promise<void>
  onGetMaterialRelatedCounts?: (materialId: string) => Promise<MaterialRelatedCounts | null>
  onDeleteMaterial?: (opts: {
    materialId: string
    deleteFiles: boolean
    force: boolean
  }) => Promise<boolean>
  onImportLocal?: () => void | Promise<void>
  onGoPool?: () => void
  styleVersion?: number
  defaultVoiceId: string
  defaultVoiceSpeed?: number
  defaultPauseLevel?: number
  defaultEmotionLevel?: number
  voicePresets?: VoicePresetItem[]
  chapters: WorkbenchChapter[]
  canUndo: boolean
  canRedo: boolean
  undoCount: number
  redoCount: number
  isTauri?: boolean
  modelStatus?: ModelStatusSummary | null
  fullFidelity?: boolean
  onToggleFullFidelity?: (next: boolean) => void
  onGoSettings?: () => void
  onGenerateScriptCandidates?: (
    segmentId: string,
    instruction?: string,
    draft?: string
  ) => Promise<ScriptCandidatesResult>
  onGenerateSegmentVoice?: (params: {
    segmentId: string
    text: string
    voiceId?: string
    regenerate?: boolean
    speed?: number
    pitch?: number
    pauseMs?: number
  }) => Promise<TaskRecord | null>
  onReanalyze?: () => Promise<TaskRecord | null>
  isAnalyzing?: boolean
  onUndo: () => void
  onRedo: () => void
  onToggleChapter: (id: string) => void
  onChangeChapterSpeed?: (id: string, speed: number) => void
  onApplyAllCuts: () => void
  onRestoreAllChapters: () => void
  onSplitAtTimeline: (timelineSec: number) => {
    ok: boolean
    newChapterId: string | null
    message: string
  }
  onTrimPreview: (
    id: string,
    nextSrcIn: number,
    nextSrcOut: number,
    sourceDurationSec: number
  ) => void
  onTrimCommit: (
    snapshotBeforeDrag: WorkbenchChapter[],
    id: string,
    nextSrcIn: number,
    nextSrcOut: number,
    sourceDurationSec: number
  ) => void
  onReorderChapters: (fromId: string, toId: string) => void
  onMoveChapterStep: (id: string, direction: -1 | 1) => void
  onUpdateChapterScript: (id: string, text: string) => void
  onChangeDefaultVoice: (voiceId: string) => void
  onGoExport: () => void
  onNotify: (
    msg: string,
    tone?: ToastNotice['tone'],
    action?: { label: string; onAction: () => void }
  ) => void
}

export function WorkbenchPage({
  projectName,
  categoryName,
  episodeTitle,
  thumbnail,
  materialId,
  videoSrc,
  sourceDurationSec,
  isDemoMedia = true,
  workbenchMaterials = [],
  addablePoolMaterials = [],
  isWorkbenchLoading = false,
  workbenchLoadError = null,
  analyzeError = null,
  analyzeProgress = null,
  onSelectMaterial,
  onAddMaterials,
  onGetMaterialRelatedCounts,
  onDeleteMaterial,
  onImportLocal,
  onGoPool,
  styleVersion,
  defaultVoiceId,
  defaultVoiceSpeed,
  defaultPauseLevel,
  defaultEmotionLevel,
  voicePresets,
  chapters,
  canUndo,
  canRedo,
  undoCount,
  redoCount,
  isTauri = false,
  modelStatus = null,
  fullFidelity = false,
  onToggleFullFidelity,
  onGoSettings,
  onGenerateScriptCandidates,
  onGenerateSegmentVoice,
  onReanalyze,
  isAnalyzing = false,
  onUndo,
  onRedo,
  onToggleChapter,
  onChangeChapterSpeed,
  onApplyAllCuts,
  onRestoreAllChapters,
  onSplitAtTimeline,
  onTrimPreview,
  onTrimCommit,
  onReorderChapters,
  onMoveChapterStep,
  onUpdateChapterScript,
  onChangeDefaultVoice,
  onGoExport,
  onNotify,
}: WorkbenchPageProps) {
  const [title, setTitle] = React.useState(episodeTitle ?? `${categoryName} · 解说剪辑`)
  const [activeChapterId, setActiveChapterId] = React.useState(
    chapters.find((c) => c.status === 'keep')?.id ?? chapters[0]?.id ?? ''
  )
  const [narrationVolume, setNarrationVolume] = React.useState(82)
  const [originalVolume, setOriginalVolume] = React.useState(0)
  // RV-06 / docs/10: original audio MUST be muted by default (enabled only with explicit localSourceAudioApproved).
  const [originalMuted, setOriginalMuted] = React.useState(true)
  const [showSubtitles, setShowSubtitles] = React.useState(true)
  const [aspectRatio, setAspectRatio] = React.useState('source')
  const [addDialogOpen, setAddDialogOpen] = React.useState(false)
  const [addingMaterials, setAddingMaterials] = React.useState(false)
  const [deleteTarget, setDeleteTarget] = React.useState<DeleteMaterialTarget | null>(null)
  const [deleteCounts, setDeleteCounts] = React.useState<MaterialRelatedCounts | null>(null)
  const [loadingDeleteCounts, setLoadingDeleteCounts] = React.useState(false)
  const [deletingMaterial, setDeletingMaterial] = React.useState(false)
  const [deleteError, setDeleteError] = React.useState<string | null>(null)
  const trimSnapshotRef = React.useRef<WorkbenchChapter[] | null>(null)

  React.useEffect(() => {
    setTitle(episodeTitle ?? `${categoryName} · 解说剪辑`)
    trimSnapshotRef.current = null
    setActiveChapterId(chapters.find((c) => c.status === 'keep')?.id ?? chapters[0]?.id ?? '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [materialId])

  React.useEffect(() => {
    if (episodeTitle) setTitle(episodeTitle)
  }, [episodeTitle])

  const player = useTimelinePlayer({
    chapters,
    videoSrc,
    initialSourceDurationSec: sourceDurationSec,
    narrationVolume,
    originalVolume,
    originalMuted,
    fullFidelity,
    onActiveClipChange: (id) => setActiveChapterId(id),
  })

  React.useEffect(() => {
    if (!chapters.some((c) => c.id === activeChapterId)) {
      setActiveChapterId(chapters[0]?.id ?? '')
    }
  }, [chapters, activeChapterId])

  const edlTotals = React.useMemo(
    () => getEdlTotals(chapters, player.sourceDurationSec, fullFidelity),
    [chapters, player.sourceDurationSec, fullFidelity]
  )

  const activeChapter =
    chapters.find((c) => c.id === activeChapterId) ??
    player.keepClips[0]?.chapter ??
    chapters[0]

  const isPlayingRef = React.useRef(player.isPlaying)
  isPlayingRef.current = player.isPlaying

  const handleTogglePreview = React.useCallback(() => {
    const wasPlaying = isPlayingRef.current
    player.togglePlay()
    onNotify(
      wasPlaying ? '已暂停 EDL 预览播放' : '开始按 EDL 顺序播放（自动跳过已删除段）'
    )
  }, [onNotify, player.togglePlay])

  const handleToggleSubtitles = React.useCallback(() => {
    setShowSubtitles((s) => !s)
  }, [])

  const handleToggleOriginalMuted = React.useCallback(() => {
    setOriginalMuted((m) => !m)
  }, [])

  const handleSelectChapter = React.useCallback(
    (id: string) => {
      setActiveChapterId(id)
      player.jumpToChapter(id)
    },
    [player.jumpToChapter]
  )

  const handleSplitAtPlayhead = React.useCallback(() => {
    const res = onSplitAtTimeline(player.getTimelineSec())
    if (res.ok && res.newChapterId) {
      setActiveChapterId(res.newChapterId)
    }
    onNotify(res.message)
  }, [onNotify, onSplitAtTimeline, player.getTimelineSec])

  const handleSeek = React.useCallback(
    (sec: number) => {
      player.seekToTimeline(sec)
    },
    [player.seekToTimeline]
  )

  const handleTrimPreview = React.useCallback(
    (id: string, nextSrcIn: number, nextSrcOut: number) => {
      if (!trimSnapshotRef.current) {
        trimSnapshotRef.current = chapters
      }
      onTrimPreview(id, nextSrcIn, nextSrcOut, player.sourceDurationSec)
    },
    [chapters, onTrimPreview, player.sourceDurationSec]
  )

  const handleTrimCommit = React.useCallback(
    (id: string, nextSrcIn: number, nextSrcOut: number) => {
      const snapshot = trimSnapshotRef.current ?? chapters
      trimSnapshotRef.current = null
      onTrimCommit(snapshot, id, nextSrcIn, nextSrcOut, player.sourceDurationSec)
    },
    [chapters, onTrimCommit, player.sourceDurationSec]
  )

  const handleRequestDeleteMaterial = React.useCallback(
    async (entry: WorkbenchMaterialEntry) => {
      setDeleteTarget({
        id: entry.id,
        title: entry.title,
        statusLabel: entry.status.label,
        filePath: entry.filePath,
        isDemo: entry.isDemo,
      })
      setDeleteCounts(null)
      setDeleteError(null)
      if (!onGetMaterialRelatedCounts) return
      setLoadingDeleteCounts(true)
      try {
        const counts = await onGetMaterialRelatedCounts(entry.id)
        setDeleteCounts(counts)
      } finally {
        setLoadingDeleteCounts(false)
      }
    },
    [onGetMaterialRelatedCounts]
  )

  const handleConfirmDeleteMaterial = React.useCallback(
    async (opts: { materialId: string; deleteFiles: boolean; force: boolean }) => {
      if (!onDeleteMaterial) return
      setDeletingMaterial(true)
      setDeleteError(null)
      try {
        const ok = await onDeleteMaterial(opts)
        if (ok) {
          setDeleteTarget(null)
          setDeleteCounts(null)
        } else {
          setDeleteError('删除失败，请查看提示信息后重试')
        }
      } catch (err) {
        setDeleteError(err instanceof Error ? err.message : '删除失败')
      } finally {
        setDeletingMaterial(false)
      }
    },
    [onDeleteMaterial]
  )

  const handleConfirmAddMaterials = React.useCallback(
    async (ids: string[]) => {
      if (!onAddMaterials) return
      setAddingMaterials(true)
      try {
        await onAddMaterials(ids)
      } finally {
        setAddingMaterials(false)
      }
    },
    [onAddMaterials]
  )

  const resolvedPreviewSrc = videoSrc ? resolveMediaSrc(videoSrc) : ''
  const hasMaterial = Boolean(materialId)
  const isModelMissingError = Boolean(
    analyzeError && (analyzeError.includes('MODEL_MISSING') || analyzeError.includes('模型缺失') || analyzeError.includes('模型未就绪'))
  )

  return (
    <div className="mx-auto max-w-[1440px] min-w-0 space-y-3">
      <WorkbenchHeader
        title={title}
        projectName={projectName}
        styleLabel={categoryName}
        styleVersion={styleVersion}
        thumbnail={thumbnail || chapters[0]?.thumbnail}
        sourceTotalSec={edlTotals.sourceTotalSec}
        keptTotalSec={edlTotals.keptTotalSec}
        compressionRatio={edlTotals.compressionRatio}
        fullFidelity={fullFidelity}
        onToggleFullFidelity={onToggleFullFidelity}
        isPlaying={player.isPlaying}
        onTitleChange={setTitle}
        onTogglePreview={handleTogglePreview}
        onGoExport={onGoExport}
      />

      <WorkbenchMaterialBar
        entries={workbenchMaterials}
        addableCount={addablePoolMaterials.length}
        onSelectMaterial={(id) => {
          if (id === materialId) return
          player.pause()
          void onSelectMaterial?.(id)
        }}
        onOpenAddDialog={() => setAddDialogOpen(true)}
        onDeleteMaterial={(entry) => void handleRequestDeleteMaterial(entry)}
      />

      {fullFidelity && hasMaterial && chapters.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#8fd5c4] bg-[#edf9f4] px-4 py-2 text-xs text-[#0b6b5c]">
          <span>
            当前为<strong>完全保真模式</strong>：预览与导出将保留全部源画面（共{' '}
            {Math.round(edlTotals.sourceTotalSec)} 秒，临时忽略删减、裁边、重排与单段变速）。原有编辑方案已安全保留，关闭开关后立即恢复。
          </span>
          {onToggleFullFidelity && (
            <button
              type="button"
              onClick={() => onToggleFullFidelity(false)}
              className="cursor-pointer rounded-md border border-[#8fd5c4] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0b6b5c] hover:bg-[#e1f5ee]"
            >
              恢复剪辑方案
            </button>
          )}
        </div>
      )}

      {!hasMaterial ? (
        <Card className="flex flex-col items-center justify-center px-6 py-16 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#eaf8f3] text-[#0e9f8a]">
            <Sparkles className="h-6 w-6" />
          </div>
          <h2 className="text-base font-bold text-[#173342]">工作台当前没有选中的视频</h2>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#617981]">
            你可以从项目素材池中添加一个或多个已就绪的视频到工作台，或直接导入本地视频文件开始分析与解说制作。
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <Button onClick={() => setAddDialogOpen(true)}>
              <Plus className="h-4 w-4" />
              添加视频
            </Button>
            {onImportLocal && (
              <Button variant="outline" onClick={() => void onImportLocal()}>
                <Upload className="h-4 w-4" />
                导入本地视频
              </Button>
            )}
            {onGoPool && (
              <Button variant="outline" onClick={onGoPool}>
                <FolderOpen className="h-4 w-4" />
                去素材池
              </Button>
            )}
          </div>
        </Card>
      ) : isWorkbenchLoading ? (
        <Card className="flex items-center justify-center gap-3 px-6 py-20 text-sm text-[#46616e]">
          <Loader2 className="h-5 w-5 animate-spin text-[#0e9f8a]" />
          <span>正在加载「{episodeTitle ?? '视频'}」的剪辑片段与文案…</span>
        </Card>
      ) : workbenchLoadError ? (
        <Card className="flex flex-col items-center justify-center px-6 py-14 text-center">
          <AlertTriangle className="mb-2 h-8 w-8 text-[#cc3d3d]" />
          <p className="text-sm font-semibold text-[#173342]">加载工作台数据失败</p>
          <p className="mt-1 max-w-lg text-xs text-[#b33838]">{workbenchLoadError}</p>
          <Button
            size="sm"
            variant="outline"
            className="mt-4"
            onClick={() => materialId && void onSelectMaterial?.(materialId)}
          >
            重试加载
          </Button>
        </Card>
      ) : chapters.length === 0 ? (
        <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-12">
          <Card className="flex min-w-0 flex-col items-center justify-center overflow-hidden bg-[#0d1c24] p-2 lg:col-span-6">
            {resolvedPreviewSrc ? (
              <video
                key={resolvedPreviewSrc}
                src={resolvedPreviewSrc}
                controls
                playsInline
                preload="metadata"
                className="aspect-video max-h-[340px] w-full rounded-xl bg-black object-contain"
              />
            ) : (
              <div className="flex h-[260px] w-full items-center justify-center text-xs text-white/60">
                暂无可预览的本地视频文件
              </div>
            )}
          </Card>

          <Card className="flex min-w-0 flex-col justify-center gap-3 p-6 lg:col-span-6">
            <div className="flex items-center gap-2.5">
              <div
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                  isAnalyzing
                    ? 'bg-[#e8f4ff] text-[#2670d8]'
                    : analyzeError
                      ? 'bg-[#ffeaea] text-[#b33838]'
                      : 'bg-[#eaf8f3] text-[#0e9f8a]'
                }`}
              >
                {isAnalyzing ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : analyzeError ? (
                  <AlertTriangle className="h-5 w-5" />
                ) : (
                  <Sparkles className="h-5 w-5" />
                )}
              </div>
              <div className="min-w-0">
                <h2 className="truncate text-base font-bold text-[#173342]">
                  {isAnalyzing
                    ? '正在后台分析视频画面…'
                    : analyzeError
                      ? '画面分析未完成'
                      : '尚未生成剪辑分段'}
                </h2>
                <p className="text-xs text-[#617981]">
                  {isAnalyzing
                    ? '分析任务已在队列中执行，你可以先切换到上方其他视频继续编辑，完成后本视频状态会自动更新。'
                    : analyzeError
                      ? '你可以查看下方错误原因并重试，或切换到其他视频继续制作。'
                      : '运行画面分析后将自动切分镜头、生成删减建议与画面简述。'}
                </p>
              </div>
            </div>

            {isAnalyzing && (
              <div className="space-y-1.5 rounded-xl border border-[#d6e8fb] bg-[#f4f9ff] p-3">
                <div className="flex items-center justify-between text-xs font-medium text-[#2670d8] tabular-nums">
                  <span>画面分析进度</span>
                  <span>{analyzeProgress !== null && analyzeProgress > 0 ? `${analyzeProgress}%` : '排队中'}</span>
                </div>
                <Progress value={analyzeProgress ?? 12} />
              </div>
            )}

            {analyzeError && (
              <div className="rounded-xl border border-[#f2c6c6] bg-[#fff5f5] px-3.5 py-2.5 text-xs leading-relaxed text-[#b33838]">
                {analyzeError}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              {onReanalyze && (
                <Button
                  onClick={() => void onReanalyze()}
                  disabled={isAnalyzing || isDemoMedia}
                >
                  {isAnalyzing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="h-4 w-4" />
                  )}
                  {isAnalyzing ? '画面分析中…' : analyzeError ? '重试画面分析' : '开始画面分析'}
                </Button>
              )}
              {isModelMissingError && onGoSettings && (
                <Button variant="outline" onClick={onGoSettings}>
                  前往模型设置
                </Button>
              )}
              {addablePoolMaterials.length > 0 && (
                <Button variant="outline" onClick={() => setAddDialogOpen(true)}>
                  <Plus className="h-4 w-4" />
                  添加更多视频
                </Button>
              )}
            </div>

            {isDemoMedia && (
              <p className="text-[11px] text-[#9a5b00]">
                当前为演示示例素材，不能触发真实画面分析；请导入或添加真实视频后使用。
              </p>
            )}
          </Card>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-12">
            <ChaptersPanel
              chapters={chapters}
              activeChapterId={activeChapter?.id ?? ''}
              suggestedCount={edlTotals.suggestedCount}
              suggestedSavedSec={edlTotals.suggestedSavedSec}
              deletedCount={edlTotals.deletedCount}
              deletedSec={edlTotals.deletedSec}
              onSelectChapter={handleSelectChapter}
              onToggleChapter={onToggleChapter}
              onChangeChapterSpeed={onChangeChapterSpeed}
              onApplyAllCuts={onApplyAllCuts}
              onRestoreAll={onRestoreAllChapters}
              onAddChapter={handleSplitAtPlayhead}
            />

            <VideoPreviewStage
              videoRef={player.videoRef}
              videoBRef={player.videoBRef}
              activeVideoSlot={player.activeVideoSlot}
              narrationRef={player.narrationRef}
              narrationBRef={player.narrationBRef}
              videoSrc={videoSrc}
              isDemoMedia={isDemoMedia}
              subtitle={activeChapter?.scriptText ?? ''}
              sceneSummary={
                activeChapter?.sceneSummary ?? '请点击左侧分段以查看该段画面的简述信息。'
              }
              activeChapterTitle={activeChapter?.title ?? '未选中分段'}
              activeChapterRange={activeChapter?.range ?? '--:--'}
              isActiveChapterDeleted={activeChapter?.status === 'delete'}
              timelineClock={player.timelineClock}
              keptTotalSec={edlTotals.keptTotalSec}
              isPlaying={player.isPlaying}
              showSubtitles={showSubtitles}
              narrationVolume={narrationVolume}
              originalMuted={originalMuted}
              originalVolume={originalVolume}
              aspectRatio={aspectRatio}
              onTogglePlay={player.togglePlay}
              onToggleSubtitles={handleToggleSubtitles}
              onNarrationVolumeChange={setNarrationVolume}
              onToggleOriginalMuted={handleToggleOriginalMuted}
              onOriginalVolumeChange={setOriginalVolume}
              onAspectRatioChange={setAspectRatio}
            />

            <ScriptVoicePanel
              chapters={chapters}
              activeChapterId={activeChapter?.id ?? ''}
              activeSceneSummary={
                activeChapter?.sceneSummary ?? '请选择左侧删减建议分段查看画面简述。'
              }
              selectedVoiceId={defaultVoiceId}
              defaultVoiceSpeed={defaultVoiceSpeed}
              defaultPauseLevel={defaultPauseLevel}
              defaultEmotionLevel={defaultEmotionLevel}
              styleVersion={styleVersion}
              voicePresets={voicePresets}
              auditioningChapterId={player.auditioningChapterId}
              isTauri={isTauri}
              modelStatus={modelStatus}
              onGoSettings={onGoSettings}
              onSelectVoiceId={onChangeDefaultVoice}
              onSelectChapter={handleSelectChapter}
              onUpdateChapterScript={onUpdateChapterScript}
              onToggleChapter={onToggleChapter}
              onAuditionChapter={player.auditionChapterAudio}
              onGenerateScriptCandidates={onGenerateScriptCandidates}
              onGenerateSegmentVoice={onGenerateSegmentVoice}
              onNotify={onNotify}
            />
          </div>

          <MultiTrackTimeline
            chapters={chapters}
            keepClips={player.keepClips}
            activeChapterId={activeChapter?.id ?? ''}
            timelineClock={player.timelineClock}
            sourceTotalSec={edlTotals.sourceTotalSec}
            keptTotalSec={edlTotals.keptTotalSec}
            sourceDurationSec={player.sourceDurationSec}
            sourceAudioSrc={videoSrc}
            materialId={materialId}
            isTauri={isTauri}
            isDemoMedia={isDemoMedia}
            deletedCount={edlTotals.deletedCount}
            compressionRatio={edlTotals.compressionRatio}
            isPlaying={player.isPlaying}
            originalMuted={originalMuted}
            auditioningChapterId={player.auditioningChapterId}
            canUndo={canUndo}
            canRedo={canRedo}
            undoCount={undoCount}
            redoCount={redoCount}
            onUndo={onUndo}
            onRedo={onRedo}
            onSeek={handleSeek}
            onSelectChapter={handleSelectChapter}
            onToggleChapter={onToggleChapter}
            onSplitAtPlayhead={handleSplitAtPlayhead}
            onTrimPreview={handleTrimPreview}
            onTrimCommit={handleTrimCommit}
            onReorderChapters={onReorderChapters}
            onMoveChapterStep={onMoveChapterStep}
            onToggleOriginalMuted={handleToggleOriginalMuted}
            onAuditionChapter={player.auditionChapterAudio}
            onReanalyze={onReanalyze}
            isAnalyzing={isAnalyzing}
            onNotify={onNotify}
          />
        </>
      )}

      <AddToWorkbenchDialog
        open={addDialogOpen}
        candidates={addablePoolMaterials}
        submitting={addingMaterials}
        onOpenChange={setAddDialogOpen}
        onConfirmAdd={handleConfirmAddMaterials}
        onOpenSingle={async (id) => {
          player.pause()
          await onSelectMaterial?.(id)
        }}
        onImportLocal={onImportLocal}
        onGoPool={onGoPool}
      />

      <DeleteMaterialDialog
        target={deleteTarget}
        counts={deleteCounts}
        loadingCounts={loadingDeleteCounts}
        deleting={deletingMaterial}
        error={deleteError}
        onClose={() => {
          if (!deletingMaterial) {
            setDeleteTarget(null)
            setDeleteCounts(null)
            setDeleteError(null)
          }
        }}
        onConfirm={handleConfirmDeleteMaterial}
      />
    </div>
  )
}
