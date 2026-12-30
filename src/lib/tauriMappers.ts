import type {
  AppError,
  BatchItem,
  BatchItemStatus,
  BatchStage,
  Category,
  CreationHistoryMatch,
  Episode,
  Material,
  MaterialStatus,
  ModelItem,
  Project,
  ReasonType,
  RustAppSettings,
  ScriptLine,
  SegmentSnapshotInput,
  StyleManualScores,
  StyleProfile,
  StyleProfileStatus,
  StylePublishEligibility,
  TaskKind,
  TaskRecord,
  TaskStatus,
  VoicePreset,
  WorkbenchSegment,
  YoutubeCandidate,
} from './tauriBindings.ts'
import type {
  AppSettings,
  BatchTaskItem,
  BatchTaskStage,
  BatchTaskStatus,
  CandidateVideoItem,
  CategoryItem,
  CrawlTaskItem,
  CrawlTaskStatus,
  CutReasonType,
  EpisodeItem,
  LocalModelItem,
  ProjectAccount,
  SimilarSeedItem,
  VoicePresetItem,
  WorkbenchChapter,
  WorkbenchScriptLine,
} from '../types/app.ts'

// ---------------------------------------------------------------------------
// Error Formatting
// ---------------------------------------------------------------------------

const ERROR_CODE_LABELS: Record<string, string> = {
  INVALID_TRANSITION: '状态流转不允许',
  NOT_FOUND: '未找到对应数据',
  VALIDATION_ERROR: '参数校验失败',
  CONFLICT: '数据冲突',
  DB_ERROR: '本地数据库错误',
  MIGRATION_ERROR: '数据库迁移错误',
  MODEL_MISSING: '本地模型缺失',
  MEMORY_INSUFFICIENT: '本机内存不足',
  INFERENCE_UNAVAILABLE: '本地推理服务不可用',
  SIDECAR_NOT_FOUND: '未找到 Python sidecar 程序',
  SIDECAR_UNAVAILABLE: 'Python sidecar 服务不可达',
  UNAUTHORIZED: '内部接口未授权',
  RIGHTS_BLOCKED: '被权利门禁拦截',
  VOICE_UNVERIFIED: '声线版权尚未核验（已阻断合成）',
  QUALITY_BLOCKED: '质检门禁未通过',
  BUDGET_BLOCKED: '超出预算上限',
  DUPLICATE_ASSET: '检测到重复素材指纹',
  REFERENCE_ONLY_MATERIAL: '上传的参考视频仅用于训练与推荐，不能进入剪辑工作台',
  NO_REAL_SEED_VIDEO: '没有可用的真实种子视频',
  BAD_REQUEST: '请求参数不合法',
  PATH_FORBIDDEN: '文件路径不在允许访问目录内',
  YTDLP_NOT_FOUND: '未检测到 yt-dlp 工具',
  INVALID_MEDIA: '无效或不支持的媒体文件',
  PROCESS_FAILED: '媒体处理子进程失败',
  PROCESS_TIMEOUT: '媒体处理超时',
  INGEST_NETWORK: '网络异常或搜索超时',
  INGEST_RATE_LIMITED: 'YouTube 访问频率受限',
  INGEST_UNAVAILABLE: '目标视频不可用或受地区限制',
  INGEST_FAILED: 'YouTube 发现/解析失败',
  NOT_IMPLEMENTED: '该能力暂未接入',
  IO_ERROR: '本地文件读写错误',
  INTERNAL_ERROR: '内部错误',
}

export const REFERENCE_ONLY_MATERIAL_MSG =
  '上传的参考视频仅用于风格训练与相似推荐，不能进入剪辑工作台；请使用从 YouTube 发现并抓取的素材池视频'
export const DEMO_MATERIAL_DISABLED_REASON = '示例素材·仅演示，不能用于相似推荐'
export const DEMO_MATERIAL_ACTION_ERROR = '示例素材仅用于界面演示，请上传/导入真实视频后操作'
export const NO_REAL_SEED_VIDEO_MSG =
  '当前项目没有可用于相似推荐的训练参考视频，请先上传/导入本地参考视频'

const BUNDLED_DEMO_PREFIXES = ['/demo/', '/images/', '/assets/', '/icons/']

export function isDemoMediaPath(path?: string | null): boolean {
  const trimmed = (path ?? '').trim()
  if (!trimmed) return false
  return BUNDLED_DEMO_PREFIXES.some((prefix) => trimmed.startsWith(prefix))
}

export function isDemoMaterialRecord(
  mat: Pick<CrawlTaskItem, 'filePath' | 'isDemo'>
): boolean {
  return Boolean(mat.isDemo) || isDemoMediaPath(mat.filePath)
}

export function classifyLocalSeedPath(path?: string | null): {
  usable: boolean
  isDemo: boolean
  reason?: 'demo' | 'empty' | 'relative' | 'traversal'
  label?: string
} {
  const trimmed = (path ?? '').trim()
  if (!trimmed) {
    return {
      usable: false,
      isDemo: false,
      reason: 'empty',
      label: '未关联本地视频文件，不能用于相似推荐',
    }
  }
  if (isDemoMediaPath(trimmed)) {
    return {
      usable: false,
      isDemo: true,
      reason: 'demo',
      label: DEMO_MATERIAL_DISABLED_REASON,
    }
  }
  const normalized = trimmed.replace(/\\/g, '/')
  if (normalized.split('/').includes('..')) {
    return {
      usable: false,
      isDemo: false,
      reason: 'traversal',
      label: '文件路径不合法，不能用于相似推荐',
    }
  }
  const isAbsolute = trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed)
  if (!isAbsolute) {
    return {
      usable: false,
      isDemo: false,
      reason: 'relative',
      label: DEMO_MATERIAL_DISABLED_REASON,
    }
  }
  return { usable: true, isDemo: false }
}

export function isAppError(err: unknown): err is AppError {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    'message' in err &&
    typeof (err as AppError).code === 'string' &&
    typeof (err as AppError).message === 'string'
  )
}

export function formatAppError(err: unknown, context?: string): string {
  const prefix = context ? `${context}：` : ''
  if (isAppError(err)) {
    if (err.code === 'NO_REAL_SEED_VIDEO') {
      return `${prefix}${err.message || NO_REAL_SEED_VIDEO_MSG}`
    }
    if (err.message.toLowerCase().includes('local_media not found')) {
      if (err.message.includes('/demo/')) {
        return `${prefix}${DEMO_MATERIAL_ACTION_ERROR}`
      }
      return `${prefix}未找到指定的本地视频文件，请确认文件存在且未被移动（${err.message}）`
    }
    const label = ERROR_CODE_LABELS[err.code] ?? err.code
    return `${prefix}${label}（${err.message}）`
  }
  if (err instanceof Error) {
    if (err.message.toLowerCase().includes('local_media not found')) {
      if (err.message.includes('/demo/')) {
        return `${prefix}${DEMO_MATERIAL_ACTION_ERROR}`
      }
      return `${prefix}未找到指定的本地视频文件，请确认文件存在且未被移动（${err.message}）`
    }
    return `${prefix}${err.message}`
  }
  if (typeof err === 'string') {
    if (err.toLowerCase().includes('local_media not found')) {
      if (err.includes('/demo/')) {
        return `${prefix}${DEMO_MATERIAL_ACTION_ERROR}`
      }
      return `${prefix}未找到指定的本地视频文件，请确认文件存在且未被移动（${err}）`
    }
    return `${prefix}${err}`
  }
  return `${prefix}未知错误`
}

// ---------------------------------------------------------------------------
// Primitive Status / Enum Mappers
// ---------------------------------------------------------------------------

export function materialStatusToFrontend(status: MaterialStatus): CrawlTaskStatus {
  if (status === 'waiting_upload') return 'waiting-upload'
  return status
}

export function materialStatusToRust(status: CrawlTaskStatus): MaterialStatus {
  if (status === 'waiting-upload') return 'waiting_upload'
  return status
}

