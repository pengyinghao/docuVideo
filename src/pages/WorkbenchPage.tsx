import * as React from 'react'
import { WorkbenchHeader } from '@/components/features/workbench/WorkbenchHeader'
import { ChaptersPanel } from '@/components/features/workbench/ChaptersPanel'
import { VideoPreviewStage } from '@/components/features/workbench/VideoPreviewStage'
import { ScriptVoicePanel } from '@/components/features/workbench/ScriptVoicePanel'
import { MultiTrackTimeline } from '@/components/features/workbench/MultiTrackTimeline'
import { useTimelinePlayer } from '@/hooks/useTimelinePlayer'
import { getEdlTotals } from '@/lib/edl'
import type { ModelStatusSummary, ScriptCandidatesResult, TaskRecord } from '@/lib/tauriBindings'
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
  const trimSnapshotRef = React.useRef<WorkbenchChapter[] | null>(null)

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

  return (
    <div className="mx-auto max-w-[1440px] space-y-3.5">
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

      {fullFidelity && (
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
    </div>
  )
}
