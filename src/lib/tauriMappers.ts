import type {
  AppError,
  Category,
  Episode,
  Material,
  MaterialStatus,
  Project,
  ReasonType,
  RustAppSettings,
  ScriptLine,
  SegmentSnapshotInput,
  TaskKind,
  TaskRecord,
  TaskStatus,
  VoicePreset,
  WorkbenchSegment,
} from './tauriBindings.ts'
import type {
  AppSettings,
  BatchTaskItem,
  BatchTaskStage,
  BatchTaskStatus,
  CategoryItem,
  CrawlTaskItem,
  CrawlTaskStatus,
  CutReasonType,
  EpisodeItem,
  LocalModelItem,
  ProjectAccount,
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
  SIDECAR_NOT_FOUND: '未找到 Python sidecar 程序',
  SIDECAR_UNAVAILABLE: 'Python sidecar 服务不可达',
  UNAUTHORIZED: '内部接口未授权',
  RIGHTS_BLOCKED: '被权利门禁拦截',
  BUDGET_BLOCKED: '超出预算上限',
  NOT_IMPLEMENTED: '该能力暂未接入',
  IO_ERROR: '本地文件读写错误',
  INTERNAL_ERROR: '内部错误',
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
    const label = ERROR_CODE_LABELS[err.code] ?? err.code
    return `${prefix}${label}（${err.message}）`
  }
  if (err instanceof Error) {
    return `${prefix}${err.message}`
  }
  if (typeof err === 'string') {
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

// ---------------------------------------------------------------------------
// Domain Entity Mappers (Rust -> Frontend)
// ---------------------------------------------------------------------------

export function mapProjectFromRust(p: Project): ProjectAccount {
  return {
    id: p.id,
    name: p.name,
    group: p.isFavorite || p.groupName === 'favorite' ? 'favorite' : 'recent',
    avatar: p.avatar || '/images/cat-docu.webp',
    budgetUsed: p.budgetUsed,
    budgetLimit: p.budgetLimit,
  }
}

export function mapCategoryFromRust(c: Category): CategoryItem {
  return {
    id: c.id,
    name: c.name,
    subtitle: c.subtitle,
    episodeCount: c.episodeCount,
    publishedCount: c.publishedCount,
    latestEpisode: c.latestEpisode || '暂无',
    styleVersion: c.styleVersion || 'v1.0',
    totalViews: '--',
    avgCompletion: '--',
    cover: c.cover || '/images/cat-docu.webp',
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
    metricLabel: e.metricLabel || '--',
    metricTrend: e.metricTrend === 'up' ? 'up' : 'flat',
    sparkline: e.sparkline?.length ? e.sparkline : [20, 22, 24, 24, 25, 26, 26],
    thumbnail: e.thumbnail || '/images/cat-docu.webp',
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
    ready: '纯画面已就绪，可创建解说工作台',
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

  return {
    id: m.id,
    title: m.title,
    subtitle: subtitleByStatus[status],
    status,
    progress: m.progress,
    stepIndex,
    thumbnail: m.thumbnail || '/images/yt-truck.webp',
    duration: m.durationSec > 0 ? formatDurationMmSs(m.durationSec) : undefined,
    viewsLabel,
    rightsStatus: rightsStatusToFrontend(m.rightsStatus),
    failureReason: m.status === 'failed' ? (m.errorMessage ?? undefined) : undefined,
    collection,
    categoryId: m.categoryId ?? undefined,
    episodeId: m.episodeId ?? undefined,
    sourceUrl: m.sourceUrl || undefined,
    videoOnly,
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
    const dur = Math.max(0, srcOut - srcIn)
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
      status: isKeep ? 'keep' : 'delete',
      thumbnail: seg.thumbnail || '/demo/frames/ch-1.jpg',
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
    typeof payload.thumbnail === 'string' ? payload.thumbnail : '/images/ep-26.webp'

  return {
    id: t.id,
    episodeLabel,
    projectLabel,
    status: statusMeta.status,
    statusText: statusMeta.text,
    progress: t.progress,
    cost: 0,
    thumbnail,
    stage: stageMeta.stage,
    stageLabel: t.stage || stageMeta.label,
    modelName: t.modelUsed ?? '本地默认管线',
    failureReason: t.errorMessage ?? undefined,
    memoryGb,
  }
}

const VALID_ROLES = new Set<LocalModelItem['role']>(['VLM', 'LLM', 'ASR', 'TTS'])
const VALID_FRAMEWORKS = new Set<LocalModelItem['framework']>([
  'MLX',
  'llama.cpp',
  'CoreML',
  'ONNX',
])

export function mapSettingsFromRust(
  rust: RustAppSettings,
  base: AppSettings,
  opts?: { deviceProfile?: string; sidecarRunning?: boolean; voicePresets?: VoicePresetItem[] }
): AppSettings {
  const localModels: LocalModelItem[] = rust.models.map((m) => ({
    id: m.id,
    name: m.name,
    role: VALID_ROLES.has(m.role as LocalModelItem['role'])
      ? (m.role as LocalModelItem['role'])
      : 'LLM',
    framework: VALID_FRAMEWORKS.has(m.framework as LocalModelItem['framework'])
      ? (m.framework as LocalModelItem['framework'])
      : 'MLX',
    quantization: m.quantization,
    sizeGb: m.sizeGb,
    memoryGb: m.memoryGb,
    status: m.status === 'ready' || m.status === 'downloading' ? m.status : 'missing',
    purpose: m.purpose,
  }))

  const matchedVoice = opts?.voicePresets?.find((v) => v.id === rust.defaultVoicePresetId)
  const modelCacheGb = localModels
    .filter((m) => m.status === 'ready')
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
    deviceProfile: opts?.deviceProfile ?? base.deviceProfile,
    localServiceRunning: opts?.sidecarRunning ?? base.localServiceRunning,
    localServicePort: rust.localServicePort,
    localModels,
    rightsGateEnabled: rust.rightsGateEnabled,
    modelCacheGb: Math.round(modelCacheGb * 10) / 10,
  }
}

export function mapSettingsToRust(
  ui: AppSettings,
  baseRust: RustAppSettings
): RustAppSettings {
  return {
    ...baseRust,
    localServicePort: ui.localServicePort,
    cloudApiEnabled: ui.cloudApiEnabled,
    defaultVoicePresetId: ui.defaultVoiceId,
    defaultVoiceSpeed: parseSpeedString(ui.voiceSpeed),
    defaultPauseLevel: Math.round(ui.defaultPauseLevel),
    defaultEmotionLevel: Math.round(ui.defaultEmotionLevel),
    rightsGateEnabled: ui.rightsGateEnabled,
    episodeBudgetLimit: ui.episodeBudgetLimit,
    monthlyBudgetLimit: ui.monthlyBudgetLimit,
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