export function reasonTypeToFrontend(reasonType: ReasonType): CutReasonType {
  if (reasonType === 'no_info') return 'noInfo'
  return reasonType
}

export function reasonTypeToRust(reasonType: CutReasonType): ReasonType {
  if (reasonType === 'noInfo') return 'no_info'
  return reasonType
}

export function rightsStatusToFrontend(
  rights: Material['rightsStatus']
): 'unknown' | 'cc' | 'restricted' {
  if (rights === 'authorized') return 'cc'
  return rights
}

export function formatDurationMmSs(totalSec: number): string {
  const sec = Math.max(0, Math.round(totalSec))
  const mm = String(Math.floor(sec / 60)).padStart(2, '0')
  const ss = String(sec % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

export function parseClockDurationSec(clock?: string): number {
  if (!clock) return 0
  const parts = clock
    .trim()
    .split(':')
    .map((p) => Number(p))
  if (parts.some((n) => Number.isNaN(n))) return 0
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  return 0
}

export function parseSpeedString(speedLabel: string): number {
  const match = speedLabel.match(/([0-9]+(?:\.[0-9]+)?)/)
  if (!match) return 1.0
  const parsed = Number(match[1])
  if (!Number.isFinite(parsed) || parsed <= 0) return 1.0
  return parsed
}

export function formatSpeedLabel(speed: number): string {
  if (speed <= 0.92) return '0.9×（舒缓）'
  if (speed >= 1.2) return '1.25×（快节奏）'
  if (speed >= 1.08) return '1.15×（紧凑）'
  return '1.0×（正常）'
}

export type YtQualityValue = '1080p' | '4k' | '720p' | 'best'

export const YT_QUALITY_LABELS: Record<YtQualityValue, string> = {
  '1080p': '1080p（推荐）',
  '4k': '4K 超清',
  '720p': '720p 省流',
  best: '最高画质（best）',
}

export function normalizeYtQuality(raw?: string | null): YtQualityValue {
  const original = raw ?? ''
  const norm = original.trim().toLowerCase()
  if (norm === '1080p' || norm === '4k' || norm === '720p' || norm === 'best') {
    return norm
  }
  if (norm.includes('4k') || norm.includes('2160')) return '4k'
  if (norm.includes('720')) return '720p'
  if (norm.includes('1080')) return '1080p'
  if (norm.includes('best') || original.includes('最高')) return 'best'
  return '1080p'
}

export function formatYtQualityLabel(q?: string): string {
  return YT_QUALITY_LABELS[normalizeYtQuality(q)]
}

export function parseYtQualityValue(label: string): YtQualityValue {
  return normalizeYtQuality(label)
}

export function formatExportResolutionLabel(res?: string): string {
  const norm = (res ?? '').toLowerCase()
  if (norm.includes('3840') || norm.includes('2160') || norm.includes('4k')) {
    return '3840 × 2160（4K 横屏）'
  }
  if (norm.includes('1080x1920') || norm.includes('1080 × 1920') || norm.includes('9:16')) {
    return '1080 × 1920（竖屏裁切 9:16）'
  }
  return '1920 × 1080（跟随源视频 16:9）'
}

export function parseExportResolutionValue(label: string): {
  resolution: string
  vertical: boolean
} {
  const norm = label.toLowerCase()
  if (norm.includes('3840') || norm.includes('2160') || norm.includes('4k')) {
    return { resolution: '3840x2160', vertical: false }
  }
  if (norm.includes('1080x1920') || norm.includes('1080 × 1920') || norm.includes('9:16')) {
    return { resolution: '1080x1920', vertical: true }
  }
  return { resolution: '1920x1080', vertical: false }
}

// ---------------------------------------------------------------------------
// Domain Entity Mappers (Rust -> Frontend)
// ---------------------------------------------------------------------------

export function mapProjectFromRust(p: Project): ProjectAccount {
  return {
    id: p.id,
    name: p.name,
    group: p.isFavorite || p.groupName === 'favorite' ? 'favorite' : 'recent',
    avatar: p.avatar || '',
    budgetUsed: p.budgetUsed,
    budgetLimit: p.budgetLimit,
    styleVersion: p.styleVersion ?? 0,
  }
}

export function mapCategoryFromRust(c: Category): CategoryItem {
  return {
    id: c.id,
    name: c.name,
    subtitle: c.subtitle,
    episodeCount: c.episodeCount,
    publishedCount: c.publishedCount,
    exportedCount: c.exportedCount ?? c.publishedCount,
    materialCount: c.materialCount ?? 0,
    latestEpisode: c.latestEpisode || '暂无',
    latestUpdatedAt: c.latestUpdatedAt || c.updatedAt,
    styleVersion: c.styleVersion || 'v1.0',
    totalViews: '未统计',
    avgCompletion: '未统计',
    cover: c.cover || '',
  }
}

export function mapEpisodeFromRust(e: Episode): EpisodeItem {
  return {
    id: e.id,
    categoryId: e.categoryId,
    numberLabel: e.numberLabel || `第${e.episodeNumber}集`,
    title: e.title,
    description: e.description,
    status: e.status,
    duration: e.duration || '00:00',
    publishedAt: e.publishedAt || '--',
    metricLabel: e.metricLabel || '未统计',
    metricTrend: e.metricTrend === 'up' ? 'up' : 'flat',
    sparkline: e.sparkline ?? [],
    thumbnail: e.thumbnail || '',
    materialId: e.materialId ?? undefined,
    coverPath: e.coverPath || undefined,
    publishTitle: e.publishTitle || undefined,
    publishTags: e.publishTags ?? [],
    aiDisclosure: e.aiDisclosure,
    aiDisclosureText: e.aiDisclosureText,
    publishStatus: e.publishStatus,
  }
}

export function mapMaterialFromRust(m: Material): CrawlTaskItem {
  const meta = m.metadata ?? {}
  const viewsLabel = typeof meta.viewsLabel === 'string' ? meta.viewsLabel : undefined
  const collection = typeof meta.collection === 'string' ? meta.collection : undefined
  const videoOnly = typeof meta.videoOnly === 'boolean' ? meta.videoOnly : true
  const status = materialStatusToFrontend(m.status)

  const subtitleByStatus: Record<CrawlTaskStatus, string> = {
    candidate: '候选素材，待加入抓取队列',
    queued: '已加入素材池 · 等待抓取纯视频画面',
    crawling: '仅抓取视频画面流中（不获取源站字幕/文案）',
    'waiting-upload': m.errorMessage ?? '源站触发风控，等待本地手动上传视频文件',
    ready: '纯画面已就绪，可加入工作台制作',
    used: '已送入解说配音工作台制作中',
    discarded: '已标记废弃（终态不可恢复）',
    failed: m.errorMessage ? `抓取失败：${m.errorMessage}` : '抓取失败，请重试或手动上传',
  }

  const stepIndex =
    status === 'ready' || status === 'used'
      ? 3
      : status === 'crawling' || status === 'failed'
        ? 1
        : 0

  const sourceUrl = m.sourceUrl || undefined
  const filePath = m.filePath || undefined
  const isDemo = meta.isDemo === true || isDemoMediaPath(filePath)
  const role: 'reference' | 'source' =
    m.role === 'reference' || m.role === 'source'
      ? m.role
      : isDemo ||
          !sourceUrl ||
          sourceUrl.startsWith('local://') ||
          Boolean(filePath && (filePath.startsWith('/demo/') || filePath.includes('/imports/references/')))
        ? 'reference'
        : 'source'

  return {
    id: m.id,
    title: m.title,
    subtitle: role === 'reference' ? '训练参考视频（仅用于风格分析与相似推荐，不可剪辑）' : subtitleByStatus[status],
    status,
    role,
    progress: m.progress,
    stepIndex,
    thumbnail: m.thumbnail || '',
    duration: m.durationSec > 0 ? formatDurationMmSs(m.durationSec) : undefined,
    viewsLabel,
    rightsStatus: rightsStatusToFrontend(m.rightsStatus),
    failureReason: m.status === 'failed' ? (m.errorMessage ?? undefined) : undefined,
    collection,
    categoryId: m.categoryId ?? undefined,
    episodeId: m.episodeId ?? undefined,
    sourceUrl,
    filePath,
    videoOnly,
    ...(isDemo ? { isDemo: true } : {}),
  }
}

export function mapScriptFromRust(s: ScriptLine): WorkbenchScriptLine {
  return {
    id: s.id,
    index: s.idx,
    text: s.text,
    timeRange: s.timeRange,
    targetSec: s.targetSec,
    deAiFlags: s.deAiFlags,
    originalityScore: s.originalityScore,
  }
}

export function mapSegmentsFromRust(
  segments: WorkbenchSegment[],
  scripts: ScriptLine[] = []
): WorkbenchChapter[] {
  const scriptBySeg = new Map<string, ScriptLine>()
  for (const line of scripts) {
    if (!scriptBySeg.has(line.segmentId)) {
      scriptBySeg.set(line.segmentId, line)
    }
  }

  let cursor = 0
  const sorted = [...segments].sort(
    (a, b) => a.timelineOrder - b.timelineOrder || a.idx - b.idx
  )

  return sorted.map((seg) => {
    const srcIn = seg.srcInSec
    const srcOut = seg.srcOutSec > seg.srcInSec ? seg.srcOutSec : seg.endSec
    const rawDur = Math.max(0, srcOut - srcIn)
    const speed =
      typeof seg.speed === 'number' && Number.isFinite(seg.speed) && seg.speed >= 0.5 && seg.speed <= 2.0
        ? Math.round(seg.speed * 100) / 100
        : 1
    const dur = rawDur / speed
    const isKeep = seg.isKept && seg.status === 'keep'
    const timelineStart = isKeep ? Math.round(cursor * 100) / 100 : 0
    if (isKeep) {
      cursor += dur
    }
    const matchedScript = scriptBySeg.get(seg.id)

    return {
      id: seg.id,
      title: seg.title,
      range: seg.timeRange || `${formatDurationMmSs(srcIn)}-${formatDurationMmSs(srcOut)}`,
      srcIn,
      srcOut,
      timelineStart,
      speed,
      status: isKeep ? 'keep' : 'delete',
      thumbnail: seg.thumbnail || '',
      sceneSummary: seg.sceneSummary,
      reasonType: reasonTypeToFrontend(seg.reasonType),
      reason: seg.reason,
      confidence: seg.confidence,
      estimatedSavedSec: seg.estimatedSavedSec,
      aiSuggestedDelete: seg.aiSuggestedDelete,
      scriptText: matchedScript?.text ?? '',
      audioSrc: seg.audioSrc || undefined,
      originalityScore: matchedScript?.originalityScore,
      deAiFlags: matchedScript?.deAiFlags,
    }
  })
}

export function mapChaptersToSnapshotInputs(
  chapters: WorkbenchChapter[]
): SegmentSnapshotInput[] {
  return chapters.map((ch, idx) => ({
    id: ch.id,
    title: ch.title,
    srcInSec: ch.srcIn,
    srcOutSec: ch.srcOut,
    startSec: ch.srcIn,
    endSec: ch.srcOut,
    timelineOrder: idx + 1,
    track: 'video',
    speed:
      typeof ch.speed === 'number' && Number.isFinite(ch.speed) && ch.speed >= 0.5 && ch.speed <= 2.0
        ? Math.round(ch.speed * 100) / 100
        : 1,
    thumbnail: ch.thumbnail,
    audioSrc: ch.audioSrc ?? '',
    sceneSummary: ch.sceneSummary,
    reasonType: reasonTypeToRust(ch.reasonType),
    reason: ch.reason,
    confidence: Math.round(ch.confidence),
    estimatedSavedSec: ch.estimatedSavedSec,
    aiSuggestedDelete: Boolean(ch.aiSuggestedDelete),
    status: ch.status,
  }))
}

export function mapVoicePresetFromRust(v: VoicePreset): VoicePresetItem {
  return {
    id: v.id,
    name: v.name,
    genderLabel: v.genderLabel,
    styleTag: v.styleTag,
    description: v.description,
    sampleText: v.sampleText,
    engineLabel: `开源 TTS · ${v.sourceModel} 预设`,
    available: v.available ?? false,
    rightsVerified: v.rightsVerified ?? false,
    licenseStatus: v.licenseStatus ?? 'unverified',
  }
}

const TASK_KIND_TO_STAGE: Record<TaskKind, { stage: BatchTaskStage; label: string }> = {
  crawl: { stage: 'crawl', label: '抓取画面' },
  analyze: { stage: 'vision', label: '画面分析' },
  suggest: { stage: 'cut-suggest', label: '删减建议' },
  prune: { stage: 'cut-suggest', label: '删减建议' },
  script: { stage: 'script', label: '文案' },
  voice: { stage: 'voice', label: '配音' },
  subtitle: { stage: 'voice', label: '字幕对齐' },
  render: { stage: 'export', label: '渲染' },
  export: { stage: 'export', label: '导出' },
}

export function taskStatusToFrontend(status: TaskStatus, kind: TaskKind): {
  status: BatchTaskStatus
  text: string
} {
  if (status === 'queued') return { status: 'queued', text: '排队中' }
  if (status === 'paused') return { status: 'paused', text: '已暂停' }
  if (status === 'failed') return { status: 'failed', text: '失败待重试' }
  if (status === 'cancelled') return { status: 'cancelled', text: '已取消' }
  if (status === 'completed') {
    if (kind === 'voice' || kind === 'subtitle') return { status: 'voiced', text: '配音完成' }
    return { status: 'exported', text: '已完成' }
  }
  // running
  switch (kind) {
    case 'crawl':
      return { status: 'crawling', text: '抓取中' }
    case 'analyze':
      return { status: 'vision', text: '画面分析中' }
    case 'suggest':
    case 'prune':
      return { status: 'cutting', text: '删减建议中' }
    case 'script':
      return { status: 'scripting', text: '文案撰写中' }
    case 'voice':
    case 'subtitle':
      return { status: 'scoring', text: '配音合成中' }
    case 'render':
    case 'export':
      return { status: 'analyzing', text: '导出封装中' }
  }
}

const LEGACY_DEMO_TASK_IDS = new Set(['task-27', 'task-28', 'task-30'])

export function mapTaskFromRust(t: TaskRecord): BatchTaskItem {
  const payload = t.payload ?? {}
  const stageMeta = TASK_KIND_TO_STAGE[t.kind]
  const statusMeta = taskStatusToFrontend(t.status, t.kind)
  const episodeLabel =
    typeof payload.episodeLabel === 'string'
      ? payload.episodeLabel
      : t.materialId ?? t.id
  const projectLabel =
    typeof payload.projectLabel === 'string' ? payload.projectLabel : t.projectId
  const memoryGb = typeof payload.memoryGb === 'number' ? payload.memoryGb : 0
  const thumbnail =
    typeof payload.thumbnail === 'string' ? payload.thumbnail : ''
  const cost = typeof t.actualCost === 'number' ? t.actualCost : 0

  return {
    id: t.id,
    episodeLabel,
    projectLabel,
    status: statusMeta.status,
    statusText: statusMeta.text,
    progress: t.progress,
    cost,
    thumbnail,
    stage: stageMeta.stage,
    stageLabel: t.stage || stageMeta.label,
    modelName: t.modelUsed ?? '本地默认管线',
    failureReason: t.errorMessage ?? undefined,
    memoryGb,
    materialId: t.materialId ?? undefined,
    isDemo: LEGACY_DEMO_TASK_IDS.has(t.id),
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let val = bytes
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx += 1
  }
  return `${idx === 0 ? Math.round(val) : val.toFixed(val >= 100 ? 0 : val >= 10 ? 1 : 2)} ${units[idx]}`
}

export function isModelMissingError(err: unknown): boolean {
  return isAppError(err) && err.code === 'MODEL_MISSING'
}

const VALID_ROLES = new Set<LocalModelItem['role']>(['VLM', 'LLM', 'ASR', 'TTS'])
const VALID_FRAMEWORKS = new Set<LocalModelItem['framework']>([
  'Ollama',
  'CTranslate2',
  'ONNX',
  'MLX',
  'llama.cpp',
  'CoreML',
])

export type ExportEncoder = 'libx264' | 'h264_videotoolbox'

export function normalizeExportEncoder(raw?: string | null): ExportEncoder {
  return raw === 'h264_videotoolbox' ? 'h264_videotoolbox' : 'libx264'
}

export type ExportQualityPreset = 'fast' | 'balanced' | 'high'

export const EXPORT_QUALITY_PRESET_MAP: Record<
  ExportQualityPreset,
  { label: string; preset: string; crf: number; hint: string }
> = {
  fast: {
    label: '快速（veryfast / CRF 23）',
    preset: 'veryfast',
    crf: 23,
    hint: '编码最快、体积更小，适合预览或快速初审',
  },
  balanced: {
    label: '均衡（fast / CRF 20，推荐）',
    preset: 'fast',
    crf: 20,
    hint: '速度与画质平衡，对齐 sidecar 默认参数',
  },
  high: {
    label: '高质（medium / CRF 18）',
    preset: 'medium',
    crf: 18,
    hint: '画质更细腻、体积更大，适合最终定稿导出',
  },
}

export function normalizeExportQualityPreset(raw?: string | null): ExportQualityPreset {
  const norm = (raw ?? '').trim().toLowerCase()
  if (norm === 'fast' || norm === 'balanced' || norm === 'high') {
    return norm
  }
  return 'balanced'
}

export function mapModelItemFromRust(m: ModelItem): LocalModelItem {
  const upperRole = m.role.toUpperCase()
  const role: LocalModelItem['role'] = VALID_ROLES.has(upperRole as LocalModelItem['role'])
    ? (upperRole as LocalModelItem['role'])
    : 'LLM'
  const framework: LocalModelItem['framework'] =
    role === 'VLM' || role === 'LLM'
      ? 'Ollama'
      : role === 'ASR'
        ? 'CTranslate2'
        : 'ONNX'
  const sizeGb = m.totalBytes > 0 ? Math.round((m.totalBytes / 1_000_000_000) * 100) / 100 : 0
  const validStatus: LocalModelItem['status'] =
    m.status === 'installed' ||
    m.status === 'ready' ||
    m.status === 'downloading' ||
    m.status === 'verifying' ||
    m.status === 'deleting' ||
    m.status === 'partial' ||
    m.status === 'invalid' ||
    m.status === 'missing' ||
    m.status === 'failed' ||
    m.status === 'cancelled'
      ? m.status
      : m.installed
        ? 'installed'
        : 'missing'

  return {
    id: m.id,
    name: m.name,
    role,
    framework,
    quantization: m.version || (role === 'VLM' ? 'Q4_K_M' : role === 'LLM' ? 'Q8_0' : role === 'ASR' ? 'INT8' : 'ONNX'),
    sizeGb,
    memoryGb: role === 'VLM' ? 3.2 : role === 'LLM' ? 2.8 : role === 'ASR' ? 1.2 : 0.4,
    status: validStatus,
    purpose: m.description,
    required: m.required,
    license: m.license,
    source: m.source,
    version: m.version,
    totalBytes: m.totalBytes,
    installedBytes: m.installedBytes,
    ollamaModel: m.ollamaModel ?? null,
    progress: m.progress ?? (m.installed ? 100 : 0),
    stage: m.stage ?? undefined,
    errorMessage: m.errorMessage ?? undefined,
    taskId: m.taskId ?? null,
    active: Boolean(m.active),
    minMemoryGb: m.minMemoryGb ?? null,
    recommendedMemoryGb: m.recommendedMemoryGb ?? null,
    tier: m.tier ?? null,
    discovered: Boolean(m.discovered),
  }
}

export function mapSettingsFromRust(
  rust: RustAppSettings,
  base: AppSettings,
  opts?: { deviceProfile?: string; sidecarRunning?: boolean; voicePresets?: VoicePresetItem[] }
): AppSettings {
  const localModels: LocalModelItem[] = rust.models.map((m) => ({
    id: m.id,
    name: m.name,
    role: VALID_ROLES.has(m.role.toUpperCase() as LocalModelItem['role'])
      ? (m.role.toUpperCase() as LocalModelItem['role'])
      : 'LLM',
    framework: VALID_FRAMEWORKS.has(m.framework as LocalModelItem['framework'])
      ? (m.framework as LocalModelItem['framework'])
      : 'Ollama',
    quantization: m.quantization,
    sizeGb: m.sizeGb,
    memoryGb: m.memoryGb,
    status:
      m.status === 'ready' || m.status === 'installed' || m.status === 'downloading'
        ? m.status
        : 'missing',
    purpose: m.purpose,
  }))

  const matchedVoice = opts?.voicePresets?.find((v) => v.id === rust.defaultVoicePresetId)
  const modelCacheGb = localModels
    .filter((m) => m.status === 'ready' || m.status === 'installed')
    .reduce((acc, m) => acc + m.sizeGb, 0)

  return {
    ...base,
    voiceProfile: matchedVoice
      ? `${matchedVoice.name} · ${matchedVoice.description}`
      : base.voiceProfile,
    voiceSpeed: formatSpeedLabel(rust.defaultVoiceSpeed),
    defaultVoiceId: rust.defaultVoicePresetId,
    defaultPauseLevel: rust.defaultPauseLevel,
    defaultEmotionLevel: rust.defaultEmotionLevel,
    episodeBudgetLimit: rust.episodeBudgetLimit,
    monthlyBudgetLimit: rust.monthlyBudgetLimit,
    cloudApiEnabled: rust.cloudApiEnabled,
    cloudApiBaseUrl: rust.cloudApiBaseUrl ?? base.cloudApiBaseUrl ?? '',
    cloudApiModel: rust.cloudApiModel ?? base.cloudApiModel ?? '',
    deviceProfile: opts?.deviceProfile ?? base.deviceProfile,
    localServiceRunning: opts?.sidecarRunning ?? base.localServiceRunning,
    localServicePort: rust.localServicePort,
    modelsRoot: rust.modelsRoot ?? base.modelsRoot,
    localModels,
    ytQuality: normalizeYtQuality(rust.ytQuality),
    ytConcurrency: `${Math.max(1, rust.maxHeavyConcurrency)} 路（本地单槽约束）`,
    ytManualFallback: rust.ytManualFallback ?? base.ytManualFallback ?? true,
    exportResolution: formatExportResolutionLabel(rust.exportResolution),
    rightsGateEnabled: rust.rightsGateEnabled,
    maxHeavyConcurrency: rust.maxHeavyConcurrency,
    modelCacheGb: Math.round(modelCacheGb * 10) / 10,
    exportSpeed: rust.exportSpeed ?? base.exportSpeed ?? 1.0,
    exportVertical: rust.exportVertical ?? base.exportVertical ?? false,
    exportBurnSubtitles: rust.exportBurnSubtitles ?? base.exportBurnSubtitles ?? false,
    fullFidelity: rust.fullFidelity ?? base.fullFidelity ?? false,
    bgmPath: rust.bgmPath ?? base.bgmPath ?? undefined,
    bgmVolume: rust.bgmVolume ?? base.bgmVolume ?? 0.15,
    bgmFadeSec: rust.bgmFadeSec ?? base.bgmFadeSec ?? 0,
    bgmApproved: rust.bgmApproved ?? base.bgmApproved ?? false,
    exportLoudnessNorm: rust.exportLoudnessNorm ?? base.exportLoudnessNorm ?? true,
    exportBgmDucking: rust.exportBgmDucking ?? base.exportBgmDucking ?? true,
    exportEncoder: normalizeExportEncoder(rust.exportEncoder ?? base.exportEncoder),
    exportQualityPreset: normalizeExportQualityPreset(
      rust.exportQualityPreset ?? base.exportQualityPreset
    ),
    dataRetentionDays:
      typeof rust.dataRetentionDays === 'number' &&
      Number.isFinite(rust.dataRetentionDays) &&
      rust.dataRetentionDays >= 0
        ? Math.min(3650, Math.round(rust.dataRetentionDays))
        : (base.dataRetentionDays ?? 30),
    activeVlmModelId: rust.activeVlmModelId ?? base.activeVlmModelId ?? null,
    activeLlmModelId: rust.activeLlmModelId ?? base.activeLlmModelId ?? null,
    activeAsrModelId: rust.activeAsrModelId ?? base.activeAsrModelId ?? null,
    showCodexQuota: rust.showCodexQuota ?? base.showCodexQuota ?? true,
    showGeminiQuota: rust.showGeminiQuota ?? base.showGeminiQuota ?? true,
  }
}

export function mapSettingsToRust(
  ui: AppSettings,
  baseRust: RustAppSettings
): RustAppSettings {
  const parsedExportRes = parseExportResolutionValue(ui.exportResolution)
  return {
    ...baseRust,
    localServicePort: ui.localServicePort,
    cloudApiEnabled: ui.cloudApiEnabled,
    cloudApiBaseUrl: ui.cloudApiBaseUrl?.trim() ? ui.cloudApiBaseUrl.trim() : null,
    cloudApiModel: ui.cloudApiModel?.trim() ? ui.cloudApiModel.trim() : null,
    defaultVoicePresetId: ui.defaultVoiceId,
    defaultVoiceSpeed: parseSpeedString(ui.voiceSpeed),
    defaultPauseLevel: Math.round(ui.defaultPauseLevel),
    defaultEmotionLevel: Math.round(ui.defaultEmotionLevel),
    ytQuality: parseYtQualityValue(ui.ytQuality),
    ytManualFallback: ui.ytManualFallback,
    exportResolution: parsedExportRes.resolution,
    rightsGateEnabled: ui.rightsGateEnabled,
    episodeBudgetLimit: ui.episodeBudgetLimit,
    monthlyBudgetLimit: ui.monthlyBudgetLimit,
    exportSpeed: ui.exportSpeed ?? baseRust.exportSpeed ?? 1.0,
    exportVertical:
      ui.exportVertical !== undefined ? ui.exportVertical : parsedExportRes.vertical,
    exportBurnSubtitles: ui.exportBurnSubtitles ?? baseRust.exportBurnSubtitles ?? false,
    fullFidelity: ui.fullFidelity ?? baseRust.fullFidelity ?? false,
    bgmPath: ui.bgmPath ?? null,
    bgmVolume: ui.bgmVolume ?? baseRust.bgmVolume ?? 0.15,
    bgmFadeSec: ui.bgmFadeSec ?? baseRust.bgmFadeSec ?? 0,
    bgmApproved: ui.bgmApproved ?? baseRust.bgmApproved ?? false,
    exportLoudnessNorm: ui.exportLoudnessNorm ?? baseRust.exportLoudnessNorm ?? true,
    exportBgmDucking: ui.exportBgmDucking ?? baseRust.exportBgmDucking ?? true,
    exportEncoder: normalizeExportEncoder(ui.exportEncoder ?? baseRust.exportEncoder),
    exportQualityPreset: normalizeExportQualityPreset(
      ui.exportQualityPreset ?? baseRust.exportQualityPreset
    ),
    dataRetentionDays: Math.max(
      0,
      Math.min(3650, Math.round(ui.dataRetentionDays ?? baseRust.dataRetentionDays ?? 30))
    ),
    activeVlmModelId:
      ui.activeVlmModelId !== undefined
        ? ui.activeVlmModelId
        : (baseRust.activeVlmModelId ?? null),
    activeLlmModelId:
      ui.activeLlmModelId !== undefined
        ? ui.activeLlmModelId
        : (baseRust.activeLlmModelId ?? null),
    activeAsrModelId:
      ui.activeAsrModelId !== undefined
        ? ui.activeAsrModelId
        : (baseRust.activeAsrModelId ?? null),
    showCodexQuota: ui.showCodexQuota ?? baseRust.showCodexQuota ?? true,
    showGeminiQuota: ui.showGeminiQuota ?? baseRust.showGeminiQuota ?? true,
    models: ui.localModels.map((m) => ({
      id: m.id,
      name: m.name,
      role: m.role,
      framework: m.framework,
      quantization: m.quantization,
      sizeGb: m.sizeGb,
      memoryGb: m.memoryGb,
      status: m.status,
      purpose: m.purpose,
    })),
  }
}

// ---------------------------------------------------------------------------
// IN-03 YouTube Candidate & NEW-03 Style Profile Helpers
// ---------------------------------------------------------------------------

export function mapYoutubeCandidateToItem(
  cand: YoutubeCandidate,
  existingSourceUrls: ReadonlySet<string> = new Set()
): CandidateVideoItem {
  const isDuplicate =
    existingSourceUrls.has(cand.webpageUrl) ||
    Array.from(existingSourceUrls).some((url) => cand.id && url.includes(cand.id))
  const resLabel =
    cand.width && cand.height ? `${cand.width}×${cand.height}` : '待抓取探测'
  const rightsStatus: CandidateVideoItem['rightsStatus'] =
    cand.rightsStatus === 'cc'
      ? 'cc'
      : cand.rightsStatus === 'restricted'
        ? 'restricted'
        : 'unknown'

  // Sidecar `ingest.findSimilar` emits similarity scores directly in [0, 100] (heuristic <= 50).
  // Never multiply <= 1 values by 100 so `1` stays `1%`, not `100%`.
  const similarity =
    typeof cand.similarity === 'number' && Number.isFinite(cand.similarity)
      ? Math.max(0, Math.min(100, Math.round(cand.similarity)))
      : undefined
  const similarityReason = cand.similarityReason?.trim() || undefined
  const matchedQueries = Array.isArray(cand.matchedQueries)
    ? cand.matchedQueries.map((q) => q.trim()).filter(Boolean)
    : undefined
  const seedIndex =
    typeof cand.seedIndex === 'number' && Number.isInteger(cand.seedIndex) && cand.seedIndex >= 0
      ? cand.seedIndex
      : undefined
  const method = cand.method?.trim() || undefined
  const confidence = cand.confidence?.trim() || undefined

  return {
    id: `yt-${cand.id}`,
    title: cand.title?.trim() || `YouTube 视频 (${cand.id})`,
    channel: cand.uploader?.trim() || '未知频道',
    duration:
      cand.durationSec !== null && Number.isFinite(cand.durationSec) && cand.durationSec >= 0
        ? formatDurationMmSs(cand.durationSec)
        : '未知时长',
    durationSec: cand.durationSec ?? undefined,
    viewsLabel: cand.license ? `许可：${cand.license}` : '仅抓画面（不读字幕）',
    resolution: resLabel,
    rightsStatus,
    dedupHint: isDuplicate
      ? '检测到素材池已存在相同链接或视频 ID'
      : '未在当前项目素材池中发现重复记录',
    summary: `来源：${cand.webpageUrl}`,
    sourceUrl: cand.webpageUrl,
    thumbnail: cand.thumbnail || '',
    addedToPool: isDuplicate,
    isDemo: false,
    ...(similarity !== undefined ? { similarity } : {}),
    ...(similarityReason ? { similarityReason } : {}),
    ...(matchedQueries && matchedQueries.length > 0 ? { matchedQueries } : {}),
    ...(seedIndex !== undefined ? { seedIndex } : {}),
    ...(method ? { method } : {}),
    ...(confidence ? { confidence } : {}),
    ...(cand.createdHistory ? { createdHistory: cand.createdHistory } : {}),
  }
}

export function extractCreatedHistoryFromError(err: unknown): CreationHistoryMatch | null {
  if (!isAppError(err) || err.code !== 'DUPLICATE_ASSET') return null
  const details = err.details
  if (!details || details.reason !== 'creation_history') return null
  const hist = details.history
  if (!hist || typeof hist !== 'object') return null
  const rec = hist as Partial<CreationHistoryMatch>
  if (!rec.historyId || !rec.canonicalUrl) return null
  return {
    historyId: String(rec.historyId),
    sourceKind: String(rec.sourceKind ?? 'other'),
    videoId: rec.videoId ?? null,
    canonicalUrl: String(rec.canonicalUrl),
    title: String(rec.title ?? rec.canonicalUrl),
    status: String(rec.status ?? 'used'),
    lastProjectId: rec.lastProjectId ?? null,
    lastProjectName: rec.lastProjectName ?? null,
    lastUsedAt: String(rec.lastUsedAt ?? ''),
    exportCount: typeof rec.exportCount === 'number' ? rec.exportCount : 0,
    lastExportPath: rec.lastExportPath ?? null,
  }
}

export function formatHistoryStatusLabel(status?: string | null): string {
  switch (status) {
    case 'exported':
      return '已导出成片'
    case 'discarded':
      return '已废弃来源'
    default:
      return '已编辑使用'
  }
}

export function formatShortHistoryDate(iso?: string | null): string {
  if (!iso) return '未知时间'
  const match = iso.match(/^(\d{4}-\d{2}-\d{2})/)
  return match ? match[1] : iso.slice(0, 10)
}

export function formatSimilarityPercent(similarity?: number | null): number | null {
  if (typeof similarity !== 'number' || !Number.isFinite(similarity)) return null
  return Math.round(Math.max(0, Math.min(100, similarity)))
}

export function describeSimilarMethod(method?: string | null): {
  label: string
  tone: 'default' | 'warning' | 'neutral'
  isHeuristic: boolean
  hint: string
} {
  const norm = (method ?? '').trim().toLowerCase()
  if (
    norm.includes('heuristic') ||
    norm.includes('fallback') ||
    norm.includes('offline') ||
    norm.includes('filename')
  ) {
    return {
      label: '启发式降级估算',
      tone: 'warning',
      isHeuristic: true,
      hint: '当前未完成完整视觉模型推理，相似度仅基于基础特征/关键词估算，仅供参考。',
    }
  }
  if (
    norm.includes('vlm') ||
    norm.includes('model') ||
    norm.includes('clip') ||
    norm.includes('vision') ||
    norm.includes('llm')
  ) {
    return {
      label: '视觉模型推理推荐',
      tone: 'default',
      isHeuristic: false,
      hint: '已结合项目种子视频画面理解生成检索词，并按相关度排序推荐。',
    }
  }
  return {
    label: method?.trim() ? `策略：${method.trim()}` : '未知匹配策略',
    tone: 'neutral',
    isHeuristic: false,
    hint: '匹配策略由本地引擎返回，请人工复核候选内容与版权状态。',
  }
}

export function parseExtraSimilarQueries(raw: string): string[] {
  const parts = raw
    .split(/[\n,，;；]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of parts) {
    if (!seen.has(part)) {
      seen.add(part)
      out.push(part)
    }
    if (out.length >= 8) break
  }
  return out
}

export function isSimilarSearchCancelledError(err: unknown): boolean {
  if (isAppError(err) && err.details && err.details.cancelled === true) {
    return true
  }
  if (err instanceof Error && err.message.includes('已取消')) return true
  if (typeof err === 'string' && err.includes('已取消')) return true
  return false
}

export const MAX_AUTO_SIMILAR_SEEDS = 50

export function isTaskTerminal(status: BatchTaskStatus): boolean {
  return status === 'voiced' || status === 'exported' || status === 'failed' || status === 'cancelled'
}

export function canDeleteTaskStatus(status: BatchTaskStatus): boolean {
  return isTaskTerminal(status) || status === 'paused'
}

const CRAWL_STATUS_SHORT_LABEL: Record<CrawlTaskItem['status'], string> = {
  candidate: '候选',
  queued: '排队中',
  crawling: '抓取中',
  'waiting-upload': '待上传',
  ready: '已就绪素材',
  used: '已用于工作台',
  discarded: '已废弃',
  failed: '失败',
}

export function collectProjectSimilarSeeds(
  crawlTasks: CrawlTaskItem[],
  styleProfiles: StyleProfile[],
  localPaths: string[] = []
): SimilarSeedItem[] {
  const usable: SimilarSeedItem[] = []
  const disabled: SimilarSeedItem[] = []
  const seenKeys = new Set<string>()
  const seenUsablePaths = new Set<string>()

  const pushSeed = (item: SimilarSeedItem) => {
    const normalized = item.filePath.trim()
    if (item.disabled) {
      const dedupKey = normalized ? `disabled:${normalized}` : `disabled:${item.key}`
      if (seenKeys.has(dedupKey)) return
      seenKeys.add(dedupKey)
      disabled.push({ ...item, filePath: normalized })
      return
    }
    if (!normalized || seenUsablePaths.has(normalized)) return
    seenUsablePaths.add(normalized)
    usable.push({ ...item, filePath: normalized })
  }

  // 1) Training reference materials ONLY (`role === 'reference'`; YouTube `source` videos are excluded).
  const orderedTasks = [...crawlTasks]
    .filter((t) => {
      if (t.role === 'source') return false
      if (t.role === 'reference') return true
      const rawUrl = (t.sourceUrl ?? '').trim().toLowerCase()
      return !rawUrl || rawUrl.startsWith('local://') || Boolean(t.isDemo)
    })
    .sort((a, b) => {
      const aPri = a.status === 'ready' || a.status === 'used' ? 0 : 1
      const bPri = b.status === 'ready' || b.status === 'used' ? 0 : 1
      return aPri - bPri
    })
  for (const task of orderedTasks) {
    const rawPath = task.filePath?.trim() ?? ''
    const isPrimaryStatus = task.status === 'ready' || task.status === 'used'
    const check = classifyLocalSeedPath(rawPath)
    const isDemo = Boolean(task.isDemo) || check.isDemo
    if (!isPrimaryStatus && (!rawPath || isDemo || !check.usable)) {
      continue
    }
    if (isDemo || !check.usable) {
      pushSeed({
        key: `mat:${task.id}`,
        source: 'material',
        label: task.title,
        materialId: task.id,
        filePath: rawPath,
        duration: task.duration,
        thumbnail: task.thumbnail || undefined,
        statusLabel: isDemo ? '示例素材' : CRAWL_STATUS_SHORT_LABEL[task.status],
        isDemo,
        disabled: true,
        disabledReason: isDemo
          ? DEMO_MATERIAL_DISABLED_REASON
          : (check.label ?? DEMO_MATERIAL_DISABLED_REASON),
      })
      continue
    }
    pushSeed({
      key: `mat:${task.id}`,
      source: 'material',
      label: task.title,
      materialId: task.id,
      filePath: rawPath,
      duration: task.duration,
      thumbnail: task.thumbnail || undefined,
      statusLabel: CRAWL_STATUS_SHORT_LABEL[task.status],
    })
  }

  // 2) Recent style training reference videos
  for (const profile of styleProfiles) {
    for (const srcPath of profile.sourceVideos ?? []) {
      const trimmed = srcPath.trim()
      if (!trimmed) continue
      const fileName = trimmed.split(/[\\/]/).pop() || trimmed
      const check = classifyLocalSeedPath(trimmed)
      if (!check.usable) {
        pushSeed({
          key: `style:${trimmed}`,
          source: 'style_reference',
          label: fileName,
          filePath: trimmed,
          statusLabel: check.isDemo ? '示例素材' : `风格参考 v${profile.version}`,
          isDemo: check.isDemo,
          disabled: true,
          disabledReason: check.label ?? DEMO_MATERIAL_DISABLED_REASON,
        })
        continue
      }
      pushSeed({
        key: `style:${trimmed}`,
        source: 'style_reference',
        label: fileName,
        filePath: trimmed,
        statusLabel: `风格参考 v${profile.version}`,
      })
    }
  }

  // 3) Newly selected local videos uploaded as seeds (legacy fallback path list)
  for (const p of localPaths) {
    const trimmed = p.trim()
    if (!trimmed) continue
    const fileName = trimmed.split(/[\\/]/).pop() || trimmed
    const check = classifyLocalSeedPath(trimmed)
    if (!check.usable) {
      pushSeed({
        key: `local:${trimmed}`,
        source: 'local',
        label: fileName,
        filePath: trimmed,
        statusLabel: check.isDemo ? '示例素材' : '本地新选种子',
        isDemo: check.isDemo,
        disabled: true,
        disabledReason: check.label ?? DEMO_MATERIAL_DISABLED_REASON,
      })
      continue
    }
    pushSeed({
      key: `local:${trimmed}`,
      source: 'local',
      label: fileName,
      filePath: trimmed,
      statusLabel: '本地新选种子',
    })
  }

  return [...usable, ...disabled]
}

export interface StyleRadarDatum {
  label: string
  current: number
  previous: number
  available: boolean
}

export function mapStyleProfileToRadar(
  profile: StyleProfile,
  previous?: StyleProfile | null
): StyleRadarDatum[] {
  const toVal = (v: number | null | undefined): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 0
  const isAvail = (v: number | null | undefined): boolean =>
    typeof v === 'number' && Number.isFinite(v)

  return [
    {
      label: '综合节奏',
      current: toVal(profile.scores.pacing),
      previous: previous ? toVal(previous.scores.pacing) : 0,
      available: isAvail(profile.scores.pacing),
    },
    {
      label: '镜头节奏',
      current: toVal(profile.scores.shotPacing),
      previous: previous ? toVal(previous.scores.shotPacing) : 0,
      available: isAvail(profile.scores.shotPacing),
    },
    {
      label: '口播节奏',
      current: toVal(profile.scores.speechPacing),
      previous: previous ? toVal(previous.scores.speechPacing) : 0,
      available: isAvail(profile.scores.speechPacing),
    },
    {
      label: '音频活跃度',
      current: toVal(profile.scores.audioStyle),
      previous: previous ? toVal(previous.scores.audioStyle) : 0,
      available: isAvail(profile.scores.audioStyle),
    },
  ]
}

// ---------------------------------------------------------------------------
// Batch Production Orchestration Mappers (docs/09)
// ---------------------------------------------------------------------------

export const BATCH_STAGE_LABELS: Record<BatchStage, string> = {
  analyze: '画面分析',
  'awaiting-cut-approval': '待审批删减',
  script: '文案生成',
  'awaiting-script-approval': '待审批文案',
  voice: '配音合成',
  subtitle: '字幕对齐',
  export: '导出封装',
  done: '已完成',
  blocked: '已阻断',
  failed: '失败',
}

export const BATCH_ITEM_STATUS_LABELS: Record<BatchItemStatus, string> = {
  queued: '排队中',
  running: '执行中',
  awaiting_approval: '待人工审批',
  paused: '已暂停',
  skipped: '已跳过',
  cancelled: '已取消',
  blocked: '已阻断',
  failed: '失败待重试',
  completed: '已完成',
}

export function mapBatchStageLabel(stage?: string | null): string {
  if (!stage) return '未入队'
  return BATCH_STAGE_LABELS[stage as BatchStage] ?? stage
}

export function mapBatchItemStatusLabel(status?: string | null): string {
  if (!status) return '待处理'
  return BATCH_ITEM_STATUS_LABELS[status as BatchItemStatus] ?? status
}

export function mapApprovalStateLabel(state?: string | null): string {
  switch (state) {
    case 'awaiting_cut':
      return '待确认删减方案'
    case 'cut_approved':
      return '删减已确认'
    case 'awaiting_script':
      return '待确认解说文案'
    case 'script_approved':
      return '文案已确认'
    default:
      return '尚未审批'
  }
}

export function getBatchItemAvailableActions(item: BatchItem): {
  canApproveCut: boolean
  canApproveScript: boolean
  canPause: boolean
  canResume: boolean
  canRetry: boolean
  canSkip: boolean
  canCancel: boolean
} {
  const isTerminal =
    item.status === 'completed' || item.status === 'skipped' || item.status === 'cancelled'
  return {
    canApproveCut:
      item.currentStage === 'awaiting-cut-approval' && item.status === 'awaiting_approval',
    canApproveScript:
      item.currentStage === 'awaiting-script-approval' && item.status === 'awaiting_approval',
    canPause: item.status === 'queued',
    canResume: item.status === 'paused',
    canRetry:
      item.status === 'failed' || item.status === 'cancelled' || item.status === 'blocked',
    canSkip: !isTerminal,
    canCancel: !isTerminal,
  }
}

// ---------------------------------------------------------------------------
// Style Profile Draft / Manual Scoring / Publish Gate Helpers (docs/04)
// ---------------------------------------------------------------------------

export const STYLE_STATUS_LABELS: Record<StyleProfileStatus, string> = {
  draft: '历史版本',
  published: '已自动生效',
  archived: '历史版本',
}

export const STYLE_MANUAL_DIMENSIONS: Array<{
  key: keyof StyleManualScores
  label: string
  hint: string
}> = [
  { key: 'pacing', label: '节奏', hint: '有声字速、镜头密度与整体推进感' },
  { key: 'narration', label: '口播', hint: '句长、停顿、叙述视角与口语自然度' },
  { key: 'subtitle', label: '字幕', hint: '位置、行数、对比度与强调方式' },
  { key: 'cover', label: '封面', hint: '文字密度、构图层次与色调统一性' },
  { key: 'editing', label: '剪辑习惯', hint: '转场风格与信息留存节奏（删减仍需逐集确认）' },
]

export function evaluateStylePublishEligibilityClient(
  scores: StyleManualScores,
  profile: StyleProfile
): StylePublishEligibility {
  const blockers: string[] = []
  const validScores: number[] = []
  const missing: string[] = []
  const invalid: string[] = []

  for (const dim of STYLE_MANUAL_DIMENSIONS) {
    const val = scores[dim.key]
    if (typeof val === 'number' && Number.isFinite(val)) {
      if (val >= 1 && val <= 5) {
        validScores.push(val)
      } else {
        invalid.push(dim.label)
      }
    } else {
      missing.push(dim.label)
    }
  }

  if (invalid.length > 0) {
    blockers.push(`以下维度评分超出 1–5 分范围：${invalid.join('、')}`)
  }
  if (missing.length > 0) {
    blockers.push(`请完成全部 5 个维度人工评分（待补齐：${missing.join('、')}）`)
  }

  let averageScore: number | null = null
  let minScore: number | null = null
  if (validScores.length === 5) {
    const avg = Math.round((validScores.reduce((a, b) => a + b, 0) / 5) * 100) / 100
    const min = Math.min(...validScores)
    averageScore = avg
    minScore = min
    if (avg < 4 - 1e-6) {
      blockers.push(`人工复核均分需 ≥ 4.0（当前 ${avg.toFixed(2)}）`)
    }
    if (min < 3 - 1e-6) {
      blockers.push(`任意维度评分需 ≥ 3（当前最低 ${min.toFixed(1)}）`)
    }
  } else if (validScores.length > 0) {
    minScore = Math.min(...validScores)
  }

  const sd = profile.features?.styleDimensions as { sampleCount?: number } | undefined
  const sampleCount =
    typeof profile.sampleCount === 'number' && profile.sampleCount > 0
      ? profile.sampleCount
      : typeof sd?.sampleCount === 'number' && sd.sampleCount > 0
        ? sd.sampleCount
        : profile.sourceVideos.length
  const minSamplesRequired = 3
  if (sampleCount < minSamplesRequired) {
    blockers.push(`参考样本数量不足：至少需 ${minSamplesRequired} 个样本（当前 ${sampleCount} 个）`)
  }

  const sampleDurationWarnings: string[] = []
  const videos = Array.isArray(profile.features?.videos) ? profile.features.videos : []
  videos.forEach((v, idx) => {
    const dur = v?.durationSec
    if (typeof dur === 'number' && Number.isFinite(dur) && dur > 0 && (dur < 30 || dur > 90)) {
      const msg = `样本 #${idx + 1} 时长 ${dur.toFixed(1)}s 不在建议范围 30–90s 内`
      sampleDurationWarnings.push(msg)
      blockers.push(msg)
    }
  })

  return {
    canPublish: blockers.length === 0,
    averageScore,
    minScore,
    completedDimensions: validScores.length,
    sampleCount,
    minSamplesRequired,
    sampleDurationWarnings,
    blockers,
  }
}

export type ExportCheckStatus = 'pass' | 'warn' | 'block' | 'pending'

export interface ExportCheckItem {
  id: 'rights' | 'bgm' | 'originality' | 'deai' | 'naturalness' | 'subtitle' | 'budget'
  label: string
  status: ExportCheckStatus
  detail: string
  fixAction?: 'assets' | 'workbench' | 'subtitle-check' | 'settings' | 'refresh'
  fixLabel?: string
}

export function buildExportChecklist(input: {
  isTauri: boolean
  rightsGateEnabled: boolean
  materialRightsStatus: 'unknown' | 'cc' | 'authorized' | 'restricted'
  bgmEnabled: boolean
  bgmApproved: boolean
  budgetOver: boolean
  budgetSummary?: { monthlyUsed: number; monthlyReserved: number; monthlyBudgetLimit: number } | null
  deAiHitCount: number
  originalityAvg: number | null
  exportQuality?: {
    originalityChecked: boolean
    originalityScore: number | null
    deAiHitCount: number
    naturalnessScore: number | null
    naturalnessStatus?: string | null
    subtitleSyncChecked: boolean
    subtitleSyncMaxErrorMs: number | null
    subtitleSyncCrossSegment?: boolean | null
    subtitleSyncOverlap?: boolean | null
    subtitleAnchoredCount?: number | null
    subtitleFallbackCount?: number | null
  } | null
}): ExportCheckItem[] {
  const {
    isTauri,
    rightsGateEnabled,
    materialRightsStatus,
    bgmEnabled,
    bgmApproved,
    budgetOver,
    budgetSummary,
    deAiHitCount,
    originalityAvg,
    exportQuality,
  } = input

  const items: ExportCheckItem[] = []

  const materialBlocked =
    rightsGateEnabled &&
    (materialRightsStatus === 'unknown' || materialRightsStatus === 'restricted')
  items.push({
    id: 'rights',
    label: '素材授权',
    status: materialBlocked ? 'block' : 'pass',
    detail: materialBlocked
      ? `当前状态为 ${materialRightsStatus.toUpperCase()}，硬门禁禁止导出`
      : `状态 ${materialRightsStatus.toUpperCase()}${materialRightsStatus === 'cc' ? '（将自动附带署名文件）' : '，允许导出'}`,
    ...(materialBlocked ? { fixAction: 'assets' as const, fixLabel: '前往素材池修复' } : {}),
  })

  if (bgmEnabled) {
    items.push({
      id: 'bgm',
      label: 'BGM 授权',
      status: bgmApproved ? 'pass' : 'block',
      detail: bgmApproved
        ? '已勾选确认背景音乐合法使用授权'
        : '已选背景音乐，请在进阶选项勾选授权确认后导出',
    })
  }

  const effectiveOrig = exportQuality
    ? exportQuality.originalityChecked
      ? exportQuality.originalityScore
      : null
    : originalityAvg
  if (isTauri && (!exportQuality || !exportQuality.originalityChecked)) {
    items.push({
      id: 'originality',
      label: '文案原创性',
      status: exportQuality ? 'block' : 'pending',
      detail: exportQuality
        ? '尚未检测到已保存的解说文案，请先在工作台保存'
        : '尚未加载实测质检报告',
      fixAction: exportQuality ? 'workbench' : 'refresh',
      fixLabel: exportQuality ? '返回工作台' : '刷新质检',
    })
  } else {
    items.push({
      id: 'originality',
      label: '文案原创性',
      status: effectiveOrig === null ? 'pending' : effectiveOrig >= 85 ? 'pass' : 'warn',
      detail:
        effectiveOrig === null
          ? '暂无文案评分数据'
          : `均值 ${effectiveOrig}%（纯画面原创撰写）`,
      ...(effectiveOrig !== null && effectiveOrig < 85
        ? { fixAction: 'workbench' as const, fixLabel: '去优化文案' }
        : {}),
    })
  }

  const hits = exportQuality?.deAiHitCount ?? deAiHitCount
  items.push({
    id: 'deai',
    label: '去 AI 味',
    status: hits === 0 ? 'pass' : 'warn',
    detail: hits === 0 ? '0 处套话命中' : `命中 ${hits} 处常见套话，建议返回工作台润色`,
    ...(hits > 0 ? { fixAction: 'workbench' as const, fixLabel: '返回工作台' } : {}),
  })

  const natScore = exportQuality?.naturalnessScore ?? null
  items.push({
    id: 'naturalness',
    label: '配音自然度',
    status: natScore === null ? 'warn' : natScore >= 70 ? 'pass' : 'warn',
    detail:
      natScore === null
        ? '未检测，请确认已人工试听'
        : `${natScore.toFixed(1)} 分${natScore < 70 ? '（偏低，建议复核）' : ''}`,
    ...(natScore !== null && natScore < 70
      ? { fixAction: 'workbench' as const, fixLabel: '前往试听' }
      : {}),
  })

  if (isTauri) {
    if (!exportQuality || !exportQuality.subtitleSyncChecked || exportQuality.subtitleSyncMaxErrorMs === null) {
      items.push({
        id: 'subtitle',
        label: '字幕同步',
        status: 'block',
        detail: '尚未执行 ASR 强制对齐检测',
        fixAction: 'subtitle-check',
        fixLabel: '执行对齐检测',
      })
    } else {
      const errMs = Math.round(exportQuality.subtitleSyncMaxErrorMs)
      const crossBad = exportQuality.subtitleSyncCrossSegment !== false
      const overlapBad = exportQuality.subtitleSyncOverlap !== false
      const hardBad = errMs > 300 || crossBad || overlapBad
      const fb = exportQuality.subtitleFallbackCount ?? 0
      items.push({
        id: 'subtitle',
        label: '字幕同步',
        status: hardBad ? 'block' : fb > 0 ? 'warn' : 'pass',
        detail: hardBad
          ? `未通过（误差 ${errMs}ms${crossBad ? ' · 跨段' : ''}${overlapBad ? ' · 重叠' : ''}，阈值 ≤300ms）`
          : `最大误差 ${errMs}ms${fb > 0 ? `（含 ${fb} 条回退，建议复核）` : ''}`,
        fixAction: 'subtitle-check',
        fixLabel: '重新检测',
      })
    }
  } else {
    items.push({
      id: 'subtitle',
      label: '字幕同步',
      status: 'pending',
      detail: '桌面端将执行真实 ASR 强制对齐检测',
    })
  }

  items.push({
    id: 'budget',
    label: '预算额度',
    status: budgetOver ? 'block' : 'pass',
    detail: budgetSummary
      ? `本月已用 $${budgetSummary.monthlyUsed.toFixed(2)} + 预留 $${budgetSummary.monthlyReserved.toFixed(2)} / 上限 $${budgetSummary.monthlyBudgetLimit.toFixed(2)}`
      : '本地离线导出（¥0）',
    ...(budgetOver ? { fixAction: 'settings' as const, fixLabel: '调整预算' } : {}),
  })

  return items
}
