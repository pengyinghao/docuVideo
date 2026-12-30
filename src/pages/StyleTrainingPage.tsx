import * as React from 'react'
import {
  AlertTriangle,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  FileVideo,
  FolderOpen,
  History,
  Lightbulb,
  Loader2,
  Play,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from 'lucide-react'
import { Badge, Button, Card, Progress, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui'
import { ConfidenceRing, StyleRadarChart } from '@/components/charts'
import { PageBanner } from '@/components/shared/PageBanner'
import { MediaThumb } from '@/components/shared/MediaThumb'
import {
  DeleteMaterialDialog,
  type DeleteMaterialTarget,
} from '@/components/shared/DeleteMaterialDialog'
import { VideoPreviewModal } from '@/components/shared/VideoPreviewModal'
import { extractYoutubeVideoId, type VideoPreviewTarget } from '@/lib/videoPreview'
import { SimilarVideoFinderCard } from '@/components/features/assets/SimilarVideoFinderCard'
import { CreationHistoryPanel } from '@/components/features/assets/CreationHistoryPanel'
import { SourceInputCards } from '@/components/features/assets/SourceInputCards'
import { CandidateVideoCard } from '@/components/features/assets/CandidateVideoCard'
import { CrawlTaskList } from '@/components/features/assets/CrawlTaskList'
import {
  collectProjectSimilarSeeds,
  mapStyleProfileToRadar,
  NO_REAL_SEED_VIDEO_MSG,
  STYLE_STATUS_LABELS,
} from '@/lib/tauriMappers'
import type { StyleHubTab } from '@/lib/hashRoute'
import type {
  CreationHistoryRecord,
  MaterialRelatedCounts,
  SimilarSearchProgressEvent,
  SimilarSearchResult,
  StyleProfile,
  StyleProgressEvent,
} from '@/lib/tauriBindings'
import type {
  CandidateVideoItem,
  CategoryItem,
  CrawlTaskItem,
  ReferenceVideo,
  SimilarSeedItem,
} from '@/types/app'

interface StyleTrainingPageProps {
  projectName: string
  isTauri: boolean
  activeTab?: StyleHubTab
  onTabChange?: (tab: StyleHubTab) => void
  selectedVideoPaths: string[]
  referenceVideos: ReferenceVideo[]
  latestProfile: StyleProfile | null
  styleProfiles: StyleProfile[]
  isTraining: boolean
  trainingProgress: StyleProgressEvent | null
  trainingError: string | null
  trainingErrorCode?: string | null
  onPickReferenceVideos: () => Promise<void>
  onRemoveVideoPath: (path: string) => void
  onToggleVideo: (id: string, included: boolean) => void
  onStartTraining: (sampleText: string, overridePaths?: string[]) => Promise<void>
  onViewLatestResult: () => void
  onSelectHistoryProfile: (profile: StyleProfile) => void
  onGoSettings: () => void
  onApplyToProject: () => void
  // Merged Assets Hub props
  candidates: CandidateVideoItem[]
  similarCandidates?: CandidateVideoItem[]
  similarResult?: SimilarSearchResult | null
  similarProgress?: SimilarSearchProgressEvent | null
  isFindingSimilar?: boolean
  isUploadingSeed?: boolean
  similarError?: string | null
  similarErrorCode?: string | null
  localSeedPaths?: string[]
  hideCreatedVideos?: boolean
  creationHistory?: CreationHistoryRecord[]
  isLoadingHistory?: boolean
  onToggleHideCreated?: (enabled: boolean) => void | Promise<void>
  onRefreshHistory?: (search?: string) => void | Promise<void>
  onRemoveHistory?: (id: string) => void | Promise<void>
  onJumpToProject?: (projectId: string) => void
  crawlTasks: CrawlTaskItem[]
  categories?: CategoryItem[]
  isSearchingCandidates?: boolean
  isParsingUrl?: boolean
  candidateError?: string | null
  isDemoMode?: boolean
  onPickLocalSeeds?: () => void | Promise<string[] | void>
  onRemoveLocalSeed?: (filePath: string) => void
  onFindSimilar?: (params: {
    materialIds: string[]
    referencePaths: string[]
    limit: number
    queries: string[]
    hideCreated?: boolean
    useAutoProjectSeeds?: boolean
  }) => void | Promise<void>
  onCancelSimilar?: () => void | Promise<void>
  onResetSimilar?: () => void
  onRefreshCandidateDedup?: () => void
  onRetrySearch?: () => void
  onSearchKeyword: (keyword: string) => void | Promise<void>
  onParseUrl: (url: string) => void | Promise<void>
  onAddCandidateToPool: (candidateId: string) => void
  onStartPoolCrawl: (id: string) => void
  onRetryCrawl: (id: string) => void
  onSendToWorkbench: (task: CrawlTaskItem) => void
  onManualUpload: (id: string) => void
  onImportLocal?: (categoryId?: string) => void | Promise<void>
  onDiscardTask: (id: string) => void
  onRestoreTask: (id: string) => void
  onGetMaterialRelatedCounts?: (materialId: string) => Promise<MaterialRelatedCounts | null>
  onDeleteMaterial?: (opts: {
    materialId: string
    deleteFiles: boolean
    force: boolean
  }) => Promise<boolean>
  onChangeCollection: (id: string, collection: string, categoryId?: string) => void
  onNotify: (msg: string) => void
}

const MAX_STYLE_VIDEOS = 50

function engineBadgeLabel(engine: string): string {
  if (engine.includes('faster-whisper')) return '启发式 + faster-whisper ASR'
  return 'FFmpeg 离线启发式'
}

const STATUS_LABEL_MAP: Record<CrawlTaskItem['status'], string> = {
  candidate: '候选',
  queued: '排队中',
  crawling: '抓取中',
  'waiting-upload': '待上传',
  ready: '已就绪',
  used: '已使用',
  discarded: '已废弃',
  failed: '失败',
}

export function StyleTrainingPage({
  projectName,
  isTauri,
  activeTab: controlledTab,
  onTabChange,
  selectedVideoPaths,
  referenceVideos,
  latestProfile,
  styleProfiles,
  isTraining,
  trainingProgress,
  trainingError,
  trainingErrorCode,
  onPickReferenceVideos,
  onRemoveVideoPath,
  onToggleVideo,
  onStartTraining,
  onViewLatestResult,
  onSelectHistoryProfile,
  onGoSettings,
  onApplyToProject: _onApplyToProject,
  // Merged Assets props
  candidates,
  similarCandidates = [],
  similarResult = null,
  similarProgress = null,
  isFindingSimilar = false,
  isUploadingSeed = false,
  similarError = null,
  similarErrorCode = null,
  localSeedPaths = [],
  hideCreatedVideos = true,
  creationHistory = [],
  isLoadingHistory = false,
  onToggleHideCreated,
  onRefreshHistory,
  onRemoveHistory,
  onJumpToProject,
  crawlTasks,
  categories = [],
  isSearchingCandidates = false,
  isParsingUrl = false,
  candidateError = null,
  isDemoMode = false,
  onPickLocalSeeds,
  onRemoveLocalSeed,
  onFindSimilar,
  onCancelSimilar,
  onResetSimilar,
  onRefreshCandidateDedup,
  onRetrySearch,
  onSearchKeyword,
  onParseUrl,
  onAddCandidateToPool,
  onStartPoolCrawl,
  onRetryCrawl,
  onSendToWorkbench,
  onManualUpload,
  onImportLocal,
  onDiscardTask,
  onRestoreTask,
  onGetMaterialRelatedCounts,
  onDeleteMaterial,
  onChangeCollection,
  onNotify,
}: StyleTrainingPageProps) {
  const [internalTab, setInternalTab] = React.useState<StyleHubTab>(controlledTab ?? 'videos')
  const tab = controlledTab ?? internalTab
  const setTab = (next: StyleHubTab) => {
    setInternalTab(next)
    onTabChange?.(next)
  }

  const [sampleText, setSampleText] = React.useState('')
  const [showHistoryPanel, setShowHistoryPanel] = React.useState(false)
  const [showStyleHistory, setShowStyleHistory] = React.useState(false)
  const [styleExcludedPaths, setStyleExcludedPaths] = React.useState<string[]>([])
  const lastSearchOptsRef = React.useRef<{
    limit: number
    queries: string[]
    excludedKeys?: string[]
  }>({
    limit: 10,
    queries: [],
  })

  // Shared delete confirmation state (works from Project Videos, Similar Finder, and Asset Pool)
  const [deleteTarget, setDeleteTarget] = React.useState<DeleteMaterialTarget | null>(null)
  const [deleteCounts, setDeleteCounts] = React.useState<MaterialRelatedCounts | null>(null)
  const [loadingCounts, setLoadingCounts] = React.useState(false)
  const [deletingMaterial, setDeletingMaterial] = React.useState(false)
  const [deleteError, setDeleteError] = React.useState<string | null>(null)
  const [previewTarget, setPreviewTarget] = React.useState<VideoPreviewTarget | null>(null)

  const handlePreviewSeed = React.useCallback((seed: SimilarSeedItem) => {
    setPreviewTarget({
      kind: 'local',
      title: seed.label,
      filePath: seed.filePath,
      durationLabel: seed.duration,
      thumbnail: seed.thumbnail,
      subtitle: seed.statusLabel,
      isDemo: seed.isDemo,
    })
  }, [])

  const handlePreviewTask = React.useCallback((task: CrawlTaskItem) => {
    setPreviewTarget({
      kind: 'local',
      title: task.title,
      filePath: task.filePath,
      durationLabel: task.duration,
      thumbnail: task.thumbnail,
      subtitle: task.subtitle,
      isDemo: task.isDemo,
    })
  }, [])

  const handlePreviewCandidate = React.useCallback((candidate: CandidateVideoItem) => {
    setPreviewTarget({
      kind: 'youtube',
      title: candidate.title,
      videoId: extractYoutubeVideoId(candidate.sourceUrl, candidate.id),
      sourceUrl: candidate.sourceUrl,
      durationLabel: candidate.duration,
      thumbnail: candidate.thumbnail,
      subtitle: candidate.channel,
    })
  }, [])

  const openDeleteDialog = React.useCallback(
    async (target: DeleteMaterialTarget) => {
      setDeleteTarget(target)
      setDeleteCounts(null)
      setDeleteError(null)
      if (isTauri && onGetMaterialRelatedCounts) {
        setLoadingCounts(true)
        try {
          const info = await onGetMaterialRelatedCounts(target.id)
          setDeleteCounts(info)
        } catch {
          setDeleteCounts(null)
        } finally {
          setLoadingCounts(false)
        }
      }
    },
    [isTauri, onGetMaterialRelatedCounts]
  )

  const handleConfirmDelete = async (opts: {
    materialId: string
    deleteFiles: boolean
    force: boolean
  }) => {
    if (!onDeleteMaterial) return
    setDeletingMaterial(true)
    setDeleteError(null)
    try {
      const ok = await onDeleteMaterial(opts)
      if (ok) {
        setDeleteTarget(null)
      } else {
        setDeleteError('删除未完成，请检查素材状态或重试')
      }
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : '删除失败')
    } finally {
      setDeletingMaterial(false)
    }
  }

  // Split source materials (YouTube pool, editable) from reference materials (local uploads, training only)
  const poolTasks = React.useMemo(
    () =>
      crawlTasks.filter((t) => {
        if (t.role === 'reference') return false
        if (t.role === 'source') return true
        const url = (t.sourceUrl ?? '').trim().toLowerCase()
        return Boolean(url) && !url.startsWith('local://') && !t.isDemo
      }),
    [crawlTasks]
  )

  // Unified training reference videos list (ONLY `role === 'reference'`; shared by style training & similar discovery)
  const seeds = React.useMemo(
    () => collectProjectSimilarSeeds(crawlTasks, styleProfiles, [...selectedVideoPaths, ...localSeedPaths]),
    [crawlTasks, styleProfiles, selectedVideoPaths, localSeedPaths]
  )
  const usableSeeds = React.useMemo(() => seeds.filter((s) => !s.disabled), [seeds])

  // Clean up excluded paths when videos are removed
  React.useEffect(() => {
    const validPaths = new Set(usableSeeds.map((s) => s.filePath))
    setStyleExcludedPaths((prev) => prev.filter((p) => validPaths.has(p)))
  }, [usableSeeds])

  const selectedStylePaths = React.useMemo(() => {
    const excluded = new Set(styleExcludedPaths)
    return usableSeeds
      .filter((s) => !excluded.has(s.filePath))
      .slice(0, MAX_STYLE_VIDEOS)
      .map((s) => s.filePath)
  }, [usableSeeds, styleExcludedPaths])

  const toggleStylePath = (filePath: string) => {
    setStyleExcludedPaths((prev) =>
      prev.includes(filePath) ? prev.filter((p) => p !== filePath) : [...prev, filePath]
    )
  }

  const activeStyleProfile = React.useMemo(
    () => styleProfiles.find((p) => p.status === 'published') ?? styleProfiles[0] ?? latestProfile,
    [styleProfiles, latestProfile]
  )
  const archivedStyleProfiles = React.useMemo(
    () =>
      styleProfiles
        .filter((p) => p.id !== activeStyleProfile?.id)
        .sort((a, b) => b.version - a.version),
    [styleProfiles, activeStyleProfile?.id]
  )

  const previousProfile = React.useMemo(() => {
    if (!activeStyleProfile) return null
    return styleProfiles.find((p) => p.version < activeStyleProfile.version) ?? null
  }, [activeStyleProfile, styleProfiles])

  const radarData = React.useMemo(() => {
    if (!activeStyleProfile) return null
    return mapStyleProfileToRadar(activeStyleProfile, previousProfile)
  }, [activeStyleProfile, previousProfile])

  const confidencePct = activeStyleProfile
    ? Math.round(Math.max(0, Math.min(1, activeStyleProfile.confidence)) * 100)
    : 0

  const canStartTraining = isTauri
    ? selectedStylePaths.length > 0 && !isTraining
    : referenceVideos.some((v) => v.included) && !isTraining

  const handleRunSimilarSearch = (opts: {
    limit: number
    queries: string[]
    excludedKeys?: string[]
    hideCreated?: boolean
  }) => {
    lastSearchOptsRef.current = {
      limit: opts.limit,
      queries: opts.queries,
      excludedKeys: opts.excludedKeys,
    }
    const excludedSet = new Set(opts.excludedKeys ?? [])
    const active = usableSeeds.filter((s) => !excludedSet.has(s.key))
    if (active.length === 0) {
      onNotify(NO_REAL_SEED_VIDEO_MSG)
      return
    }
    const hasManualExclusions = excludedSet.size > 0
    const materialIds = hasManualExclusions
      ? active.filter((s) => s.source === 'material' && s.materialId).map((s) => s.materialId as string)
      : []
    const referencePaths = hasManualExclusions
      ? active.filter((s) => s.source !== 'material').map((s) => s.filePath)
      : []
    if (onFindSimilar) {
      void onFindSimilar({
        materialIds,
        referencePaths,
        limit: opts.limit,
        queries: opts.queries,
        useAutoProjectSeeds: !hasManualExclusions,
        ...(opts.hideCreated !== undefined ? { hideCreated: opts.hideCreated } : {}),
      })
    }
  }

  const handleRetrySimilar = () => {
    handleRunSimilarSearch(lastSearchOptsRef.current)
  }

  const handleDeleteFromSeed = (seed: SimilarSeedItem) => {
    if (seed.materialId) {
      void openDeleteDialog({
        id: seed.materialId,
        title: seed.label,
        statusLabel: seed.statusLabel,
        filePath: seed.filePath,
        isDemo: seed.isDemo,
      })
    }
  }

  const handleDeleteFromCrawlTask = (task: CrawlTaskItem) => {
    void openDeleteDialog({
      id: task.id,
      title: task.title,
      statusLabel: STATUS_LABEL_MAP[task.status] ?? task.status,
      filePath: task.filePath,
      isDemo: task.isDemo,
    })
  }

  const handleImportProjectVideos = async () => {
    if (onPickLocalSeeds) {
      await onPickLocalSeeds()
      return
    }
    await onPickReferenceVideos()
  }

  return (
    <div className="mx-auto max-w-[1440px] space-y-5">
      <PageBanner className="justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-[28px] font-bold tracking-tight text-[#173342]">
              {projectName} <span className="mx-1.5 font-normal text-[#8aa3ad]">|</span> 风格训练
            </h1>
            {activeStyleProfile ? (
              <>
                <Badge variant="default" className="text-xs tabular-nums">
                  v{activeStyleProfile.version}
                </Badge>
                <Badge variant="default" className="text-xs">
                  {STYLE_STATUS_LABELS.published}
                </Badge>
              </>
            ) : (
              <Badge variant="neutral" className="text-xs">
                尚未训练
              </Badge>
            )}
            <Badge variant="neutral" className="text-xs tabular-nums">
              训练参考视频 {usableSeeds.length} 条
            </Badge>
          </div>
          <p className="mt-1.5 text-sm text-[#5a7280]">
            你上传的参考视频只用于风格训练与相似推荐（不会进入剪辑工作台）；从 YouTube 发现并抓取的素材池视频才可进入工作台剪辑
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleImportProjectVideos()}
            disabled={isTraining || isUploadingSeed}
          >
            {isUploadingSeed ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            {isUploadingSeed ? '导入中…' : '上传训练参考视频'}
          </Button>
          {activeStyleProfile && (
            <Button variant="outline" size="sm" onClick={onViewLatestResult}>
              查看当前生效风格 (v{activeStyleProfile.version})
            </Button>
          )}
        </div>
      </PageBanner>

      <Tabs
        value={tab}
        onValueChange={(v) => setTab((v as StyleHubTab) || 'videos')}
        className="space-y-4"
      >
        <TabsList className="w-fit flex-wrap gap-1.5">
          <TabsTrigger value="videos" className="h-[44px] px-5 text-[14px]">
            <FileVideo className="h-4 w-4" />
            训练参考视频
            <Badge variant="default" className="ml-1 px-2 py-0.5 text-xs tabular-nums">
              {usableSeeds.length}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="discover" className="h-[44px] px-5 text-[14px]">
            <Sparkles className="h-4 w-4" />
            相似 YouTube 推荐
            <Badge variant="neutral" className="ml-1 px-2 py-0.5 text-xs tabular-nums">
              {similarCandidates.length}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="pool" className="h-[44px] px-5 text-[14px]">
            <FolderOpen className="h-4 w-4" />
            素材池
            <Badge variant="neutral" className="ml-1 px-2 py-0.5 text-xs tabular-nums">
              {poolTasks.length}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="manual" className="h-[44px] px-5 text-[14px]">
            <Search className="h-4 w-4" />
            手动搜索/链接
            <Badge variant="neutral" className="ml-1 px-2 py-0.5 text-xs tabular-nums">
              {candidates.length}
            </Badge>
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Unified Project Videos + Style Training */}
        <TabsContent value="videos" className="space-y-5">
          {trainingError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#f2c6c6] bg-[#fff5f5] px-4 py-3 text-xs text-[#b33838]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{trainingError}</span>
              </div>
              {trainingErrorCode === 'MODEL_MISSING' && (
                <Button size="sm" onClick={onGoSettings}>
                  <Download className="h-3.5 w-3.5" />
                  前往下载模型
                </Button>
              )}
            </div>
          )}

          {isTraining && (
            <Card className="space-y-2 border-[#b7e2d4] bg-[#f4fbf8] p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-[#173342]">
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin text-[#0a7c6b]" />
                  {trainingProgress?.message || '正在分析项目视频风格特征…'}
                </span>
                <span className="tabular-nums text-[#085e51]">
                  {trainingProgress?.progress ?? 5}%
                </span>
              </div>
              <Progress value={trainingProgress?.progress ?? 5} trackClassName="h-2" />
            </Card>
          )}

          {/* Unified Project Video Library */}
          <Card className="p-5">
            <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <FileVideo className="h-4 w-4 text-[#0a7c6b]" />
                  <h2 className="text-base font-bold text-[#173342]">训练参考视频（仅训练与推荐）</h2>
                  <Badge variant="default" className="text-[11px] tabular-nums">
                    将分析 {isTauri ? `${selectedStylePaths.length}/${Math.min(usableSeeds.length, MAX_STYLE_VIDEOS)}` : referenceVideos.length} 条用于风格训练
                  </Badge>
                </div>
                <p className="text-xs text-[#617981]">
                  你上传的参考视频只用于风格训练与相似推荐，不会进入剪辑工作台。默认仅推荐外语视频（自动排除中文频道/标题）。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {usableSeeds.length > 0 && styleExcludedPaths.length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setStyleExcludedPaths([])}
                  >
                    恢复全选
                  </Button>
                )}
                {usableSeeds.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setTab('discover')}
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[#0a7c6b]" />
                    去发现相似 YouTube
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleImportProjectVideos()}
                  disabled={isTraining || isUploadingSeed}
                >
                  {isUploadingSeed ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  导入本地视频
                </Button>
              </div>
            </div>

            {isTauri ? (
              usableSeeds.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-[#cde2d8] bg-[#f8fcfa] px-4 py-10 text-center">
                  <FileVideo className="h-8 w-8 text-[#8fb4a7]" />
                  <div className="text-sm font-semibold text-[#173342]">暂无训练参考视频</div>
                  <p className="max-w-md text-xs text-[#617981]">
                    上传本地参考视频后仅用于风格分析与相似外语 YouTube 推荐，不会进入剪辑工作台；如需剪辑素材，请在「相似推荐 / 手动搜索」中选择 YouTube 视频加入素材池。
                  </p>
                </div>
              ) : (
                <div className="grid max-h-[300px] grid-cols-1 gap-2.5 overflow-y-auto pr-1 md:grid-cols-2 xl:grid-cols-3">
                  {usableSeeds.map((seed) => {
                    const isChecked = !styleExcludedPaths.includes(seed.filePath)
                    return (
                      <div
                        key={seed.key}
                        className={`flex items-center gap-2.5 rounded-xl border p-2.5 transition-colors ${
                          isChecked
                            ? 'border-[#9ed5c3] bg-[#f2fbf7]'
                            : 'border-[#e3efe9] bg-[#fbfefd] opacity-75'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleStylePath(seed.filePath)}
                          aria-label={isChecked ? `取消勾选 ${seed.label}` : `勾选 ${seed.label}`}
                          className="inline-flex h-[36px] w-[36px] shrink-0 cursor-pointer items-center justify-center rounded-lg text-[#0a7c6b]"
                        >
                          {isChecked ? (
                            <CheckSquare className="h-4 w-4" />
                          ) : (
                            <Square className="h-4 w-4 text-[#9ab1aa]" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => handlePreviewSeed(seed)}
                          aria-label={`播放 ${seed.label}`}
                          title="点击预览播放"
                          className="group relative h-12 w-20 shrink-0 cursor-pointer overflow-hidden rounded-lg bg-[#162730]"
                        >
                          <MediaThumb
                            src={seed.thumbnail}
                            alt={seed.label}
                            className="h-full w-full object-cover"
                            placeholderClassName="from-[#1b333f] to-[#12242d] text-white/45"
                            iconClassName="h-4 w-4"
                          />
                          <span className="absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 transition-opacity group-hover:opacity-100">
                            <Play className="h-4 w-4 fill-white text-white" />
                          </span>
                          {seed.duration && (
                            <span className="absolute bottom-0.5 right-0.5 rounded bg-black/75 px-1 py-0.5 text-[9px] font-semibold text-white tabular-nums">
                              {seed.duration}
                            </span>
                          )}
                        </button>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div
                            className="truncate text-xs font-semibold text-[#173342]"
                            title={seed.label}
                          >
                            {seed.label}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[#617981]">
                            {seed.duration && (
                              <span className="inline-flex items-center gap-0.5 tabular-nums">
                                <Clock className="h-2.5 w-2.5" />
                                {seed.duration}
                              </span>
                            )}
                            <span className="truncate text-[#7a929e]">
                              {seed.source === 'material' ? seed.statusLabel : '风格参考'}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          aria-label={`播放 ${seed.label}`}
                          title="预览播放"
                          onClick={() => handlePreviewSeed(seed)}
                          className="inline-flex h-[36px] w-[36px] shrink-0 cursor-pointer items-center justify-center rounded-lg text-[#617981] hover:bg-[#e5f5ef] hover:text-[#0a7c6b]"
                        >
                          <Play className="h-3.5 w-3.5 fill-current" />
                        </button>
                        {seed.materialId ? (
                          <button
                            type="button"
                            aria-label={`删除 ${seed.label}`}
                            title="删除此项目视频"
                            onClick={() => handleDeleteFromSeed(seed)}
                            disabled={isTraining}
                            className="inline-flex h-[36px] w-[36px] shrink-0 cursor-pointer items-center justify-center rounded-lg text-[#99aeb4] hover:bg-[#feeeee] hover:text-[#b33838]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            aria-label={`移除 ${seed.label}`}
                            title="从本次分析列表移除"
                            onClick={() => {
                              onRemoveVideoPath(seed.filePath)
                              onRemoveLocalSeed?.(seed.filePath)
                              setStyleExcludedPaths((prev) =>
                                prev.includes(seed.filePath) ? prev : [...prev, seed.filePath]
                              )
                            }}
                            disabled={isTraining}
                            className="inline-flex h-[36px] w-[36px] shrink-0 cursor-pointer items-center justify-center rounded-lg text-[#99aeb4] hover:bg-[#feeeee] hover:text-[#b33838]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              )
            ) : (
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                {referenceVideos.map((v) => (
                  <label
                    key={v.id}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[#e3efe9] bg-[#f9fdfb] px-3 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-[#173342]">{v.title}</div>
                      <div className="text-[10px] text-[#7a929e]">{v.duration}</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={v.included}
                      onChange={(e) => onToggleVideo(v.id, e.target.checked)}
                      className="h-5 w-5 accent-[#0a7c6b]"
                    />
                  </label>
                ))}
              </div>
            )}
          </Card>

          {/* Style Analysis Trigger + Radar + History */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Sample text + Action */}
            <Card className="flex flex-col justify-between p-5 lg:col-span-5">
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-base font-bold text-[#173342]">
                  <Sparkles className="h-4 w-4 text-[#0a7c6b]" />
                  <span>执行风格分析</span>
                </div>
                <p className="text-xs leading-relaxed text-[#5a7280]">
                  调用本机 sidecar `pipeline.style` 提取镜头节奏、口播速度与音频活跃度特征；分析完成后自动生效为当前项目唯一风格档案（旧版本自动归档），无需人工评分。
                </p>
                <div className="space-y-1.5 pt-1">
                  <label
                    htmlFor="style-sample-text"
                    className="text-xs font-semibold text-[#46616e]"
                  >
                    可选解说样本文本（仅统计句长，不会回传原文）
                  </label>
                  <textarea
                    id="style-sample-text"
                    value={sampleText}
                    onChange={(e) => setSampleText(e.target.value)}
                    maxLength={20000}
                    rows={4}
                    placeholder="粘贴 1 段代表性的解说文稿，可统计平均句长与字数..."
                    className="w-full rounded-xl border border-[#d6e7df] bg-white px-3 py-2 text-xs text-[#173342] outline-none focus:border-[#0a7c6b]"
                  />
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#edf5f1] pt-3.5">
                <span className="inline-flex items-center gap-1.5 text-[11px] text-[#617981]">
                  <Lightbulb className="h-3.5 w-3.5 text-[#0a7c6b]" />
                  默认分析已勾选项目视频（最多 {MAX_STYLE_VIDEOS} 条）
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    size="lg"
                    onClick={() => void onStartTraining(sampleText, selectedStylePaths)}
                    disabled={!canStartTraining}
                    className="min-w-[144px]"
                  >
                    {isTraining ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Play className="h-4 w-4 fill-current" />
                    )}
                    {isTraining ? '分析中...' : '开始风格分析'}
                  </Button>
                  <Button
                    variant="secondary"
                    size="lg"
                    onClick={onViewLatestResult}
                    disabled={!activeStyleProfile}
                  >
                    <Check className="h-4 w-4" />
                    查看生效档案
                  </Button>
                </div>
              </div>
            </Card>

            {/* Radar */}
            <Card className="flex flex-col p-5 lg:col-span-4">
              <div className="mb-2 flex items-center justify-between">
                <div className="flex items-center gap-2 text-base font-bold text-[#173342]">
                  <Sparkles className="h-4 w-4 text-[#0a7c6b]" />
                  <span>风格维度雷达</span>
                </div>
                {latestProfile && (
                  <Badge variant="info" className="text-[10px]">
                    {engineBadgeLabel(latestProfile.engine)}
                  </Badge>
                )}
              </div>

              {radarData ? (
                <>
                  <div className="my-2 flex flex-1 items-center justify-center">
                    <StyleRadarChart data={radarData} />
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2 border-t border-[#edf5f1] pt-3 text-xs">
                    {radarData.map((d) => (
                      <div
                        key={d.label}
                        className="flex items-center justify-between rounded-lg bg-[#f6fcf9] px-2.5 py-1.5"
                      >
                        <span className="text-[#5a7280]">{d.label}</span>
                        <span className="font-semibold text-[#173342] tabular-nums">
                          {d.available ? `${d.current} 分` : '缺失'}
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[#cde2d8] bg-[#f8fcfa] px-4 py-10 text-center">
                  <Sparkles className="h-7 w-7 text-[#8fb4a7]" />
                  <div className="text-sm font-semibold text-[#173342]">暂无风格分析档案</div>
                  <p className="text-xs text-[#617981]">点击「开始风格分析」后展示真实维度得分。</p>
                </div>
              )}
            </Card>

            {/* Confidence & Active Profile */}
            <Card className="flex flex-col justify-between p-5 lg:col-span-3">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-base font-bold text-[#173342]">当前生效档案</div>
                  {activeStyleProfile && (
                    <Badge variant="default" className="text-[10px]">
                      {STYLE_STATUS_LABELS.published}
                    </Badge>
                  )}
                </div>
                {activeStyleProfile ? (
                  <div className="flex items-center justify-around rounded-2xl bg-[#f6fcf9] px-3 py-4">
                    <ConfidenceRing value={confidencePct} size={92} />
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-[#617981]">版本</div>
                      <div className="text-2xl font-bold tracking-tight text-[#173342]">
                        v{activeStyleProfile.version}
                      </div>
                      <div className="text-[11px] text-[#5a7280]">
                        {activeStyleProfile.sourceVideos.length} 条样本
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-2xl bg-[#f6fcf9] p-4 text-center text-xs text-[#617981]">
                    暂无已训练版本
                  </div>
                )}
              </div>

              {archivedStyleProfiles.length > 0 && (
                <div className="mt-4 space-y-2 border-t border-[#edf5f1] pt-3">
                  <button
                    type="button"
                    onClick={() => setShowStyleHistory((v) => !v)}
                    className="flex min-h-[40px] w-full cursor-pointer items-center justify-between text-[13px] font-semibold text-[#46616e] hover:text-[#173342]"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <History className="h-3.5 w-3.5 text-[#0a7c6b]" />
                      历史版本（{archivedStyleProfiles.length}）
                    </span>
                    {showStyleHistory ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {showStyleHistory && (
                    <div className="max-h-36 space-y-1.5 overflow-y-auto pr-1 pt-1">
                      {archivedStyleProfiles.map((prof) => (
                        <button
                          key={prof.id}
                          type="button"
                          onClick={() => onSelectHistoryProfile(prof)}
                          className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-[#e3efe9] bg-[#f9fdfb] px-3 py-1.5 text-left text-xs transition-colors hover:border-[#b7dfd2]"
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-[#173342]">v{prof.version}</span>
                            <Badge variant="neutral" className="px-1.5 py-0 text-[9px]">
                              历史
                            </Badge>
                          </div>
                          <span className="font-mono text-[11px] font-semibold text-[#085e51] tabular-nums">
                            {Math.round(prof.confidence * 100)}%
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </Card>
          </div>
        </TabsContent>

        {/* Tab 2: Auto Similar YouTube Discovery */}
        <TabsContent value="discover" className="space-y-4">
          <SimilarVideoFinderCard
            seeds={seeds}
            isSearching={isFindingSimilar}
            isUploadingSeed={isUploadingSeed}
            progress={similarProgress}
            errorMessage={similarError}
            errorCode={similarErrorCode}
            hideCreatedVideos={hideCreatedVideos}
            createdHistoryCount={creationHistory.length}
            showHistoryPanel={showHistoryPanel}
            onToggleHideCreated={onToggleHideCreated}
            onToggleHistoryPanel={() => {
              const next = !showHistoryPanel
              setShowHistoryPanel(next)
              if (next) void onRefreshHistory?.()
            }}
            onPickLocalSeeds={handleImportProjectVideos}
            onDeleteSeed={handleDeleteFromSeed}
            onRemoveLocalSeed={onRemoveLocalSeed}
            onSearch={handleRunSimilarSearch}
            onCancel={onCancelSimilar ?? (() => {})}
            onRetry={handleRetrySimilar}
            onGoSettings={onGoSettings}
            onGoManualSearch={() => setTab('manual')}
            onGoPool={() => setTab('pool')}
            onGoManageVideos={() => setTab('videos')}
            onPreviewSeed={handlePreviewSeed}
          />
          {showHistoryPanel && (
            <CreationHistoryPanel
              records={creationHistory}
              loading={isLoadingHistory}
              onRemove={onRemoveHistory}
              onJumpProject={onJumpToProject}
              onCopy={(_text, label) => onNotify(`已复制${label}`)}
            />
          )}
          <CandidateVideoCard
            mode="similar"
            candidates={similarCandidates}
            similarResult={similarResult}
            loading={isFindingSimilar}
            errorMessage={null}
            onRetry={handleRetrySimilar}
            onResetSimilar={onResetSimilar}
            onShowCreatedCandidates={() => {
              void onToggleHideCreated?.(false)
              handleRunSimilarSearch({
                ...lastSearchOptsRef.current,
                hideCreated: false,
              })
            }}
            onRefresh={() => {
              onRefreshCandidateDedup?.()
              onNotify('已刷新推荐候选列表与去重状态')
            }}
            onAddToPool={onAddCandidateToPool}
            onSwitchToPool={() => setTab('pool')}
            onPreviewCandidate={handlePreviewCandidate}
          />
        </TabsContent>

        {/* Tab 3: Asset Pool (YouTube source videos ONLY) */}
        <TabsContent value="pool" className="space-y-4">
          <CrawlTaskList
            tasks={poolTasks}
            categories={categories}
            onStartCrawl={onStartPoolCrawl}
            onRetry={onRetryCrawl}
            onSendToWorkbench={onSendToWorkbench}
            onManualUpload={onManualUpload}
            onImportLocal={onImportLocal}
            onGoUploadReference={() => setTab('videos')}
            onDiscard={onDiscardTask}
            onRestore={onRestoreTask}
            onDelete={onDeleteMaterial ? handleDeleteFromCrawlTask : undefined}
            onChangeCollection={onChangeCollection}
            onPreviewTask={handlePreviewTask}
          />
        </TabsContent>

        {/* Tab 4: Manual Keyword Search / URL Parse */}
        <TabsContent value="manual" className="space-y-4">
          <SourceInputCards
            onSearchKeyword={onSearchKeyword}
            onParseUrl={onParseUrl}
            searching={isSearchingCandidates}
            parsing={isParsingUrl}
            isDemoMode={isDemoMode}
          />
          <CandidateVideoCard
            mode="manual"
            candidates={candidates}
            loading={isSearchingCandidates}
            errorMessage={candidateError}
            onRetry={onRetrySearch}
            onRefresh={() => {
              onRefreshCandidateDedup?.()
              onNotify('已刷新候选视频列表与去重状态')
            }}
            onAddToPool={onAddCandidateToPool}
            onSwitchToPool={() => setTab('pool')}
            onPreviewCandidate={handlePreviewCandidate}
          />
        </TabsContent>
      </Tabs>

      <DeleteMaterialDialog
        target={deleteTarget}
        counts={deleteCounts}
        loadingCounts={loadingCounts}
        deleting={deletingMaterial}
        error={deleteError}
        onClose={() => !deletingMaterial && setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
      />

      <VideoPreviewModal
        target={previewTarget}
        onClose={() => setPreviewTarget(null)}
        onNotify={onNotify}
      />
    </div>
  )
}
