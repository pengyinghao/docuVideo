import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import {
  EVENT_MODEL_PROGRESS,
  EVENT_SIDECAR_LOG,
  EVENT_SIMILAR_SEARCH_PROGRESS,
  EVENT_STYLE_PROGRESS,
  EVENT_TASK_PROGRESS,
  type AddMaterialInput,
  type AppInfo,
  type BackupRecord,
  type BatchItem,
  type BatchSummary,
  type BudgetState,
  type BudgetSummary,
  type CallbackEndpointInfo,
  type CandidatePreviewResult,
  type Category,
  type ClearTaskHistoryResult,
  type ClearTempCacheResult,
  type CliQuotasResponse,
  type CloudApiTestResult,
  type CreateCategoryInput,
  type CreateEpisodeInput,
  type CreateProjectInput,
  type CreationHistoryRecord,
  type CreationStatsSummary,
  type CreatorProfile,
  type DeleteMaterialResult,
  type DeleteTaskResult,
  type DeviceInfo,
  type EditSummary,
  type EdlDocument,
  type Episode,
  type ExportOptionsInput,
  type ExportPlaceholderResult,
  type ExportQualityReport,
  type ExportRecord,
  type ExportTaskStartResult,
  type ExternalAgentInfo,
  type ExternalAgentPatch,
  type MaintenanceReport,
  type Material,
  type MaterialRelatedCounts,
  type MaterialRole,
  type MaterialStatus,
  type MediaPeaksResult,
  type ModelActionResult,
  type ModelCompareResult,
  type ModelProgressEvent,
  type ModelsDirInfo,
  type ModelsListResponse,
  type ModelStatusSummary,
  type OnlineModelsResponse,
  type Project,
  type PublishMetadataInput,
  type QueueEpisodesInput,
  type QueueState,
  type ReconcileReport,
  type RestoreBackupResult,
  type RetryCrawlResult,
  type RightsStatus,
  type RustAppSettings,
  type SaveCloudApiConfigResult,
  type ScriptCandidatesResult,
  type ScriptLine,
  type SecretInfo,
  type SegmentSnapshotInput,
  type SegmentStatus,
  type SetActiveModelResult,
  type SidecarHealth,
  type SidecarLogEvent,
  type SidecarStatusInfo,
  type SimilarSearchProgressEvent,
  type SimilarSearchResult,
  type SplitSegmentResult,
  type StorageSummary,
  type StyleManualScores,
  type StyleProfile,
  type StyleProgressEvent,
  type TaskProgressEvent,
  type TaskRecord,
  type TaskStatus,
  type TauriCommands,
  type UpdateCategoryInput,
  type UpdateCreatorProfileInput,
  type UpdateEpisodeInput,
  type UpdateExportMetadataInput,
  type UpdateMaterialMetadataInput,
  type UpdateMaterialStatusInput,
  type VoicePreset,
  type VoicePreviewResult,
  type WorkbenchSummary,
  type YoutubeCandidate,
} from './tauriBindings'

/**
 * Safely detects whether the frontend is running inside a Tauri v2 WebView.
 * Returns `false` in plain browser Vite dev / preview mode.
 */
export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false
  try {
    if (isTauri()) return true
  } catch {
    // ignore
  }
  return '__TAURI_INTERNALS__' in window
}

/**
 * Strongly-typed wrapper around Tauri's `invoke`.
 * Command names and parameter shapes match `src-tauri/src/commands.rs`.
 */
export async function tauriInvoke<K extends keyof TauriCommands>(
  cmd: K,
  args?: TauriCommands[K]['args']
): Promise<TauriCommands[K]['result']> {
  return invoke<TauriCommands[K]['result']>(cmd, args as Record<string, unknown> | undefined)
}

