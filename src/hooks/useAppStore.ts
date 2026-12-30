import * as React from 'react'
import { createDefaultSettings } from '@/lib/defaults'
import { formatHashRoute, parseHashRoute, type StyleHubTab } from '@/lib/hashRoute'
import {
  mapTimelineToSource,
  moveChapterByStep,
  recomputeEdl,
  reorderChaptersById,
  roundSec,
  splitChapterAtTimeline,
  trimChapterEdges,
  updateChapterSpeedById,
} from '@/lib/edl'
import { isTauriRuntime, tauriApi } from '@/lib/tauriBridge'
import {
  computeProjectSeedsSignature,
  shouldAutoTriggerSimilarSearch,
} from '@/lib/videoPreview'
import {
  createWorkbenchSwitchState,
  deriveAddablePoolMaterials,
  deriveWorkbenchMaterials,
  pickNextWorkbenchMaterialId,
  shouldAutoAnalyzeMaterial,
  type WorkbenchMaterialStats,
} from '@/lib/workbenchMaterials'
import type {
  AppInfo,
  BatchItem,
  BatchSummary,
  BudgetSummary,
  CliQuotasResponse,
  CreationHistoryRecord,
  DeviceInfo,
  ExportOptionsInput,
  ExportQualityReport,
  ExportRecord,
  Material,
  ModelCompareResult,
  ModelProgressEvent,
  ModelsDirInfo,
  ModelsListResponse,
  ModelStatusSummary,
  OnlineModelsResponse,
  PublishMetadataInput,
  RustAppSettings,
  ScriptLine,
  SidecarHealth,
  SidecarLogEvent,
  SidecarStatusInfo,
  SimilarSearchProgressEvent,
  SimilarSearchResult,
  StyleManualScores,
  StyleProfile,
  StyleProgressEvent,
  TaskRecord,
  UpdateEpisodeInput,
  UpdateExportMetadataInput,
  WorkbenchSummary,
} from '@/lib/tauriBindings'
import {
  collectProjectSimilarSeeds,
  extractCreatedHistoryFromError,
  formatAppError,
  formatHistoryStatusLabel,
  formatShortHistoryDate,
  isAppError,
  isModelMissingError,
  isSimilarSearchCancelledError,
  NO_REAL_SEED_VIDEO_MSG,
  REFERENCE_ONLY_MATERIAL_MSG,
  mapCategoryFromRust,
  mapChaptersToSnapshotInputs,
  mapEpisodeFromRust,
  mapMaterialFromRust,
  mapModelItemFromRust,
  mapProjectFromRust,
  mapScriptFromRust,
  mapSegmentsFromRust,
  mapSettingsFromRust,
  mapSettingsToRust,
  mapStyleProfileToRadar,
  mapTaskFromRust,
  mapVoicePresetFromRust,
  mapYoutubeCandidateToItem,
  parseClockDurationSec,
} from '@/lib/tauriMappers'
import type {
  AppSettings,
  BatchTaskItem,
  CandidateVideoItem,
  CategoryItem,
  CrawlTaskItem,
  EpisodeItem,
  LocalModelItem,
  PageId,
  ProjectAccount,
  ReferenceVideo,
  ToastNotice,
  VoiceoverSegment,
  VoicePresetItem,
  WorkbenchChapter,
  WorkbenchScriptLine,
} from '@/types/app'

const REWRITE_POOL = [
  '推开海风与浪花，这个夏天一定要去一次海边！',
  '金色沙滩、澄澈浪花，按下快门每一帧都在发光。',
  '把城市的喧嚣暂时留在身后，听一听潮汐最纯粹的声音。',
  '趁阳光正好，微风不燥，背上行囊立刻出发吧！',
]

