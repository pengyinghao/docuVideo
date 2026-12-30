import type { CreationHistoryMatch } from '@/lib/tauriBindings'

export type PageId =
  | 'categories'
  | 'category-videos'
  | 'style-training'
  | 'training-result'
  | 'assets'
  | 'workbench'
  | 'export'
  | 'tasks'
  | 'settings'

export interface ProjectAccount {
  id: string
  name: string
  group: 'recent' | 'favorite'
  avatar: string
  budgetUsed: number
  budgetLimit: number
  styleVersion?: number
}

export interface CategoryItem {
  id: string
  name: string
  subtitle: string
  episodeCount: number
  publishedCount: number
  exportedCount?: number
  materialCount?: number
  latestEpisode: string
  latestUpdatedAt?: string
  styleVersion: string
  totalViews: string
  avgCompletion: string
  cover: string
}

export type EpisodeStatus = 'crawling' | 'exported' | 'published' | 'pending'

export type PublishStatus = 'draft' | 'ready' | 'exported' | 'published'

export interface EpisodeItem {
  id: string
  categoryId: string
  numberLabel: string
  title: string
  description: string
  status: EpisodeStatus
  duration: string
  publishedAt: string
  metricLabel: string
  metricTrend: 'up' | 'flat'
  sparkline: number[]
  thumbnail: string
  materialId?: string
  coverPath?: string
  publishTitle?: string
  publishTags?: string[]
  aiDisclosure?: boolean
  aiDisclosureText?: string
  publishStatus?: PublishStatus
}

export interface ReferenceVideo {
  id: string
  title: string
  duration: string
  score: number
  tier: 'high' | 'medium' | 'excluded'
  tierLabel: string
  included: boolean
  thumbnail: string
  reason: string
}

export type CrawlTaskStatus =
  | 'candidate'
  | 'queued'
  | 'crawling'
  | 'waiting-upload'
  | 'ready'
  | 'used'
  | 'discarded'
  | 'failed'

export interface CandidateVideoItem {
  id: string
  title: string
  channel: string
  duration: string
  durationSec?: number
  viewsLabel: string
  resolution: string
  rightsStatus: 'unknown' | 'cc' | 'restricted'
  dedupHint?: string
  summary: string
  sourceUrl: string
  thumbnail: string
  addedToPool?: boolean
  isDemo?: boolean
  similarity?: number
  similarityReason?: string
  matchedQueries?: string[]
  seedIndex?: number
  method?: string
  confidence?: string
  createdHistory?: CreationHistoryMatch
}

export type SimilarSeedSource = 'material' | 'style_reference' | 'local'

export interface SimilarSeedItem {
  key: string
  source: SimilarSeedSource
  label: string
  materialId?: string
  filePath: string
  duration?: string
  durationSec?: number
  thumbnail?: string
  statusLabel: string
  isDemo?: boolean
  disabled?: boolean
  disabledReason?: string
}

export interface CrawlTaskItem {
  id: string
  title: string
  subtitle: string
  status: CrawlTaskStatus
  role?: 'reference' | 'source'
  progress: number
  stepIndex: number
  thumbnail: string
  duration?: string
  viewsLabel?: string
  rightsStatus?: 'unknown' | 'cc' | 'restricted'
  dedupHint?: string
  failureReason?: string
  collection?: string
  categoryId?: string
  episodeId?: string
  sourceUrl?: string
  filePath?: string
  videoOnly?: boolean
  isDemo?: boolean
}

export type CutReasonType = 'filler' | 'repeat' | 'noInfo' | 'slow' | 'keep'

export interface WorkbenchChapter {
  id: string
  title: string
  range: string
  srcIn: number
  srcOut: number
  timelineStart: number
  speed?: number
  status: 'keep' | 'delete'
  thumbnail: string
  sceneSummary: string
  reasonType: CutReasonType
  reason: string
  confidence: number
  estimatedSavedSec: number
  aiSuggestedDelete?: boolean
  scriptText?: string
  audioSrc?: string
  originalityScore?: number
  deAiFlags?: string[]
}

