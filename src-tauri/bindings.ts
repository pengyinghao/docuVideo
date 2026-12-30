/**
 * docuVideo Tauri v2 IPC TypeScript Bindings (Draft)
 *
 * All Tauri command names use `snake_case`.
 * All request/response object fields use `camelCase` (`#[serde(rename_all = "camelCase")]`).
 * Copy or re-export into `src/lib/tauriBindings.ts` once `@tauri-apps/api` is added to root `package.json`.
 */

export type ErrorCode =
  | 'INVALID_TRANSITION'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'CONFLICT'
  | 'DB_ERROR'
  | 'MIGRATION_ERROR'
  | 'MODEL_MISSING'
  | 'MEMORY_INSUFFICIENT'
  | 'INFERENCE_UNAVAILABLE'
  | 'SIDECAR_NOT_FOUND'
  | 'SIDECAR_UNAVAILABLE'
  | 'UNAUTHORIZED'
  | 'RIGHTS_BLOCKED'
  | 'VOICE_UNVERIFIED'
  | 'QUALITY_BLOCKED'
  | 'BUDGET_BLOCKED'
  | 'DUPLICATE_ASSET'
  | 'BAD_REQUEST'
  | 'PATH_FORBIDDEN'
  | 'YTDLP_NOT_FOUND'
  | 'INVALID_MEDIA'
  | 'PROCESS_FAILED'
  | 'PROCESS_TIMEOUT'
  | 'INGEST_NETWORK'
  | 'INGEST_RATE_LIMITED'
  | 'INGEST_UNAVAILABLE'
  | 'INGEST_FAILED'
  | 'NOT_IMPLEMENTED'
  | 'IO_ERROR'
  | 'INTERNAL_ERROR'

export interface AppError {
  code: ErrorCode
  message: string
  details?: Record<string, unknown>
}

export type MaterialStatus =
  | 'candidate'
  | 'queued'
  | 'crawling'
  | 'waiting_upload'
  | 'ready'
  | 'used'
  | 'discarded'
  | 'failed'

export type RightsStatus = 'unknown' | 'cc' | 'authorized' | 'restricted'

export type TaskKind =
  | 'crawl'
  | 'analyze'
  | 'suggest'
  | 'prune'
  | 'script'
  | 'voice'
  | 'subtitle'
  | 'render'
  | 'export'

export type TaskStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type ReasonType = 'keep' | 'filler' | 'repeat' | 'no_info' | 'slow'

export type SegmentStatus = 'keep' | 'delete'

export type EpisodeStatus = 'crawling' | 'exported' | 'published' | 'pending'

export type PublishStatus = 'draft' | 'ready' | 'exported' | 'published'

export type SidecarState = 'stopped' | 'running' | 'exited'

// ---------------------------------------------------------------------------
// Domain Models
// ---------------------------------------------------------------------------

export interface AppInfo {
  productName: string
  version: string
  identifier: string
  dataDir: string
  dbPath: string
  schemaVersion: number
  os: string
  arch: string
}

export interface DeviceInfo {
  os: string
  osVersion: string
  arch: string
  isAppleSilicon: boolean
  cpuBrand: string
  totalMemoryBytes: number
  totalMemoryGb: number
  recommendedConcurrency: number
  configuredFfmpegPath: string | null
}

export interface Project {
  id: string
  name: string
  groupName: string
  avatar: string
  isFavorite: boolean
  budgetUsed: number
  budgetLimit: number
  styleVersion?: number
  createdAt: string
  updatedAt: string
}

export interface CreateProjectInput {
  name: string
  groupName?: string
  avatar?: string
  isFavorite?: boolean
  budgetLimit?: number
}

export interface Category {
  id: string
  projectId: string
  name: string
  subtitle: string
  cover: string
  styleVersion: string
  episodeCount: number
  publishedCount: number
  latestEpisode: string
  createdAt: string
  updatedAt: string
}

