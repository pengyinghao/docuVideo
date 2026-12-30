import type { ExportRecord, Material, TaskKind, TaskRecord, TaskStatus } from './tauriBindings.ts'
import { formatDurationMmSs, isDemoMediaPath } from './tauriMappers.ts'

export interface WorkbenchMaterialStats {
  segmentsCount: number
  keptCount: number
  voicedCount: number
  scriptsCount: number
  loaded: boolean
}

export type WorkbenchMaterialStatusKey =
  | 'exporting'
  | 'subtitling'
  | 'voicing'
  | 'scripting'
  | 'analyzing'
  | 'exported'
  | 'failed'
  | 'editable'
  | 'unanalyzed'

export interface WorkbenchMaterialStatusMeta {
  key: WorkbenchMaterialStatusKey
  label: string
  variant: 'default' | 'info' | 'warning' | 'danger' | 'neutral'
  isBusy: boolean
  progress: number | null
  errorMessage?: string
}

export interface WorkbenchMaterialEntry {
  id: string
  title: string
  thumbnail: string
  durationSec: number
  durationLabel: string
  filePath?: string
  materialStatus: Material['status']
  isDemo: boolean
  isActive: boolean
  stats: WorkbenchMaterialStats
  status: WorkbenchMaterialStatusMeta
  exportsCount: number
  activeTaskId?: string
  activeTaskKind?: TaskKind
  activeTaskStatus?: TaskStatus
  summaryText: string
}

export interface AddablePoolMaterialEntry {
  id: string
  title: string
  thumbnail: string
  durationSec: number
  durationLabel: string
  filePath?: string
  isDemo: boolean
  hasWorkbenchContent: boolean
  segmentsCount: number
  scriptsCount: number
}

const ACTIVE_TASK_STATUSES = new Set<TaskStatus>(['queued', 'running'])

const WORKBENCH_TASK_KINDS = new Set<TaskKind>([
  'analyze',
  'suggest',
  'prune',
  'script',
  'voice',
  'subtitle',
  'render',
  'export',
])

const TASK_PRIORITY: Record<TaskKind, number> = {
  export: 70,
  render: 68,
  subtitle: 60,
  voice: 55,
  script: 50,
  prune: 42,
  suggest: 41,
  analyze: 40,
  crawl: 10,
}

export function isActiveWorkbenchTask(task: Pick<TaskRecord, 'kind' | 'status'>): boolean {
  return WORKBENCH_TASK_KINDS.has(task.kind) && ACTIVE_TASK_STATUSES.has(task.status)
}

export function deriveWorkbenchStatus(params: {
  stats: WorkbenchMaterialStats
  tasks: Array<Pick<TaskRecord, 'id' | 'kind' | 'status' | 'progress' | 'errorMessage'>>
  exportsCount: number
}): WorkbenchMaterialStatusMeta {
  const { stats, tasks, exportsCount } = params

  // 1. Active running task takes highest priority, then queued task.
  const activeTasks = tasks.filter(isActiveWorkbenchTask)
  if (activeTasks.length > 0) {
    activeTasks.sort((a, b) => {
      const runScoreA = a.status === 'running' ? 100 : 0
      const runScoreB = b.status === 'running' ? 100 : 0
      if (runScoreA !== runScoreB) return runScoreB - runScoreA
      return (TASK_PRIORITY[b.kind] ?? 0) - (TASK_PRIORITY[a.kind] ?? 0)
    })
    const top = activeTasks[0]
    const progress =
      top.status === 'running'
        ? Math.max(0, Math.min(100, Math.round(top.progress ?? 0)))
        : 0
    const queuedSuffix = top.status === 'queued' ? '排队' : ''
    switch (top.kind) {
      case 'export':
      case 'render':
        return {
          key: 'exporting',
          label: `导出${queuedSuffix || '中'}`,
          variant: 'info',
          isBusy: true,
          progress,
        }
      case 'subtitle':
        return {
          key: 'subtitling',
          label: `字幕${queuedSuffix || '中'}`,
          variant: 'info',
          isBusy: true,
          progress,
        }
      case 'voice':
        return {
          key: 'voicing',
          label: `配音${queuedSuffix || '中'}`,
          variant: 'info',
          isBusy: true,
          progress,
        }
      case 'script':
        return {
          key: 'scripting',
          label: `文案${queuedSuffix || '中'}`,
          variant: 'info',
          isBusy: true,
          progress,
        }
      case 'analyze':
      case 'suggest':
      case 'prune':
      default:
        return {
          key: 'analyzing',
          label: `分析${queuedSuffix || '中'}`,
          variant: 'info',
          isBusy: true,
          progress,
        }
    }
  }

  // 2. Exported records exist
  if (exportsCount > 0) {
    return {
      key: 'exported',
      label: '已导出',
      variant: 'default',
      isBusy: false,
      progress: 100,
    }
  }

  // 3. Check if most recent relevant task failed (only when no segments yet or latest workbench task failed)
  const failedTasks = tasks.filter(
    (t) => WORKBENCH_TASK_KINDS.has(t.kind) && t.status === 'failed'
  )
  if (failedTasks.length > 0 && stats.segmentsCount === 0) {
    return {
      key: 'failed',
      label: '分析失败',
      variant: 'danger',
      isBusy: false,
      progress: null,
      errorMessage: failedTasks[0].errorMessage ?? undefined,
    }
  }

  // 4. Has segments -> editable
  if (stats.segmentsCount > 0) {
    return {
      key: 'editable',
      label: '可编辑',
      variant: 'default',
      isBusy: false,
      progress: null,
    }
  }

  // 5. Default: unanalyzed
  return {
    key: 'unanalyzed',
    label: '未分析',
    variant: 'warning',
    isBusy: false,
    progress: null,
  }
}