export function useAppStore() {
  const isTauri = React.useMemo(() => isTauriRuntime(), [])
  const initialRoute = React.useMemo(
    () => (typeof window !== 'undefined' ? parseHashRoute(window.location.hash) : { page: 'categories' as PageId }),
    []
  )

  const [isBootstrapping, setIsBootstrapping] = React.useState(isTauri)
  const [bootstrapError, setBootstrapError] = React.useState<string | null>(null)
  const [isProjectLoading, setIsProjectLoading] = React.useState(false)
  const [projectError, setProjectError] = React.useState<string | null>(null)
  const [appInfo, setAppInfo] = React.useState<AppInfo | null>(null)
  const [deviceInfo, setDeviceInfo] = React.useState<DeviceInfo | null>(null)
  const [activeMaterialId, setActiveMaterialId] = React.useState<string | null>(
    initialRoute.materialId ?? null
  )
  const [materialsVersion, setMaterialsVersion] = React.useState(0)
  const [voicePresets, setVoicePresets] = React.useState<VoicePresetItem[]>([])
  const [exportsList, setExportsList] = React.useState<ExportRecord[]>([])
  const [budgetSummary, setBudgetSummary] = React.useState<BudgetSummary | null>(null)
  const [exportQuality, setExportQuality] = React.useState<ExportQualityReport | null>(null)
  const [sidecarStatus, setSidecarStatus] = React.useState<SidecarStatusInfo | null>(null)
  const [sidecarHealth, setSidecarHealth] = React.useState<SidecarHealth | null>(null)
  const [sidecarLogs, setSidecarLogs] = React.useState<SidecarLogEvent[]>([])

  // Real model lifecycle state (loaded from Rust `list_models` / `get_models_dir`)
  const [models, setModels] = React.useState<LocalModelItem[]>([])
  const [modelsDirInfo, setModelsDirInfo] = React.useState<ModelsDirInfo | null>(null)
  const [modelStatus, setModelStatus] = React.useState<ModelStatusSummary | null>(null)
  const [modelProgressMap, setModelProgressMap] = React.useState<Record<string, ModelProgressEvent>>({})
  const [sidecarAvailable, setSidecarAvailable] = React.useState<boolean>(false)
  const [modelsMessage, setModelsMessage] = React.useState<string | null>(null)
  const [modelsLoading, setModelsLoading] = React.useState<boolean>(false)
  const [downloadingAll, setDownloadingAll] = React.useState<boolean>(false)
  const [upgradingRecommended, setUpgradingRecommended] = React.useState<boolean>(false)
  const [recentlyInstalledModelIds, setRecentlyInstalledModelIds] = React.useState<string[]>([])
  const [onlineModels, setOnlineModels] = React.useState<OnlineModelsResponse | null>(null)
  const [onlineLoading, setOnlineLoading] = React.useState<boolean>(false)
  const [pullingTag, setPullingTag] = React.useState<string | null>(null)
  const [comparingModels, setComparingModels] = React.useState<boolean>(false)
  const [compareResult, setCompareResult] = React.useState<ModelCompareResult | null>(null)
  const [modelBannerDismissed, setModelBannerDismissed] = React.useState<boolean>(false)
  const demoDownloadTimersRef = React.useRef<Map<string, number>>(new Map())
  const modelsRef = React.useRef<LocalModelItem[]>(models)
  modelsRef.current = models

  const [activePage, setActivePageState] = React.useState<PageId>(initialRoute.page)
  const [styleHubTab, setStyleHubTab] = React.useState<StyleHubTab>(initialRoute.tab ?? 'videos')
  const [projects, setProjects] = React.useState<ProjectAccount[]>([])
  const [activeProjectId, setActiveProjectId] = React.useState<string>(
    initialRoute.projectId ?? ''
  )
  const [categories, setCategories] = React.useState<CategoryItem[]>([])
  const [activeCategoryId, setActiveCategoryId] = React.useState<string>(
    initialRoute.categoryId ?? ''
  )
  const [episodes, setEpisodes] = React.useState<EpisodeItem[]>([])
  const [activeEpisodeId, setActiveEpisodeId] = React.useState<string | null>(
    initialRoute.episodeId ?? null
  )
  const [referenceVideos, setReferenceVideos] = React.useState<ReferenceVideo[]>([])
  const [candidateVideos, setCandidateVideos] = React.useState<CandidateVideoItem[]>([])
  const [isSearchingCandidates, setIsSearchingCandidates] = React.useState(false)
  const [isParsingUrl, setIsParsingUrl] = React.useState(false)
  const [candidateError, setCandidateError] = React.useState<string | null>(null)
  const lastSearchQueryRef = React.useRef<string>('')

  // Find-similar YouTube discovery state (seed-driven primary discovery flow)
  const [similarResult, setSimilarResult] = React.useState<SimilarSearchResult | null>(null)
  const [similarCandidates, setSimilarCandidates] = React.useState<CandidateVideoItem[]>([])
  const [isFindingSimilar, setIsFindingSimilar] = React.useState(false)
  const [isUploadingSeed, setIsUploadingSeed] = React.useState(false)
  const [similarProgress, setSimilarProgress] = React.useState<SimilarSearchProgressEvent | null>(
    null
  )
  const [similarError, setSimilarError] = React.useState<string | null>(null)
  const [similarErrorCode, setSimilarErrorCode] = React.useState<string | null>(null)
  const [localSeedPaths, setLocalSeedPaths] = React.useState<string[]>([])
  const [creationHistory, setCreationHistory] = React.useState<CreationHistoryRecord[]>([])
  const [isLoadingHistory, setIsLoadingHistory] = React.useState(false)
  const [hideCreatedVideos, setHideCreatedVideos] = React.useState(true)
  const activeSimilarTaskIdRef = React.useRef<string | null>(null)
  const lastSimilarAttemptedSigRef = React.useRef<string | null>(null)
  const lastSimilarSucceededSigRef = React.useRef<string | null>(null)
  const pendingAutoSimilarRef = React.useRef<{ projectId: string; message?: string } | null>(null)
  const [autoSimilarTick, setAutoSimilarTick] = React.useState(0)

  // NEW-03 Style Training state
  const [selectedRefVideoPaths, setSelectedRefVideoPaths] = React.useState<string[]>([])
  const [styleProfiles, setStyleProfiles] = React.useState<StyleProfile[]>([])
  const [selectedStyleProfile, setSelectedStyleProfile] = React.useState<StyleProfile | null>(null)
  const [isStyleTraining, setIsStyleTraining] = React.useState(false)
  const [styleProgress, setStyleProgress] = React.useState<StyleProgressEvent | null>(null)
  const [styleError, setStyleError] = React.useState<string | null>(null)
  const [styleErrorCode, setStyleErrorCode] = React.useState<string | null>(null)
  const [crawlTasks, setCrawlTasks] = React.useState<CrawlTaskItem[]>([])
  const [chapters, setChapters] = React.useState<WorkbenchChapter[]>([])
  const [edlPast, setEdlPast] = React.useState<WorkbenchChapter[][]>([])
  const [edlFuture, setEdlFuture] = React.useState<WorkbenchChapter[][]>([])
  const chaptersRef = React.useRef(chapters)
  chaptersRef.current = chapters
  const [workbenchScripts, setWorkbenchScripts] = React.useState<WorkbenchScriptLine[]>([])
  const [workbenchStatsByMaterial, setWorkbenchStatsByMaterial] = React.useState<
    Record<string, WorkbenchMaterialStats>
  >({})
  const [isWorkbenchLoading, setIsWorkbenchLoading] = React.useState(false)
  const [workbenchLoadError, setWorkbenchLoadError] = React.useState<string | null>(null)
  const [workbenchAnalyzeErrorByMat, setWorkbenchAnalyzeErrorByMat] = React.useState<
    Record<string, string>
  >({})
  const [voiceSegments, setVoiceSegments] = React.useState<VoiceoverSegment[]>([])
  const [batchTasks, setBatchTasks] = React.useState<BatchTaskItem[]>([])
  const [batchItems, setBatchItems] = React.useState<BatchItem[]>([])
  const [batchSummary, setBatchSummary] = React.useState<BatchSummary | null>(null)
  const [settings, setSettings] = React.useState<AppSettings>(() => createDefaultSettings())
  const [cliQuotas, setCliQuotas] = React.useState<CliQuotasResponse | null>(null)
  const [quotasLoading, setQuotasLoading] = React.useState(false)
  const [toast, setToast] = React.useState<ToastNotice | null>(null)
  const routeRef = React.useRef(initialRoute)
  const applyingHashRef = React.useRef(false)

  // Raw Rust references for exact round-trip writes and state-machine lookups
  const rustSettingsRef = React.useRef<RustAppSettings | null>(null)
  const rustTasksRef = React.useRef<Map<string, TaskRecord>>(new Map())
  const rustMaterialsRef = React.useRef<Map<string, Material>>(new Map())
  const scriptIdBySegmentRef = React.useRef<Map<string, string>>(new Map())
  const scriptTimersRef = React.useRef<Map<string, number>>(new Map())
  const workbenchLoadSeqRef = React.useRef(0)
  const autoAnalyzedMaterialIdsRef = React.useRef<Set<string>>(new Set())
  const activeMaterialIdRef = React.useRef<string | null>(activeMaterialId)
  activeMaterialIdRef.current = activeMaterialId
  const activeProjectIdRef = React.useRef<string>(activeProjectId)
  activeProjectIdRef.current = activeProjectId
  const episodesRef = React.useRef<EpisodeItem[]>(episodes)
  episodesRef.current = episodes
  const settingsRef = React.useRef<AppSettings>(settings)
  settingsRef.current = settings
  const voicePresetsRef = React.useRef<VoicePresetItem[]>(voicePresets)
  voicePresetsRef.current = voicePresets

  const toastTimerRef = React.useRef<number | null>(null)
  const notify = React.useCallback(
    (
      message: string,
      tone: ToastNotice['tone'] = 'success',
      action?: { label: string; onAction: () => void }
    ) => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
      setToast({
        id: Date.now(),
        message,
        tone,
        actionLabel: action?.label,
        onAction: action?.onAction,
      })
      toastTimerRef.current = window.setTimeout(
        () => setToast(null),
        action ? 6500 : tone === 'error' ? 4500 : 2800
      )
    },
    []
  )

  const notifyError = React.useCallback(
    (err: unknown, context?: string) => {
      const msg = formatAppError(err, context)
      if (isModelMissingError(err)) {
        notify(msg, 'error', {
          label: '前往下载',
          onAction: () => setActivePageState('settings'),
        })
        return
      }
      notify(msg, 'error')
    },
    [notify]
  )

  const applyModelsResponse = React.useCallback((list: ModelsListResponse) => {
    const mapped = list.models.map(mapModelItemFromRust)
    modelsRef.current = mapped
    setModels(mapped)
    setSidecarAvailable(Boolean(list.sidecarAvailable))
    setModelsMessage(list.message ?? null)
    const installedGb =
      Math.round((list.totalInstalledBytes / 1_000_000_000) * 10) / 10
    setSettings((prev) => ({
      ...prev,
      modelsRoot: list.modelsRoot || prev.modelsRoot,
      localModels: mapped,
      modelCacheGb: installedGb,
    }))
  }, [])

  const refreshModels = React.useCallback(async () => {
    if (!isTauri) return
    setModelsLoading(true)
    try {
      const [dirRes, listRes, statusRes] = await Promise.allSettled([
        tauriApi.getModelsDir(),
        tauriApi.listModels(),
        tauriApi.getModelStatus(),
      ])
      if (dirRes.status === 'fulfilled') setModelsDirInfo(dirRes.value)
      if (listRes.status === 'fulfilled') applyModelsResponse(listRes.value)
      if (statusRes.status === 'fulfilled') setModelStatus(statusRes.value)
    } finally {
      setModelsLoading(false)
    }
  }, [applyModelsResponse, isTauri])

  const applyWorkbenchFromRust = React.useCallback(
    (summary: WorkbenchSummary, scripts?: ScriptLine[]) => {
      if (scripts) {
        const nextMap = new Map<string, string>()
        for (const s of scripts) {
          if (!nextMap.has(s.segmentId)) nextMap.set(s.segmentId, s.id)
        }
        scriptIdBySegmentRef.current = nextMap
        setWorkbenchScripts(scripts.map(mapScriptFromRust))
      }
      const existingScriptText = new Map<string, { text: string; originalityScore?: number; deAiFlags?: string[] }>()
      if (!scripts) {
        for (const ch of chaptersRef.current) {
          existingScriptText.set(ch.id, {
            text: ch.scriptText ?? '',
            originalityScore: ch.originalityScore,
            deAiFlags: ch.deAiFlags,
          })
        }
      }
      const mapped = mapSegmentsFromRust(summary.segments, scripts ?? []).map((ch) => {
        if (scripts) return ch
        const prev = existingScriptText.get(ch.id)
        if (!prev) return ch
        return {
          ...ch,
          scriptText: prev.text,
          originalityScore: prev.originalityScore ?? ch.originalityScore,
          deAiFlags: prev.deAiFlags ?? ch.deAiFlags,
        }
      })
      const computed = recomputeEdl(mapped)
      chaptersRef.current = computed
      setChapters(computed)
    },
    []
  )

  const recordWorkbenchStats = React.useCallback(
    (materialId: string, summary: WorkbenchSummary, scripts?: ScriptLine[]) => {
      const segmentsCount = summary.segments.length
      const keptCount = summary.segments.filter((s) => s.isKept && s.status === 'keep').length
      const voicedCount = summary.segments.filter((s) => Boolean(s.audioSrc && s.audioSrc.trim())).length
      setWorkbenchStatsByMaterial((prev) => {
        const prevEntry = prev[materialId]
        const scriptsCount = scripts ? scripts.length : (prevEntry?.scriptsCount ?? 0)
        if (
          prevEntry &&
          prevEntry.loaded &&
          prevEntry.segmentsCount === segmentsCount &&
          prevEntry.keptCount === keptCount &&
          prevEntry.voicedCount === voicedCount &&
          prevEntry.scriptsCount === scriptsCount
        ) {
          return prev
        }
        return {
          ...prev,
          [materialId]: {
            segmentsCount,
            keptCount,
            voicedCount,
            scriptsCount,
            loaded: true,
          },
        }
      })
    },
    []
  )

  const refreshWorkbenchMaterialStats = React.useCallback(
    async (materialId: string) => {
      if (!isTauri) return
      try {
        const [summary, scripts] = await Promise.all([
          tauriApi.listWorkbenchSegments(materialId),
          tauriApi.listScripts(materialId),
        ])
        recordWorkbenchStats(materialId, summary, scripts)
      } catch {
        // Non-blocking stats refresh
      }
    },
    [isTauri, recordWorkbenchStats]
  )

  const refreshAllWorkbenchStats = React.useCallback(
    async (materialsList: Material[]) => {
      if (!isTauri) return
      const targets = materialsList.filter((m) => m.status !== 'discarded')
      if (targets.length === 0) {
        setWorkbenchStatsByMaterial({})
        return
      }
      const results = await Promise.allSettled(
        targets.map(async (m) => {
          const [summary, scripts] = await Promise.all([
            tauriApi.listWorkbenchSegments(m.id),
            tauriApi.listScripts(m.id),
          ])
          return { id: m.id, summary, scripts }
        })
      )
      setWorkbenchStatsByMaterial((prev) => {
        const next: Record<string, WorkbenchMaterialStats> = { ...prev }
        for (const r of results) {
          if (r.status === 'fulfilled') {
            const { id, summary, scripts } = r.value
            next[id] = {
              segmentsCount: summary.segments.length,
              keptCount: summary.segments.filter((s) => s.isKept && s.status === 'keep').length,
              voicedCount: summary.segments.filter((s) => Boolean(s.audioSrc && s.audioSrc.trim())).length,
              scriptsCount: scripts.length,
              loaded: true,
            }
          }
        }
        return next
      })
    },
    [isTauri]
  )

  const loadWorkbenchForMaterial = React.useCallback(
    async (materialId: string, opts?: { resetBeforeLoad?: boolean }) => {
      const reqId = ++workbenchLoadSeqRef.current
      if (opts?.resetBeforeLoad) {
        const reset = createWorkbenchSwitchState(materialId)
        setActiveMaterialId(reset.activeMaterialId)
        activeMaterialIdRef.current = reset.activeMaterialId
        chaptersRef.current = reset.chapters
        setChapters(reset.chapters)
        setWorkbenchScripts(reset.workbenchScripts)
        setEdlPast(reset.edlPast)
        setEdlFuture(reset.edlFuture)
        setExportQuality(reset.exportQuality)
        setIsWorkbenchLoading(reset.isWorkbenchLoading)
        setWorkbenchLoadError(reset.workbenchLoadError)
        setMaterialsVersion((v) => v + 1)
      }
      try {
        const [summary, scripts] = await Promise.all([
          tauriApi.listWorkbenchSegments(materialId),
          tauriApi.listScripts(materialId),
        ])
        recordWorkbenchStats(materialId, summary, scripts)
        if (reqId !== workbenchLoadSeqRef.current) return
        setActiveMaterialId(materialId)
        activeMaterialIdRef.current = materialId
        setMaterialsVersion((v) => v + 1)
        applyWorkbenchFromRust(summary, scripts)
        setEdlPast([])
        setEdlFuture([])
        setWorkbenchLoadError(null)
        setIsWorkbenchLoading(false)
        void tauriApi
          .getExportQualityReport(materialId)
          .then((q) => {
            if (activeMaterialIdRef.current === materialId) setExportQuality(q)
          })
          .catch(() => {})
        // Lazily extract & cache real segment thumbnails for non-demo local videos (non-blocking)
        const mat = rustMaterialsRef.current.get(materialId)
        const isRealLocal = Boolean(mat?.filePath && !mat.filePath.startsWith('/demo/'))
        const needsThumbs = summary.segments.some(
          (seg) => !seg.thumbnail || seg.thumbnail.startsWith('/demo/')
        )
        if (isRealLocal && needsThumbs) {
          void tauriApi
            .ensureSegmentThumbnails(materialId)
            .then((updated) => {
              if (activeMaterialIdRef.current !== materialId) return
              const changed = updated.segments.some((seg, idx) => {
                const prev = summary.segments[idx]
                return !prev || prev.thumbnail !== seg.thumbnail
              })
              if (changed) {
                applyWorkbenchFromRust(updated)
              }
            })
            .catch(() => {
              // Non-blocking fallback to placeholder thumbnail
            })
        }
      } catch (err) {
        if (reqId === workbenchLoadSeqRef.current) {
          setIsWorkbenchLoading(false)
          setWorkbenchLoadError(formatAppError(err, '加载工作台数据失败'))
        }
        throw err
      }
    },
    [applyWorkbenchFromRust, recordWorkbenchStats]
  )

  const setActivePage = React.useCallback((page: PageId, tab?: StyleHubTab) => {
    if (page === 'assets') {
      setActivePageState('style-training')
      setStyleHubTab(tab ?? 'discover')
      return
    }
    setActivePageState(page)
    if (page === 'style-training' && tab) {
      setStyleHubTab(tab)
    }
  }, [])

  // Sync activePage/project/category/episode/material/tab with URL hash for deep links & refresh persistence
  React.useEffect(() => {
    if (typeof window === 'undefined' || applyingHashRef.current) {
      applyingHashRef.current = false
      return
    }
    const nextHash = formatHashRoute({
      page: activePage,
      projectId: activeProjectId || undefined,
      categoryId: activeCategoryId || undefined,
      episodeId: activeEpisodeId || undefined,
      materialId: activeMaterialId || undefined,
      ...(activePage === 'style-training' ? { tab: styleHubTab } : {}),
    })
    if (window.location.hash !== nextHash) {
      window.history.pushState(null, '', nextHash)
    }
  }, [activePage, activeProjectId, activeCategoryId, activeEpisodeId, activeMaterialId, styleHubTab])

  React.useEffect(() => {
    if (typeof window === 'undefined') return
    const onHashChange = () => {
      const parsed = parseHashRoute(window.location.hash)
      applyingHashRef.current = true
      setActivePageState(parsed.page)
      if (parsed.tab) setStyleHubTab(parsed.tab)
      if (parsed.projectId) setActiveProjectId(parsed.projectId)
      if (parsed.categoryId) setActiveCategoryId(parsed.categoryId)
      setActiveEpisodeId(parsed.episodeId ?? null)
      if (parsed.materialId && parsed.materialId !== activeMaterialIdRef.current) {
        if (isTauri && rustMaterialsRef.current.has(parsed.materialId)) {
          void loadWorkbenchForMaterial(parsed.materialId, { resetBeforeLoad: true }).catch(() => {})
        } else {
          setActiveMaterialId(parsed.materialId)
        }
      }
    }
    window.addEventListener('hashchange', onHashChange)
    window.addEventListener('popstate', onHashChange)
    return () => {
      window.removeEventListener('hashchange', onHashChange)
      window.removeEventListener('popstate', onHashChange)
    }
  }, [isTauri, loadWorkbenchForMaterial])

  const loadProjectScopedData = React.useCallback(
    async (projectId: string) => {
      setIsProjectLoading(true)
      setProjectError(null)
      const errors: string[] = []
      const [catsRes, epsRes, matsRes, tasksRes, exportsRes, stylesRes] = await Promise.allSettled([
        tauriApi.listCategories(projectId),
        tauriApi.listEpisodes(undefined, projectId),
        tauriApi.listMaterials(projectId),
        tauriApi.listTasks(projectId),
        tauriApi.listExports(projectId),
        tauriApi.listStyleProfiles(projectId),
      ])

      if (catsRes.status === 'fulfilled') {
        if (catsRes.value.length > 0) {
          const mappedCats = catsRes.value.map(mapCategoryFromRust)
          setCategories(mappedCats)
          setActiveCategoryId((prev) =>
            mappedCats.some((c) => c.id === prev) ? prev : mappedCats[0].id
          )
        } else {
          // Keep empty state honest for newly created projects
          setCategories([])
        }
      } else {
        const msg = formatAppError(catsRes.reason, '加载分类失败')
        errors.push(msg)
        notify(msg, 'error')
      }

      if (epsRes.status === 'fulfilled') {
        const mappedEps = epsRes.value.map(mapEpisodeFromRust)
        setEpisodes(mappedEps)
        setActiveEpisodeId((prev) =>
          prev && mappedEps.some((e) => e.id === prev) ? prev : (mappedEps[0]?.id ?? null)
        )
      } else {
        const msg = formatAppError(epsRes.reason, '加载集数列表失败')
        errors.push(msg)
        notify(msg, 'error')
      }

      if (matsRes.status === 'fulfilled') {
        const nextMap = new Map<string, Material>()
        for (const m of matsRes.value) nextMap.set(m.id, m)
        rustMaterialsRef.current = nextMap
        setMaterialsVersion((v) => v + 1)
        setCrawlTasks(matsRes.value.map(mapMaterialFromRust))

        const routeMat = routeRef.current.materialId
          ? matsRes.value.find((m) => m.id === routeRef.current.materialId)
          : undefined
        const preferredMat =
          routeMat ??
          matsRes.value.find((m) => m.status === 'used') ??
          matsRes.value.find((m) => m.id === 'mat-batie-27') ??
          matsRes.value.find((m) => m.status === 'ready') ??
          matsRes.value[0]
        if (preferredMat) {
          try {
            await loadWorkbenchForMaterial(preferredMat.id, { resetBeforeLoad: true })
          } catch (err) {
            const msg = formatAppError(err, '加载工作台片段失败')
            errors.push(msg)
            notify(msg, 'error')
          }
        } else {
          const reset = createWorkbenchSwitchState(null)
          setActiveMaterialId(reset.activeMaterialId)
          activeMaterialIdRef.current = reset.activeMaterialId
          chaptersRef.current = reset.chapters
          setChapters(reset.chapters)
          setWorkbenchScripts(reset.workbenchScripts)
          setEdlPast(reset.edlPast)
          setEdlFuture(reset.edlFuture)
          setExportQuality(reset.exportQuality)
          setIsWorkbenchLoading(false)
          setWorkbenchLoadError(null)
        }
        // Populate stats for all project materials in background so multi-video list & add dialog are accurate
        void refreshAllWorkbenchStats(matsRes.value)
      } else {
        const msg = formatAppError(matsRes.reason, '加载素材池失败')
        errors.push(msg)
        notify(msg, 'error')
      }

      if (tasksRes.status === 'fulfilled') {
        const nextTaskMap = new Map<string, TaskRecord>()
        for (const t of tasksRes.value) nextTaskMap.set(t.id, t)
        rustTasksRef.current = nextTaskMap
        setBatchTasks(tasksRes.value.map(mapTaskFromRust))
      } else {
        const msg = formatAppError(tasksRes.reason, '加载任务队列失败')
        errors.push(msg)
        notify(msg, 'error')
      }

      if (exportsRes.status === 'fulfilled') {
        setExportsList(exportsRes.value)
      } else {
        const msg = formatAppError(exportsRes.reason, '加载导出记录失败')
        errors.push(msg)
        notify(msg, 'error')
      }

      // Refresh real budget summary & batch items in background
      tauriApi
        .getBudgetSummary()
        .then((b) => setBudgetSummary(b))
        .catch(() => {})
      Promise.all([
        tauriApi.listBatchItems({ projectId }),
        tauriApi.getBatchSummary({ projectId }),
      ])
        .then(([items, sum]) => {
          setBatchItems(items)
          setBatchSummary(sum)
        })
        .catch(() => {})
        .catch(() => {})

      if (stylesRes.status === 'fulfilled') {
        setStyleProfiles(stylesRes.value)
        setSelectedStyleProfile(
          stylesRes.value.find((p) => p.status === 'published') ?? stylesRes.value[0] ?? null
        )
      } else {
        setStyleProfiles([])
        setSelectedStyleProfile(null)
      }

      if (errors.length > 0) {
        setProjectError(errors[0])
      }
      setIsProjectLoading(false)
    },
    [loadWorkbenchForMaterial, notify, refreshAllWorkbenchStats]
  )

  // Initial Tauri bootstrap + event subscriptions
  React.useEffect(() => {
    if (!isTauri) return

    let cancelled = false
    const unlisteners: Array<() => void> = []

    async function bootstrap() {
      setIsBootstrapping(true)
      setBootstrapError(null)
      try {
        const [
          infoRes,
          deviceRes,
          projectsRes,
          voicesRes,
          settingsRes,
          sidecarRes,
          modelsDirRes,
          modelsListRes,
          modelStatusRes,
          budgetSumRes,
        ] = await Promise.allSettled([
          tauriApi.getAppInfo(),
          tauriApi.detectDevice(),
          tauriApi.listProjects(),
          tauriApi.syncVoicePresets(),
          tauriApi.getSettings(),
          tauriApi.getSidecarStatus(),
          tauriApi.getModelsDir(),
          tauriApi.listModels(),
          tauriApi.getModelStatus(),
          tauriApi.getBudgetSummary(),
        ])

        if (cancelled) return

        if (budgetSumRes.status === 'fulfilled') {
          setBudgetSummary(budgetSumRes.value)
        }

        if (infoRes.status === 'fulfilled') {
          setAppInfo(infoRes.value)
        }

        if (modelsDirRes.status === 'fulfilled') {
          setModelsDirInfo(modelsDirRes.value)
        }
        if (modelsListRes.status === 'fulfilled') {
          applyModelsResponse(modelsListRes.value)
        }
        if (modelStatusRes.status === 'fulfilled') {
          setModelStatus(modelStatusRes.value)
        }

        let deviceLabel: string | undefined
        if (deviceRes.status === 'fulfilled') {
          const d = deviceRes.value
          setDeviceInfo(d)
          deviceLabel = `${d.cpuBrand || (d.isAppleSilicon ? 'Apple Silicon' : d.arch)} · ${d.totalMemoryGb.toFixed(0)} GB 统一内存 (${d.os} ${d.osVersion})`
        }

        let loadedVoices: VoicePresetItem[] = voicePresetsRef.current
        if (voicesRes.status === 'fulfilled' && voicesRes.value.length > 0) {
          loadedVoices = voicesRes.value.map(mapVoicePresetFromRust)
          setVoicePresets(loadedVoices)
          voicePresetsRef.current = loadedVoices
        }

        let isSidecarRunning = false
        if (sidecarRes.status === 'fulfilled') {
          setSidecarStatus(sidecarRes.value)
          isSidecarRunning = sidecarRes.value.state === 'running'
        }

        if (settingsRes.status === 'fulfilled') {
          rustSettingsRef.current = settingsRes.value
          setHideCreatedVideos(settingsRes.value.hideCreatedVideos ?? true)
          void refreshCreationHistory()
          setSettings((prev) =>
            mapSettingsFromRust(settingsRes.value, prev, {
              deviceProfile: deviceLabel,
              sidecarRunning: isSidecarRunning,
              voicePresets: loadedVoices,
            })
          )
        } else {
          notify(formatAppError(settingsRes.reason, '加载系统设置失败'), 'error')
        }

        if (projectsRes.status === 'fulfilled' && projectsRes.value.length > 0) {
          const mappedProjects = projectsRes.value.map(mapProjectFromRust)
          setProjects(mappedProjects)
          const routeProj = routeRef.current.projectId
            ? mappedProjects.find((p) => p.id === routeRef.current.projectId)
            : undefined
          const initialProj =
            routeProj ?? mappedProjects.find((p) => p.id === 'proj-batie') ?? mappedProjects[0]
          setActiveProjectId(initialProj.id)
          activeProjectIdRef.current = initialProj.id
          await loadProjectScopedData(initialProj.id)
        } else if (projectsRes.status === 'rejected') {
          const msg = formatAppError(projectsRes.reason, '连接本地数据库失败')
          setBootstrapError(msg)
          notify(msg, 'error')
        }
      } catch (err) {
        if (!cancelled) {
          const msg = formatAppError(err, '初始化桌面核心失败')
          setBootstrapError(msg)
          notify(msg, 'error')
        }
      } finally {
        if (!cancelled) setIsBootstrapping(false)
      }
    }

    async function subscribeEvents() {
      try {
        const unlistenTask = await tauriApi.onTaskProgress((evt) => {
          const prevRaw = rustTasksRef.current.get(evt.taskId)
          if (prevRaw) {
            const nextStage = evt.stage || prevRaw.stage
            const nextErrorMessage =
              evt.status === 'failed' ? (evt.message ?? prevRaw.errorMessage) : prevRaw.errorMessage
            const isTerminal =
              evt.status === 'completed' ||
              evt.status === 'failed' ||
              evt.status === 'cancelled'
            const changed =
              prevRaw.status !== evt.status ||
              prevRaw.stage !== nextStage ||
              prevRaw.progress !== evt.progress ||
              prevRaw.errorMessage !== nextErrorMessage
            if (!changed && !isTerminal) {
              return
            }
            if (changed) {
              const updatedRaw: TaskRecord = {
                ...prevRaw,
                status: evt.status,
                stage: nextStage,
                progress: evt.progress,
                errorMessage: nextErrorMessage,
              }
              rustTasksRef.current.set(evt.taskId, updatedRaw)
              setBatchTasks((prev) =>
                prev.map((item) => (item.id === evt.taskId ? mapTaskFromRust(updatedRaw) : item))
              )
            }
          } else {
            // Unknown task id (e.g., created by sidecar): refresh list from SQLite
            tauriApi
              .listTasks(activeProjectIdRef.current)
              .then((list) => {
                const map = new Map<string, TaskRecord>()
                for (const t of list) map.set(t.id, t)
                rustTasksRef.current = map
                setBatchTasks(list.map(mapTaskFromRust))
              })
              .catch(() => {})
          }
          if (
            evt.status === 'completed' ||
            evt.status === 'failed' ||
            evt.status === 'cancelled'
          ) {
            void tauriApi
              .getBudgetSummary()
              .then((b) => setBudgetSummary(b))
              .catch(() => {})
            void tauriApi
              .listProjects()
              .then((list) => setProjects(list.map(mapProjectFromRust)))
              .catch(() => {})
            if (activeProjectIdRef.current) {
              Promise.all([
                tauriApi.listBatchItems({ projectId: activeProjectIdRef.current }),
                tauriApi.getBatchSummary({ projectId: activeProjectIdRef.current }),
              ])
                .then(([items, sum]) => {
                  setBatchItems(items)
                  setBatchSummary(sum)
                })
                .catch(() => {})
            }
            const activeMatId = activeMaterialIdRef.current
            const taskMatId = prevRaw?.materialId ?? null
            const rawKind = prevRaw?.kind
            if (evt.status === 'completed') {
              if (
                rawKind === 'analyze' ||
                rawKind === 'suggest' ||
                rawKind === 'prune' ||
                rawKind === 'voice' ||
                rawKind === 'script'
              ) {
                if (taskMatId && taskMatId === activeMatId) {
                  setWorkbenchAnalyzeErrorByMat((prev) => {
                    if (!(taskMatId in prev)) return prev
                    const next = { ...prev }
                    delete next[taskMatId]
                    return next
                  })
                  void loadWorkbenchForMaterial(taskMatId).catch(() => {})
                } else if (taskMatId) {
                  // Background material completed: only refresh its list summary, NEVER switch focus!
                  void refreshWorkbenchMaterialStats(taskMatId)
                } else if (activeMatId) {
                  void loadWorkbenchForMaterial(activeMatId).catch(() => {})
                }
              }
              if (
                activeMatId &&
                (!taskMatId || taskMatId === activeMatId) &&
                (rawKind === 'voice' || rawKind === 'subtitle' || rawKind === 'export')
              ) {
                void tauriApi
                  .getExportQualityReport(activeMatId)
                  .then((q) => setExportQuality(q))
                  .catch(() => {})
              }
              if (rawKind === 'export' || rawKind === 'render') {
                void tauriApi
                  .listExports(activeProjectIdRef.current)
                  .then((list) => setExportsList(list))
                  .catch(() => {})
              }
            } else if (evt.status === 'failed' && rawKind === 'analyze' && taskMatId) {
              setWorkbenchAnalyzeErrorByMat((prev) => ({
                ...prev,
                [taskMatId]: evt.message || '画面分析任务执行失败，请检查模型或重试',
              }))
            }
          }
        })
        unlisteners.push(unlistenTask)
      } catch (err) {
        notify(formatAppError(err, '订阅任务进度事件失败'), 'warning')
      }

      try {
        let logBuffer: SidecarLogEvent[] = []
        let logFlushTimer: number | null = null
        const flushLogs = () => {
          logFlushTimer = null
          if (logBuffer.length === 0) return
          const batch = logBuffer
          logBuffer = []
          setSidecarLogs((prev) => {
            if (batch.length >= 100) return batch.slice(-100)
            const combined = prev.length + batch.length > 100 ? prev.slice(-(100 - batch.length)) : prev
            return [...combined, ...batch]
          })
        }
        const unlistenLog = await tauriApi.onSidecarLog((evt) => {
          logBuffer.push(evt)
          if (logBuffer.length > 100) {
            logBuffer = logBuffer.slice(-100)
          }
          if (logFlushTimer === null) {
            logFlushTimer = window.setTimeout(flushLogs, 200)
          }
        })
        unlisteners.push(() => {
          if (logFlushTimer !== null) {
            window.clearTimeout(logFlushTimer)
            logFlushTimer = null
          }
          unlistenLog()
        })
      } catch {
        // Non-fatal in environments without sidecar emitter
      }

      try {
        const unlistenModel = await tauriApi.onModelProgress((evt) => {
          setModelProgressMap((prev) => ({ ...prev, [evt.modelId]: evt }))
          setModels((prev) =>
            prev.map((m) =>
              m.id === evt.modelId
                ? {
                    ...m,
                    status: evt.status as LocalModelItem['status'],
                    progress: evt.progress,
                    stage: evt.message,
                    errorMessage: evt.error ?? undefined,
                    taskId: evt.taskId,
                  }
                : m
            )
          )
          if (
            evt.status === 'installed' ||
            evt.status === 'missing' ||
            evt.status === 'invalid' ||
            evt.status === 'failed' ||
            evt.status === 'cancelled'
          ) {
            if (evt.modelId.startsWith('ollama:')) {
              setPullingTag((prev) =>
                prev && `ollama:${prev}` === evt.modelId ? null : prev
              )
            }
            if (evt.status === 'installed') {
              notify(evt.message || '模型已安装并校验通过')
              if (evt.stage !== 'verify') {
                setRecentlyInstalledModelIds((prev) =>
                  prev.includes(evt.modelId) ? prev : [...prev, evt.modelId]
                )
              }
            } else if (evt.status === 'failed' || evt.status === 'invalid') {
              notify(evt.error || evt.message || '模型操作失败', 'error')
            }
            void refreshModels()
          }
        })
        unlisteners.push(unlistenModel)
      } catch {
        // Non-fatal if emitter unavailable
      }

      try {
        const unlistenStyle = await tauriApi.onStyleProgress((evt) => {
          setStyleProgress(evt)
        })
        unlisteners.push(unlistenStyle)
      } catch {
        // Non-fatal if emitter unavailable
      }

      try {
        const unlistenSimilar = await tauriApi.onSimilarSearchProgress((evt) => {
          if (
            !activeSimilarTaskIdRef.current ||
            evt.taskId === activeSimilarTaskIdRef.current
          ) {
            setSimilarProgress(evt)
          }
        })
        unlisteners.push(unlistenSimilar)
      } catch {
        // Non-fatal if emitter unavailable
      }
    }

    void bootstrap()
    void subscribeEvents()

    return () => {
      cancelled = true
      for (const un of unlisteners) un()
      for (const timer of scriptTimersRef.current.values()) window.clearTimeout(timer)
      scriptTimersRef.current.clear()
      for (const timer of demoDownloadTimersRef.current.values()) window.clearInterval(timer)
      demoDownloadTimersRef.current.clear()
    }
  }, [applyModelsResponse, isTauri, loadProjectScopedData, notify, refreshModels])

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0] ?? null
  const activeCategory = categories.find((c) => c.id === activeCategoryId) ?? categories[0] ?? null

  const categoryEpisodes = React.useMemo(
    () => (activeCategory ? episodes.filter((ep) => ep.categoryId === activeCategory.id) : []),
    [episodes, activeCategory]
  )

  const selectProject = (id: string) => {
    setActiveProjectId(id)
    activeProjectIdRef.current = id
    routeRef.current = { ...routeRef.current, materialId: undefined }
    setWorkbenchStatsByMaterial({})
    setWorkbenchAnalyzeErrorByMat({})
    autoAnalyzedMaterialIdsRef.current.clear()
    setSimilarResult(null)
    setSimilarCandidates([])
    setSimilarError(null)
    setSimilarErrorCode(null)
    setLocalSeedPaths([])
    setSelectedRefVideoPaths([])
    lastSimilarAttemptedSigRef.current = null
    lastSimilarSucceededSigRef.current = null
    pendingAutoSimilarRef.current = null
    const found = projects.find((p) => p.id === id)
    if (found) notify(`已切换至项目「${found.name}」`)
    if (isTauri) {
      void loadProjectScopedData(id).catch((err) =>
        notify(formatAppError(err, '切换项目加载数据失败'), 'error')
      )
    }
  }

  const createProject = (name: string) => {
    if (!isTauri) {
      const created: ProjectAccount = {
        id: `proj-${Date.now()}`,
        name,
        group: 'recent',
        avatar: '',
        budgetUsed: 0,
        budgetLimit: settings.episodeBudgetLimit,
      }
      setProjects((prev) => [created, ...prev])
      setActiveProjectId(created.id)
      notify(`已创建并切换至项目「${name}」`)
      return
    }
    tauriApi
      .createProject({ name, budgetLimit: settings.episodeBudgetLimit })
      .then((proj) => {
        const mapped = mapProjectFromRust(proj)
        setProjects((prev) => [mapped, ...prev])
        setActiveProjectId(mapped.id)
        activeProjectIdRef.current = mapped.id
        notify(`已创建并切换至项目「${mapped.name}」`)
        return loadProjectScopedData(mapped.id)
      })
      .catch((err) => notify(formatAppError(err, '创建项目失败'), 'error'))
  }

  const toggleFavoriteProject = (projectId: string) => {
    if (!isTauri) {
      setProjects((prev) =>
        prev.map((p) =>
          p.id === projectId ? { ...p, group: p.group === 'favorite' ? 'recent' : 'favorite' } : p
        )
      )
      notify('已更新项目收藏状态')
      return
    }
    tauriApi
      .toggleProjectFavorite(projectId)
      .then((updated) => {
        const mapped = mapProjectFromRust(updated)
        setProjects((prev) => prev.map((p) => (p.id === projectId ? mapped : p)))
        notify('已更新项目收藏状态')
      })
      .catch((err) => notify(formatAppError(err, '更新收藏状态失败'), 'error'))
  }

  const selectCategory = (id: string) => {
    setActiveCategoryId(id)
    const found = categories.find((c) => c.id === id)
    if (found) notify(`已切换至分类「${found.name}」`)
  }

  const enterCategory = (categoryId: string) => {
    setActiveCategoryId(categoryId)
    setActivePage('category-videos')
  }

  const createCategory = async (name: string, subtitle: string): Promise<boolean> => {
    const cleanName = name.trim()
    if (!cleanName) return false
    const cleanSub = subtitle.trim() || '原创二创 · 深度解说'

    if (!isTauri) {
      const created: CategoryItem = {
        id: `cat-${Date.now()}`,
        name: cleanName,
        subtitle: cleanSub,
        episodeCount: 0,
        publishedCount: 0,
        latestEpisode: '暂无',
        styleVersion: 'v1.0',
        totalViews: '0',
        avgCompletion: '--',
        cover: '',
      }
      setCategories((prev) => [...prev, created])
      notify(`已新建分类「${cleanName}」`)
      return true
    }

    try {
      const created = await tauriApi.createCategory({
        projectId: activeProjectIdRef.current,
        name: cleanName,
        subtitle: cleanSub,
      })
      const mapped = mapCategoryFromRust(created)
      setCategories((prev) => [...prev, mapped])
      setActiveCategoryId((prev) => prev || mapped.id)
      notify(`已新建分类「${mapped.name}」（已写入 SQLite）`)
      return true
    } catch (err) {
      notify(formatAppError(err, '新建分类失败'), 'error')
      return false
    }
  }

  const updateCategory = async (
    categoryId: string,
    patch: { name?: string; subtitle?: string; styleVersion?: string }
  ): Promise<boolean> => {
    if (!isTauri) {
      setCategories((prev) =>
        prev.map((c) => (c.id === categoryId ? { ...c, ...patch } : c))
      )
      notify('已更新分类信息')
      return true
    }

    try {
      const updated = await tauriApi.updateCategory({
        categoryId,
        ...patch,
      })
      const mapped = mapCategoryFromRust(updated)
      setCategories((prev) => prev.map((c) => (c.id === categoryId ? mapped : c)))
      notify(`已更新分类「${mapped.name}」`)
      return true
    } catch (err) {
      notify(formatAppError(err, '更新分类失败'), 'error')
      return false
    }
  }

  const deleteCategory = async (categoryId: string): Promise<boolean> => {
    const target = categories.find((c) => c.id === categoryId)
    if (!isTauri) {
      const hasEps = episodes.some((ep) => ep.categoryId === categoryId)
      const hasMats = crawlTasks.some(
        (m) => m.categoryId === categoryId || (target && m.collection === target.name)
      )
      if (hasEps || hasMats) {
        notify(`分类「${target?.name ?? ''}」下仍有集数或素材，请先移动或清理后再删除`, 'error')
        return false
      }
      setCategories((prev) => prev.filter((c) => c.id !== categoryId))
      notify(`已删除分类「${target?.name ?? ''}」`)
      return true
    }

    try {
      await tauriApi.deleteCategory(categoryId)
      setCategories((prev) => {
        const next = prev.filter((c) => c.id !== categoryId)
        setActiveCategoryId((cur) => (cur === categoryId ? (next[0]?.id ?? '') : cur))
        return next
      })
      notify(`已删除分类「${target?.name ?? ''}」`)
      return true
    } catch (err) {
      notify(formatAppError(err, '删除分类失败'), 'error')
      return false
    }
  }

  const refreshCategoriesFromRust = React.useCallback(async () => {
    if (!isTauri) return
    try {
      const cats = await tauriApi.listCategories(activeProjectIdRef.current)
      setCategories(cats.map(mapCategoryFromRust))
    } catch {
      // non-fatal
    }
  }, [isTauri])

  const createEpisode = async (title: string, description: string): Promise<boolean> => {
    const cleanTitle = title.trim()
    if (!cleanTitle) return false
    const cleanDesc = description.trim() || `${activeCategory.name}：新建待制作视频集数`

    if (!isTauri) {
      const nextNum = activeCategory.episodeCount + 1
      const created: EpisodeItem = {
        id: `ep-${Date.now()}`,
        categoryId: activeCategory.id,
        numberLabel: `第${nextNum}集`,
        title: cleanTitle,
        description: cleanDesc,
        status: 'pending',
        duration: '12:00',
        publishedAt: '--',
        metricLabel: '--',
        metricTrend: 'flat',
        sparkline: [20, 22, 24, 24, 25, 26, 26],
        thumbnail: activeCategory.cover,
        aiDisclosure: true,
        aiDisclosureText: '本视频包含 AI 辅助生成的解说配音与文案',
        publishStatus: 'draft',
      }
      setEpisodes((prev) => [created, ...prev])
      setCategories((prev) =>
        prev.map((c) =>
          c.id === activeCategory.id
            ? { ...c, episodeCount: c.episodeCount + 1, latestEpisode: `第${nextNum}集` }
            : c
        )
      )
      notify(`已在「${activeCategory.name}」中新建集数：${cleanTitle}`)
      return true
    }

    try {
      const created = await tauriApi.createEpisode({
        projectId: activeProjectIdRef.current,
        categoryId: activeCategory.id,
        title: cleanTitle,
        description: cleanDesc,
      })
      const mapped = mapEpisodeFromRust(created)
      setEpisodes((prev) => [mapped, ...prev])
      await refreshCategoriesFromRust()
      notify(`已在「${activeCategory.name}」中新建集数：${mapped.title}`)
      return true
    } catch (err) {
      notify(formatAppError(err, '新建集数失败'), 'error')
      return false
    }
  }

  const updateEpisode = async (
    episodeId: string,
    patch: Omit<UpdateEpisodeInput, 'episodeId'>
  ): Promise<boolean> => {
    if (!isTauri) {
      setEpisodes((prev) =>
        prev.map((ep) =>
          ep.id === episodeId
            ? {
                ...ep,
                ...(patch.categoryId ? { categoryId: patch.categoryId } : {}),
                ...(patch.numberLabel ? { numberLabel: patch.numberLabel } : {}),
                ...(patch.title !== undefined ? { title: patch.title } : {}),
                ...(patch.description !== undefined ? { description: patch.description } : {}),
                ...(patch.status ? { status: patch.status } : {}),
                ...(patch.duration ? { duration: patch.duration } : {}),
                ...(patch.coverPath !== undefined ? { coverPath: patch.coverPath } : {}),
                ...(patch.publishTitle !== undefined ? { publishTitle: patch.publishTitle } : {}),
                ...(patch.publishTags !== undefined ? { publishTags: patch.publishTags } : {}),
                ...(patch.aiDisclosure !== undefined ? { aiDisclosure: patch.aiDisclosure } : {}),
                ...(patch.aiDisclosureText !== undefined
                  ? { aiDisclosureText: patch.aiDisclosureText }
                  : {}),
                ...(patch.publishStatus ? { publishStatus: patch.publishStatus } : {}),
              }
            : ep
        )
      )
      notify('已更新集数信息')
      return true
    }

    try {
      const updated = await tauriApi.updateEpisode({ episodeId, ...patch })
      const mapped = mapEpisodeFromRust(updated)
      setEpisodes((prev) => prev.map((ep) => (ep.id === episodeId ? mapped : ep)))
      await refreshCategoriesFromRust()
      notify(`已更新集数「${mapped.title}」`)
      return true
    } catch (err) {
      notify(formatAppError(err, '更新集数失败'), 'error')
      return false
    }
  }

  const deleteEpisode = async (episodeId: string): Promise<boolean> => {
    const target = episodes.find((e) => e.id === episodeId)
    if (!isTauri) {
      setEpisodes((prev) => prev.filter((e) => e.id !== episodeId))
      notify(`已删除集数「${target?.title ?? ''}」`)
      return true
    }

    try {
      await tauriApi.deleteEpisode(episodeId)
      setEpisodes((prev) => prev.filter((e) => e.id !== episodeId))
      await refreshCategoriesFromRust()
      notify(`已删除集数「${target?.title ?? ''}」`)
      return true
    } catch (err) {
      notify(formatAppError(err, '删除集数失败'), 'error')
      return false
    }
  }

  const moveEpisodes = async (episodeIds: string[], targetCategoryId: string) => {
    const target = categories.find((c) => c.id === targetCategoryId)
    if (!target || episodeIds.length === 0) return

    if (!isTauri) {
      setEpisodes((prev) =>
        prev.map((ep) =>
          episodeIds.includes(ep.id) ? { ...ep, categoryId: targetCategoryId } : ep
        )
      )
      setCategories((prev) =>
        prev.map((cat) => {
          if (cat.id === activeCategory.id) {
            return { ...cat, episodeCount: Math.max(0, cat.episodeCount - episodeIds.length) }
          }
          if (cat.id === targetCategoryId) {
            return { ...cat, episodeCount: cat.episodeCount + episodeIds.length }
          }
          return cat
        })
      )
      notify(`已将 ${episodeIds.length} 集移动至「${target.name}」`)
      return
    }

    try {
      const results = await Promise.all(
        episodeIds.map((episodeId) =>
          tauriApi.updateEpisode({ episodeId, categoryId: targetCategoryId })
        )
      )
      const updatedMap = new Map(results.map((r) => [r.id, mapEpisodeFromRust(r)]))
      setEpisodes((prev) => prev.map((ep) => updatedMap.get(ep.id) ?? ep))
      await refreshCategoriesFromRust()
      notify(`已将 ${results.length} 集移动至「${target.name}」（已落库）`)
    } catch (err) {
      notify(formatAppError(err, '移动集数失败'), 'error')
    }
  }

  const previewBatchQueueEpisodes = async (episodeIds: string[]) => {
    const targets = episodes.filter((ep) => episodeIds.includes(ep.id))
    if (targets.length === 0) return []
    if (!isTauri) {
      return targets.map((ep) => ({
        episodeId: ep.id,
        episodeLabel: ep.numberLabel,
        title: ep.title,
        materialId: ep.materialId ?? null,
        materialStatus: ep.materialId ? 'ready' : null,
        ready: Boolean(ep.materialId),
        blockCode: ep.materialId ? null : 'MISSING_MATERIAL',
        blockReason: ep.materialId ? null : '尚未关联素材，请先在「风格训练 → 素材池」导入或关联视频',
        estimatedCost: 0,
      }))
    }
    try {
      return await tauriApi.previewBatchQueue({
        projectId: activeProjectIdRef.current,
        episodeIds,
        kind: 'analyze',
      })
    } catch (err) {
      notify(formatAppError(err, '批量入队前置校验失败'), 'error')
      return []
    }
  }

  const batchQueueEpisodes = async (
    episodeIds: string[],
    opts?: { skipBlocked?: boolean }
  ) => {
    const targets = episodes.filter((ep) => episodeIds.includes(ep.id))
    if (targets.length === 0) return

    if (!isTauri) {
      const readyTargets = targets.filter((ep) => Boolean(ep.materialId))
      if (readyTargets.length === 0) {
        notify('所选集数均未关联就绪素材，无法加入批量队列', 'warning')
        return
      }
      const newTasks: BatchTaskItem[] = readyTargets.map((ep, idx) => ({
        id: `task-batch-${Date.now()}-${idx}`,
        episodeLabel: ep.numberLabel,
        projectLabel: activeCategory.name,
        status: 'queued',
        statusText: '排队中',
        stage: 'vision',
        stageLabel: '画面分析',
        modelName: '本地默认模型',
        progress: 0,
        cost: 0,
        thumbnail: ep.thumbnail,
        materialId: ep.materialId,
      }))
      setBatchTasks((prev) => [...newTasks, ...prev])
      notify(`已将 ${readyTargets.length} 集加入批量任务队列`)
      return
    }

    try {
      const created = await tauriApi.queueEpisodes({
        projectId: activeProjectIdRef.current,
        episodeIds,
        kind: 'analyze',
        skipBlocked: opts?.skipBlocked,
      })
      for (const t of created) {
        rustTasksRef.current.set(t.id, t)
      }
      if (created.length > 0) {
        setBatchTasks((prev) => [...created.map(mapTaskFromRust), ...prev])
      }
      const [items, sum] = await Promise.all([
        tauriApi.listBatchItems({ projectId: activeProjectIdRef.current }),
        tauriApi.getBatchSummary({ projectId: activeProjectIdRef.current }),
      ])
      setBatchItems(items)
      setBatchSummary(sum)
      notify(
        created.length > 0
          ? `已为 ${created.length} 集创建分析任务（待逐集审批删减与文案，失败仅重跑失败步骤）`
          : '已命中跨集分析缓存并置为待审批删减（仍需逐集人工确认）'
      )
    } catch (err) {
      notify(formatAppError(err, '批量入队失败'), 'error')
    }
  }

  const toggleReferenceVideo = (id: string, included: boolean) => {
    setReferenceVideos((prev) => prev.map((v) => (v.id === id ? { ...v, included } : v)))
  }

  const addReferenceVideo = (sample: { title: string; duration: string }) => {
    const score = 88
    const created: ReferenceVideo = {
      id: `ref-${Date.now()}`,
      title: sample.title,
      duration: sample.duration,
      score,
      tier: 'high',
      tierLabel: `${score}分 · 待分析纳入`,
      included: true,
      thumbnail: '',
      reason: '用户本地上传参考样本，待本地模型完成镜头节奏与构图评分。',
    }
    setReferenceVideos((prev) => [created, ...prev])
    notify(`已添加本地参考样本「${sample.title}」（预览已入列）`)
  }

  const pickNativeFile = React.useCallback(
    async (kind: 'video' | 'audio' | 'image'): Promise<string | null> => {
      if (!isTauri) {
        notify('浏览器预览模式不支持系统原生文件选择器，请在桌面端使用', 'info')
        return null
      }
      try {
        return await tauriApi.pickFile(kind)
      } catch (err) {
        notifyError(err, '打开文件选择器失败')
        return null
      }
    },
    [isTauri, notify, notifyError]
  )

  const pickReferenceVideos = React.useCallback(async () => {
    if (!isTauri) {
      notify('浏览器预览模式使用演示样本，桌面端将弹出原生视频选择对话框', 'info')
      return
    }
    try {
      const paths = await tauriApi.pickFiles('video', true)
      if (!paths.length) return
      setSelectedRefVideoPaths((prev) => {
        const merged = Array.from(new Set([...prev, ...paths]))
        return merged.slice(0, 50)
      })
      setStyleError(null)
      setStyleErrorCode(null)
    } catch (err) {
      notifyError(err, '选择参考视频失败')
    }
  }, [isTauri, notify, notifyError])

  const removeReferenceVideoPath = React.useCallback((path: string) => {
    setSelectedRefVideoPaths((prev) => prev.filter((p) => p !== path))
  }, [])

  const refreshBatchItems = React.useCallback(async () => {
    if (!isTauri || !activeProjectIdRef.current) return
    try {
      const [items, sum, tasksList] = await Promise.all([
        tauriApi.listBatchItems({ projectId: activeProjectIdRef.current }),
        tauriApi.getBatchSummary({ projectId: activeProjectIdRef.current }),
        tauriApi.listTasks(activeProjectIdRef.current),
      ])
      setBatchItems(items)
      setBatchSummary(sum)
      const nextMap = new Map<string, TaskRecord>()
      for (const t of tasksList) nextMap.set(t.id, t)
      rustTasksRef.current = nextMap
      setBatchTasks(tasksList.map(mapTaskFromRust))
    } catch (err) {
      notify(formatAppError(err, '刷新批量进度失败'), 'error')
    }
  }, [isTauri, notify])

  const approveBatchCutPlan = React.useCallback(
    async (batchItemId: string) => {
      if (!isTauri) return
      try {
        await tauriApi.approveBatchCutPlan({ batchItemId })
        await refreshBatchItems()
        notify('已确认删减方案，已入队文案生成任务')
      } catch (err) {
        notifyError(err, '审批删减方案失败')
      }
    },
    [isTauri, notify, notifyError, refreshBatchItems]
  )

  const approveBatchScript = React.useCallback(
    async (batchItemId: string) => {
      if (!isTauri) return
      try {
        await tauriApi.approveBatchScript({ batchItemId })
        await refreshBatchItems()
        notify('已确认文案，已推进配音 / 字幕 / 导出流水线')
      } catch (err) {
        notifyError(err, '审批文案失败')
      }
    },
    [isTauri, notify, notifyError, refreshBatchItems]
  )

  const pauseBatchItem = React.useCallback(
    async (batchItemId: string) => {
      if (!isTauri) return
      try {
        await tauriApi.pauseBatchItem(batchItemId)
        await refreshBatchItems()
        notify('已暂停该集排队任务')
      } catch (err) {
        notifyError(err, '暂停批量任务失败')
      }
    },
    [isTauri, notify, notifyError, refreshBatchItems]
  )

  const continueBatchEpisode = React.useCallback(
    async (batchItemId: string) => {
      if (!isTauri) return
      try {
        await tauriApi.continueBatchEpisode({ batchItemId })
        await refreshBatchItems()
        notify('已继续执行该集批量任务')
      } catch (err) {
        notifyError(err, '继续批量任务失败')
      }
    },
    [isTauri, notify, notifyError, refreshBatchItems]
  )

  const retryBatchItem = React.useCallback(
    async (batchItemId: string) => {
      if (!isTauri) return
      try {
        await tauriApi.retryBatchItem(batchItemId)
        await refreshBatchItems()
        notify('已仅重试失败步骤')
      } catch (err) {
        notifyError(err, '重试失败步骤出错')
      }
    },
    [isTauri, notify, notifyError, refreshBatchItems]
  )

  const skipBatchItem = React.useCallback(
    async (batchItemId: string) => {
      if (!isTauri) return
      try {
        await tauriApi.skipBatchItem(batchItemId)
        await refreshBatchItems()
        notify('已跳过该集')
      } catch (err) {
        notifyError(err, '跳过失败')
      }
    },
    [isTauri, notify, notifyError, refreshBatchItems]
  )

  const cancelBatchItem = React.useCallback(
    async (batchItemId: string) => {
      if (!isTauri) return
      try {
        await tauriApi.cancelBatchItem(batchItemId)
        await refreshBatchItems()
        notify('已取消该集批量任务')
      } catch (err) {
        notifyError(err, '取消失败')
      }
    },
    [isTauri, notify, notifyError, refreshBatchItems]
  )

  const refreshStyleProfiles = React.useCallback(
    async (selectId?: string) => {
      if (!isTauri || !activeProjectIdRef.current) return
      const [all, projs] = await Promise.all([
        tauriApi.listStyleProfiles(activeProjectIdRef.current),
        tauriApi.listProjects(),
      ])
      setStyleProfiles(all)
      if (projs.length > 0) setProjects(projs.map(mapProjectFromRust))
      if (selectId) {
        const picked = all.find((p) => p.id === selectId)
        if (picked) setSelectedStyleProfile(picked)
      }
    },
    [isTauri]
  )

  const saveStyleProfileScores = React.useCallback(
    async (
      profileId: string,
      scores: StyleManualScores,
      reviewer: string,
      notes: string
    ) => {
      if (!isTauri) return
      try {
        const updated = await tauriApi.saveStyleProfileScores({
          profileId,
          scores,
          reviewer,
          notes,
        })
        setStyleProfiles((prev) => prev.map((p) => (p.id === updated.id ? updated : p)))
        setSelectedStyleProfile(updated)
        notify(`已保存风格档案 v${updated.version} 人工评分草稿`)
      } catch (err) {
        notifyError(err, '保存人工评分失败')
      }
    },
    [isTauri, notify, notifyError]
  )

  const publishStyleProfile = React.useCallback(
    async (profileId: string) => {
      if (!isTauri) return
      try {
        const updated = await tauriApi.publishStyleProfile(profileId)
        await refreshStyleProfiles(updated.id)
        notify(`已发布风格档案 v${updated.version}，现已对文案与配音生效`)
      } catch (err) {
        notifyError(err, '发布风格档案失败')
      }
    },
    [isTauri, notify, notifyError, refreshStyleProfiles]
  )

  const archiveStyleProfile = React.useCallback(
    async (profileId: string) => {
      if (!isTauri) return
      try {
        const updated = await tauriApi.archiveStyleProfile(profileId)
        await refreshStyleProfiles(updated.id)
        notify(`已归档风格档案 v${updated.version}`)
      } catch (err) {
        notifyError(err, '归档风格档案失败')
      }
    },
    [isTauri, notify, notifyError, refreshStyleProfiles]
  )

  const rollbackStyleProfile = React.useCallback(
    async (profileId: string) => {
      if (!isTauri) return
      try {
        const updated = await tauriApi.rollbackStyleProfile(profileId)
        await refreshStyleProfiles(updated.id)
        notify(`已回滚至风格档案 v${updated.version}（已设为生效）`)
      } catch (err) {
        notifyError(err, '回滚风格档案失败')
      }
    },
    [isTauri, notify, notifyError, refreshStyleProfiles]
  )

  const runStyleTraining = React.useCallback(
    async (sampleText: string, overridePaths?: string[]): Promise<boolean> => {
      setStyleError(null)
      setStyleErrorCode(null)
      setStyleProgress(null)

      if (!isTauri) {
        setIsStyleTraining(true)
        await new Promise((r) => window.setTimeout(r, 450))
        const nowIso = new Date().toISOString()
        const demoProfile: StyleProfile = {
          id: `style-demo-${Date.now()}`,
          projectId: activeProjectIdRef.current,
          version: (styleProfiles[0]?.version ?? 0) + 1,
          status: 'published',
          publishedAt: nowIso,
          scores: { pacing: 74, shotPacing: 68, speechPacing: 80, audioStyle: 72 },
          features: {
            durationSec: 120,
            cutCount: 24,
            shotCount: 25,
            avgShotDurationSec: 4.8,
            activeAudioRatio: 0.72,
            silenceRatio: 0.28,
            speechCharsPerSec: 6.4,
            speechCoverageRatio: 0.85,
            sampleTextStats: sampleText.trim()
              ? {
                  charCount: sampleText.trim().length,
                  sentenceCount: 3,
                  avgSentenceChars: Math.round(sampleText.trim().length / 3),
                }
              : null,
            videos: [],
          },
          confidence: 0.71,
          engine: 'ffmpeg-heuristic+faster-whisper',
          notes: ['浏览器预览演示结果；桌面端将真实调用 sidecar pipeline.style 并写入 SQLite。'],
          fallbackCodes: [],
          sourceVideos: referenceVideos.filter((v) => v.included).map((v) => v.title),
          createdAt: new Date().toISOString(),
        }
        void mapStyleProfileToRadar(demoProfile)
        setStyleProfiles((prev) => [
          demoProfile,
          ...prev.map((p) => ({ ...p, status: 'archived' as const })),
        ])
        setSelectedStyleProfile(demoProfile)
        setIsStyleTraining(false)
        notify(`演示模式：风格档案 v${demoProfile.version} 已自动生效`)
        return true
      }

      const targetPaths =
        overridePaths && overridePaths.length > 0 ? overridePaths : selectedRefVideoPaths
      if (targetPaths.length === 0) {
        setStyleError('请先导入至少 1 条项目视频')
        return false
      }

      setIsStyleTraining(true)
      try {
        const saved = await tauriApi.runStyleTraining({
          projectId: activeProjectIdRef.current,
          videoPaths: targetPaths.slice(0, 50),
          sampleText: sampleText.trim() || undefined,
          useModel: true,
          allowFallback: true,
        })
        const all = await tauriApi.listStyleProfiles(activeProjectIdRef.current)
        setStyleProfiles(all.length > 0 ? all : [saved])
        setSelectedStyleProfile(saved)
        notify(`风格分析完成，档案 v${saved.version} 已自动生效（旧版本已归档）`)
        return true
      } catch (err) {
        const code = isAppError(err) ? err.code : null
        const msg = formatAppError(err, '风格训练分析失败')
        setStyleError(msg)
        setStyleErrorCode(code)
        notifyError(err, '风格训练分析失败')
        return false
      } finally {
        setIsStyleTraining(false)
      }
    },
    [isTauri, notify, notifyError, referenceVideos, selectedRefVideoPaths, styleProfiles]
  )

  const searchCandidates = React.useCallback(
    async (keyword: string) => {
      const trimmed = keyword.trim()
      if (!trimmed) return
      lastSearchQueryRef.current = trimmed
      setCandidateError(null)

      if (!isTauri) {
        const created: CandidateVideoItem = {
          id: `cand-kw-${Date.now()}`,
          title: `${trimmed}：全流程高清实拍素材（无字幕纯画面）`,
          channel: 'Global Field Docs',
          duration: '19:30',
          viewsLabel: '26.4万 播放',
          resolution: '1080p',
          rightsStatus: 'unknown',
          dedupHint: '去重检测通过（演示数据）',
          summary: `根据关键词「${trimmed}」检索到的演示候选。`,
          sourceUrl: `https://www.youtube.com/results?search_query=${encodeURIComponent(trimmed)}`,
          thumbnail: '',
          addedToPool: false,
          isDemo: true,
        }
        setCandidateVideos((prev) => [created, ...prev])
        notify(`演示模式：已新增 1 条关键词「${trimmed}」候选`, 'info')
        return
      }

      setIsSearchingCandidates(true)
      try {
        const existingUrls = new Set(
          Array.from(rustMaterialsRef.current.values())
            .map((m) => m.sourceUrl)
            .filter(Boolean)
        )
        const results = await tauriApi.searchYoutubeCandidates(
          trimmed,
          10,
          activeProjectIdRef.current
        )
        const mapped = results.map((c) => mapYoutubeCandidateToItem(c, existingUrls))
        setCandidateVideos(mapped)
        if (mapped.length === 0) {
          notify(`关键词「${trimmed}」未找到匹配的 YouTube 视频`, 'info')
        } else {
          notify(`已检索关键词「${trimmed}」，返回 ${mapped.length} 条候选`)
        }
      } catch (err) {
        const msg = formatAppError(err, 'YouTube 关键词搜索失败')
        setCandidateError(msg)
        notifyError(err, 'YouTube 关键词搜索失败')
      } finally {
        setIsSearchingCandidates(false)
      }
    },
    [isTauri, notify, notifyError]
  )

  const retryLastSearch = React.useCallback(() => {
    if (lastSearchQueryRef.current) {
      void searchCandidates(lastSearchQueryRef.current)
    }
  }, [searchCandidates])

  const parseCandidateUrl = React.useCallback(
    async (url: string) => {
      const trimmed = url.trim()
      if (!trimmed) return
      setCandidateError(null)

      if (!isTauri) {
        const created: CandidateVideoItem = {
          id: `cand-url-${Date.now()}`,
          title: 'YouTube 链接解析素材：纯画面长视频原片',
          channel: 'YouTube 直链解析',
          duration: '21:08',
          viewsLabel: '14.2万 播放',
          resolution: '1080p',
          rightsStatus: 'unknown',
          dedupHint: '演示数据 · 仅拉取视频画面',
          summary: `来源链接：${trimmed}`,
          sourceUrl: trimmed,
          thumbnail: '',
          addedToPool: false,
          isDemo: true,
        }
        setCandidateVideos((prev) => [created, ...prev])
        notify('演示模式：链接解析成功', 'info')
        return
      }

      setIsParsingUrl(true)
      try {
        const existingUrls = new Set(
          Array.from(rustMaterialsRef.current.values())
            .map((m) => m.sourceUrl)
            .filter(Boolean)
        )
        const cand = await tauriApi.parseYoutubeUrl(trimmed)
        const mapped = mapYoutubeCandidateToItem(cand, existingUrls)
        setCandidateVideos((prev) => [
          mapped,
          ...prev.filter((item) => item.sourceUrl !== mapped.sourceUrl),
        ])
        notify(`已解析「${mapped.title}」，可加入素材池`)
      } catch (err) {
        const msg = formatAppError(err, 'YouTube 链接解析失败')
        setCandidateError(msg)
        notifyError(err, 'YouTube 链接解析失败')
      } finally {
        setIsParsingUrl(false)
      }
    },
    [isTauri, notify, notifyError]
  )

  const pickLocalSeedVideos = React.useCallback(async (): Promise<string[]> => {
    if (!isTauri) {
      notify('浏览器预览模式无法调用原生文件选择器导入本地视频（演示模式）', 'info')
      return []
    }
    try {
      const picked = await tauriApi.pickFiles('video', true)
      if (!picked || picked.length === 0) return []
      const targets = picked.map((p) => p.trim()).filter(Boolean).slice(0, 50)
      if (targets.length === 0) return []

      setIsUploadingSeed(true)
      notify(`正在导入 ${targets.length} 条本地视频到项目素材库（复制、探测时长、生成封面与去重）…`, 'info')
      const selectedMaterialIds: string[] = []
      const newMaterials: Material[] = []
      let dupCount = 0

      for (const filePath of targets) {
        try {
          const created = await tauriApi.importLocalMaterial({
            projectId: activeProjectIdRef.current,
            filePath,
            rightsStatus: 'authorized',
            evidenceRef: 'local-seed-upload',
          })
          rustMaterialsRef.current.set(created.id, created)
          newMaterials.push(created)
          selectedMaterialIds.push(created.id)
        } catch (err) {
          if (isAppError(err) && err.code === 'DUPLICATE_ASSET') {
            dupCount += 1
            const existingId =
              typeof err.details?.existingMaterialId === 'string'
                ? err.details.existingMaterialId
                : null
            if (existingId) {
              selectedMaterialIds.push(existingId)
            }
          } else {
            notifyError(err, `导入种子视频失败`)
          }
        }
      }

      if (newMaterials.length > 0) {
        setMaterialsVersion((v) => v + 1)
        const newIds = new Set(newMaterials.map((m) => m.id))
        setCrawlTasks((prev) => [
          ...newMaterials.map(mapMaterialFromRust),
          ...prev.filter((t) => !newIds.has(t.id)),
        ])
        setSimilarError(null)
        setSimilarErrorCode(null)
      }

      if (newMaterials.length > 0 && dupCount > 0) {
        notify(`已导入 ${newMaterials.length} 条训练参考视频（${dupCount} 条已存在并复用），仅用于风格训练与相似推荐`)
      } else if (newMaterials.length > 0) {
        notify(`已导入 ${newMaterials.length} 条训练参考视频，仅用于风格训练与相似推荐，正在自动寻找相似外语视频…`)
      } else if (dupCount > 0) {
        notify(
          selectedMaterialIds.length > 0
            ? '所选参考视频已存在，已自动选中'
            : '所选参考视频指纹已存在，无需重复导入',
          'info'
        )
      }

      if (newMaterials.length > 0) {
        lastSimilarAttemptedSigRef.current = null
        lastSimilarSucceededSigRef.current = null
        pendingAutoSimilarRef.current = {
          projectId: activeProjectIdRef.current,
          message: `已导入 ${newMaterials.length} 条到项目，正在自动分析并寻找相似视频…`,
        }
        setAutoSimilarTick((t) => t + 1)
      }

      return selectedMaterialIds
    } catch (err) {
      notifyError(err, '选择本地种子视频失败')
      return []
    } finally {
      setIsUploadingSeed(false)
    }
  }, [isTauri, notify, notifyError])

  const removeLocalSeedVideo = React.useCallback((filePath: string) => {
    setLocalSeedPaths((prev) => prev.filter((p) => p !== filePath))
  }, [])

  const refreshCreationHistory = React.useCallback(
    async (search?: string) => {
      if (!isTauri) return
      setIsLoadingHistory(true)
      try {
        const list = await tauriApi.listCreationHistory(
          search?.trim() ? { search: search.trim() } : {}
        )
        setCreationHistory(list)
      } catch {
        // Keep previous history silently if unavailable during background refresh
      } finally {
        setIsLoadingHistory(false)
      }
    },
    [isTauri]
  )

  const toggleHideCreatedVideos = React.useCallback(
    async (enabled: boolean) => {
      setHideCreatedVideos(enabled)
      if (!isTauri) return
      try {
        const updated = await tauriApi.setHideCreatedVideos(enabled)
        rustSettingsRef.current = updated
        notify(enabled ? '已开启：自动过滤已做过的视频' : '已关闭：推荐结果将显示已做过的视频')
      } catch (err) {
        setHideCreatedVideos(!enabled)
        notifyError(err, '更新过滤设置失败')
      }
    },
    [isTauri, notify, notifyError]
  )

  const removeCreationHistoryItem = React.useCallback(
    async (id: string) => {
      if (!isTauri) return
      try {
        await tauriApi.removeCreationHistory(id)
        setCreationHistory((prev) => prev.filter((r) => r.id !== id))
        notify('已移除该条制作历史记录')
      } catch (err) {
        notifyError(err, '移除制作历史记录失败')
      }
    },
    [isTauri, notify, notifyError]
  )

  const findSimilarYoutube = React.useCallback(
    async (params: {
      materialIds: string[]
      referencePaths: string[]
      limit: number
      queries: string[]
      hideCreated?: boolean
      useAutoProjectSeeds?: boolean
      seedSignature?: string
      silentStartNotice?: boolean
    }) => {
      if (!isTauri) return
      // Concurrency guard: never start a duplicate similar search while one is running
      if (activeSimilarTaskIdRef.current) return
      const autoMode = Boolean(params.useAutoProjectSeeds)
      if (!autoMode && params.materialIds.length === 0 && params.referencePaths.length === 0) {
        setSimilarError(NO_REAL_SEED_VIDEO_MSG)
        setSimilarErrorCode('NO_REAL_SEED_VIDEO')
        notify(NO_REAL_SEED_VIDEO_MSG, 'info')
        return
      }
      const searchId = `similar-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      const sigForRun = params.seedSignature ?? null
      if (autoMode && sigForRun) {
        lastSimilarAttemptedSigRef.current = sigForRun
      }
      activeSimilarTaskIdRef.current = searchId
      setIsFindingSimilar(true)
      setSimilarError(null)
      setSimilarErrorCode(null)
      setSimilarProgress({
        taskId: searchId,
        stage: 'analyze',
        progress: 5,
        status: 'running',
        message: '正在收集并分析当前项目全部真实视频…',
      })
      try {
        const existingUrls = new Set(
          Array.from(rustMaterialsRef.current.values())
            .map((m) => m.sourceUrl)
            .filter(Boolean)
        )
        const res = await tauriApi.searchSimilarYoutube({
          ...(autoMode
            ? { includeProjectSeeds: true }
            : {
                materialIds: params.materialIds.length > 0 ? params.materialIds : undefined,
                referencePaths:
                  params.referencePaths.length > 0 ? params.referencePaths : undefined,
              }),
          projectId: activeProjectIdRef.current,
          limit: params.limit,
          queries: params.queries.length > 0 ? params.queries : undefined,
          useModel: true,
          allowFallback: true,
          hideCreated: params.hideCreated ?? hideCreatedVideos,
          searchId,
        })
        const mapped = res.candidates.map((c) => mapYoutubeCandidateToItem(c, existingUrls))
        setSimilarResult(res)
        setSimilarCandidates(mapped)
        if (autoMode && sigForRun) {
          lastSimilarSucceededSigRef.current = sigForRun
        }
        void refreshCreationHistory()
        if (mapped.length === 0) {
          const filteredNote =
            res.filteredCreatedCount && res.filteredCreatedCount > 0
              ? `（已自动过滤 ${res.filteredCreatedCount} 条已做过的视频）`
              : ''
          notify(`未找到匹配的相似 YouTube 视频${filteredNote}`, 'info')
        } else if (!params.silentStartNotice) {
          const filteredNote =
            res.filteredCreatedCount && res.filteredCreatedCount > 0
              ? `，已过滤 ${res.filteredCreatedCount} 条已做过的`
              : ''
          notify(
            `已基于 ${res.references?.length || 1} 条项目种子视频推荐 ${mapped.length} 条相似候选${filteredNote}`
          )
        }
      } catch (err) {
        if (isSimilarSearchCancelledError(err)) {
          notify('已取消本次相似视频推荐任务', 'info')
        } else {
          const code = isAppError(err) ? err.code : null
          const msg = formatAppError(err, '相似视频推荐失败')
          setSimilarError(msg)
          setSimilarErrorCode(code)
          notifyError(err, '相似视频推荐失败')
        }
      } finally {
        if (activeSimilarTaskIdRef.current === searchId) {
          activeSimilarTaskIdRef.current = null
        }
        setIsFindingSimilar(false)
        setSimilarProgress(null)
      }
    },
    [hideCreatedVideos, isTauri, notify, notifyError, refreshCreationHistory]
  )

  const cancelSimilarYoutube = React.useCallback(async () => {
    const taskId = activeSimilarTaskIdRef.current
    if (!isTauri || !taskId) return
    try {
      await tauriApi.cancelSimilarYoutubeSearch(taskId)
      notify('正在取消相似视频推荐…', 'info')
    } catch (err) {
      notifyError(err, '取消相似视频推荐失败')
    }
  }, [isTauri, notify, notifyError])

  const resetSimilarResults = React.useCallback(() => {
    setSimilarResult(null)
    setSimilarCandidates([])
    setSimilarError(null)
    setSimilarErrorCode(null)
    lastSimilarAttemptedSigRef.current = null
    lastSimilarSucceededSigRef.current = null
  }, [])

  // Compute deterministic signature of current usable real project videos for auto similar-search dedup.
  const currentUsableProjectSeeds = React.useMemo(
    () =>
      collectProjectSimilarSeeds(crawlTasks, styleProfiles, [
        ...selectedRefVideoPaths,
        ...localSeedPaths,
      ]).filter((s) => !s.disabled),
    [crawlTasks, styleProfiles, selectedRefVideoPaths, localSeedPaths]
  )
  const currentProjectSeedsSignature = React.useMemo(
    () => computeProjectSeedsSignature(currentUsableProjectSeeds),
    [currentUsableProjectSeeds]
  )

  // Auto-trigger #1: Immediately after importing/uploading/deleting real project videos (debounced per batch).
  React.useEffect(() => {
    const pending = pendingAutoSimilarRef.current
    if (!pending) return
    if (!isTauri || isBootstrapping || isProjectLoading || isUploadingSeed) return
    if (pending.projectId !== activeProjectIdRef.current) {
      pendingAutoSimilarRef.current = null
      return
    }
    if (isFindingSimilar || activeSimilarTaskIdRef.current) return
    if (currentUsableProjectSeeds.length === 0 || !currentProjectSeedsSignature) {
      pendingAutoSimilarRef.current = null
      return
    }
    pendingAutoSimilarRef.current = null
    void findSimilarYoutube({
      materialIds: [],
      referencePaths: [],
      limit: 10,
      queries: [],
      useAutoProjectSeeds: true,
      seedSignature: currentProjectSeedsSignature,
      silentStartNotice: Boolean(pending.message),
    })
  }, [
    autoSimilarTick,
    isTauri,
    isBootstrapping,
    isProjectLoading,
    isUploadingSeed,
    isFindingSimilar,
    currentUsableProjectSeeds.length,
    currentProjectSeedsSignature,
    findSimilarYoutube,
  ])

  // Auto-trigger #2: Entering the "相似 YouTube 推荐" tab when seeds changed or no results exist yet.
  React.useEffect(() => {
    if (!isTauri || isBootstrapping || isProjectLoading) return
    const onDiscoverTab =
      (activePage === 'style-training' || activePage === 'assets') &&
      styleHubTab === 'discover'
    if (!onDiscoverTab) return
    if (
      !shouldAutoTriggerSimilarSearch({
        isTauri,
        isSearching: isFindingSimilar || Boolean(activeSimilarTaskIdRef.current),
        isUploading: isUploadingSeed,
        usableSeedCount: currentUsableProjectSeeds.length,
        currentSignature: currentProjectSeedsSignature,
        lastAttemptedSignature: lastSimilarAttemptedSigRef.current,
        lastSucceededSignature: lastSimilarSucceededSigRef.current,
        hasResults: similarResult !== null,
      })
    ) {
      return
    }
    void findSimilarYoutube({
      materialIds: [],
      referencePaths: [],
      limit: 10,
      queries: [],
      useAutoProjectSeeds: true,
      seedSignature: currentProjectSeedsSignature,
    })
  }, [
    activePage,
    styleHubTab,
    isTauri,
    isBootstrapping,
    isProjectLoading,
    isFindingSimilar,
    isUploadingSeed,
    currentUsableProjectSeeds.length,
    currentProjectSeedsSignature,
    similarResult,
    findSimilarYoutube,
  ])

  const refreshCandidateDedup = React.useCallback(() => {
    const existingUrls = new Set(
      Array.from(rustMaterialsRef.current.values())
        .map((m) => m.sourceUrl)
        .filter(Boolean)
    )
    const syncList = (list: CandidateVideoItem[]) =>
      list.map((item) => {
        const dup =
          existingUrls.has(item.sourceUrl) ||
          Array.from(existingUrls).some((url) => {
            const rawId = item.id.startsWith('yt-') ? item.id.slice(3) : item.id
            return Boolean(rawId) && url.includes(rawId)
          })
        return {
          ...item,
          addedToPool: dup || item.addedToPool,
          dedupHint: dup
            ? '检测到素材池已存在相同链接或视频 ID'
            : '未在当前项目素材池中发现重复记录',
        }
      })
    setCandidateVideos(syncList)
    setSimilarCandidates(syncList)
  }, [])

  const addCandidateToPool = (candidateId: string, collection?: string) => {
    const target =
      candidateVideos.find((c) => c.id === candidateId) ??
      similarCandidates.find((c) => c.id === candidateId)
    if (!target || target.addedToPool) return
    const collName = collection ?? activeCategory.name

    const markAdded = (id: string, sourceUrl: string) => {
      const updater = (prev: CandidateVideoItem[]) =>
        prev.map((c) =>
          c.id === id || c.sourceUrl === sourceUrl
            ? { ...c, addedToPool: true, dedupHint: '检测到素材池已存在相同链接或视频 ID' }
            : c
        )
      setCandidateVideos(updater)
      setSimilarCandidates(updater)
    }

    if (!isTauri) {
      markAdded(candidateId, target.sourceUrl)
      const createdTask: CrawlTaskItem = {
        id: `crawl-${Date.now()}`,
        title: target.title,
        subtitle: '已加入素材池 · 等待抓取纯视频画面',
        status: 'queued',
        progress: 0,
        stepIndex: 0,
        duration: target.duration,
        viewsLabel: target.viewsLabel,
        rightsStatus: target.rightsStatus,
        dedupHint: target.dedupHint,
        collection: collName,
        sourceUrl: target.sourceUrl,
        videoOnly: true,
        thumbnail: target.thumbnail,
      }
      setCrawlTasks((prev) => [createdTask, ...prev])
      notify(`已将「${target.title}」加入素材池`)
      return
    }

    const alreadyInPool = Array.from(rustMaterialsRef.current.values()).some(
      (m) => m.sourceUrl && m.sourceUrl === target.sourceUrl
    )
    if (alreadyInPool) {
      markAdded(candidateId, target.sourceUrl)
      notify(`素材池已存在「${target.title}」，已跳过重复入池`, 'info')
      return
    }

    const submitAdd = (force: boolean) =>
      tauriApi
        .addMaterialToPool(
          {
            projectId: activeProjectIdRef.current,
            sourceUrl: target.sourceUrl,
            title: target.title,
            durationSec: parseClockDurationSec(target.duration),
            thumbnail: target.thumbnail,
            status: 'queued',
            role: 'source',
            rightsStatus: target.rightsStatus,
            metadata: {
              channel: target.channel,
              viewsLabel: target.viewsLabel,
              resolution: target.resolution,
              collection: collName,
              videoOnly: true,
              ...(target.similarity !== undefined ? { similarity: target.similarity } : {}),
              ...(target.similarityReason ? { similarityReason: target.similarityReason } : {}),
              ...(target.matchedQueries ? { matchedQueries: target.matchedQueries } : {}),
            },
          },
          force
        )
        .then((mat) => {
          rustMaterialsRef.current.set(mat.id, mat)
          markAdded(candidateId, target.sourceUrl)
          setCrawlTasks((prev) => [mapMaterialFromRust(mat), ...prev])
          notify(`已将「${mat.title}」写入 SQLite 素材池`)
        })

    submitAdd(false).catch((err) => {
      const hit = extractCreatedHistoryFromError(err)
      if (hit) {
        const exportLine = hit.lastExportPath ? `\n最近导出：${hit.lastExportPath}` : ''
        const confirmed = window.confirm(
          `该视频已在制作历史中：\n\n` +
            `标题：${hit.title}\n` +
            `状态：${formatHistoryStatusLabel(hit.status)}${hit.exportCount > 0 ? `（导出 ${hit.exportCount} 次）` : ''}\n` +
            `项目：${hit.lastProjectName || hit.lastProjectId || '未知'}\n` +
            `最近时间：${formatShortHistoryDate(hit.lastUsedAt)}\n` +
            `来源地址：${hit.canonicalUrl}${exportLine}\n\n` +
            `是否仍要再次加入素材池？`
        )
        if (confirmed) {
          submitAdd(true).catch((err2) =>
            notify(formatAppError(err2, '再次加入素材池失败'), 'error')
          )
        }
        return
      }
      notify(formatAppError(err, '加入素材池失败'), 'error')
    })
  }

  const startPoolCrawl = (id: string) => {
    if (!isTauri) {
      setCrawlTasks((prev) =>
        prev.map((t) =>
          t.id === id
            ? {
                ...t,
                status: 'crawling',
                progress: 32,
                stepIndex: 1,
                failureReason: undefined,
                subtitle: '正在拉取纯视频画面流（忽略字幕/文案）...',
              }
            : t
        )
      )
      notify('已开始抓取纯视频画面')
      window.setTimeout(() => {
        setCrawlTasks((prev) =>
          prev.map((t) =>
            t.id === id
              ? {
                  ...t,
                  status: 'ready',
                  progress: 100,
                  stepIndex: 3,
                  subtitle: '纯画面已就绪，可创建解说工作台',
                }
              : t
          )
        )
        notify('纯视频画面抓取完成，可创建解说工作台')
      }, 1600)
      return
    }

    const current = rustMaterialsRef.current.get(id)
    const run = async () => {
      const task = await tauriApi.triggerMaterialCrawl(id)
      rustTasksRef.current.set(task.id, task)
      setBatchTasks((prev) => [mapTaskFromRust(task), ...prev])
      if (current?.status === 'candidate') {
        const updated = await tauriApi.updateMaterialStatus({
          materialId: id,
          status: 'queued',
          progress: 0,
        })
        rustMaterialsRef.current.set(updated.id, updated)
        setCrawlTasks((prev) =>
          prev.map((t) => (t.id === id ? mapMaterialFromRust(updated) : t))
        )
      }
      notify('已提交抓取任务至单槽调度队列（由 Python sidecar 执行）', 'info')
    }
    void run().catch((err) => notify(formatAppError(err, '启动抓取失败'), 'error'))
  }

  const retryCrawl = (id: string) => {
    if (!isTauri) {
      setCrawlTasks((prev) =>
        prev.map((t) =>
          t.id === id
            ? {
                ...t,
                status: 'crawling',
                progress: 42,
                failureReason: undefined,
                subtitle: '重新连接并仅获取视频画面流...',
              }
            : t
        )
      )
      notify('已重新发起素材画面抓取')
      window.setTimeout(() => {
        setCrawlTasks((prev) =>
          prev.map((t) =>
            t.id === id
              ? {
                  ...t,
                  status: 'ready',
                  progress: 100,
                  stepIndex: 3,
                  subtitle: '重连成功，纯画面素材已就绪',
                }
              : t
          )
        )
        notify('失败任务重试成功，素材已就绪')
      }, 1500)
      return
    }

    tauriApi
      .retryCrawl(id)
      .then((res) => {
        rustMaterialsRef.current.set(res.material.id, res.material)
        rustTasksRef.current.set(res.task.id, res.task)
        setCrawlTasks((prev) =>
          prev.map((t) => (t.id === id ? mapMaterialFromRust(res.material) : t))
        )
        setBatchTasks((prev) => [mapTaskFromRust(res.task), ...prev])
        notify('已重新加入抓取队列（已创建新任务记录）')
      })
      .catch((err) => notify(formatAppError(err, '重试抓取失败'), 'error'))
  }

  const manualUploadCrawl = (id: string) => {
    if (!isTauri) {
      notify('浏览器预览模式无法调用原生文件选择器导入本地视频（演示模式）', 'info')
      return
    }

    const run = async () => {
      const picked = await tauriApi.pickFile('video')
      if (!picked) return
      notify('正在校验并导入本地视频（复制、计算指纹与去重）...', 'info')
      const updated = await tauriApi.importLocalMaterial({
        projectId: activeProjectIdRef.current,
        filePath: picked,
        materialId: id,
        rightsStatus: 'authorized',
        evidenceRef: 'local-manual-upload',
      })
      rustMaterialsRef.current.set(updated.id, updated)
      setMaterialsVersion((v) => v + 1)
      setCrawlTasks((prev) =>
        prev.map((t) => (t.id === id ? mapMaterialFromRust(updated) : t))
      )
      notify(`已完成本地视频导入「${updated.title}」，正在自动分析并寻找相似视频…`)
      lastSimilarAttemptedSigRef.current = null
      lastSimilarSucceededSigRef.current = null
      pendingAutoSimilarRef.current = { projectId: activeProjectIdRef.current }
      setAutoSimilarTick((t) => t + 1)
    }
    void run().catch((err) => notify(formatAppError(err, '手动上传导入失败'), 'error'))
  }

  const importNewLocalMaterial = (categoryId?: string) => {
    if (!isTauri) {
      notify('浏览器预览模式无法调用原生文件选择器导入本地视频（演示模式）', 'info')
      return
    }
    const run = async () => {
      const picked = await tauriApi.pickFile('video')
      if (!picked) return
      notify('正在校验并导入训练参考视频（仅用于风格训练与相似推荐）...', 'info')
      const created = await tauriApi.importLocalMaterial({
        projectId: activeProjectIdRef.current,
        filePath: picked,
        categoryId: categoryId ?? activeCategoryId,
        rightsStatus: 'authorized',
        evidenceRef: 'local-seed-upload',
      })
      rustMaterialsRef.current.set(created.id, created)
      setMaterialsVersion((v) => v + 1)
      setCrawlTasks((prev) => [mapMaterialFromRust(created), ...prev])
      notify(`已导入训练参考视频「${created.title}」（仅用于训练与推荐，不会进入工作台），正在自动寻找相似视频…`)
      lastSimilarAttemptedSigRef.current = null
      lastSimilarSucceededSigRef.current = null
      pendingAutoSimilarRef.current = { projectId: activeProjectIdRef.current }
      setAutoSimilarTick((t) => t + 1)
    }
    void run().catch((err) => notify(formatAppError(err, '导入本地视频失败'), 'error'))
  }

  const openWorkbenchMaterial = React.useCallback(
    async (id: string, opts?: { navigate?: boolean; silent?: boolean }) => {
      const shouldNavigate = opts?.navigate !== false
      const matchedEp = episodesRef.current.find((e) => e.materialId === id) ?? null
      setActiveEpisodeId(matchedEp?.id ?? null)

      if (!isTauri) {
        const demoTask = crawlTasks.find((t) => t.id === id)
        if (demoTask?.role === 'reference') {
          notify(REFERENCE_ONLY_MATERIAL_MSG, 'warning')
          return
        }
        setCrawlTasks((prev) =>
          prev.map((t) =>
            t.id === id && t.status === 'ready'
              ? { ...t, status: 'used', subtitle: '已送入解说配音工作台制作中' }
              : t
          )
        )
        setActiveMaterialId(id)
        activeMaterialIdRef.current = id
        if (shouldNavigate) setActivePageState('workbench')
        return
      }

      const current = rustMaterialsRef.current.get(id)
      if (current?.role === 'reference') {
        notify(REFERENCE_ONLY_MATERIAL_MSG, 'warning')
        return
      }
      const wasReady = current?.status === 'ready'

      // Clear stale chapters/scripts/undo/redo immediately so previous video never flashes
      const reset = createWorkbenchSwitchState(id)
      setActiveMaterialId(reset.activeMaterialId)
      activeMaterialIdRef.current = reset.activeMaterialId
      chaptersRef.current = reset.chapters
      setChapters(reset.chapters)
      setWorkbenchScripts(reset.workbenchScripts)
      setEdlPast(reset.edlPast)
      setEdlFuture(reset.edlFuture)
      setExportQuality(reset.exportQuality)
      setIsWorkbenchLoading(reset.isWorkbenchLoading)
      setWorkbenchLoadError(reset.workbenchLoadError)
      setMaterialsVersion((v) => v + 1)

      if (shouldNavigate) {
        setActivePageState('workbench')
      }

      try {
        if (wasReady) {
          const updated = await tauriApi.updateMaterialStatus({
            materialId: id,
            status: 'used',
            progress: 100,
          })
          rustMaterialsRef.current.set(updated.id, updated)
          setMaterialsVersion((v) => v + 1)
          setCrawlTasks((prev) =>
            prev.map((t) => (t.id === id ? mapMaterialFromRust(updated) : t))
          )
        }
        await loadWorkbenchForMaterial(id)
        if (!opts?.silent && current) {
          notify(
            wasReady
              ? `已将「${current.title}」加入工作台`
              : `已切换至「${current.title}」`
          )
        }
      } catch (err) {
        notify(formatAppError(err, '打开工作台素材失败'), 'error')
      }
    },
    [isTauri, loadWorkbenchForMaterial, notify]
  )

  const addMaterialsToWorkbench = React.useCallback(
    async (ids: string[]) => {
      const uniqueIds = Array.from(new Set(ids.filter(Boolean)))
      if (uniqueIds.length === 0) return
      if (!isTauri) {
        setCrawlTasks((prev) =>
          prev.map((t) =>
            uniqueIds.includes(t.id) && t.status === 'ready'
              ? { ...t, status: 'used', subtitle: '已送入解说配音工作台制作中' }
              : t
          )
        )
        await openWorkbenchMaterial(uniqueIds[0], { navigate: true })
        return
      }

      let addedCount = 0
      let firstOkId: string | null = null
      for (const id of uniqueIds) {
        const current = rustMaterialsRef.current.get(id)
        if (current?.role === 'reference') {
          notify(REFERENCE_ONLY_MATERIAL_MSG, 'warning')
          continue
        }
        try {
          if (current?.status === 'ready') {
            const updated = await tauriApi.updateMaterialStatus({
              materialId: id,
              status: 'used',
              progress: 100,
            })
            rustMaterialsRef.current.set(updated.id, updated)
            setCrawlTasks((prev) =>
              prev.map((t) => (t.id === id ? mapMaterialFromRust(updated) : t))
            )
            addedCount += 1
          }
          if (!firstOkId) firstOkId = id
          void refreshWorkbenchMaterialStats(id)
        } catch (err) {
          notify(formatAppError(err, `加入「${current?.title ?? id}」失败`), 'error')
        }
      }
      setMaterialsVersion((v) => v + 1)
      if (firstOkId) {
        await openWorkbenchMaterial(firstOkId, { navigate: true, silent: true })
        notify(
          addedCount > 1
            ? `已将 ${addedCount} 部视频加入工作台，当前正在打开第一部`
            : `已加入工作台`
        )
      }
    },
    [isTauri, notify, openWorkbenchMaterial, refreshWorkbenchMaterialStats]
  )

  const markCrawlTaskUsed = (id: string) => {
    void openWorkbenchMaterial(id, { navigate: false })
  }

  const discardCrawlTask = (id: string) => {
    if (!isTauri) {
      setCrawlTasks((prev) =>
        prev.map((t) =>
          t.id === id ? { ...t, status: 'discarded', subtitle: '已标记废弃（可恢复）' } : t
        )
      )
      notify('已将该素材移至已废弃状态', 'info')
      return
    }

    const current = rustMaterialsRef.current.get(id)
    const run = async () => {
      if (current?.status === 'used') {
        // Release active reference first per docs/06 & docs/14 state machine
        await tauriApi.updateMaterialStatus({
          materialId: id,
          status: 'ready',
          progress: 100,
        })
      }
      const updated = await tauriApi.updateMaterialStatus({
        materialId: id,
        status: 'discarded',
      })
      rustMaterialsRef.current.set(updated.id, updated)
      setMaterialsVersion((v) => v + 1)
      setCrawlTasks((prev) =>
        prev.map((t) => (t.id === id ? mapMaterialFromRust(updated) : t))
      )
      notify('已将该素材标记为已废弃', 'info')
    }
    void run().catch((err) => notify(formatAppError(err, '废弃素材失败'), 'error'))
  }

  const restoreCrawlTask = (id: string) => {
    if (!isTauri) {
      notify('已废弃为终态，无法恢复（如需使用请重新加入素材池）', 'warning')
      return
    }

    // `discarded` is terminal in Rust state_machine.rs; surface real backend error rather than faking success
    const current = rustMaterialsRef.current.get(id)
    const targetStatus = current && current.progress >= 100 ? 'ready' : 'queued'
    tauriApi
      .updateMaterialStatus({ materialId: id, status: targetStatus })
      .then((updated) => {
        rustMaterialsRef.current.set(updated.id, updated)
        setCrawlTasks((prev) =>
          prev.map((t) => (t.id === id ? mapMaterialFromRust(updated) : t))
        )
        notify('已恢复素材状态')
      })
      .catch((err) => notify(formatAppError(err, '无法恢复已废弃素材'), 'error'))
  }

  const updateCrawlCollection = (id: string, collection: string, categoryId?: string) => {
    const matchedCat =
      (categoryId ? categories.find((c) => c.id === categoryId) : undefined) ??
      categories.find((c) => c.name === collection)

    if (!isTauri) {
      setCrawlTasks((prev) =>
        prev.map((t) =>
          t.id === id ? { ...t, collection, categoryId: matchedCat?.id } : t
        )
      )
      notify(`已归属到合集「${collection}」`)
      return
    }

    tauriApi
      .updateMaterialMetadata({
        materialId: id,
        ...(matchedCat ? { categoryId: matchedCat.id } : {}),
        metadata: { collection: matchedCat?.name ?? collection },
      })
      .then((updated) => {
        rustMaterialsRef.current.set(updated.id, updated)
        setCrawlTasks((prev) =>
          prev.map((t) => (t.id === id ? mapMaterialFromRust(updated) : t))
        )
        notify(`已将素材归属至「${matchedCat?.name ?? collection}」（已落库）`)
      })
      .catch((err) => notify(formatAppError(err, '更新素材合集归属失败'), 'error'))
  }

  const commitChaptersLocal = React.useCallback((next: WorkbenchChapter[]) => {
    const prev = chaptersRef.current
    const prevPast = edlPast
    const prevFuture = edlFuture
    const computed = recomputeEdl(next)
    setEdlPast((p) => [...p.slice(-29), prev])
    setEdlFuture([])
    chaptersRef.current = computed
    setChapters(computed)
    return { prev, prevPast, prevFuture }
  }, [edlPast, edlFuture])

  const rollbackChapters = React.useCallback(
    (snap: { prev: WorkbenchChapter[]; prevPast: WorkbenchChapter[][]; prevFuture: WorkbenchChapter[][] }) => {
      chaptersRef.current = snap.prev
      setChapters(snap.prev)
      setEdlPast(snap.prevPast)
      setEdlFuture(snap.prevFuture)
    },
    []
  )

  const undoEdl = React.useCallback(() => {
    if (edlPast.length === 0) return
    const previous = edlPast[edlPast.length - 1]
    const current = chaptersRef.current
    setEdlPast((p) => p.slice(0, -1))
    setEdlFuture((f) => [current, ...f.slice(0, 29)])
    const computed = recomputeEdl(previous)
    chaptersRef.current = computed
    setChapters(computed)

    if (isTauri && activeMaterialIdRef.current) {
      tauriApi
        .restoreWorkbenchSnapshot(
          activeMaterialIdRef.current,
          mapChaptersToSnapshotInputs(computed)
        )
        .then((summary) => {
          applyWorkbenchFromRust(summary)
          notify('已撤销上一步时间轴编辑并同步 SQLite', 'info')
        })
        .catch((err) => {
          // Roll back UI on failure
          chaptersRef.current = current
          setChapters(current)
          setEdlPast((p) => [...p, previous])
          setEdlFuture((f) => f.slice(1))
          notify(formatAppError(err, '撤销同步失败'), 'error')
        })
      return
    }
    notify('已撤销上一步时间轴编辑', 'info')
  }, [applyWorkbenchFromRust, edlPast, isTauri, notify])

  const redoEdl = React.useCallback(() => {
    if (edlFuture.length === 0) return
    const next = edlFuture[0]
    const current = chaptersRef.current
    setEdlFuture((f) => f.slice(1))
    setEdlPast((p) => [...p.slice(-29), current])
    const computed = recomputeEdl(next)
    chaptersRef.current = computed
    setChapters(computed)

    if (isTauri && activeMaterialIdRef.current) {
      tauriApi
        .restoreWorkbenchSnapshot(
          activeMaterialIdRef.current,
          mapChaptersToSnapshotInputs(computed)
        )
        .then((summary) => {
          applyWorkbenchFromRust(summary)
          notify('已重做时间轴编辑并同步 SQLite', 'info')
        })
        .catch((err) => {
          chaptersRef.current = current
          setChapters(current)
          setEdlFuture((f) => [next, ...f])
          setEdlPast((p) => p.slice(0, -1))
          notify(formatAppError(err, '重做同步失败'), 'error')
        })
      return
    }
    notify('已重做时间轴编辑', 'info')
  }, [applyWorkbenchFromRust, edlFuture, isTauri, notify])

  const updateChapterSpeed = (id: string, speed: number) => {
    const current = chaptersRef.current
    const target = current.find((c) => c.id === id)
    if (!target) return
    const clamped = roundSec(Math.max(0.5, Math.min(2.0, speed)))
    const prevSnapshot = commitChaptersLocal(updateChapterSpeedById(current, id, clamped))

    if (!isTauri) {
      notify(`已将「${target.title}」倍速调整为 ${clamped}×`)
      return
    }

    tauriApi
      .updateSegmentSpeed(id, clamped)
      .then((summary) => {
        applyWorkbenchFromRust(summary)
        notify(`已将「${target.title}」倍速调整为 ${clamped}×（已落库）`)
      })
      .catch((err) => {
        rollbackChapters(prevSnapshot)
        notify(formatAppError(err, '更新片段倍速失败'), 'error')
      })
  }

  const toggleChapter = (id: string) => {
    const current = chaptersRef.current
    const target = current.find((c) => c.id === id)
    if (!target) return
    const nextStatus = target.status === 'keep' ? 'delete' : 'keep'
    const prevSnapshot = commitChaptersLocal(
      current.map((c) => (c.id === id ? { ...c, status: nextStatus } : c))
    )

    if (!isTauri) {
      notify(
        nextStatus === 'delete'
          ? `已从成片移除「${target.title}」（可恢复）`
          : `已恢复「${target.title}」到成片`
      )
      return
    }

    const req =
      nextStatus === 'delete'
        ? tauriApi.deleteSegment(id)
        : tauriApi.restoreSegment(id)
    req
      .then((summary) => {
        applyWorkbenchFromRust(summary)
        notify(
          nextStatus === 'delete'
            ? `已从成片移除「${target.title}」（已落库）`
            : `已恢复「${target.title}」到成片（已落库）`
        )
      })
      .catch((err) => {
        rollbackChapters(prevSnapshot)
        notify(formatAppError(err, '更新片段状态失败'), 'error')
      })
  }

  const applyAllCutSuggestions = () => {
    const current = chaptersRef.current
    const prevSnapshot = commitChaptersLocal(
      current.map((c) => (c.aiSuggestedDelete ? { ...c, status: 'delete' } : c))
    )

    if (!isTauri || !activeMaterialIdRef.current) {
      notify('已全部采纳 AI 删减建议（仍可逐段恢复）')
      return
    }

    tauriApi
      .adoptAllDeletionSuggestions(activeMaterialIdRef.current)
      .then((summary) => {
        applyWorkbenchFromRust(summary)
        notify('已全部采纳 AI 删减建议（已落库）')
      })
      .catch((err) => {
        rollbackChapters(prevSnapshot)
        notify(formatAppError(err, '批量采纳建议失败'), 'error')
      })
  }

  const restoreAllChapters = () => {
    const current = chaptersRef.current
    const prevSnapshot = commitChaptersLocal(current.map((c) => ({ ...c, status: 'keep' })))

    if (!isTauri || !activeMaterialIdRef.current) {
      notify('已恢复全部段落为保留状态')
      return
    }

    tauriApi
      .restoreAllSegments(activeMaterialIdRef.current)
      .then((summary) => {
        applyWorkbenchFromRust(summary)
        notify('已恢复全部段落为保留状态（已落库）')
      })
      .catch((err) => {
        rollbackChapters(prevSnapshot)
        notify(formatAppError(err, '全部恢复失败'), 'error')
      })
  }

  const splitChapterAtPlayhead = (timelineSec: number) => {
    const current = chaptersRef.current
    const hit = mapTimelineToSource(current, timelineSec)
    const result = splitChapterAtTimeline(current, timelineSec)
    if (!result.newChapterId || !hit) {
      return {
        ok: false,
        newChapterId: null,
        message: result.splitError ?? '当前位置无法分割',
      }
    }

    const prevSnapshot = commitChaptersLocal(result.chapters)
    if (!isTauri) {
      return {
        ok: true,
        newChapterId: result.newChapterId,
        message: '已在播放头位置拆分为两段（可撤销）',
      }
    }

    const segId = hit.clip.chapter.id
    const splitAtSrc =
      hit.offsetInClip < 0.5 || hit.clip.duration - hit.offsetInClip < 0.5
        ? roundSec(hit.clip.srcIn + hit.clip.duration / 2)
        : roundSec(hit.srcTime)

    tauriApi
      .splitSegment(segId, splitAtSrc)
      .then((res) => {
        applyWorkbenchFromRust(res.summary)
      })
      .catch((err) => {
        rollbackChapters(prevSnapshot)
        notify(formatAppError(err, '分割片段失败'), 'error')
      })

    return {
      ok: true,
      newChapterId: result.newChapterId,
      message: '已在播放头位置拆分为两段（正在写入 SQLite）',
    }
  }

  const previewTrimChapter = (
    id: string,
    nextSrcIn: number,
    nextSrcOut: number,
    sourceDurationSec: number
  ) => {
    const next = trimChapterEdges(chaptersRef.current, id, nextSrcIn, nextSrcOut, sourceDurationSec)
    chaptersRef.current = next
    setChapters(next)
  }

  const commitTrimChapter = (
    snapshotBeforeDrag: WorkbenchChapter[],
    id: string,
    nextSrcIn: number,
    nextSrcOut: number,
    sourceDurationSec: number
  ) => {
    const next = trimChapterEdges(snapshotBeforeDrag, id, nextSrcIn, nextSrcOut, sourceDurationSec)
    const trimmedTarget = next.find((c) => c.id === id)
    setEdlPast((p) => [...p.slice(-29), snapshotBeforeDrag])
    setEdlFuture([])
    chaptersRef.current = next
    setChapters(next)

    if (!isTauri || !trimmedTarget) {
      notify('已完成片段裁边（可撤销）')
      return
    }

    tauriApi
      .trimSegment(id, trimmedTarget.srcIn, trimmedTarget.srcOut)
      .then((summary) => {
        applyWorkbenchFromRust(summary)
        notify('已完成片段裁边（已落库）')
      })
      .catch((err) => {
        chaptersRef.current = snapshotBeforeDrag
        setChapters(snapshotBeforeDrag)
        setEdlPast((p) => p.slice(0, -1))
        notify(formatAppError(err, '裁边未通过校验'), 'error')
      })
  }

  const reorderChapters = (fromId: string, toId: string) => {
    const current = chaptersRef.current
    const next = reorderChaptersById(current, fromId, toId)
    if (next === current) return
    const prevSnapshot = commitChaptersLocal(next)

    if (!isTauri) {
      notify('已重排片段顺序并自动贴合时间轴')
      return
    }

    tauriApi
      .reorderSegments(next.map((c) => c.id))
      .then((summary) => {
        applyWorkbenchFromRust(summary)
        notify('已重排片段顺序并同步 SQLite')
      })
      .catch((err) => {
        rollbackChapters(prevSnapshot)
        notify(formatAppError(err, '重排片段失败'), 'error')
      })
  }

  const moveChapterStep = (id: string, direction: -1 | 1) => {
    const current = chaptersRef.current
    const next = moveChapterByStep(current, id, direction)
    if (next === current) return
    const prevSnapshot = commitChaptersLocal(next)

    if (!isTauri) {
      notify(direction < 0 ? '已将片段前移一位' : '已将片段后移一位')
      return
    }

    tauriApi
      .reorderSegments(next.map((c) => c.id))
      .then((summary) => {
        applyWorkbenchFromRust(summary)
        notify(direction < 0 ? '已将片段前移一位（已落库）' : '已将片段后移一位（已落库）')
      })
      .catch((err) => {
        rollbackChapters(prevSnapshot)
        notify(formatAppError(err, '调整片段顺序失败'), 'error')
      })
  }

  const updateChapterScript = (id: string, text: string) => {
    setChapters((prev) => {
      const next = prev.map((c) => (c.id === id ? { ...c, scriptText: text } : c))
      chaptersRef.current = next
      return next
    })

    if (!isTauri) return
    const existingTimer = scriptTimersRef.current.get(id)
    if (existingTimer) window.clearTimeout(existingTimer)

    const timer = window.setTimeout(() => {
      scriptTimersRef.current.delete(id)
      const scriptId = scriptIdBySegmentRef.current.get(id)
      const promise = scriptId
        ? tauriApi.updateScript(scriptId, text)
        : tauriApi.upsertScriptForSegment(id, text)
      promise
        .then((saved) => {
          scriptIdBySegmentRef.current.set(saved.segmentId, saved.id)
          setWorkbenchScripts((prev) => {
            const exists = prev.some((l) => l.id === saved.id)
            return exists
              ? prev.map((l) => (l.id === saved.id ? mapScriptFromRust(saved) : l))
              : [...prev, mapScriptFromRust(saved)]
          })
          setChapters((prev) => {
            const next = prev.map((c) =>
              c.id === id ? { ...c, deAiFlags: saved.deAiFlags } : c
            )
            chaptersRef.current = next
            return next
          })
        })
        .catch((err) => notify(formatAppError(err, '保存文案失败'), 'error'))
    }, 350)
    scriptTimersRef.current.set(id, timer)
  }

  const updateVoiceSegmentText = (id: string, text: string) => {
    setVoiceSegments((prev) =>
      prev.map((seg) =>
        seg.id === id
          ? { ...seg, text, durationSec: Number(Math.max(1.5, text.length * 0.28).toFixed(1)) }
          : seg
      )
    )
  }

  const rewriteVoiceSegment = (id: string) => {
    setVoiceSegments((prev) =>
      prev.map((seg, idx) =>
        seg.id === id
          ? {
              ...seg,
              text: REWRITE_POOL[(idx + Math.floor(Math.random() * 4)) % REWRITE_POOL.length],
            }
          : seg
      )
    )
    notify('AI 已完成该句原创重写并通过原创性检查')
  }

  const changeVoiceSegmentTone = (id: string, tone: string) => {
    setVoiceSegments((prev) => prev.map((seg) => (seg.id === id ? { ...seg, tone } : seg)))
  }

  const addVoiceSegment = () => {
    const nextIndex = voiceSegments.length + 1
    setVoiceSegments((prev) => [
      ...prev,
      {
        id: `vo-${Date.now()}`,
        index: nextIndex,
        structure: 'ending',
        timeRange: `00:${24 + nextIndex * 4}-00:${28 + nextIndex * 4}`,
        text: '记录每一次热爱的瞬间，下期视频我们不见不散！',
        durationSec: 4.1,
        tone: '温暖治愈',
        originalityPassed: true,
        thumbnail: '',
      },
    ])
    notify('已添加新的文案分段')
  }

  const togglePauseTask = (id: string) => {
    if (!isTauri) {
      const target = batchTasks.find((t) => t.id === id)
      if (!target) return
      if (target.status !== 'queued' && target.status !== 'paused') {
        notify('暂停仅适用于排队中任务；运行中任务暂不支持原地暂停，请先取消后重试', 'warning')
        return
      }
      setBatchTasks((prev) =>
        prev.map((t) =>
          t.id === id
            ? t.status === 'paused'
              ? { ...t, status: 'queued', statusText: '排队中' }
              : { ...t, status: 'paused', statusText: '已暂停' }
            : t
        )
      )
      notify(target.status === 'paused' ? '任务已重新加入队列' : '排队任务已暂停调度')
      return
    }
    const raw = rustTasksRef.current.get(id)
    if (raw && raw.status !== 'queued' && raw.status !== 'paused') {
      notify('暂停仅适用于排队中任务；运行中任务暂不支持原地暂停，请先取消后重试', 'warning')
      return
    }
    const req = raw?.status === 'paused' ? tauriApi.resumeTask(id) : tauriApi.pauseTask(id)
    req
      .then((updated) => {
        rustTasksRef.current.set(updated.id, updated)
        setBatchTasks((prev) =>
          prev.map((t) => (t.id === id ? mapTaskFromRust(updated) : t))
        )
        notify(updated.status === 'paused' ? '排队任务已暂停调度' : '任务已重新加入队列')
      })
      .catch((err) => notify(formatAppError(err, '切换任务状态失败'), 'error'))
  }

  const cancelTask = (id: string) => {
    if (!isTauri) {
      setBatchTasks((prev) => prev.filter((t) => t.id !== id))
      notify('已取消并移除该队列任务')
      return
    }
    tauriApi
      .cancelTask(id)
      .then((updated) => {
        rustTasksRef.current.set(updated.id, updated)
        setBatchTasks((prev) =>
          prev.map((t) => (t.id === id ? mapTaskFromRust(updated) : t))
        )
        notify('任务已取消（历史记录已保留）')
      })
      .catch((err) => notify(formatAppError(err, '取消任务失败'), 'error'))
  }

  const retryTask = (id: string) => {
    if (!isTauri) {
      setBatchTasks((prev) =>
        prev.map((t) =>
          t.id === id
            ? {
                ...t,
                status: t.stage === 'crawl' ? 'crawling' : 'vision',
                statusText: '重试中',
                failureReason: undefined,
                progress: 45,
              }
            : t
        )
      )
      notify('已重新启动失败任务')
      return
    }
    tauriApi
      .retryTask(id)
      .then((created) => {
        rustTasksRef.current.set(created.id, created)
        setBatchTasks((prev) => [mapTaskFromRust(created), ...prev])
        notify(`已创建重试任务（第 ${created.attempt} 次尝试）`)
      })
      .catch((err) => notify(formatAppError(err, '重试任务失败'), 'error'))
  }

  const getMaterialRelatedCounts = React.useCallback(async (materialId: string) => {
    if (!isTauri) return null
    try {
      return await tauriApi.getMaterialRelatedCounts(materialId)
    } catch {
      return null
    }
  }, [isTauri])

  const deleteMaterial = React.useCallback(
    async (opts: { materialId: string; deleteFiles: boolean; force: boolean }): Promise<boolean> => {
      if (!isTauri) {
        setCrawlTasks((prev) => prev.filter((t) => t.id !== opts.materialId))
        notify('已从演示列表移除素材')
        return true
      }
      try {
        const deletedPath = rustMaterialsRef.current.get(opts.materialId)?.filePath ?? null
        const prevWorkbenchEntries = deriveWorkbenchMaterials({
          materials: Array.from(rustMaterialsRef.current.values()),
          statsByMaterial: workbenchStatsByMaterial,
          tasks: Array.from(rustTasksRef.current.values()),
          exportsList,
          activeMaterialId: activeMaterialIdRef.current,
        })
        const nextWorkbenchId = pickNextWorkbenchMaterialId(prevWorkbenchEntries, opts.materialId)
        const res = await tauriApi.deleteMaterial(opts)
        rustMaterialsRef.current.delete(opts.materialId)
        autoAnalyzedMaterialIdsRef.current.delete(opts.materialId)
        setWorkbenchStatsByMaterial((prev) => {
          if (!(opts.materialId in prev)) return prev
          const next = { ...prev }
          delete next[opts.materialId]
          return next
        })
        setWorkbenchAnalyzeErrorByMat((prev) => {
          if (!(opts.materialId in prev)) return prev
          const next = { ...prev }
          delete next[opts.materialId]
          return next
        })
        setMaterialsVersion((v) => v + 1)
        setCrawlTasks((prev) => prev.filter((t) => t.id !== opts.materialId))
        if (deletedPath) {
          setSelectedRefVideoPaths((prev) => prev.filter((p) => p !== deletedPath))
          setLocalSeedPaths((prev) => prev.filter((p) => p !== deletedPath))
        }
        if (activeMaterialIdRef.current === opts.materialId) {
          const fallbackId =
            nextWorkbenchId ?? Array.from(rustMaterialsRef.current.values())[0]?.id ?? null
          if (fallbackId) {
            void loadWorkbenchForMaterial(fallbackId, { resetBeforeLoad: true }).catch(() => {})
          } else {
            const reset = createWorkbenchSwitchState(null)
            setActiveMaterialId(reset.activeMaterialId)
            activeMaterialIdRef.current = reset.activeMaterialId
            chaptersRef.current = reset.chapters
            setChapters(reset.chapters)
            setWorkbenchScripts(reset.workbenchScripts)
            setEdlPast(reset.edlPast)
            setEdlFuture(reset.edlFuture)
            setExportQuality(reset.exportQuality)
            setIsWorkbenchLoading(false)
            setWorkbenchLoadError(null)
          }
        }
        // Refresh tasks & style profiles so removed source_videos entries disappear immediately
        const pid = activeProjectIdRef.current
        const [tasksRes, profilesRes] = await Promise.allSettled([
          tauriApi.listTasks(pid),
          tauriApi.listStyleProfiles(pid),
        ])
        if (tasksRes.status === 'fulfilled') {
          const nextMap = new Map<string, TaskRecord>()
          for (const t of tasksRes.value) nextMap.set(t.id, t)
          rustTasksRef.current = nextMap
          setBatchTasks(tasksRes.value.map(mapTaskFromRust))
        }
        if (profilesRes.status === 'fulfilled') {
          setStyleProfiles(profilesRes.value)
          setSelectedStyleProfile((prev) => {
            if (!prev) return profilesRes.value[0] ?? null
            return profilesRes.value.find((p) => p.id === prev.id) ?? profilesRes.value[0] ?? null
          })
        }
        // Reset similar-search cache signature; re-run automatically if real videos remain
        lastSimilarAttemptedSigRef.current = null
        lastSimilarSucceededSigRef.current = null
        const hasRemainingReal = Array.from(rustMaterialsRef.current.values()).some(
          (m) => m.status !== 'discarded' && Boolean(m.filePath?.trim()) && !m.filePath?.trim().startsWith('/demo/')
        )
        if (hasRemainingReal) {
          pendingAutoSimilarRef.current = { projectId: pid }
          setAutoSimilarTick((t) => t + 1)
        } else {
          setSimilarResult(null)
          setSimilarCandidates([])
        }
        const exportNote =
          res.unlinkedExportsCount > 0 ? `，已保留 ${res.unlinkedExportsCount} 条导出记录` : ''
        const fileNote =
          res.deletedFiles.length > 0 ? `，已清理 ${res.deletedFiles.length} 个本地文件` : ''
        notify(`已删除「${res.title}」${exportNote}${fileNote}`)
        return true
      } catch (err) {
        notifyError(err, '删除素材失败')
        return false
      }
    },
    [exportsList, isTauri, loadWorkbenchForMaterial, notify, notifyError, workbenchStatsByMaterial]
  )

  const deleteTask = React.useCallback(
    async (taskId: string) => {
      if (!isTauri) {
        setBatchTasks((prev) => prev.filter((t) => t.id !== taskId))
        notify('已删除任务记录')
        return
      }
      try {
        await tauriApi.deleteTask(taskId)
        rustTasksRef.current.delete(taskId)
        setBatchTasks((prev) => prev.filter((t) => t.id !== taskId))
        notify('已删除任务记录')
      } catch (err) {
        notifyError(err, '删除任务失败')
      }
    },
    [isTauri, notify, notifyError]
  )

  const clearTaskHistory = React.useCallback(
    async (filter: 'all_terminal' | 'completed' | 'failed' | 'cancelled') => {
      if (!isTauri) {
        setBatchTasks((prev) =>
          prev.filter((t) => {
            if (filter === 'completed') return t.status !== 'voiced' && t.status !== 'exported'
            if (filter === 'failed') return t.status !== 'failed'
            if (filter === 'cancelled') return t.status !== 'cancelled'
            return t.status === 'queued' || t.status === 'paused' || t.status === 'crawling' || t.status === 'vision' || t.status === 'cutting' || t.status === 'scripting' || t.status === 'scoring' || t.status === 'analyzing'
          })
        )
        notify('已清理演示任务历史')
        return
      }
      try {
        const res = await tauriApi.clearTaskHistory({
          projectId: activeProjectIdRef.current || undefined,
          status: filter,
        })
        const refreshed = await tauriApi.listTasks(activeProjectIdRef.current)
        const nextMap = new Map<string, TaskRecord>()
        for (const t of refreshed) nextMap.set(t.id, t)
        rustTasksRef.current = nextMap
        setBatchTasks(refreshed.map(mapTaskFromRust))
        const skippedNote =
          res.skippedBudgetSettledCount > 0
            ? `（已保留 ${res.skippedBudgetSettledCount} 条本月已结算预算任务）`
            : ''
        notify(`已清理 ${res.deletedCount} 条任务历史${skippedNote}`)
      } catch (err) {
        notifyError(err, '清理任务历史失败')
      }
    },
    [isTauri, notify, notifyError]
  )

  const updateSettings = (patch: Partial<AppSettings>, silent = false) => {
    const prevUi = settingsRef.current
    const nextUi: AppSettings = { ...prevUi, ...patch }
    settingsRef.current = nextUi
    setSettings(nextUi)

    if (!isTauri || !rustSettingsRef.current) {
      if (!silent) notify('系统设置已实时保存')
      return
    }

    const payload = mapSettingsToRust(nextUi, rustSettingsRef.current)
    tauriApi
      .updateSettings(payload)
      .then((saved) => {
        rustSettingsRef.current = saved
        if (!silent) notify('系统设置已写入 SQLite')
      })
      .catch((err) => {
        // Full optimistic rollback on failure (RV-06).
        settingsRef.current = prevUi
        setSettings(prevUi)
        notify(formatAppError(err, '保存设置失败，已回滚'), 'error')
      })
  }

  const startDemoDownload = React.useCallback(
    (modelId: string) => {
      if (demoDownloadTimersRef.current.has(modelId)) return
      let pct = 5
      setModels((prev) =>
        prev.map((m) =>
          m.id === modelId
            ? { ...m, status: 'downloading', progress: pct, stage: '演示模式模拟下载中…', errorMessage: undefined }
            : m
        )
      )
      setModelProgressMap((prev) => ({
        ...prev,
        [modelId]: {
          modelId,
          taskId: `demo-${modelId}`,
          stage: 'downloading',
          progress: pct,
          status: 'downloading',
          message: '演示模式模拟下载中…',
        },
      }))
      const timer = window.setInterval(() => {
        pct = Math.min(100, pct + 20)
        if (pct >= 100) {
          window.clearInterval(timer)
          demoDownloadTimersRef.current.delete(modelId)
          setModels((prev) => {
            const next = prev.map((m) =>
              m.id === modelId
                ? {
                    ...m,
                    status: 'installed' as const,
                    progress: 100,
                    installedBytes: m.totalBytes ?? Math.round(m.sizeGb * 1_000_000_000),
                    stage: '演示安装完成',
                    errorMessage: undefined,
                  }
                : m
            )
            const gb = Math.round(
              next
                .filter((m) => m.status === 'installed' || m.status === 'ready')
                .reduce((a, m) => a + m.sizeGb, 0) * 10
            ) / 10
            setSettings((s) => ({ ...s, localModels: next, modelCacheGb: gb }))
            return next
          })
          setModelProgressMap((prev) => {
            const copy = { ...prev }
            delete copy[modelId]
            return copy
          })
          notify('演示模式：模拟下载完成（桌面端将从官方源真实下载并校验）', 'info')
          return
        }
        setModelProgressMap((prev) => ({
          ...prev,
          [modelId]: {
            modelId,
            taskId: `demo-${modelId}`,
            stage: 'downloading',
            progress: pct,
            status: 'downloading',
            message: `演示模式模拟下载 ${pct}%…`,
          },
        }))
        setModels((prev) =>
          prev.map((m) =>
            m.id === modelId ? { ...m, status: 'downloading', progress: pct, stage: `演示下载 ${pct}%` } : m
          )
        )
      }, 280)
      demoDownloadTimersRef.current.set(modelId, timer)
    },
    [notify]
  )

  const downloadModel = React.useCallback(
    async (modelId: string) => {
      if (!isTauri) {
        startDemoDownload(modelId)
        return
      }
      try {
        await tauriApi.downloadModel(modelId)
        notify('已提交模型下载任务，请在下方查看实时进度')
      } catch (err) {
        notifyError(err, '启动模型下载失败')
      }
    },
    [isTauri, notify, notifyError, startDemoDownload]
  )

  const cancelModelDownload = React.useCallback(
    async (modelId: string) => {
      if (!isTauri) {
        const timer = demoDownloadTimersRef.current.get(modelId)
        if (timer) {
          window.clearInterval(timer)
          demoDownloadTimersRef.current.delete(modelId)
        }
        setModels((prev) =>
          prev.map((m) =>
            m.id === modelId ? { ...m, status: 'cancelled', progress: 0, stage: '已取消演示下载' } : m
          )
        )
        setModelProgressMap((prev) => {
          const copy = { ...prev }
          delete copy[modelId]
          return copy
        })
        notify('已取消演示下载', 'info')
        return
      }
      try {
        await tauriApi.cancelModelDownload(modelId)
        notify('已请求取消模型下载', 'info')
      } catch (err) {
        notifyError(err, '取消模型下载失败')
      }
    },
    [isTauri, notify, notifyError]
  )

  const verifyModel = React.useCallback(
    async (modelId: string) => {
      if (!isTauri) {
        notify('演示模式：模型完整性校验通过', 'info')
        return
      }
      try {
        await tauriApi.verifyModel(modelId)
        notify('已开始校验模型文件完整性…', 'info')
      } catch (err) {
        notifyError(err, '校验模型失败')
      }
    },
    [isTauri, notify, notifyError]
  )

  const deleteModel = React.useCallback(
    async (modelId: string) => {
      if (!isTauri) {
        setModels((prev) => {
          const next = prev.map((m) =>
            m.id === modelId
              ? { ...m, status: 'missing' as const, progress: 0, installedBytes: 0, stage: undefined }
              : m
          )
          const gb = Math.round(
            next
              .filter((m) => m.status === 'installed' || m.status === 'ready')
              .reduce((a, m) => a + m.sizeGb, 0) * 10
          ) / 10
          setSettings((s) => ({ ...s, localModels: next, modelCacheGb: gb }))
          return next
        })
        notify('演示模式：已移除模型权重状态', 'info')
        return
      }
      try {
        await tauriApi.deleteModel(modelId)
        notify('已提交模型删除请求', 'info')
        await refreshModels()
      } catch (err) {
        notifyError(err, '删除模型失败')
      }
    },
    [isTauri, notify, notifyError, refreshModels]
  )

  const deleteModelsBatch = React.useCallback(
    async (modelIds: string[]) => {
      const uniqueIds = Array.from(new Set(modelIds.filter(Boolean)))
      if (uniqueIds.length === 0) return
      if (!isTauri) {
        const dropSet = new Set(uniqueIds)
        setModels((prev) =>
          prev.map((m) =>
            dropSet.has(m.id)
              ? { ...m, status: 'missing' as const, progress: 0, installedBytes: 0, stage: undefined }
              : m
          )
        )
        notify(`演示模式：已卸载 ${uniqueIds.length} 个旧模型`, 'info')
        return
      }
      let succeeded = 0
      for (const id of uniqueIds) {
        try {
          await tauriApi.deleteModel(id)
          succeeded += 1
        } catch (err) {
          notifyError(err, `卸载模型 ${id} 失败`)
        }
      }
      if (succeeded > 0) {
        notify(`已提交卸载 ${succeeded} 个旧模型，正在释放磁盘空间`, 'success')
        await refreshModels()
      }
    },
    [isTauri, notify, notifyError, refreshModels]
  )

  const selectActiveModel = React.useCallback(
    async (role: 'vlm' | 'llm' | 'asr', modelId: string) => {
      const roleUpper = role.toUpperCase()
      if (!isTauri) {
        setModels((prev) =>
          prev.map((m) =>
            m.role === roleUpper ? { ...m, active: m.id === modelId } : m
          )
        )
        setSettings((prev) => ({
          ...prev,
          ...(role === 'vlm'
            ? { activeVlmModelId: modelId }
            : role === 'llm'
              ? { activeLlmModelId: modelId }
              : { activeAsrModelId: modelId }),
        }))
        notify(`演示模式：已将 ${roleUpper} 默认模型切换为 ${modelId}`)
        return
      }
      try {
        const res = await tauriApi.setActiveModel(role, modelId)
        rustSettingsRef.current = res.settings
        setSettings((prev) => mapSettingsFromRust(res.settings, prev))
        notify(res.message)
        await refreshModels()
      } catch (err) {
        notifyError(err, `切换 ${roleUpper} 默认模型失败`)
      }
    },
    [isTauri, notify, notifyError, refreshModels]
  )

  const switchModelAndUninstallOld = React.useCallback(
    async (
      switchTargets: Array<{ role: 'vlm' | 'llm' | 'asr'; modelId: string }>,
      oldModelIds: string[]
    ) => {
      for (const target of switchTargets) {
        await selectActiveModel(target.role, target.modelId)
      }
      const keepSet = new Set(switchTargets.map((t) => t.modelId))
      const toRemove = oldModelIds.filter((id) => id && !keepSet.has(id))
      if (toRemove.length > 0) {
        await deleteModelsBatch(toRemove)
      }
      setRecentlyInstalledModelIds([])
    },
    [deleteModelsBatch, selectActiveModel]
  )

  const dismissRecentlyInstalledModels = React.useCallback(() => {
    setRecentlyInstalledModelIds([])
  }, [])

  const fetchOnlineModels = React.useCallback(
    async (params?: { role?: string; query?: string }) => {
      setOnlineLoading(true)
      try {
        if (!isTauri) {
          setOnlineModels({
            onlineReachable: true,
            sourceNote: '浏览器演示模式',
            error: null,
            models: [],
          })
          return
        }
        const res = await tauriApi.discoverOnlineModels({
          role: params?.role,
          query: params?.query,
          memoryGb: deviceInfo?.totalMemoryGb ? Math.round(deviceInfo.totalMemoryGb) : undefined,
        })
        setOnlineModels(res)
      } catch (err) {
        notifyError(err, '联网获取在线模型推荐失败')
      } finally {
        setOnlineLoading(false)
      }
    },
    [deviceInfo?.totalMemoryGb, isTauri, notifyError]
  )

  const pullOllamaModel = React.useCallback(
    async (tag: string) => {
      const clean = tag.trim()
      if (!clean) return
      setPullingTag(clean)
      try {
        if (!isTauri) {
          notify(`演示模式：已开始拉取 Ollama 标签 ${clean}`, 'info')
          setPullingTag(null)
          return
        }
        const res = await tauriApi.pullOllamaModel(clean)
        notify(res.message || `已开始拉取 Ollama 模型 ${clean}`, 'info')
      } catch (err) {
        setPullingTag(null)
        notifyError(err, `拉取 Ollama 模型 ${clean} 失败`)
      }
    },
    [isTauri, notify, notifyError]
  )

  const compareLocalModels = React.useCallback(
    async (params: {
      role: 'vlm' | 'llm'
      modelA: string
      modelB: string
      samplePath?: string | null
      sampleText?: string | null
    }) => {
      setComparingModels(true)
      try {
        if (!isTauri) {
          notify('浏览器预览模式无法执行本机实测对比', 'info')
          return
        }
        const res = await tauriApi.compareLocalModels(params)
        setCompareResult(res)
        if (res.modelA.error || res.modelB.error) {
          notify('对比已完成，但其中有模型返回异常，请查看详情', 'warning')
        } else {
          notify('双模型本机实测对比完成')
        }
      } catch (err) {
        notifyError(err, '执行双模型实测对比失败')
      } finally {
        setComparingModels(false)
      }
    },
    [isTauri, notify, notifyError]
  )

  const openExternalUrl = React.useCallback(
    async (url: string) => {
      if (!url) return
      try {
        await tauriApi.openExternalUrl(url)
      } catch (err) {
        notifyError(err, '打开外部链接失败')
      }
    },
    [notifyError]
  )

  const upgradeRecommendedModels = React.useCallback(
    async (modelIds: string[]) => {
      const uniqueIds = Array.from(new Set(modelIds.filter(Boolean)))
      if (uniqueIds.length === 0) return
      setUpgradingRecommended(true)
      try {
        const names = uniqueIds
          .map((id) => modelsRef.current.find((m) => m.id === id)?.name ?? id)
          .join('、')
        if (!isTauri) {
          for (const id of uniqueIds) {
            startDemoDownload(id)
          }
          notify(`演示模式：已开始一键升级（${names}）`, 'info')
          return
        }
        let queued = 0
        for (const id of uniqueIds) {
          try {
            await tauriApi.downloadModel(id)
            queued += 1
          } catch (err) {
            notifyError(err, `排队下载 ${id} 失败`)
            break
          }
        }
        if (queued > 0) {
          notify(`已开启一键升级（${queued} 个模型：${names}），将依次自动下载并校验`, 'success')
        }
      } finally {
        setUpgradingRecommended(false)
      }
    },
    [isTauri, notify, notifyError, startDemoDownload]
  )

  const downloadAllMissingModels = React.useCallback(async () => {
    const missing = modelsRef.current.filter(
      (m) => m.required !== false && m.status !== 'installed' && m.status !== 'ready'
    )
    if (missing.length === 0) {
      notify('全部必需模型均已安装')
      return
    }
    setDownloadingAll(true)
    try {
      if (!isTauri) {
        for (const m of missing) {
          startDemoDownload(m.id)
        }
        notify(`演示模式：已排队模拟下载 ${missing.length} 个必需模型`, 'info')
        return
      }
      for (const m of missing) {
        try {
          await tauriApi.downloadModel(m.id)
        } catch (err) {
          notifyError(err, `下载 ${m.name} 失败`)
          break
        }
      }
      notify(`已提交 ${missing.length} 个必需模型的下载任务`)
    } finally {
      setDownloadingAll(false)
    }
  }, [isTauri, notify, notifyError, startDemoDownload])

  const openModelsDir = React.useCallback(async () => {
    if (!isTauri) {
      notify('浏览器预览模式无法打开本地文件夹', 'info')
      return
    }
    try {
      const opened = await tauriApi.openModelsDir()
      notify(`已在访达中打开：${opened}`)
    } catch (err) {
      notifyError(err, '打开模型目录失败')
    }
  }, [isTauri, notify, notifyError])

  const changeModelsDir = React.useCallback(
    async (newPath: string): Promise<boolean> => {
      if (!isTauri) {
        notify('浏览器预览模式无法更改本地模型目录', 'info')
        return false
      }
      try {
        const info = await tauriApi.setModelsDir(newPath)
        setModelsDirInfo(info)
        setSettings((prev) => ({ ...prev, modelsRoot: info.modelsRoot }))
        notify(`模型目录已切换至：${info.modelsRoot}`)
        await refreshModels()
        return true
      } catch (err) {
        notifyError(err, '更改模型目录失败')
        return false
      }
    },
    [isTauri, notify, notifyError, refreshModels]
  )

  const clearCache = () => {
    if (isTauri) {
      void tauriApi
        .clearTempCache()
        .then((res) => {
          setSettings((prev) => ({
            ...prev,
            cacheGb: Math.round((res.storage.tempCacheBytes / 1_000_000_000) * 100) / 100,
            cachePercent: 0,
          }))
          notify(`已清理 ${res.removedEntries} 项临时缓存`)
        })
        .catch((err) => notify(formatAppError(err, '清理临时缓存失败'), 'error'))
      return
    }
    const freed = settings.cacheGb
    setSettings((prev) => ({ ...prev, cacheGb: 0, cachePercent: 0 }))
    notify(`演示模式：已重置 ${freed.toFixed(1)} GB 临时缓存显示`)
  }

  const clearModelCache = () => {
    if (isTauri) {
      notify('为防止误删已安装权重，请在「模型与推理」列表中逐项确认删除', 'warning')
      return
    }
    const freed = settings.modelCacheGb
    const nextModels = modelsRef.current.map((m) => ({
      ...m,
      status: 'missing' as const,
      installedBytes: 0,
      progress: 0,
    }))
    setModels(nextModels)
    updateSettings({ modelCacheGb: 0, localModels: nextModels }, true)
    notify(`已清空演示模式 ${freed.toFixed(1)} GB 模型状态`, 'warning')
  }

  // Sidecar supervision actions (Settings page)
  const refreshSidecarStatus = React.useCallback(async () => {
    if (!isTauri) return
    try {
      const st = await tauriApi.getSidecarStatus()
      setSidecarStatus(st)
      setSettings((prev) => ({ ...prev, localServiceRunning: st.state === 'running' }))
    } catch (err) {
      notify(formatAppError(err, '查询 sidecar 状态失败'), 'error')
    }
  }, [isTauri, notify])

  const startSidecar = React.useCallback(async () => {
    if (!isTauri) {
      notify('浏览器预览模式无法启动本地 Python sidecar', 'info')
      return
    }
    try {
      const st = await tauriApi.startSidecar()
      setSidecarStatus(st)
      setSettings((prev) => ({ ...prev, localServiceRunning: st.state === 'running' }))
      notify(`Python sidecar 已启动（PID ${st.pid ?? '-'}）`)
      window.setTimeout(() => void refreshModels(), 1500)
    } catch (err) {
      notify(formatAppError(err, '启动 sidecar 失败'), 'error')
      await refreshSidecarStatus()
    }
  }, [isTauri, notify, refreshModels, refreshSidecarStatus])

  const stopSidecar = React.useCallback(async () => {
    if (!isTauri) {
      notify('浏览器预览模式无法停止本地 Python sidecar', 'info')
      return
    }
    try {
      const st = await tauriApi.stopSidecar()
      setSidecarStatus(st)
      setSidecarHealth(null)
      setSettings((prev) => ({ ...prev, localServiceRunning: false }))
      notify('Python sidecar 已停止')
    } catch (err) {
      notify(formatAppError(err, '停止 sidecar 失败'), 'error')
    }
  }, [isTauri, notify])

  const checkSidecarHealth = React.useCallback(async () => {
    if (!isTauri) {
      notify('浏览器预览模式无法探测本地 Python sidecar 健康状态', 'info')
      return
    }
    try {
      const health = await tauriApi.checkSidecarHealth()
      setSidecarHealth(health)
      notify(`Sidecar 健康检查通过（${health.latencyMs}ms）`)
    } catch (err) {
      setSidecarHealth(null)
      notify(formatAppError(err, 'Sidecar 健康检查未通过'), 'warning')
    }
  }, [isTauri, notify])

  const exportPlaceholder = React.useCallback(
    async (
      publishMeta?: PublishMetadataInput,
      exportOptions?: ExportOptionsInput
    ): Promise<boolean> => {
      if (!isTauri) return true
      const matId = activeMaterialIdRef.current
      if (!matId) {
        notify('当前没有可导出的素材', 'warning')
        return false
      }
      try {
        const res = await tauriApi.startExportTask({
          projectId: activeProjectIdRef.current,
          materialId: matId,
          publishMeta,
          exportOptions,
        })
        rustTasksRef.current.set(res.task.id, res.task)
        setExportsList((prev) => [res.export, ...prev])
        setBatchTasks((prev) => [mapTaskFromRust(res.task), ...prev])
        notify('已提交真实导出任务至单槽调度队列（可在任务中心查看进度）')
        return true
      } catch (err) {
        notifyError(err, '发起导出任务失败')
        return false
      }
    },
    [isTauri, notify, notifyError]
  )

  const updateExportMetadata = React.useCallback(
    async (input: UpdateExportMetadataInput): Promise<boolean> => {
      if (!isTauri) {
        notify('浏览器预览模式已暂存发布元数据')
        return true
      }
      try {
        const updated = await tauriApi.updateExportMetadata(input)
        setExportsList((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
        notify('已保存导出封面与发布元数据')
        return true
      } catch (err) {
        notify(formatAppError(err, '保存发布元数据失败'), 'error')
        return false
      }
    },
    [isTauri, notify]
  )

  const refreshWorkbench = React.useCallback(async () => {
    if (!isTauri || !activeMaterialIdRef.current) return
    try {
      await loadWorkbenchForMaterial(activeMaterialIdRef.current)
      notify('已从 SQLite 刷新工作台数据')
    } catch (err) {
      notify(formatAppError(err, '刷新工作台失败'), 'error')
    }
  }, [isTauri, loadWorkbenchForMaterial, notify])

  const refreshExportQuality = React.useCallback(async () => {
    if (!isTauri || !activeMaterialIdRef.current) return
    try {
      const [report, sum] = await Promise.all([
        tauriApi.getExportQualityReport(activeMaterialIdRef.current),
        tauriApi.getBudgetSummary().catch(() => null),
      ])
      setExportQuality(report)
      if (sum) setBudgetSummary(sum)
    } catch (err) {
      notify(formatAppError(err, '读取质检状态失败'), 'error')
    }
  }, [isTauri, notify])

  const runExportSubtitleCheck = React.useCallback(async () => {
    if (!isTauri) {
      notify('浏览器预览模式无法执行真实 ASR 字幕对齐检测', 'info')
      return
    }
    const matId = activeMaterialIdRef.current
    if (!matId) {
      notify('当前没有可检测的素材', 'warning')
      return
    }
    try {
      const task = await tauriApi.runExportSubtitleCheck(activeProjectIdRef.current, matId)
      rustTasksRef.current.set(task.id, task)
      setBatchTasks((prev) => [mapTaskFromRust(task), ...prev])
      notify('已提交字幕对齐检测任务至队列，完成后可点击「刷新质检状态」查看实测误差')
    } catch (err) {
      notifyError(err, '发起字幕对齐检测失败')
    }
  }, [isTauri, notify, notifyError])

  const refreshBudgetSummary = React.useCallback(async () => {
    if (!isTauri) return
    try {
      const [sum, projs] = await Promise.all([
        tauriApi.getBudgetSummary(),
        tauriApi.listProjects(),
      ])
      setBudgetSummary(sum)
      setProjects(projs.map(mapProjectFromRust))
    } catch {
      // non-fatal
    }
  }, [isTauri])

  const generateScriptCandidatesForSegment = React.useCallback(
    async (segmentId: string, instruction?: string, draft?: string) => {
      if (!isTauri) {
        return {
          segmentId,
          scriptId: null,
          candidates: [
            {
              text: `${(draft ?? '').replace(/。$/, '')}——演示模式建议：突出画面中的关键动作细节。`,
              deAiHits: [],
              needsReview: false,
            },
          ],
          stub: true,
          modelVersion: 'browser-demo',
          inferenceSource: 'local',
        }
      }
      return tauriApi.generateScriptCandidates({ segmentId, instruction, draft })
    },
    [isTauri]
  )

  const triggerWorkbenchAnalyzeForMaterial = React.useCallback(
    async (targetMatId?: string) => {
      if (!isTauri) {
        notify('浏览器预览模式未连接 Python sidecar，无法执行真实画面分析（演示模式）', 'info')
        return null
      }
      const matId = targetMatId ?? activeMaterialIdRef.current
      if (!matId) {
        notify('当前没有可分析的素材', 'warning')
        return null
      }
      setWorkbenchAnalyzeErrorByMat((prev) => {
        if (!(matId in prev)) return prev
        const next = { ...prev }
        delete next[matId]
        return next
      })
      try {
        const task = await tauriApi.triggerWorkbenchAnalyze(matId)
        rustTasksRef.current.set(task.id, task)
        setBatchTasks((prev) => [mapTaskFromRust(task), ...prev.filter((t) => t.id !== task.id)])
        notify('已提交画面分析任务至队列（切换其他视频不影响后台分析）', 'info')
        return task
      } catch (err) {
        const msg = formatAppError(err, '提交画面分析失败')
        setWorkbenchAnalyzeErrorByMat((prev) => ({ ...prev, [matId]: msg }))
        notifyError(err, '提交画面分析失败')
        return null
      }
    },
    [isTauri, notify, notifyError]
  )

  const triggerWorkbenchAnalyze = React.useCallback(
    () => triggerWorkbenchAnalyzeForMaterial(undefined),
    [triggerWorkbenchAnalyzeForMaterial]
  )

  const generateSegmentVoiceTask = React.useCallback(
    async (params: {
      segmentId: string
      text: string
      voiceId?: string
      regenerate?: boolean
      speed?: number
      pitch?: number
      pauseMs?: number
    }) => {
      if (!isTauri) {
        notify('浏览器预览模式无法调用本地 TTS 合成（演示模式）', 'info')
        return null
      }
      try {
        const task = await tauriApi.generateSegmentVoice(params)
        rustTasksRef.current.set(task.id, task)
        setBatchTasks((prev) => [mapTaskFromRust(task), ...prev])
        return task
      } catch (err) {
        notifyError(err, '提交配音任务失败')
        return null
      }
    },
    [isTauri, notify, notifyError]
  )

  const refreshCliQuotas = React.useCallback(
    async (force = false) => {
      if (!isTauri) {
        setQuotasLoading(false)
        if (force) {
          notify('浏览器预览模式显示演示额度，请在 Tauri 桌面端执行实时查询', 'info')
        }
        return
      }
      const curSettings = settingsRef.current
      if (!force && !(curSettings.showCodexQuota ?? true) && !(curSettings.showGeminiQuota ?? true)) {
        return
      }
      setQuotasLoading(true)
      try {
        const res = await tauriApi.getCliQuotas(force)
        setCliQuotas(res)
        if (force) {
          notify('已刷新 Codex / Gemini 剩余额度')
        }
      } catch (err) {
        if (force) {
          notifyError(err, '刷新剩余额度失败')
        }
      } finally {
        setQuotasLoading(false)
      }
    },
    [isTauri, notify, notifyError]
  )

  const showCodexQuota = settings.showCodexQuota ?? true
  const showGeminiQuota = settings.showGeminiQuota ?? true

  React.useEffect(() => {
    if (!isTauri) return
    if (!showCodexQuota && !showGeminiQuota) return
    void refreshCliQuotas(false)
    const timer = window.setInterval(() => {
      void refreshCliQuotas(false)
    }, 4 * 60 * 1000)
    return () => window.clearInterval(timer)
  }, [isTauri, showCodexQuota, showGeminiQuota, refreshCliQuotas])

  const activeEpisode = React.useMemo(
    () => episodes.find((e) => e.id === activeEpisodeId) ?? null,
    [episodes, activeEpisodeId]
  )

  const retryLoadProjectData = React.useCallback(() => {
    if (!isTauri) return
    void loadProjectScopedData(activeProjectIdRef.current)
  }, [isTauri, loadProjectScopedData])

  const activeMaterial = React.useMemo(
    () => (activeMaterialId ? rustMaterialsRef.current.get(activeMaterialId) ?? null : null),
    [activeMaterialId, materialsVersion]
  )

  const workbenchMaterials = React.useMemo(
    () =>
      deriveWorkbenchMaterials({
        materials: Array.from(rustMaterialsRef.current.values()),
        statsByMaterial: workbenchStatsByMaterial,
        tasks: Array.from(rustTasksRef.current.values()),
        exportsList,
        activeMaterialId,
      }),
    [activeMaterialId, batchTasks, exportsList, materialsVersion, workbenchStatsByMaterial]
  )

  const addablePoolMaterials = React.useMemo(
    () =>
      deriveAddablePoolMaterials({
        materials: Array.from(rustMaterialsRef.current.values()),
        workbenchMaterialIds: new Set(workbenchMaterials.map((e) => e.id)),
        statsByMaterial: workbenchStatsByMaterial,
      }),
    [materialsVersion, workbenchMaterials, workbenchStatsByMaterial]
  )

  const activeWorkbenchAnalyzeError = activeMaterialId
    ? (workbenchAnalyzeErrorByMat[activeMaterialId] ?? null)
    : null

  // Auto-trigger screen analysis ONCE when entering workbench for an unanalyzed real local video
  React.useEffect(() => {
    if (activePage !== 'workbench') return
    if (!activeMaterialId || !activeMaterial) return
    const stats = workbenchStatsByMaterial[activeMaterialId]
    const matTasks = Array.from(rustTasksRef.current.values()).filter(
      (t) => t.materialId === activeMaterialId && t.kind === 'analyze'
    )
    const hasActiveAnalyzeTask = matTasks.some(
      (t) => t.status === 'queued' || t.status === 'running'
    )
    const hasFailedAnalyzeTask =
      matTasks.some((t) => t.status === 'failed') ||
      Boolean(workbenchAnalyzeErrorByMat[activeMaterialId])
    const isDemo =
      Boolean(activeMaterial.metadata?.isDemo === true) ||
      Boolean(activeMaterial.filePath?.startsWith('/demo/'))

    const shouldRun = shouldAutoAnalyzeMaterial({
      isTauri,
      materialId: activeMaterialId,
      filePath: activeMaterial.filePath,
      isDemo,
      statsLoaded: Boolean(stats?.loaded),
      segmentsCount: stats?.segmentsCount ?? 0,
      isWorkbenchLoading,
      hasActiveAnalyzeTask,
      hasFailedAnalyzeTask,
      alreadyAutoTriggered: autoAnalyzedMaterialIdsRef.current.has(activeMaterialId),
    })

    if (shouldRun) {
      autoAnalyzedMaterialIdsRef.current.add(activeMaterialId)
      void triggerWorkbenchAnalyzeForMaterial(activeMaterialId)
    }
  }, [
    activeMaterial,
    activeMaterialId,
    activePage,
    batchTasks,
    isTauri,
    isWorkbenchLoading,
    triggerWorkbenchAnalyzeForMaterial,
    workbenchAnalyzeErrorByMat,
    workbenchStatsByMaterial,
  ])

  const activeMaterialRightsStatus: 'unknown' | 'cc' | 'authorized' | 'restricted' =
    activeMaterial?.rightsStatus ??
    (crawlTasks.find((m) => m.id === activeMaterialId)?.rightsStatus as
      | 'unknown'
      | 'cc'
      | 'restricted'
      | undefined) ??
    'unknown'

  return {
    isTauri,
    isBootstrapping,
    bootstrapError,
    isProjectLoading,
    projectError,
    retryLoadProjectData,
    appInfo,
    deviceInfo,
    activeMaterialId,
    activeMaterial,
    activeMaterialRightsStatus,
    workbenchMaterials,
    addablePoolMaterials,
    isWorkbenchLoading,
    workbenchLoadError,
    activeWorkbenchAnalyzeError,
    openWorkbenchMaterial,
    addMaterialsToWorkbench,
    triggerWorkbenchAnalyzeForMaterial,
    activeEpisodeId,
    activeEpisode,
    setActiveEpisodeId,
    voicePresets,
    setVoicePresets,
    exportsList,
    budgetSummary,
    exportQuality,
    refreshExportQuality,
    runExportSubtitleCheck,
    refreshBudgetSummary,
    generateScriptCandidatesForSegment,
    triggerWorkbenchAnalyze,
    generateSegmentVoiceTask,
    importNewLocalMaterial,
    sidecarStatus,
    sidecarHealth,
    sidecarLogs,
    models,
    modelsDirInfo,
    modelStatus,
    modelProgressMap,
    sidecarAvailable,
    modelsMessage,
    modelsLoading,
    downloadingAll,
    modelBannerDismissed,
    setModelBannerDismissed,
    activePage,
    setActivePage,
    styleHubTab,
    setStyleHubTab,
    projects,
    activeProject,
    activeProjectId,
    categories,
    activeCategory,
    categoryEpisodes,
    referenceVideos,
    candidateVideos,
    similarResult,
    similarCandidates,
    isFindingSimilar,
    isUploadingSeed,
    similarProgress,
    similarError,
    similarErrorCode,
    localSeedPaths,
    creationHistory,
    isLoadingHistory,
    hideCreatedVideos,
    isSearchingCandidates,
    isParsingUrl,
    candidateError,
    retryLastSearch,
    pickLocalSeedVideos,
    removeLocalSeedVideo,
    findSimilarYoutube,
    cancelSimilarYoutube,
    resetSimilarResults,
    refreshCandidateDedup,
    refreshCreationHistory,
    toggleHideCreatedVideos,
    removeCreationHistoryItem,
    selectedRefVideoPaths,
    styleProfiles,
    selectedStyleProfile,
    setSelectedStyleProfile,
    saveStyleProfileScores,
    publishStyleProfile,
    archiveStyleProfile,
    rollbackStyleProfile,
    isStyleTraining,
    styleProgress,
    styleError,
    styleErrorCode,
    pickNativeFile,
    pickReferenceVideos,
    removeReferenceVideoPath,
    runStyleTraining,
    crawlTasks,
    chapters,
    workbenchScripts,
    voiceSegments,
    batchTasks,
    batchItems,
    batchSummary,
    refreshBatchItems,
    approveBatchCutPlan,
    approveBatchScript,
    pauseBatchItem,
    continueBatchEpisode,
    retryBatchItem,
    skipBatchItem,
    cancelBatchItem,
    settings,
    cliQuotas,
    quotasLoading,
    refreshCliQuotas,
    toast,
    notify,
    selectProject,
    createProject,
    toggleFavoriteProject,
    selectCategory,
    enterCategory,
    createCategory,
    updateCategory,
    deleteCategory,
    createEpisode,
    updateEpisode,
    deleteEpisode,
    moveEpisodes,
    previewBatchQueueEpisodes,
    batchQueueEpisodes,
    toggleReferenceVideo,
    addReferenceVideo,
    searchCandidates,
    parseCandidateUrl,
    addCandidateToPool,
    startPoolCrawl,
    retryCrawl,
    manualUploadCrawl,
    markCrawlTaskUsed,
    discardCrawlTask,
    restoreCrawlTask,
    getMaterialRelatedCounts,
    deleteMaterial,
    updateCrawlCollection,
    toggleChapter,
    updateChapterSpeed,
    applyAllCutSuggestions,
    restoreAllChapters,
    splitChapterAtPlayhead,
    previewTrimChapter,
    commitTrimChapter,
    reorderChapters,
    moveChapterStep,
    updateChapterScript,
    undoEdl,
    redoEdl,
    canUndoEdl: edlPast.length > 0,
    canRedoEdl: edlFuture.length > 0,
    edlUndoCount: edlPast.length,
    edlRedoCount: edlFuture.length,
    updateVoiceSegmentText,
    rewriteVoiceSegment,
    changeVoiceSegmentTone,
    addVoiceSegment,
    togglePauseTask,
    cancelTask,
    retryTask,
    deleteTask,
    clearTaskHistory,
    updateSettings,
    refreshModels,
    downloadModel,
    downloadAllMissingModels,
    upgradeRecommendedModels,
    upgradingRecommended,
    cancelModelDownload,
    verifyModel,
    deleteModel,
    deleteModelsBatch,
    selectActiveModel,
    switchModelAndUninstallOld,
    recentlyInstalledModelIds,
    dismissRecentlyInstalledModels,
    onlineModels,
    onlineLoading,
    pullingTag,
    comparingModels,
    compareResult,
    fetchOnlineModels,
    pullOllamaModel,
    compareLocalModels,
    openExternalUrl,
    openModelsDir,
    changeModelsDir,
    clearCache,
    clearModelCache,
    refreshSidecarStatus,
    startSidecar,
    stopSidecar,
    checkSidecarHealth,
    exportPlaceholder,
    updateExportMetadata,
    refreshWorkbench,
  }
}