export interface CreateCategoryInput {
  projectId: string
  name: string
  subtitle?: string
  cover?: string
  styleVersion?: string
}

export interface UpdateCategoryInput {
  categoryId: string
  name?: string
  subtitle?: string
  cover?: string
  styleVersion?: string
}

export interface Episode {
  id: string
  projectId: string
  categoryId: string
  episodeNumber: number
  numberLabel: string
  title: string
  description: string
  status: EpisodeStatus
  duration: string
  publishedAt: string
  metricLabel: string
  metricTrend: 'up' | 'flat' | string
  sparkline: number[]
  thumbnail: string
  materialId: string | null
  coverPath: string
  publishTitle: string
  publishTags: string[]
  aiDisclosure: boolean
  aiDisclosureText: string
  publishStatus: PublishStatus
  createdAt: string
  updatedAt: string
}

export interface CreateEpisodeInput {
  projectId: string
  categoryId: string
  episodeNumber?: number
  numberLabel?: string
  title: string
  description?: string
  status?: EpisodeStatus
  duration?: string
  thumbnail?: string
  materialId?: string
  coverPath?: string
  publishTitle?: string
  publishTags?: string[]
  aiDisclosure?: boolean
  aiDisclosureText?: string
  publishStatus?: PublishStatus
}

export interface UpdateEpisodeInput {
  episodeId: string
  categoryId?: string
  episodeNumber?: number
  numberLabel?: string
  title?: string
  description?: string
  status?: EpisodeStatus
  duration?: string
  publishedAt?: string
  thumbnail?: string
  materialId?: string
  coverPath?: string
  publishTitle?: string
  publishTags?: string[]
  aiDisclosure?: boolean
  aiDisclosureText?: string
  publishStatus?: PublishStatus
}

export interface QueueEpisodesInput {
  projectId?: string
  categoryId?: string
  episodeIds?: string[]
  kind?: TaskKind
  stage?: string
  modelUsed?: string
}