export function buildWorkbenchSummaryText(
  stats: WorkbenchMaterialStats,
  status: WorkbenchMaterialStatusMeta
): string {
  if (status.isBusy) {
    if (status.progress !== null && status.progress > 0) {
      return `${status.label} ${status.progress}%`
    }
    return status.label
  }
  if (!stats.loaded) {
    return '读取状态中…'
  }
  if (stats.segmentsCount === 0) {
    return status.key === 'failed' ? '待重新分析' : '待画面分析'
  }
  const base = `${stats.segmentsCount} 段`
  if (stats.voicedCount > 0) {
    return `${base} · 已配音 ${stats.voicedCount}/${stats.segmentsCount}`
  }
  return `${base} · 未配音`
}

const EMPTY_STATS: WorkbenchMaterialStats = {
  segmentsCount: 0,
  keptCount: 0,
  voicedCount: 0,
  scriptsCount: 0,
  loaded: false,
}

export function isReferenceOnlyMaterial(
  m: Pick<Material, 'role' | 'sourceUrl' | 'filePath' | 'metadata'>
): boolean {
  if (m.role === 'reference') return true
  if (m.role === 'source') return false
  const url = (m.sourceUrl ?? '').trim().toLowerCase()
  const fp = (m.filePath ?? '').trim()
  if (Boolean(m.metadata?.isDemo === true) || isDemoMediaPath(fp)) return true
  if (!url || url.startsWith('local://') || fp.includes('/imports/references/')) return true
  return false
}

export function deriveWorkbenchMaterials(params: {
  materials: Material[]
  statsByMaterial: Record<string, WorkbenchMaterialStats>
  tasks: TaskRecord[]
  exportsList: ExportRecord[]
  activeMaterialId: string | null
}): WorkbenchMaterialEntry[] {
  const { materials, statsByMaterial, tasks, exportsList, activeMaterialId } = params

  const tasksByMat = new Map<string, TaskRecord[]>()
  for (const t of tasks) {
    if (!t.materialId) continue
    const list = tasksByMat.get(t.materialId)
    if (list) list.push(t)
    else tasksByMat.set(t.materialId, [t])
  }

  const exportsCountByMat = new Map<string, number>()
  for (const ex of exportsList) {
    if (!ex.materialId) continue
    exportsCountByMat.set(ex.materialId, (exportsCountByMat.get(ex.materialId) ?? 0) + 1)
  }

  const entries: WorkbenchMaterialEntry[] = []

  for (const m of materials) {
    if (m.status === 'discarded') continue
    if (isReferenceOnlyMaterial(m)) continue
    const stats = statsByMaterial[m.id] ?? EMPTY_STATS
    const matTasks = tasksByMat.get(m.id) ?? []
    const hasActiveWorkbenchTask = matTasks.some(isActiveWorkbenchTask)
    const hasWorkbenchContent = stats.segmentsCount > 0 || stats.scriptsCount > 0
    const isActive = m.id === activeMaterialId
    const exportsCount = exportsCountByMat.get(m.id) ?? 0

    const included =
      m.status === 'used' ||
      hasWorkbenchContent ||
      hasActiveWorkbenchTask ||
      exportsCount > 0 ||
      isActive

    if (!included) continue

    const status = deriveWorkbenchStatus({
      stats,
      tasks: matTasks,
      exportsCount,
    })

    const activeTask = matTasks
      .filter(isActiveWorkbenchTask)
      .sort((a, b) => (a.status === 'running' ? -1 : b.status === 'running' ? 1 : 0))[0]

    entries.push({
      id: m.id,
      title: m.title,
      thumbnail: m.thumbnail || '',
      durationSec: m.durationSec,
      durationLabel: m.durationSec > 0 ? formatDurationMmSs(m.durationSec) : '--:--',
      filePath: m.filePath || undefined,
      materialStatus: m.status,
      isDemo: Boolean(m.metadata?.isDemo === true) || isDemoMediaPath(m.filePath),
      isActive,
      stats,
      status,
      exportsCount,
      activeTaskId: activeTask?.id,
      activeTaskKind: activeTask?.kind,
      activeTaskStatus: activeTask?.status,
      summaryText: buildWorkbenchSummaryText(stats, status),
    })
  }

  // Keep active/used real videos first, preserving updatedAt descending stability.
  entries.sort((a, b) => {
    if (a.isDemo !== b.isDemo) return a.isDemo ? 1 : -1
    if (a.status.isBusy !== b.status.isBusy) return a.status.isBusy ? -1 : 1
    return 0
  })

  return entries
}

