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

export type PlanTier = 'free' | 'pro' | 'studio'

export interface UserProfile {
  uid: string
  nickname: string
  roleTitle: string
  bio: string
  avatar: string
  email: string
  phone: string
  location: string
  joinedDays: number
  planTier: PlanTier
  planName: string
  planExpireAt: string
  autoRenew: boolean
  twoFactorEnabled: boolean
  loginAlertEnabled: boolean
  defaultLandingPage: PageId
  timezone: string
  voiceSlotsUsed: number
  voiceSlotsLimit: number
}

export interface BoundPlatform {
  id: string
  name: string
  handle: string
  connected: boolean
  followers: string
  lastSync: string
  accentBg: string
  accentText: string
}

export interface BillingRecord {
  id: string
  date: string
  title: string
  category: 'api' | 'subscription' | 'topup'
  projectName: string
  amount: number
  status: 'paid' | 'settled'
  invoiceNo: string
}

export interface ApiKeyItem {
  id: string
  name: string
  provider: string
  maskedKey: string
  fullKey: string
  createdAt: string
  lastUsed: string
  status: 'active' | 'revoked'
}

export interface LoginSession {
  id: string
  device: string
  browser: string
  location: string
  ip: string
  lastActive: string
  isCurrent: boolean
}

export interface ActivityLogItem {
  id: string
  title: string
  detail: string
  time: string
  type: 'export' | 'training' | 'security' | 'system'
}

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
}

export interface CrawlTaskItem {
  id: string
  title: string
  subtitle: string
  status: CrawlTaskStatus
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
  videoOnly?: boolean
}

export type CutReasonType = 'filler' | 'repeat' | 'noInfo' | 'slow' | 'keep'

export interface WorkbenchChapter {
  id: string
  title: string
  range: string
  srcIn: number
  srcOut: number
  timelineStart: number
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
  bgmPath?: string
  bgmVolume?: number
  bgmFadeSec?: number
  bgmApproved?: boolean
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