export interface Material {
  id: string
  projectId: string
  categoryId: string | null
  episodeId: string | null
  sourceUrl: string
  title: string
  durationSec: number
  thumbnail: string
  status: MaterialStatus
  progress: number
  errorMessage: string | null
  rightsStatus: RightsStatus
  fingerprint: string | null
  filePath: string | null
  metadata: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

export interface AddMaterialInput {
  projectId: string
  categoryId?: string
  episodeId?: string
  sourceUrl: string
  title: string
  durationSec?: number
  thumbnail?: string
  status?: MaterialStatus
  rightsStatus?: RightsStatus
  filePath?: string
  metadata?: Record<string, unknown>
}

export interface UpdateMaterialStatusInput {
  materialId: string
  status: MaterialStatus
  progress?: number
  errorMessage?: string
}

export interface UpdateMaterialMetadataInput {
  materialId: string
  categoryId?: string
  clearCategory?: boolean
  episodeId?: string
  clearEpisode?: boolean
  title?: string
  thumbnail?: string
  rightsStatus?: RightsStatus
  metadata?: Record<string, unknown>
}

export interface WorkbenchSegment {
  id: string
  projectId: string
  materialId: string
  idx: number
  timelineOrder: number
  track: string
  title: string
  startSec: number
  endSec: number
  srcInSec: number
  srcOutSec: number
  timeRange: string
  durationSec: number
  thumbnail: string
  audioSrc: string
  sceneSummary: string
  reasonType: ReasonType
  reason: string
  confidence: number
  estimatedSavedSec: number
  aiSuggestedDelete: boolean
  isKept: boolean
  status: SegmentStatus
  createdAt: string
  updatedAt: string
}

export interface SegmentSnapshotInput {
  id: string
  title: string
  srcInSec: number
  srcOutSec: number
  startSec: number
  endSec: number
  timelineOrder: number
  track: string
  thumbnail: string
  audioSrc: string
  sceneSummary: string
  reasonType: ReasonType
  reason: string
  confidence: number
  estimatedSavedSec: number
  aiSuggestedDelete: boolean
  status: SegmentStatus
}

export interface WorkbenchSummary {
  materialId: string
  segments: WorkbenchSegment[]
  originalDurationSec: number
  keptDurationSec: number
  deletedDurationSec: number
  aiSuggestedDeleteCount: number
  aiSuggestedSavedSec: number
}

export interface EditSummary {
  materialId: string
  originalDurationSec: number
  editedDurationSec: number
  deletedDurationSec: number
  totalSegmentCount: number
  keptSegmentCount: number
  deletedSegmentCount: number
  compressionRatio: number
  retentionRatio: number
}

export interface SplitSegmentResult {
  left: WorkbenchSegment
  right: WorkbenchSegment
  summary: WorkbenchSummary
}

export interface EdlClip {
  segmentId: string
  order: number
  track: string
  title: string
  srcInSec: number
  srcOutSec: number
  durationSec: number
  timelineInSec: number
  timelineOutSec: number
}

export interface EdlDocument {
  version: string
  projectId: string
  materialId: string
  sourcePath: string | null
  originalDurationSec: number
  editedDurationSec: number
  deletedDurationSec: number
  compressionRatio: number
  clips: EdlClip[]
  generatedAt: string
}

export interface ScriptLine {
  id: string
  segmentId: string
  idx: number
  text: string
  timeRange: string
  charCount: number
  targetSec: number
  originalityScore: number
  deAiFlags: string[]
  createdAt: string
  updatedAt: string
}

export interface VoicePreset {
  id: string
  name: string
  genderLabel: string
  styleTag: string
  description: string
  sampleText: string
  sourceModel: string
  isBuiltin: boolean
  params: Record<string, unknown>
  createdAt: string
}

export interface LocalModelConfig {
  id: string
  name: string
  role: 'VLM' | 'LLM' | 'ASR' | 'TTS' | string
  framework: string
  quantization: string
  sizeGb: number
  memoryGb: number
  status: string
  purpose: string
}

export interface AppSettings {
  localInferenceUrl: string
  localServicePort: number
  models: LocalModelConfig[]
  cloudApiEnabled: boolean
  defaultVoicePresetId: string
  defaultVoiceSpeed: number
  defaultPauseLevel: number
  defaultEmotionLevel: number
  outputDir: string
  cacheDir: string
  sidecarBinaryPath: string | null
  ffmpegBinaryPath: string | null
  maxHeavyConcurrency: number
  rightsGateEnabled: boolean
  episodeBudgetLimit: number
  monthlyBudgetLimit: number
}

export type TaskBudgetState = 'none' | 'reserved' | 'settled' | 'released'

export interface TaskRecord {
  id: string
  projectId: string
  materialId: string | null
  kind: TaskKind
  status: TaskStatus
  stage: string
  progress: number
  modelUsed: string | null
  errorCode: string | null
  errorMessage: string | null
  attempt: number
  idempotencyKey: string | null
  startedAt: string | null
  finishedAt: string | null
  payload: Record<string, unknown>
  priority?: number
  queueSeq?: number
  reservedBudget?: number
  actualCost?: number
  budgetState?: TaskBudgetState
  interrupted?: boolean
  checkpoint?: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

export interface BudgetState {
  projectId: string
  budgetLimit: number
  budgetUsed: number
  budgetReserved: number
  budgetAvailable: number
  episodeBudgetLimit: number
  monthlyBudgetLimit: number
  cloudApiEnabled: boolean
  activeReservedTaskCount: number
}

export interface QueueState {
  maxConcurrency: number
  queueLimit: number
  runningCount: number
  queuedCount: number
  pausedCount: number
  runningTaskId: string | null
}

export interface BackupRecord {
  id: string
  fileName: string
  filePath: string
  schemaVersion: number
  sizeBytes: number
  integrityStatus: string
  note: string
  createdAt: string
}

export interface RestoreBackupResult {
  restoredBackup: BackupRecord
  rollbackBackup: BackupRecord
  schemaVersion: number
  message: string
}

export interface SecretInfo {
  key: string
  exists: boolean
  maskedValue: string | null
  updatedAt: string | null
}

export interface RetryCrawlResult {
  material: Material
  task: TaskRecord
}

export interface PublishMetadataInput {
  title?: string
  tags?: string[]
  coverPath?: string
  aiDisclosure?: boolean
  aiDisclosureText?: string
  publishStatus?: PublishStatus
}

export interface UpdateExportMetadataInput {
  exportId: string
  title?: string
  tags?: string[]
  coverPath?: string
  aiDisclosure?: boolean
  aiDisclosureText?: string
  publishStatus?: PublishStatus
}

export interface ExportRecord {
  id: string
  projectId: string
  materialId: string
  format: string
  packagePath: string
  status: string
  title: string
  tags: string[]
  coverPath: string
  aiDisclosure: boolean
  aiDisclosureText: string
  publishStatus: PublishStatus
  metadata: Record<string, unknown>
  createdAt: string
}

export interface ExportPlaceholderResult {
  export: ExportRecord
  plannedFiles: string[]
  originalDurationSec: number
  keptDurationSec: number
  isPlaceholder: boolean
  note: string
}

export interface SidecarStatusInfo {
  name: string
  binaryPath: string | null
  state: SidecarState
  pid: number | null
  startedAt: string | null
  lastExitCode: number | null
}

export interface RuntimeServiceStatus {
  name: string
  endpoint: string
  state: SidecarState
  pid: number | null
  reachable: boolean
  healthy: boolean
  latencyMs: number
  models: string[]
  message: string
}

export interface SidecarHealth {
  endpoint: string
  healthy: boolean
  version?: string | null
  ffmpegOk?: boolean
  modelsReady?: boolean
  vlmReady?: boolean | null
  llmReady?: boolean | null
  ttsReady?: boolean | null
  asrReady?: boolean | null
  ollama?: RuntimeServiceStatus | null
  bridge?: RuntimeServiceStatus | null
  latencyMs: number
  payload: Record<string, unknown>
  message: string
}

export interface CreationHistoryMatch {
  historyId: string
  sourceKind: 'youtube' | 'local' | 'other' | string
  videoId?: string | null
  canonicalUrl: string
  title: string
  status: 'used' | 'exported' | 'discarded' | string
  lastProjectId?: string | null
  lastProjectName?: string | null
  lastUsedAt: string
  exportCount: number
  lastExportPath?: string | null
}

export interface CreationHistoryRecord {
  id: string
  sourceKind: 'youtube' | 'local' | 'other' | string
  videoId?: string | null
  canonicalUrl: string
  title: string
  durationSec: number
  thumbnail: string
  rawFingerprint?: string | null
  publishedFingerprint?: string | null
  firstProjectId?: string | null
  firstProjectName?: string | null
  lastProjectId?: string | null
  lastProjectName?: string | null
  lastEpisodeId?: string | null
  lastMaterialId?: string | null
  firstUsedAt: string
  lastUsedAt: string
  exportCount: number
  lastExportId?: string | null
  lastExportPath?: string | null
  status: 'used' | 'exported' | 'discarded' | string
  notes: string
  createdAt: string
  updatedAt: string
}

export interface YoutubeCandidate {
  id: string
  title: string | null
  durationSec: number | null
  thumbnail: string | null
  uploader: string | null
  webpageUrl: string
  rightsStatus: string
  license?: string | null
  width?: number | null
  height?: number | null
  similarity?: number | null
  similarityReason?: string | null
  matchedQueries?: string[]
  seedIndex?: number | null
  method?: string | null
  confidence?: string | null
  createdHistory?: CreationHistoryMatch | null
}

export interface SimilarSearchReference {
  path?: string | null
  title?: string | null
  durationSec?: number | null
  width?: number | null
  height?: number | null
  thumbnail?: string | null
  framePaths?: string[]
  summary?: string | null
  metadata?: Record<string, unknown>
}

export interface SimilarSearchResult {
  taskId: string
  reference: SimilarSearchReference
  references?: SimilarSearchReference[]
  queries: string[]
  candidates: YoutubeCandidate[]
  method: string
  usedFallback?: boolean
  filteredCreatedCount?: number
  excludedIds?: string[]
  hideCreatedApplied?: boolean
  timingsMs?: Record<string, number> | null
  notes: string[]
}

export interface SimilarSearchProgressEvent {
  taskId: string
  stage: string
  progress: number
  status: string
  message: string
}

export interface ExportOptionsInput {
  speed?: number
  vertical?: boolean
  bgmPath?: string
  bgmVolume?: number
  bgmFadeSec?: number
  bgmApproved?: boolean
  timing?: 'output' | 'beforeSpeed'
  burnSubtitles?: boolean
  sourceVolume?: number
  narrationVolume?: number
  fadeSec?: number
}

export interface StyleProfile {
  id: string
  projectId: string
  version: number
  scores: {
    pacing?: number | null
    speechPacing?: number | null
    shotPacing?: number | null
    audioStyle?: number | null
    [key: string]: number | null | undefined
  }
  features: Record<string, unknown>
  confidence: number
  engine: string
  notes: string[]
  fallbackCodes: string[]
  sourceVideos: string[]
  createdAt: string
}

export interface StyleProgressEvent {
  projectId: string
  taskId: string
  stage: string
  progress: number
  status: string
  message: string
}

export interface CallbackEndpointInfo {
  baseUrl: string
  port: number
  token: string
}

// ---------------------------------------------------------------------------
// Events (Tauri `listen`)
// ---------------------------------------------------------------------------

export const EVENT_TASK_PROGRESS = 'task://progress'
export const EVENT_SIDECAR_LOG = 'sidecar://log'
export const EVENT_STYLE_PROGRESS = 'style://progress'
export const EVENT_SIMILAR_SEARCH_PROGRESS = 'similar://progress'

export interface TaskProgressEvent {
  taskId: string
  seq: number
  stage: string
  status: TaskStatus
  progress: number
  message: string | null
  timestamp: string
}

export interface SidecarLogEvent {
  name: string
  stream: 'stdout' | 'stderr'
  line: string
  timestamp: string
}

// ---------------------------------------------------------------------------
// Command Signatures Map (for typed invoke wrapper)
// ---------------------------------------------------------------------------

export interface TauriCommands {
  get_app_info: { args: Record<string, never>; result: AppInfo }
  detect_device: { args: Record<string, never>; result: DeviceInfo }
  list_projects: { args: Record<string, never>; result: Project[] }
  create_project: { args: { input: CreateProjectInput }; result: Project }
  toggle_project_favorite: { args: { projectId: string }; result: Project }
  list_categories: { args: { projectId?: string }; result: Category[] }
  create_category: { args: { input: CreateCategoryInput }; result: Category }
  update_category: { args: { input: UpdateCategoryInput }; result: Category }
  delete_category: { args: { categoryId: string }; result: void }
  list_episodes: { args: { categoryId?: string; projectId?: string }; result: Episode[] }
  get_episode: { args: { episodeId: string }; result: Episode }
  create_episode: { args: { input: CreateEpisodeInput }; result: Episode }
  update_episode: { args: { input: UpdateEpisodeInput }; result: Episode }
  delete_episode: { args: { episodeId: string }; result: void }
  queue_episodes: { args: { input: QueueEpisodesInput }; result: TaskRecord[] }
  list_materials: { args: { projectId?: string; status?: MaterialStatus }; result: Material[] }
  add_material_to_pool: { args: { input: AddMaterialInput; force?: boolean }; result: Material }
  list_creation_history: {
    args: { search?: string; status?: string; projectId?: string; limit?: number }
    result: CreationHistoryRecord[]
  }
  remove_creation_history: { args: { id: string }; result: void }
  set_hide_created_videos: { args: { enabled: boolean }; result: RustAppSettings }
  update_material_status: { args: { input: UpdateMaterialStatusInput }; result: Material }
  update_material_metadata: { args: { input: UpdateMaterialMetadataInput }; result: Material }
  retry_crawl: { args: { materialId: string }; result: RetryCrawlResult }
  search_youtube_candidates: {
    args: { query: string; limit?: number; projectId?: string; hideCreated?: boolean }
    result: YoutubeCandidate[]
  }
  parse_youtube_url: { args: { url: string }; result: YoutubeCandidate }
  search_similar_youtube: {
    args: {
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
    }
    result: SimilarSearchResult
  }
  cancel_similar_youtube_search: { args: { taskId: string }; result: void }
  pick_files: {
    args: { kind: 'video' | 'audio' | 'image'; multiple?: boolean }
    result: string[]
  }
  pick_file: { args: { kind: 'video' | 'audio' | 'image' }; result: string | null }
  run_style_training: {
    args: {
      projectId: string
      videoPaths: string[]
      sampleText?: string
      useModel?: boolean
      allowFallback?: boolean
    }
    result: StyleProfile
  }
  list_style_profiles: { args: { projectId: string }; result: StyleProfile[] }
  get_latest_style_profile: { args: { projectId: string }; result: StyleProfile | null }
  list_workbench_segments: { args: { materialId: string }; result: WorkbenchSummary }
  set_segment_status: {
    args: { segmentId: string; status: SegmentStatus }
    result: WorkbenchSummary
  }
  delete_segment: { args: { segmentId: string }; result: WorkbenchSummary }
  restore_segment: { args: { segmentId: string }; result: WorkbenchSummary }
  trim_segment: {
    args: { segmentId: string; srcInSec: number; srcOutSec: number }
    result: WorkbenchSummary
  }
  split_segment: {
    args: { segmentId: string; atSec: number }
    result: SplitSegmentResult
  }
  reorder_segments: { args: { orderedIds: string[] }; result: WorkbenchSummary }
  adopt_all_deletion_suggestions: { args: { materialId: string }; result: WorkbenchSummary }
  restore_all_segments: { args: { materialId: string }; result: WorkbenchSummary }
  restore_workbench_snapshot: {
    args: { materialId: string; segments: SegmentSnapshotInput[] }
    result: WorkbenchSummary
  }
  get_edit_summary: { args: { materialId: string }; result: EditSummary }
  build_edl: { args: { materialId: string }; result: EdlDocument }
  list_scripts: { args: { materialId: string }; result: ScriptLine[] }
  update_script: { args: { scriptId: string; text: string }; result: ScriptLine }
  upsert_script_for_segment: { args: { segmentId: string; text: string }; result: ScriptLine }
  regenerate_script: {
    args: { scriptId: string; instruction?: string }
    result: ScriptLine
  }
  list_voice_presets: { args: Record<string, never>; result: VoicePreset[] }
  get_settings: { args: Record<string, never>; result: AppSettings }
  update_settings: { args: { settings: AppSettings }; result: AppSettings }
  list_tasks: { args: { projectId?: string; status?: TaskStatus }; result: TaskRecord[] }
  pause_task: { args: { taskId: string }; result: TaskRecord }
  resume_task: { args: { taskId: string }; result: TaskRecord }
  cancel_task: { args: { taskId: string }; result: TaskRecord }
  retry_task: { args: { taskId: string }; result: TaskRecord }
  dispatch_next_task: { args: Record<string, never>; result: TaskRecord | null }
  get_queue_state: { args: Record<string, never>; result: QueueState }
  get_budget_state: { args: { projectId: string }; result: BudgetState }
  create_backup: { args: { note?: string; destDir?: string }; result: BackupRecord }
  list_backups: { args: Record<string, never>; result: BackupRecord[] }
  restore_backup: { args: { backupId: string }; result: RestoreBackupResult }
  delete_backup: { args: { backupId: string }; result: void }
  set_secret: { args: { key: string; value: string }; result: SecretInfo }
  get_secret: { args: { key: string }; result: SecretInfo }
  delete_secret: { args: { key: string }; result: void }
  list_secret_keys: { args: Record<string, never>; result: SecretInfo[] }
  list_exports: { args: { projectId?: string }; result: ExportRecord[] }
  export_package_placeholder: {
    args: {
      projectId: string
      materialId: string
      outputDir?: string
      publishMeta?: PublishMetadataInput
    }
    result: ExportPlaceholderResult
  }
  update_export_metadata: { args: { input: UpdateExportMetadataInput }; result: ExportRecord }
  get_sidecar_status: { args: Record<string, never>; result: SidecarStatusInfo }
  start_sidecar: { args: Record<string, never>; result: SidecarStatusInfo }
  stop_sidecar: { args: Record<string, never>; result: SidecarStatusInfo }
  check_sidecar_health: { args: Record<string, never>; result: SidecarHealth }
  get_callback_endpoint: { args: Record<string, never>; result: CallbackEndpointInfo | null }
  get_models_dir: { args: Record<string, never>; result: ModelsDirInfo }
  set_models_dir: { args: { path: string }; result: ModelsDirInfo }
  list_models: { args: Record<string, never>; result: ModelsListResponse }
  get_model_status: { args: Record<string, never>; result: ModelStatusSummary }
  download_model: { args: { modelId: string }; result: ModelActionResult }
  cancel_model_download: { args: { modelId: string }; result: ModelActionResult }
  delete_model: { args: { modelId: string }; result: ModelActionResult }
  verify_model: { args: { modelId: string }; result: ModelActionResult }
  open_models_dir: { args: Record<string, never>; result: string }
}

export const EVENT_MODEL_PROGRESS = 'model://progress'

export interface ModelFileInfo {
  name?: string
  path?: string | null
  sizeBytes: number
  sha256?: string | null
  exists?: boolean | null
  downloaded?: boolean | null
}

export interface ModelItem {
  id: string
  role: 'vlm' | 'llm' | 'asr' | 'tts' | string
  name: string
  description: string
  required: boolean
  license: string
  source: string
  version: string
  totalBytes: number
  installed: boolean
  status: string
  installedBytes: number
  files: ModelFileInfo[]
  ollamaModel?: string | null
  ollamaImported?: boolean | null
  missingFiles?: string[]
  invalidFiles?: string[]
  sha256Verified?: boolean | null
  errorMessage?: string | null
  progress?: number | null
  stage?: string | null
  taskId?: string | null
}

export interface ModelsListResponse {
  modelsRoot: string
  diskFreeBytes: number
  totalInstalledBytes: number
  sidecarAvailable: boolean
  subdirs: string[]
  message?: string | null
  models: ModelItem[]
}

export interface ModelsDirInfo {
  modelsRoot: string
  defaultModelsRoot: string
  isDefault: boolean
  subdirs: string[]
  diskFreeBytes: number
  totalInstalledBytes: number
}

export interface ModelStatusSummary {
  modelsRoot: string
  sidecarAvailable: boolean
  requiredTotal: number
  requiredInstalled: number
  missingRequiredIds: string[]
  missingRequiredNames: string[]
  allRequiredReady: boolean
  totalInstalledBytes: number
  diskFreeBytes: number
  message: string
}

export interface ModelProgressEvent {
  modelId: string
  taskId: string
  stage: string
  progress: number
  status: string
  message: string
  error?: string | null
}

export interface ModelActionResult {
  modelId: string
  taskId: string
  status: string
  message: string
}