export function deriveAddablePoolMaterials(params: {
  materials: Material[]
  workbenchMaterialIds: Set<string>
  statsByMaterial: Record<string, WorkbenchMaterialStats>
}): AddablePoolMaterialEntry[] {
  const { materials, workbenchMaterialIds, statsByMaterial } = params
  const items: AddablePoolMaterialEntry[] = []

  for (const m of materials) {
    if (m.status !== 'ready') continue
    if (isReferenceOnlyMaterial(m)) continue
    if (workbenchMaterialIds.has(m.id)) continue
    const isDemo = Boolean(m.metadata?.isDemo === true) || isDemoMediaPath(m.filePath)
    if (isDemo) continue
    const stats = statsByMaterial[m.id] ?? EMPTY_STATS
    items.push({
      id: m.id,
      title: m.title,
      thumbnail: m.thumbnail || '',
      durationSec: m.durationSec,
      durationLabel: m.durationSec > 0 ? formatDurationMmSs(m.durationSec) : '--:--',
      filePath: m.filePath || undefined,
      isDemo,
      hasWorkbenchContent: stats.segmentsCount > 0 || stats.scriptsCount > 0,
      segmentsCount: stats.segmentsCount,
      scriptsCount: stats.scriptsCount,
    })
  }

  return items
}

/**
 * Pure state-reset descriptor applied when switching active workbench material.
 * Guarantees previous video's chapters, scripts, undo/redo stacks, and quality report never leak.
 */
export function createWorkbenchSwitchState(nextMaterialId: string | null) {
  return {
    activeMaterialId: nextMaterialId,
    chapters: [] as [],
    workbenchScripts: [] as [],
    edlPast: [] as [],
    edlFuture: [] as [],
    exportQuality: null,
    isWorkbenchLoading: nextMaterialId !== null,
    workbenchLoadError: null as string | null,
  }
}

/**
 * Picks the next material to open in the workbench after deleting `deletedId`.
 */
export function pickNextWorkbenchMaterialId(
  entries: Array<Pick<WorkbenchMaterialEntry, 'id'>>,
  deletedId: string
): string | null {
  const idx = entries.findIndex((e) => e.id === deletedId)
  if (idx === -1) {
    return entries[0]?.id ?? null
  }
  const remaining = entries.filter((e) => e.id !== deletedId)
  if (remaining.length === 0) return null
  return remaining[Math.min(idx, remaining.length - 1)]?.id ?? null
}

export function shouldAutoAnalyzeMaterial(params: {
  isTauri: boolean
  materialId: string | null
  filePath?: string | null
  isDemo: boolean
  statsLoaded: boolean
  segmentsCount: number
  isWorkbenchLoading: boolean
  hasActiveAnalyzeTask: boolean
  hasFailedAnalyzeTask: boolean
  alreadyAutoTriggered: boolean
}): boolean {
  if (!params.isTauri) return false
  if (!params.materialId) return false
  if (params.isDemo || isDemoMediaPath(params.filePath)) return false
  if (!params.filePath || !params.filePath.trim()) return false
  if (params.isWorkbenchLoading) return false
  if (!params.statsLoaded) return false
  if (params.segmentsCount > 0) return false
  if (params.hasActiveAnalyzeTask) return false
  if (params.hasFailedAnalyzeTask) return false
  if (params.alreadyAutoTriggered) return false
  return true
}