export interface WorkbenchScriptLine {
  id: string
  index: number
  text: string
  timeRange: string
  targetSec?: number
  deAiFlags?: string[]
  originalityScore?: number
}

export interface VoicePresetItem {
  id: string
  name: string
  genderLabel: string
  styleTag: string
  description: string
  sampleText: string
  engineLabel: string
  available?: boolean
  rightsVerified?: boolean
  licenseStatus?: string
}

export interface VoiceoverSegment {
  id: string
  index: number
  structure: 'hook' | 'develop' | 'twist' | 'ending'
  timeRange: string
  text: string
  durationSec: number
  tone: string
  originalityPassed: boolean
  thumbnail: string
}

export type BatchTaskStage = 'crawl' | 'vision' | 'cut-suggest' | 'script' | 'voice' | 'export'

export type BatchTaskStatus =
  | 'queued'
  | 'crawling'
  | 'vision'
  | 'cutting'
  | 'scripting'
  | 'scoring'
  | 'analyzing'
  | 'voiced'
  | 'exported'
  | 'failed'
  | 'paused'
  | 'cancelled'

export interface BatchTaskItem {
  id: string
  episodeLabel: string
  projectLabel: string
  status: BatchTaskStatus
  statusText: string
  progress: number | null
  cost: number
  thumbnail: string
  stage?: BatchTaskStage
  stageLabel?: string
  modelName?: string
  failureReason?: string
  memoryGb?: number
  materialId?: string
  isDemo?: boolean
}

export interface LocalModelItem {
  id: string
  name: string
  role: 'VLM' | 'LLM' | 'ASR' | 'TTS'
  framework: 'Ollama' | 'CTranslate2' | 'ONNX' | 'MLX' | 'llama.cpp' | 'CoreML'
  quantization: string
  sizeGb: number
  memoryGb: number
  status: 'ready' | 'installed' | 'downloading' | 'verifying' | 'deleting' | 'partial' | 'invalid' | 'missing' | 'failed' | 'cancelled'
  purpose: string
  required?: boolean
  license?: string
  source?: string
  version?: string
  totalBytes?: number
  installedBytes?: number
  ollamaModel?: string | null
  progress?: number
  stage?: string
  errorMessage?: string
  taskId?: string | null
  active?: boolean
  minMemoryGb?: number | null
  recommendedMemoryGb?: number | null
  tier?: number | null
  discovered?: boolean
}

export interface AppSettings {
  voiceProfile: string
  voiceSpeed: string
  defaultVoiceId: string
  defaultPauseLevel: number
  defaultEmotionLevel: number
  episodeBudgetLimit: number
  monthlyBudgetLimit: number
  monthlyBudgetUsed: number
  apiConfigured: boolean
  cloudApiEnabled: boolean
  cloudApiBaseUrl?: string
  cloudApiModel?: string
  deviceProfile: string
  localServiceRunning: boolean
  localServicePort: number
  modelsRoot?: string
  localModels: LocalModelItem[]
  ytQuality: string
  ytConcurrency: string
  ytManualFallback: boolean
  exportResolution: string
  rightsGateEnabled: boolean
  maxHeavyConcurrency?: number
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
  exportQualityPreset?: 'fast' | 'balanced' | 'high'
  dataRetentionDays?: number
  activeVlmModelId?: string | null
  activeLlmModelId?: string | null
  activeAsrModelId?: string | null
  cacheGb: number
  cachePercent: number
  modelCacheGb: number
  showCodexQuota?: boolean
  showGeminiQuota?: boolean
}

export interface ToastNotice {
  id: number
  message: string
  tone?: 'success' | 'info' | 'warning' | 'error'
  actionLabel?: string
  onAction?: () => void
}
