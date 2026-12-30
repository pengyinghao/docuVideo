/**
 * docuVideo Tauri v2 IPC TypeScript Bindings
 *
 * Synced with `src-tauri/bindings.ts` and `src-tauri/src/commands.rs`.
 * All Tauri command names use `snake_case`.
 * All command argument keys and struct fields use `camelCase` (`#[serde(rename_all = "camelCase")]`).
 * All domain enums use `snake_case` (`#[serde(rename_all = "snake_case")]`).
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
  | 'NO_REAL_SEED_VIDEO'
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
  exportedCount?: number
  materialCount?: number
  latestEpisode: string
  latestUpdatedAt?: string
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
  estimatedCost?: number
  skipBlocked?: boolean
}

export interface BatchEpisodeCheck {
  episodeId: string
  episodeLabel: string
  title: string
  materialId: string | null
  materialStatus: string | null
  ready: boolean
  blockCode: string | null
  blockReason: string | null
  estimatedCost: number
  batchItemId?: string | null
  currentStage?: BatchStage | string | null
  batchStatus?: BatchItemStatus | string | null
  approvalState?: string | null
  cacheKey?: string | null
  cacheHitAvailable?: boolean
}

export type BatchStage =
  | 'analyze'
  | 'awaiting-cut-approval'
  | 'script'
  | 'awaiting-script-approval'
  | 'voice'
  | 'subtitle'
  | 'export'
  | 'done'
  | 'blocked'
  | 'failed'

export type BatchItemStatus =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'paused'
  | 'skipped'
  | 'cancelled'
  | 'blocked'
  | 'failed'
  | 'completed'

export interface BatchItem {
  id: string
  batchId: string
  projectId: string
  categoryId: string
  episodeId: string
  episodeLabel: string
  episodeTitle: string
  materialId: string | null
  currentStage: BatchStage
  status: BatchItemStatus
  lastTaskId: string | null
  cacheKey: string | null
  cacheHit: boolean
  errorMessage: string | null
  cutApprovedAt: string | null
  scriptApprovedAt: string | null
  requiresScriptApproval: boolean
  estimatedCost: number
  createdAt: string
  updatedAt: string
}

export interface BatchSummary {
  total: number
  queued: number
  running: number
  awaitingCutApproval: number
  awaitingScriptApproval: number
  paused: number
  skipped: number
  cancelled: number
  blocked: number
  failed: number
  completed: number
  cacheHits: number
  progressPct: number
}

export type MaterialRole = 'reference' | 'source'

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
  role?: MaterialRole
  progress: number
  errorMessage: string | null
  rightsStatus: RightsStatus
  fingerprint: string | null
  rawFingerprint?: string | null
  publishedFingerprint?: string | null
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
  role?: MaterialRole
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
  speed?: number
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
  speed?: number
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
  speed?: number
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
  available?: boolean
  rightsVerified?: boolean
  licenseStatus?: string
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

export interface RustAppSettings {
  localInferenceUrl: string
  localServicePort: number
  models: LocalModelConfig[]
  cloudApiEnabled: boolean
  cloudApiBaseUrl?: string | null
  cloudApiModel?: string | null
  defaultVoicePresetId: string
  defaultVoiceSpeed: number
  defaultPauseLevel: number
  defaultEmotionLevel: number
  outputDir: string
  cacheDir: string
  modelsRoot?: string | null
  whisperModelPath?: string | null
  piperModelPath?: string | null
  sidecarBinaryPath: string | null
  ffmpegBinaryPath: string | null
  maxHeavyConcurrency: number
  ytQuality?: string
  ytManualFallback?: boolean
  exportResolution?: string
  rightsGateEnabled: boolean
  episodeBudgetLimit: number
  monthlyBudgetLimit: number
  exportSpeed?: number
  exportVertical?: boolean
  exportBurnSubtitles?: boolean
  fullFidelity?: boolean
  bgmPath?: string | null
  bgmVolume?: number
  bgmFadeSec?: number
  bgmApproved?: boolean
  exportLoudnessNorm?: boolean
  exportBgmDucking?: boolean
  exportEncoder?: 'libx264' | 'h264_videotoolbox'
  exportQualityPreset?: 'fast' | 'balanced' | 'high'
  dataRetentionDays?: number
  activeVlmModelId?: string | null
  activeLlmModelId?: string | null
  activeAsrModelId?: string | null
  showCodexQuota?: boolean
  showGeminiQuota?: boolean
  hideCreatedVideos?: boolean
}

export interface QuotaBucket {
  id: string
  name: string
  window: string
  remainingPercent: number
  resetTime: string | null
}

export interface QuotaGroup {
  name: string
  buckets: QuotaBucket[]
}

export type CliQuotaState = 'ok' | 'unauthenticated' | 'unavailable' | 'disabled'

export interface CliQuotaStatus {
  status: CliQuotaState
  plan: string | null
  email: string | null
  groups: QuotaGroup[]
  fetchedAt: string
  message: string | null
}

export interface CliQuotasResponse {
  codex: CliQuotaStatus
  gemini: CliQuotaStatus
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
  sidecarTaskId?: string | null
  lastCallbackSeq?: number
  sidecarCursorSeq?: number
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

export interface BudgetSummary {
  month: string
  currency: string
  currencyNote: string
  episodeBudgetLimit: number
  monthlyBudgetLimit: number
  monthlyUsed: number
  monthlyReserved: number
  monthlyRemaining: number
  activeReservedTaskCount: number
  settledTaskCount: number
  cloudApiEnabled: boolean
}

export interface VoicePreviewResult {
  voiceId: string
  audioPath: string
  cached: boolean
  params: Record<string, unknown>
  durationSec: number | null
  modelVersion: string | null
}

export interface CloudApiTestResult {
  ok: boolean
  endpoint: string
  statusCode: number | null
  latencyMs: number
  modelCount: number | null
  message: string
  checkedAt: string
}

export interface SaveCloudApiConfigResult {
  settings: RustAppSettings
  sidecarRestarted: boolean
  cloudEnvActive: boolean
  message: string
}

export interface StorageSummary {
  modelsRoot: string
  modelsBytes: number
  installedModelCount: number
  tempCacheBytes: number
  tempCachePaths: string[]
  totalBytes: number
  diskFreeBytes: number
}

export interface ClearTempCacheResult {
  freedBytes: number
  removedEntries: number
  storage: StorageSummary
}

export interface MaintenanceReport {
  retentionDays: number
  cutoffIso: string | null
  removedCallbackEvents: number
  removedTasks: number
  removedVoicePreviewFiles: number
  removedThumbFiles: number
  removedThumbDirs: number
  removedPeakFiles: number
  freedCacheBytes: number
}

export type ExternalAgentId = 'codex' | 'agy'
export type ExternalAgentLoginStatus = 'logged_in' | 'logged_out' | 'unknown'

export interface ExternalAgentInfo {
  id: ExternalAgentId | string
  enabled: boolean
  executablePath: string | null
  homeDir: string | null
  model: string | null
  extraArgs: string[]
  detectedVersion: string | null
  loginStatus: ExternalAgentLoginStatus | string
  loginIdentity: string | null
  lastCheckedAt: string | null
  lastMessage: string | null
  updatedAt: string
  defaultExecutablePath: string | null
  defaultHomeDir: string | null
  effectiveExecutablePath: string | null
  executableFound: boolean
  suggestedLoginCommand: string
}

export interface ExternalAgentPatch {
  enabled?: boolean
  executablePath?: string
  homeDir?: string
  model?: string
  extraArgs?: string[]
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
  mediaManifestCount?: number
  mediaArchiveIncluded?: boolean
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
  materialId?: string | null
  taskId?: string | null
  format: string
  packagePath: string
  status: string
  title: string
  tags: string[]
  coverPath: string
  aiDisclosure: boolean
  aiDisclosureText: string
  publishStatus: PublishStatus
  speed?: number
  vertical?: boolean
  bgmPath?: string | null
  bgmVolume?: number
  bgmFadeSec?: number
  bgmApproved?: boolean
  metadata: Record<string, unknown>
  createdAt: string
}

export interface ExportOptionsInput {
  speed?: number
  vertical?: boolean
  fullFidelity?: boolean
  planConfirmed?: boolean
  budgetApproved?: boolean
  qualityApproved?: boolean
  bgmPath?: string
  bgmVolume?: number
  bgmFadeSec?: number
  bgmApproved?: boolean
  timing?: 'output' | 'beforeSpeed'
  burnSubtitles?: boolean
  sourceVolume?: number
  narrationVolume?: number
  fadeSec?: number
  loudnessNorm?: boolean
  bgmDucking?: boolean
  encoder?: 'libx264' | 'h264_videotoolbox'
  qualityPreset?: 'fast' | 'balanced' | 'high'
  preset?: string
  crf?: number
}

export interface MediaPeaksResult {
  materialId: string
  path: string
  buckets: number
  peaks: number[]
  durationSec: number
  cached: boolean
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
  excludedShortCount?: number
  minDurationSec?: number
  excludedIds?: string[]
  hideCreatedApplied?: boolean
  timingsMs?: Record<string, number> | null
  notes: string[]
  totalAvailableSeeds?: number | null
  usedSeedSummary?: string | null
  skippedSeeds?: Array<Record<string, unknown>>
}

export interface MaterialRelatedCounts {
  materialId: string
  segmentsCount: number
  scriptsCount: number
  tasksCount: number
  activeTasksCount: number
  exportsCount: number
  episodesCount: number
}

export interface DeleteMaterialResult {
  materialId: string
  title: string
  deletedSegmentsCount: number
  deletedScriptsCount: number
  cancelledTasksCount: number
  unlinkedExportsCount: number
  unlinkedEpisodesCount: number
  deletedFiles: string[]
  skippedFiles: string[]
  freedBytes: number
  removedThumbFiles: number
}

export interface DeleteTaskResult {
  taskId: string
  status: string
  deletedEventsCount: number
  releasedReservedBudget: number
}

export interface ClearTaskHistoryResult {
  deletedCount: number
  deletedEventsCount: number
  skippedBudgetSettledCount: number
}

export interface CandidatePreviewResult {
  videoId: string
  streamUrl: string
  proxyUrl?: string | null
  durationSec?: number | null
  formatId?: string | null
  height?: number | null
  ext?: string | null
}

export interface SimilarSearchProgressEvent {
  taskId: string
  stage: string
  progress: number
  status: string
  message: string
}

export type StyleProfileStatus = 'draft' | 'published' | 'archived'

export interface StyleManualScores {
  pacing?: number | null
  narration?: number | null
  subtitle?: number | null
  cover?: number | null
  editing?: number | null
}

export interface StylePublishEligibility {
  canPublish: boolean
  averageScore: number | null
  minScore: number | null
  completedDimensions: number
  sampleCount: number
  minSamplesRequired: number
  sampleDurationWarnings: string[]
  blockers: string[]
}

export interface StyleProfile {
  id: string
  projectId: string
  version: number
  status?: StyleProfileStatus
  scores: {
    pacing?: number | null
    speechPacing?: number | null
    shotPacing?: number | null
    audioStyle?: number | null
    [key: string]: number | null | undefined
  }
  manualScores?: StyleManualScores
  reviewer?: string
  reviewNotes?: string
  reviewedAt?: string | null
  publishedAt?: string | null
  sampleCount?: number
  publishEligibility?: StylePublishEligibility
  features: {
    durationSec?: number
    cutCount?: number
    shotCount?: number
    avgShotDurationSec?: number
    activeAudioRatio?: number
    silenceRatio?: number
    speechCharsPerSec?: number | null
    speechRatio?: number | null
    speechCoverageRatio?: number
    unclassifiedActiveAudioRatio?: number
    narrationRatio?: number | null
    ambientRatio?: number | null
    musicRatio?: number | null
    subtitles?: string
    visualStyle?: string
    sceneThreshold?: number
    sampleTextStats?: {
      charCount: number
      sentenceCount: number
      avgSentenceChars: number | null
    } | null
    videos?: Array<{
      path?: string
      durationSec?: number
      cutCount?: number
      shotCount?: number
      avgShotDurationSec?: number
      hasAudioTrack?: boolean
      activeAudioSec?: number
      speechSec?: number | null
      speechCharCount?: number | null
      speechCharsPerSec?: number | null
      speechDetected?: boolean
      speechEngine?: string | null
    }>
    [key: string]: unknown
  }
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
  cloudEnabled?: boolean | null
  cloudConfigured?: boolean | null
  cloudAvailable?: boolean | null
  latencyMs: number
  payload: Record<string, unknown>
  message: string
}

export interface ExportTaskStartResult {
  export: ExportRecord
  task: TaskRecord
  packageDir: string
}

export interface ReconcileReport {
  checkedTaskIds: string[]
  updatedTaskIds: string[]
  recoveredToQueueIds: string[]
  failedTaskIds: string[]
}

export interface CallbackEndpointInfo {
  baseUrl: string
  port: number
}

export const EVENT_TASK_PROGRESS = 'task://progress'
export const EVENT_SIDECAR_LOG = 'sidecar://log'
export const EVENT_MODEL_PROGRESS = 'model://progress'
export const EVENT_STYLE_PROGRESS = 'style://progress'
export const EVENT_SIMILAR_SEARCH_PROGRESS = 'similar://progress'

export type ModelRole = 'vlm' | 'llm' | 'asr' | 'tts'
export type ModelInstallStatus =
  | 'missing'
  | 'partial'
  | 'installed'
  | 'invalid'
  | 'downloading'
  | 'verifying'
  | 'deleting'
  | 'cancelled'
  | 'failed'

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
  role: ModelRole | string
  name: string
  description: string
  required: boolean
  license: string
  source: string
  version: string
  totalBytes: number
  installed: boolean
  status: ModelInstallStatus | string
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
  active?: boolean
  minMemoryGb?: number | null
  recommendedMemoryGb?: number | null
  tier?: number | null
  discovered?: boolean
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
  activeVlmModelId?: string
  activeLlmModelId?: string
  activeAsrModelId?: string
  fallbackNotices?: string[]
}

export interface SetActiveModelResult {
  role: 'vlm' | 'llm' | 'asr' | string
  modelId: string
  settings: RustAppSettings
  sidecarRestarted: boolean
  message: string
}

export interface OnlineModelCandidate {
  id: string
  role: 'vlm' | 'llm' | 'asr' | string
  name: string
  source: 'ollama-library' | 'huggingface' | string
  ollamaTag?: string | null
  repoId?: string | null
  url?: string | null
  summary: string
  estimatedBytes: number
  minMemoryGb: number
  recommendedMemoryGb: number
  tier: number
  capabilities: string[]
  license: string
  downloads?: number | null
  likes?: number | null
  lastModified?: string | null
  fitLevel: 'recommended' | 'compatible' | 'heavy' | 'insufficient' | string
  canRun: boolean
  alreadyInstalled: boolean
}

export interface OnlineModelsResponse {
  onlineReachable: boolean
  sourceNote: string
  error?: string | null
  models: OnlineModelCandidate[]
}

export interface ModelCompareSide {
  modelId: string
  name: string
  ollamaTag: string
  elapsedMs: number
  output: string
  error?: string | null
}

export interface ModelCompareResult {
  role: 'vlm' | 'llm' | string
  sampleLabel: string
  modelA: ModelCompareSide
  modelB: ModelCompareSide
}

export interface ModelProgressEvent {
  modelId: string
  taskId: string
  stage: string
  progress: number
  status: ModelInstallStatus | string
  message: string
  error?: string | null
}

export interface ModelActionResult {
  modelId: string
  taskId: string
  status: string
  message: string
}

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

export interface CreatorProfile {
  id: string
  nickname: string
  roleTitle: string
  bio: string
  avatar: string
  location: string
  defaultLandingPage: string
  timezone: string
  joinedDays: number
  createdAt: string
  updatedAt: string
}

export interface UpdateCreatorProfileInput {
  nickname?: string
  roleTitle?: string
  bio?: string
  avatar?: string
  location?: string
  defaultLandingPage?: string
  timezone?: string
}

export interface DailyCreationStat {
  date: string
  label: string
  tasksCount: number
  exportsCount: number
  materialsCount: number
  episodesCount: number
}

export interface CreationStatsSummary {
  totalProjects: number
  totalCategories: number
  totalEpisodes: number
  totalExported: number
  totalPublished: number
  totalMaterials: number
  totalTasks: number
  weekly: DailyCreationStat[]
}

export interface ScriptCandidateItem {
  text: string
  deAiHits: Array<Record<string, unknown>>
  needsReview: boolean
  timing?: Record<string, unknown> | null
}

export interface ScriptCandidatesResult {
  segmentId: string
  scriptId: string | null
  candidates: ScriptCandidateItem[]
  stub: boolean
  modelVersion: string
  inferenceSource?: string | null
  routedFrom?: string | null
  fallbackError?: Record<string, unknown> | null
  cloudUsage?: Record<string, unknown> | null
}

export interface ExportQualityReport {
  materialId: string
  scriptCount: number
  originalityScore: number | null
  originalityChecked: boolean
  deAiHitCount: number
  naturalnessScore: number | null
  naturalnessStatus: string | null
  naturalnessCheckedCount: number
  naturalnessTotalSegments: number
  subtitleSyncMaxErrorMs: number | null
  subtitleSyncCrossSegment: boolean | null
  subtitleSyncOverlap: boolean | null
  subtitleSyncChecked: boolean
  subtitleAnchoredCount: number | null
  subtitleFallbackCount: number | null
  notes: string[]
}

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
  preview_batch_queue: { args: { input: QueueEpisodesInput }; result: BatchEpisodeCheck[] }
  queue_episodes: { args: { input: QueueEpisodesInput }; result: TaskRecord[] }
  list_batch_items: {
    args: { projectId?: string; categoryId?: string; batchId?: string }
    result: BatchItem[]
  }
  get_batch_summary: {
    args: { projectId?: string; categoryId?: string; batchId?: string }
    result: BatchSummary
  }
  approve_batch_cut_plan: {
    args: { batchItemId?: string; episodeId?: string }
    result: BatchItem
  }
  approve_batch_script: {
    args: { batchItemId?: string; episodeId?: string }
    result: BatchItem
  }
  continue_batch_episode: {
    args: { batchItemId?: string; episodeId?: string }
    result: BatchItem
  }
  pause_batch_item: { args: { batchItemId: string }; result: BatchItem }
  cancel_batch_item: { args: { batchItemId: string }; result: BatchItem }
  skip_batch_item: { args: { batchItemId: string }; result: BatchItem }
  retry_batch_item: { args: { batchItemId: string }; result: BatchItem }
  list_materials: {
    args: { projectId?: string; status?: MaterialStatus; role?: MaterialRole }
    result: Material[]
  }
  add_material_to_pool: { args: { input: AddMaterialInput; force?: boolean }; result: Material }
  get_material_related_counts: { args: { materialId: string }; result: MaterialRelatedCounts }
  delete_material: {
    args: { materialId: string; deleteFiles?: boolean; force?: boolean }
    result: DeleteMaterialResult
  }
  list_creation_history: {
    args: { search?: string; status?: string; projectId?: string; limit?: number }
    result: CreationHistoryRecord[]
  }
  remove_creation_history: { args: { id: string }; result: void }
  set_hide_created_videos: { args: { enabled: boolean }; result: RustAppSettings }
  import_local_material: {
    args: {
      projectId: string
      filePath: string
      materialId?: string
      categoryId?: string
      title?: string
      rightsStatus?: RightsStatus
      evidenceRef?: string
    }
    result: Material
  }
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
  resolve_candidate_preview: {
    args: { videoId?: string; sourceUrl?: string; maxHeight?: number }
    result: CandidatePreviewResult
  }
  open_external_url: { args: { url: string }; result: void }
  pick_files: {
    args: { kind: 'video' | 'audio' | 'image' | 'executable' | 'directory'; multiple?: boolean }
    result: string[]
  }
  pick_file: {
    args: { kind: 'video' | 'audio' | 'image' | 'executable' | 'directory' }
    result: string | null
  }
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
  save_style_profile_scores: {
    args: {
      profileId: string
      scores: StyleManualScores
      reviewer?: string
      notes?: string
    }
    result: StyleProfile
  }
  publish_style_profile: { args: { profileId: string }; result: StyleProfile }
  archive_style_profile: { args: { profileId: string }; result: StyleProfile }
  rollback_style_profile: { args: { profileId: string }; result: StyleProfile }
  list_workbench_segments: { args: { materialId: string }; result: WorkbenchSummary }
  ensure_segment_thumbnails: { args: { materialId: string }; result: WorkbenchSummary }
  get_media_peaks: {
    args: { materialId: string; buckets?: number; audioPath?: string }
    result: MediaPeaksResult
  }
  set_segment_status: {
    args: { segmentId: string; status: SegmentStatus }
    result: WorkbenchSummary
  }
  delete_segment: { args: { segmentId: string }; result: WorkbenchSummary }
  restore_segment: { args: { segmentId: string }; result: WorkbenchSummary }
  update_segment_speed: {
    args: { segmentId: string; speed: number }
    result: WorkbenchSummary
  }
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
  build_edl: { args: { materialId: string; fullFidelity?: boolean }; result: EdlDocument }
  list_scripts: { args: { materialId: string }; result: ScriptLine[] }
  update_script: { args: { scriptId: string; text: string }; result: ScriptLine }
  upsert_script_for_segment: { args: { segmentId: string; text: string }; result: ScriptLine }
  regenerate_script: {
    args: { scriptId: string; instruction?: string }
    result: ScriptLine
  }
  generate_script_candidates: {
    args: { segmentId: string; instruction?: string; draft?: string }
    result: ScriptCandidatesResult
  }
  list_voice_presets: { args: Record<string, never>; result: VoicePreset[] }
  sync_voice_presets: { args: Record<string, never>; result: VoicePreset[] }
  preview_voice: {
    args: { voiceId: string; text?: string }
    result: VoicePreviewResult
  }
  get_settings: { args: Record<string, never>; result: RustAppSettings }
  update_settings: { args: { settings: RustAppSettings }; result: RustAppSettings }
  list_tasks: { args: { projectId?: string; status?: TaskStatus }; result: TaskRecord[] }
  pause_task: { args: { taskId: string }; result: TaskRecord }
  resume_task: { args: { taskId: string }; result: TaskRecord }
  cancel_task: { args: { taskId: string }; result: TaskRecord }
  retry_task: { args: { taskId: string }; result: TaskRecord }
  delete_task: { args: { taskId: string }; result: DeleteTaskResult }
  clear_task_history: {
    args: {
      projectId?: string
      status?: 'completed' | 'failed' | 'cancelled' | 'all_terminal'
      beforeDays?: number
    }
    result: ClearTaskHistoryResult
  }
  dispatch_next_task: { args: Record<string, never>; result: TaskRecord | null }
  get_queue_state: { args: Record<string, never>; result: QueueState }
  get_budget_state: { args: { projectId: string }; result: BudgetState }
  get_budget_summary: { args: Record<string, never>; result: BudgetSummary }
  get_creator_profile: { args: Record<string, never>; result: CreatorProfile }
  update_creator_profile: { args: { input: UpdateCreatorProfileInput }; result: CreatorProfile }
  get_creation_stats: { args: { projectId?: string }; result: CreationStatsSummary }
  get_export_quality_report: { args: { materialId: string }; result: ExportQualityReport }
  run_export_subtitle_check: {
    args: { projectId: string; materialId: string }
    result: TaskRecord
  }
  save_cloud_api_config: {
    args: { baseUrl?: string; model?: string; enabled: boolean }
    result: SaveCloudApiConfigResult
  }
  test_cloud_api_connection: {
    args: { baseUrl?: string; model?: string }
    result: CloudApiTestResult
  }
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
  start_export_task: {
    args: {
      projectId: string
      materialId: string
      outputDir?: string
      publishMeta?: PublishMetadataInput
      quality?: Record<string, unknown>
      render?: Record<string, unknown>
      cues?: unknown[]
      exportOptions?: ExportOptionsInput
    }
    result: ExportTaskStartResult
  }
  trigger_material_crawl: {
    args: { materialId: string }
    result: TaskRecord
  }
  trigger_workbench_analyze: {
    args: { materialId: string }
    result: TaskRecord
  }
  generate_segment_voice: {
    args: {
      segmentId: string
      text: string
      voiceId?: string
      regenerate?: boolean
      speed?: number
      pitch?: number
      pauseMs?: number
    }
    result: TaskRecord
  }
  reconcile_tasks: {
    args: Record<string, never>
    result: ReconcileReport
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
  discover_online_models: {
    args: { role?: string | null; query?: string | null; memoryGb?: number | null }
    result: OnlineModelsResponse
  }
  pull_ollama_model: { args: { tag: string }; result: ModelActionResult }
  compare_local_models: {
    args: {
      role: string
      modelA: string
      modelB: string
      samplePath?: string | null
      sampleText?: string | null
    }
    result: ModelCompareResult
  }
  get_model_status: { args: Record<string, never>; result: ModelStatusSummary }
  download_model: { args: { modelId: string }; result: ModelActionResult }
  cancel_model_download: { args: { modelId: string }; result: ModelActionResult }
  delete_model: { args: { modelId: string }; result: ModelActionResult }
  verify_model: { args: { modelId: string }; result: ModelActionResult }
  set_active_model: { args: { role: string; modelId: string }; result: SetActiveModelResult }
  open_models_dir: { args: Record<string, never>; result: string }
  get_storage_summary: { args: Record<string, never>; result: StorageSummary }
  clear_temp_cache: { args: Record<string, never>; result: ClearTempCacheResult }
  cleanup_history_and_cache: { args: Record<string, never>; result: MaintenanceReport }
  list_external_agents: { args: Record<string, never>; result: ExternalAgentInfo[] }
  update_external_agent_config: {
    args: { agentId: string; patch: ExternalAgentPatch }
    result: ExternalAgentInfo
  }
  check_external_agent: { args: { agentId: string }; result: ExternalAgentInfo }
  get_cli_quotas: { args: { force?: boolean }; result: CliQuotasResponse }
}