export const tauriApi = {
  // App & Device
  getAppInfo: (): Promise<AppInfo> => tauriInvoke('get_app_info'),
  detectDevice: (): Promise<DeviceInfo> => tauriInvoke('detect_device'),

  // Projects & Categories
  listProjects: (): Promise<Project[]> => tauriInvoke('list_projects'),
  createProject: (input: CreateProjectInput): Promise<Project> =>
    tauriInvoke('create_project', { input }),
  toggleProjectFavorite: (projectId: string): Promise<Project> =>
    tauriInvoke('toggle_project_favorite', { projectId }),
  listCategories: (projectId?: string): Promise<Category[]> =>
    tauriInvoke('list_categories', projectId ? { projectId } : {}),
  createCategory: (input: CreateCategoryInput): Promise<Category> =>
    tauriInvoke('create_category', { input }),
  updateCategory: (input: UpdateCategoryInput): Promise<Category> =>
    tauriInvoke('update_category', { input }),
  deleteCategory: (categoryId: string): Promise<void> =>
    tauriInvoke('delete_category', { categoryId }),

  // Episodes & Batch Production
  listEpisodes: (categoryId?: string, projectId?: string): Promise<Episode[]> =>
    tauriInvoke('list_episodes', {
      ...(categoryId ? { categoryId } : {}),
      ...(projectId ? { projectId } : {}),
    }),
  getEpisode: (episodeId: string): Promise<Episode> =>
    tauriInvoke('get_episode', { episodeId }),
  createEpisode: (input: CreateEpisodeInput): Promise<Episode> =>
    tauriInvoke('create_episode', { input }),
  updateEpisode: (input: UpdateEpisodeInput): Promise<Episode> =>
    tauriInvoke('update_episode', { input }),
  deleteEpisode: (episodeId: string): Promise<void> =>
    tauriInvoke('delete_episode', { episodeId }),
  previewBatchQueue: (input: QueueEpisodesInput) =>
    tauriInvoke('preview_batch_queue', { input }),
  queueEpisodes: (input: QueueEpisodesInput): Promise<TaskRecord[]> =>
    tauriInvoke('queue_episodes', { input }),
  listBatchItems: (params?: {
    projectId?: string
    categoryId?: string
    batchId?: string
  }): Promise<BatchItem[]> => tauriInvoke('list_batch_items', params ?? {}),
  getBatchSummary: (params?: {
    projectId?: string
    categoryId?: string
    batchId?: string
  }): Promise<BatchSummary> => tauriInvoke('get_batch_summary', params ?? {}),
  approveBatchCutPlan: (params: {
    batchItemId?: string
    episodeId?: string
  }): Promise<BatchItem> => tauriInvoke('approve_batch_cut_plan', params),
  approveBatchScript: (params: {
    batchItemId?: string
    episodeId?: string
  }): Promise<BatchItem> => tauriInvoke('approve_batch_script', params),
  continueBatchEpisode: (params: {
    batchItemId?: string
    episodeId?: string
  }): Promise<BatchItem> => tauriInvoke('continue_batch_episode', params),
  pauseBatchItem: (batchItemId: string): Promise<BatchItem> =>
    tauriInvoke('pause_batch_item', { batchItemId }),
  cancelBatchItem: (batchItemId: string): Promise<BatchItem> =>
    tauriInvoke('cancel_batch_item', { batchItemId }),
  skipBatchItem: (batchItemId: string): Promise<BatchItem> =>
    tauriInvoke('skip_batch_item', { batchItemId }),
  retryBatchItem: (batchItemId: string): Promise<BatchItem> =>
    tauriInvoke('retry_batch_item', { batchItemId }),

  // Materials
  listMaterials: (
    projectId?: string,
    status?: MaterialStatus,
    role?: MaterialRole
  ): Promise<Material[]> =>
    tauriInvoke('list_materials', {
      ...(projectId ? { projectId } : {}),
      ...(status ? { status } : {}),
      ...(role ? { role } : {}),
    }),
  addMaterialToPool: (input: AddMaterialInput, force?: boolean): Promise<Material> =>
    tauriInvoke('add_material_to_pool', force !== undefined ? { input, force } : { input }),
  listCreationHistory: (params?: {
    search?: string
    status?: string
    projectId?: string
    limit?: number
  }): Promise<CreationHistoryRecord[]> =>
    tauriInvoke('list_creation_history', params ?? {}),
  removeCreationHistory: (id: string): Promise<void> =>
    tauriInvoke('remove_creation_history', { id }),
  setHideCreatedVideos: (enabled: boolean): Promise<RustAppSettings> =>
    tauriInvoke('set_hide_created_videos', { enabled }),
  importLocalMaterial: (params: {
    projectId: string
    filePath: string
    materialId?: string
    categoryId?: string
    title?: string
    rightsStatus?: RightsStatus
    evidenceRef?: string
  }): Promise<Material> => tauriInvoke('import_local_material', params),
  updateMaterialStatus: (input: UpdateMaterialStatusInput): Promise<Material> =>
    tauriInvoke('update_material_status', { input }),
  updateMaterialMetadata: (input: UpdateMaterialMetadataInput): Promise<Material> =>
    tauriInvoke('update_material_metadata', { input }),
  retryCrawl: (materialId: string): Promise<RetryCrawlResult> =>
    tauriInvoke('retry_crawl', { materialId }),

  // IN-03: YouTube discovery & URL parse
  searchYoutubeCandidates: (
    query: string,
    limit?: number,
    projectId?: string,
    hideCreated?: boolean
  ): Promise<YoutubeCandidate[]> =>
    tauriInvoke('search_youtube_candidates', {
      query,
      ...(limit !== undefined ? { limit } : {}),
      ...(projectId ? { projectId } : {}),
      ...(hideCreated !== undefined ? { hideCreated } : {}),
    }),
  parseYoutubeUrl: (url: string): Promise<YoutubeCandidate> =>
    tauriInvoke('parse_youtube_url', { url }),
  searchSimilarYoutube: (params: {
    referencePaths?: string[]
    seedPaths?: string[]
    materialIds?: string[]
    referencePath?: string
    materialId?: string
    projectId?: string
    includeProjectSeeds?: boolean
    limit?: number
    queries?: string[]
    useModel?: boolean
    allowFallback?: boolean
    hideCreated?: boolean
    searchId?: string
  }): Promise<SimilarSearchResult> => tauriInvoke('search_similar_youtube', params),
  cancelSimilarYoutubeSearch: (taskId: string): Promise<void> =>
    tauriInvoke('cancel_similar_youtube_search', { taskId }),
  resolveCandidatePreview: (params: {
    videoId?: string
    sourceUrl?: string
    maxHeight?: number
  }): Promise<CandidatePreviewResult> => {
    if (!isTauriRuntime()) {
      return Promise.reject(new Error('浏览器预览模式暂不支持解析 YouTube 播放流，请在桌面端使用'))
    }
    return tauriInvoke('resolve_candidate_preview', params)
  },
  openExternalUrl: async (url: string): Promise<void> => {
    const trimmed = url.trim()
    if (!/^https?:\/\//i.test(trimmed)) {
      throw new Error('仅支持打开 http/https 链接')
    }
    if (isTauriRuntime()) {
      await tauriInvoke('open_external_url', { url: trimmed })
      return
    }
    if (typeof window !== 'undefined') {
      window.open(trimmed, '_blank', 'noopener,noreferrer')
    }
  },

  // Native file picker (rfd)
  pickFiles: (
    kind: 'video' | 'audio' | 'image' | 'executable' | 'directory',
    multiple = false
  ): Promise<string[]> => tauriInvoke('pick_files', { kind, multiple }),
  pickFile: (
    kind: 'video' | 'audio' | 'image' | 'executable' | 'directory'
  ): Promise<string | null> => tauriInvoke('pick_file', { kind }),

  // NEW-03: Style training
  runStyleTraining: (params: {
    projectId: string
    videoPaths: string[]
    sampleText?: string
    useModel?: boolean
    allowFallback?: boolean
  }): Promise<StyleProfile> => tauriInvoke('run_style_training', params),
  listStyleProfiles: (projectId: string): Promise<StyleProfile[]> =>
    tauriInvoke('list_style_profiles', { projectId }),
  getLatestStyleProfile: (projectId: string): Promise<StyleProfile | null> =>
    tauriInvoke('get_latest_style_profile', { projectId }),
  saveStyleProfileScores: (params: {
    profileId: string
    scores: StyleManualScores
    reviewer?: string
    notes?: string
  }): Promise<StyleProfile> => tauriInvoke('save_style_profile_scores', params),
  publishStyleProfile: (profileId: string): Promise<StyleProfile> =>
    tauriInvoke('publish_style_profile', { profileId }),
  archiveStyleProfile: (profileId: string): Promise<StyleProfile> =>
    tauriInvoke('archive_style_profile', { profileId }),
  rollbackStyleProfile: (profileId: string): Promise<StyleProfile> =>
    tauriInvoke('rollback_style_profile', { profileId }),

  // Workbench & Dynamic EDL
  listWorkbenchSegments: (materialId: string): Promise<WorkbenchSummary> =>
    tauriInvoke('list_workbench_segments', { materialId }),
  ensureSegmentThumbnails: (materialId: string): Promise<WorkbenchSummary> =>
    tauriInvoke('ensure_segment_thumbnails', { materialId }),
  getMediaPeaks: (params: {
    materialId: string
    buckets?: number
    audioPath?: string
  }): Promise<MediaPeaksResult> =>
    tauriInvoke('get_media_peaks', {
      materialId: params.materialId,
      ...(params.buckets !== undefined ? { buckets: params.buckets } : {}),
      ...(params.audioPath ? { audioPath: params.audioPath } : {}),
    }),
  setSegmentStatus: (segmentId: string, status: SegmentStatus): Promise<WorkbenchSummary> =>
    tauriInvoke('set_segment_status', { segmentId, status }),
  deleteSegment: (segmentId: string): Promise<WorkbenchSummary> =>
    tauriInvoke('delete_segment', { segmentId }),
  restoreSegment: (segmentId: string): Promise<WorkbenchSummary> =>
    tauriInvoke('restore_segment', { segmentId }),
  updateSegmentSpeed: (segmentId: string, speed: number): Promise<WorkbenchSummary> =>
    tauriInvoke('update_segment_speed', { segmentId, speed }),
  trimSegment: (
    segmentId: string,
    srcInSec: number,
    srcOutSec: number
  ): Promise<WorkbenchSummary> =>
    tauriInvoke('trim_segment', { segmentId, srcInSec, srcOutSec }),
  splitSegment: (segmentId: string, atSec: number): Promise<SplitSegmentResult> =>
    tauriInvoke('split_segment', { segmentId, atSec }),
  reorderSegments: (orderedIds: string[]): Promise<WorkbenchSummary> =>
    tauriInvoke('reorder_segments', { orderedIds }),
  adoptAllDeletionSuggestions: (materialId: string): Promise<WorkbenchSummary> =>
    tauriInvoke('adopt_all_deletion_suggestions', { materialId }),
  restoreAllSegments: (materialId: string): Promise<WorkbenchSummary> =>
    tauriInvoke('restore_all_segments', { materialId }),
  restoreWorkbenchSnapshot: (
    materialId: string,
    segments: SegmentSnapshotInput[]
  ): Promise<WorkbenchSummary> =>
    tauriInvoke('restore_workbench_snapshot', { materialId, segments }),
  getEditSummary: (materialId: string): Promise<EditSummary> =>
    tauriInvoke('get_edit_summary', { materialId }),
  buildEdl: (materialId: string, fullFidelity?: boolean): Promise<EdlDocument> =>
    tauriInvoke('build_edl', { materialId, ...(fullFidelity !== undefined ? { fullFidelity } : {}) }),

  // Scripts & Voices
  listScripts: (materialId: string): Promise<ScriptLine[]> =>
    tauriInvoke('list_scripts', { materialId }),
  updateScript: (scriptId: string, text: string): Promise<ScriptLine> =>
    tauriInvoke('update_script', { scriptId, text }),
  upsertScriptForSegment: (segmentId: string, text: string): Promise<ScriptLine> =>
    tauriInvoke('upsert_script_for_segment', { segmentId, text }),
  regenerateScript: (scriptId: string, instruction?: string): Promise<ScriptLine> =>
    tauriInvoke('regenerate_script', {
      scriptId,
      ...(instruction ? { instruction } : {}),
    }),
  generateScriptCandidates: (params: {
    segmentId: string
    instruction?: string
    draft?: string
  }): Promise<ScriptCandidatesResult> => tauriInvoke('generate_script_candidates', params),
  listVoicePresets: (): Promise<VoicePreset[]> => tauriInvoke('list_voice_presets'),
  syncVoicePresets: (): Promise<VoicePreset[]> => tauriInvoke('sync_voice_presets'),
  previewVoice: (voiceId: string, text?: string): Promise<VoicePreviewResult> =>
    tauriInvoke('preview_voice', text ? { voiceId, text } : { voiceId }),

  // Settings
  getSettings: (): Promise<RustAppSettings> => tauriInvoke('get_settings'),
  updateSettings: (settings: RustAppSettings): Promise<RustAppSettings> =>
    tauriInvoke('update_settings', { settings }),

  // Tasks
  listTasks: (projectId?: string, status?: TaskStatus): Promise<TaskRecord[]> =>
    tauriInvoke('list_tasks', {
      ...(projectId ? { projectId } : {}),
      ...(status ? { status } : {}),
    }),
  pauseTask: (taskId: string): Promise<TaskRecord> => tauriInvoke('pause_task', { taskId }),
  resumeTask: (taskId: string): Promise<TaskRecord> => tauriInvoke('resume_task', { taskId }),
  cancelTask: (taskId: string): Promise<TaskRecord> => tauriInvoke('cancel_task', { taskId }),
  retryTask: (taskId: string): Promise<TaskRecord> => tauriInvoke('retry_task', { taskId }),
  deleteTask: (taskId: string): Promise<DeleteTaskResult> =>
    tauriInvoke('delete_task', { taskId }),
  clearTaskHistory: (params?: {
    projectId?: string
    status?: 'completed' | 'failed' | 'cancelled' | 'all_terminal'
    beforeDays?: number
  }): Promise<ClearTaskHistoryResult> => tauriInvoke('clear_task_history', params ?? {}),
  getMaterialRelatedCounts: (materialId: string): Promise<MaterialRelatedCounts> =>
    tauriInvoke('get_material_related_counts', { materialId }),
  deleteMaterial: (params: {
    materialId: string
    deleteFiles?: boolean
    force?: boolean
  }): Promise<DeleteMaterialResult> => tauriInvoke('delete_material', params),
  dispatchNextTask: (): Promise<TaskRecord | null> => tauriInvoke('dispatch_next_task'),
  getQueueState: (): Promise<QueueState> => tauriInvoke('get_queue_state'),
  getBudgetState: (projectId: string): Promise<BudgetState> =>
    tauriInvoke('get_budget_state', { projectId }),
  getBudgetSummary: (): Promise<BudgetSummary> => tauriInvoke('get_budget_summary'),
  getCreatorProfile: (): Promise<CreatorProfile> => tauriInvoke('get_creator_profile'),
  updateCreatorProfile: (input: UpdateCreatorProfileInput): Promise<CreatorProfile> =>
    tauriInvoke('update_creator_profile', { input }),
  getCreationStats: (projectId?: string): Promise<CreationStatsSummary> =>
    tauriInvoke('get_creation_stats', projectId ? { projectId } : {}),
  getExportQualityReport: (materialId: string): Promise<ExportQualityReport> =>
    tauriInvoke('get_export_quality_report', { materialId }),
  runExportSubtitleCheck: (projectId: string, materialId: string): Promise<TaskRecord> =>
    tauriInvoke('run_export_subtitle_check', { projectId, materialId }),
  saveCloudApiConfig: (params: {
    baseUrl?: string
    model?: string
    enabled: boolean
  }): Promise<SaveCloudApiConfigResult> => tauriInvoke('save_cloud_api_config', params),
  testCloudApiConnection: (params?: {
    baseUrl?: string
    model?: string
  }): Promise<CloudApiTestResult> => tauriInvoke('test_cloud_api_connection', params ?? {}),

  // Backups & Restore (RS-04)
  createBackup: (note?: string, destDir?: string): Promise<BackupRecord> =>
    tauriInvoke('create_backup', {
      ...(note ? { note } : {}),
      ...(destDir ? { destDir } : {}),
    }),
  listBackups: (): Promise<BackupRecord[]> => tauriInvoke('list_backups'),
  restoreBackup: (backupId: string): Promise<RestoreBackupResult> =>
    tauriInvoke('restore_backup', { backupId }),
  deleteBackup: (backupId: string): Promise<void> =>
    tauriInvoke('delete_backup', { backupId }),

  // OS Keychain Secrets (RS-06) — masked presence only, never plaintext
  setSecret: (key: string, value: string): Promise<SecretInfo> =>
    tauriInvoke('set_secret', { key, value }),
  getSecret: (key: string): Promise<SecretInfo> => tauriInvoke('get_secret', { key }),
  deleteSecret: (key: string): Promise<void> => tauriInvoke('delete_secret', { key }),
  listSecretKeys: (): Promise<SecretInfo[]> => tauriInvoke('list_secret_keys'),

  // Exports
  listExports: (projectId?: string): Promise<ExportRecord[]> =>
    tauriInvoke('list_exports', projectId ? { projectId } : {}),
  exportPackagePlaceholder: (
    projectId: string,
    materialId: string,
    outputDir?: string,
    publishMeta?: PublishMetadataInput
  ): Promise<ExportPlaceholderResult> =>
    tauriInvoke('export_package_placeholder', {
      projectId,
      materialId,
      ...(outputDir ? { outputDir } : {}),
      ...(publishMeta ? { publishMeta } : {}),
    }),
  startExportTask: (params: {
    projectId: string
    materialId: string
    outputDir?: string
    publishMeta?: PublishMetadataInput
    quality?: Record<string, unknown>
    render?: Record<string, unknown>
    cues?: unknown[]
    exportOptions?: ExportOptionsInput
  }): Promise<ExportTaskStartResult> => tauriInvoke('start_export_task', params),
  triggerMaterialCrawl: (materialId: string): Promise<TaskRecord> =>
    tauriInvoke('trigger_material_crawl', { materialId }),
  triggerWorkbenchAnalyze: (materialId: string): Promise<TaskRecord> =>
    tauriInvoke('trigger_workbench_analyze', { materialId }),
  generateSegmentVoice: (params: {
    segmentId: string
    text: string
    voiceId?: string
    regenerate?: boolean
    speed?: number
    pitch?: number
    pauseMs?: number
  }): Promise<TaskRecord> => tauriInvoke('generate_segment_voice', params),
  reconcileTasks: (): Promise<ReconcileReport> => tauriInvoke('reconcile_tasks'),
  updateExportMetadata: (input: UpdateExportMetadataInput): Promise<ExportRecord> =>
    tauriInvoke('update_export_metadata', { input }),

  // Sidecar Supervision (trusted docuvideo-engine only; no arbitrary name/args)
  getSidecarStatus: (): Promise<SidecarStatusInfo> => tauriInvoke('get_sidecar_status'),
  startSidecar: (): Promise<SidecarStatusInfo> => tauriInvoke('start_sidecar'),
  stopSidecar: (): Promise<SidecarStatusInfo> => tauriInvoke('stop_sidecar'),
  checkSidecarHealth: (): Promise<SidecarHealth> => tauriInvoke('check_sidecar_health'),
  /**
   * Diagnostic/inspection helper returning only the loopback callback base URL and port
   * (strictly omits the internal callback token per RV-02 / D03).
   */
  getCallbackEndpoint: (): Promise<CallbackEndpointInfo | null> =>
    tauriInvoke('get_callback_endpoint'),

  // Unified Model Directory & Model Lifecycle
  getModelsDir: (): Promise<ModelsDirInfo> => tauriInvoke('get_models_dir'),
  setModelsDir: (path: string): Promise<ModelsDirInfo> => tauriInvoke('set_models_dir', { path }),
  listModels: (): Promise<ModelsListResponse> => tauriInvoke('list_models'),
  discoverOnlineModels: (params?: {
    role?: string
    query?: string
    memoryGb?: number
  }): Promise<OnlineModelsResponse> =>
    tauriInvoke('discover_online_models', {
      role: params?.role ?? null,
      query: params?.query ?? null,
      memoryGb: params?.memoryGb ?? null,
    }),
  pullOllamaModel: (tag: string): Promise<ModelActionResult> =>
    tauriInvoke('pull_ollama_model', { tag }),
  compareLocalModels: (params: {
    role: 'vlm' | 'llm'
    modelA: string
    modelB: string
    samplePath?: string | null
    sampleText?: string | null
  }): Promise<ModelCompareResult> =>
    tauriInvoke('compare_local_models', {
      role: params.role,
      modelA: params.modelA,
      modelB: params.modelB,
      samplePath: params.samplePath ?? null,
      sampleText: params.sampleText ?? null,
    }),
  getModelStatus: (): Promise<ModelStatusSummary> => tauriInvoke('get_model_status'),
  downloadModel: (modelId: string): Promise<ModelActionResult> =>
    tauriInvoke('download_model', { modelId }),
  cancelModelDownload: (modelId: string): Promise<ModelActionResult> =>
    tauriInvoke('cancel_model_download', { modelId }),
  deleteModel: (modelId: string): Promise<ModelActionResult> =>
    tauriInvoke('delete_model', { modelId }),
  verifyModel: (modelId: string): Promise<ModelActionResult> =>
    tauriInvoke('verify_model', { modelId }),
  setActiveModel: (role: 'vlm' | 'llm' | 'asr', modelId: string): Promise<SetActiveModelResult> =>
    tauriInvoke('set_active_model', { role, modelId }),
  openModelsDir: (): Promise<string> => tauriInvoke('open_models_dir'),
  getStorageSummary: (): Promise<StorageSummary> => tauriInvoke('get_storage_summary'),
  clearTempCache: (): Promise<ClearTempCacheResult> => tauriInvoke('clear_temp_cache'),
  cleanupHistoryAndCache: (): Promise<MaintenanceReport> =>
    tauriInvoke('cleanup_history_and_cache'),

  // External CLI Agents (Codex / AGY)
  listExternalAgents: (): Promise<ExternalAgentInfo[]> => tauriInvoke('list_external_agents'),
  updateExternalAgentConfig: (
    agentId: string,
    patch: ExternalAgentPatch
  ): Promise<ExternalAgentInfo> =>
    tauriInvoke('update_external_agent_config', { agentId, patch }),
  checkExternalAgent: (agentId: string): Promise<ExternalAgentInfo> =>
    tauriInvoke('check_external_agent', { agentId }),
  getCliQuotas: (force?: boolean): Promise<CliQuotasResponse> =>
    tauriInvoke('get_cli_quotas', { force }),

  // Event Subscriptions
  onTaskProgress: (handler: (event: TaskProgressEvent) => void): Promise<UnlistenFn> =>
    listen<TaskProgressEvent>(EVENT_TASK_PROGRESS, (evt) => handler(evt.payload)),
  onSidecarLog: (handler: (event: SidecarLogEvent) => void): Promise<UnlistenFn> =>
    listen<SidecarLogEvent>(EVENT_SIDECAR_LOG, (evt) => handler(evt.payload)),
  onModelProgress: (handler: (event: ModelProgressEvent) => void): Promise<UnlistenFn> =>
    listen<ModelProgressEvent>(EVENT_MODEL_PROGRESS, (evt) => handler(evt.payload)),
  onStyleProgress: (handler: (event: StyleProgressEvent) => void): Promise<UnlistenFn> =>
    listen<StyleProgressEvent>(EVENT_STYLE_PROGRESS, (evt) => handler(evt.payload)),
  onSimilarSearchProgress: (
    handler: (event: SimilarSearchProgressEvent) => void
  ): Promise<UnlistenFn> =>
    listen<SimilarSearchProgressEvent>(EVENT_SIMILAR_SEARCH_PROGRESS, (evt) =>
      handler(evt.payload)
    ),
}
