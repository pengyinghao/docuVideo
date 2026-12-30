import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseHashRoute } from './hashRoute.ts'
import type { ExportRecord, Material, TaskRecord } from './tauriBindings.ts'
import {
  buildWorkbenchSummaryText,
  createWorkbenchSwitchState,
  deriveAddablePoolMaterials,
  deriveWorkbenchMaterials,
  deriveWorkbenchStatus,
  pickNextWorkbenchMaterialId,
  shouldAutoAnalyzeMaterial,
  type WorkbenchMaterialStats,
} from './workbenchMaterials.ts'

function makeMaterial(overrides: Partial<Material> & { id: string }): Material {
  return {
    projectId: 'proj-1',
    categoryId: null,
    episodeId: null,
    sourceUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    title: `Video ${overrides.id}`,
    durationSec: 120,
    thumbnail: '',
    status: 'ready',
    role: 'source',
    progress: 100,
    errorMessage: null,
    rightsStatus: 'authorized',
    fingerprint: null,
    filePath: `/Users/demo/${overrides.id}.mp4`,
    metadata: {},
    createdAt: '2026-12-30T00:00:00Z',
    updatedAt: '2026-12-30T00:00:00Z',
    ...overrides,
  }
}

function makeTask(
  overrides: Partial<TaskRecord> & { id: string; kind: TaskRecord['kind']; status: TaskRecord['status'] }
): TaskRecord {
  return {
    projectId: 'proj-1',
    materialId: null,
    stage: overrides.kind,
    progress: 0,
    modelUsed: null,
    errorCode: null,
    errorMessage: null,
    attempt: 1,
    idempotencyKey: null,
    startedAt: null,
    finishedAt: null,
    payload: {},
    createdAt: '2026-12-30T00:00:00Z',
    updatedAt: '2026-12-30T00:00:00Z',
    ...overrides,
  }
}

function makeExport(materialId: string, id = 'exp-1'): ExportRecord {
  return {
    id,
    projectId: 'proj-1',
    materialId,
    taskId: null,
    format: 'mp4',
    packagePath: `/tmp/${id}.mp4`,
    status: 'completed',
    title: 'export',
    tags: [],
    coverPath: '',
    aiDisclosure: true,
    aiDisclosureText: '',
    publishStatus: 'exported',
    metadata: {},
    createdAt: '2026-12-30T00:00:00Z',
  }
}

describe('workbenchMaterials helpers', () => {
  it('derives status badges accurately in priority order', () => {
    const empty: WorkbenchMaterialStats = {
      segmentsCount: 0,
      keptCount: 0,
      voicedCount: 0,
      scriptsCount: 0,
      loaded: true,
    }
    const editableStats: WorkbenchMaterialStats = {
      segmentsCount: 4,
      keptCount: 3,
      voicedCount: 2,
      scriptsCount: 4,
      loaded: true,
    }

    assert.equal(deriveWorkbenchStatus({ stats: empty, tasks: [], exportsCount: 0 }).label, '未分析')
    assert.equal(deriveWorkbenchStatus({ stats: editableStats, tasks: [], exportsCount: 0 }).label, '可编辑')
    assert.equal(deriveWorkbenchStatus({ stats: editableStats, tasks: [], exportsCount: 1 }).label, '已导出')

    assert.equal(
      deriveWorkbenchStatus({
        stats: empty,
        tasks: [makeTask({ id: 't1', kind: 'analyze', status: 'running', progress: 42 })],
        exportsCount: 0,
      }).label,
      '分析中'
    )
    assert.equal(
      deriveWorkbenchStatus({
        stats: editableStats,
        tasks: [makeTask({ id: 't2', kind: 'voice', status: 'running', progress: 65 })],
        exportsCount: 1,
      }).label,
      '配音中'
    )
    assert.equal(
      deriveWorkbenchStatus({
        stats: editableStats,
        tasks: [makeTask({ id: 't3', kind: 'subtitle', status: 'queued' })],
        exportsCount: 0,
      }).label,
      '字幕排队'
    )
    assert.equal(
      deriveWorkbenchStatus({
        stats: editableStats,
        tasks: [makeTask({ id: 't4', kind: 'export', status: 'running', progress: 80 })],
        exportsCount: 1,
      }).label,
      '导出中'
    )
    assert.equal(
      deriveWorkbenchStatus({
        stats: empty,
        tasks: [makeTask({ id: 't5', kind: 'analyze', status: 'failed', errorMessage: 'boom' })],
        exportsCount: 0,
      }).key,
      'failed'
    )
  })

  it('builds progress summary strings', () => {
    const partial: WorkbenchMaterialStats = {
      segmentsCount: 5,
      keptCount: 4,
      voicedCount: 2,
      scriptsCount: 5,
      loaded: true,
    }
    const editable = deriveWorkbenchStatus({ stats: partial, tasks: [], exportsCount: 0 })
    assert.equal(buildWorkbenchSummaryText(partial, editable), '5 段 · 已配音 2/5')

    const analyzing = deriveWorkbenchStatus({
      stats: { ...partial, segmentsCount: 0, voicedCount: 0 },
      tasks: [makeTask({ id: 't1', kind: 'analyze', status: 'running', progress: 37 })],
      exportsCount: 0,
    })
    assert.equal(buildWorkbenchSummaryText({ ...partial, segmentsCount: 0 }, analyzing), '分析中 37%')
  })

  it('derives workbench list with multiple used/segmented videos and excludes unrelated ready/discarded videos', () => {
    const m1 = makeMaterial({ id: 'm1', status: 'used', title: '视频A' })
    const m2 = makeMaterial({ id: 'm2', status: 'used', title: '视频B' })
    const m3 = makeMaterial({ id: 'm3', status: 'ready', title: '有分段的就绪视频' })
    const m4 = makeMaterial({ id: 'm4', status: 'ready', title: '尚未加入的就绪视频' })
    const m5 = makeMaterial({ id: 'm5', status: 'discarded', title: '已废弃视频' })
    const m6 = makeMaterial({ id: 'm6', status: 'ready', title: '后台分析中' })

    const stats: Record<string, WorkbenchMaterialStats> = {
      m1: { segmentsCount: 4, keptCount: 4, voicedCount: 4, scriptsCount: 4, loaded: true },
      m2: { segmentsCount: 0, keptCount: 0, voicedCount: 0, scriptsCount: 0, loaded: true },
      m3: { segmentsCount: 2, keptCount: 2, voicedCount: 0, scriptsCount: 2, loaded: true },
      m4: { segmentsCount: 0, keptCount: 0, voicedCount: 0, scriptsCount: 0, loaded: true },
    }
    const tasks = [
      makeTask({ id: 't-m6', materialId: 'm6', kind: 'analyze', status: 'running', progress: 50 }),
    ]
    const exportsList = [makeExport('m1')]

    // Reference-role uploaded videos must NEVER appear in workbench list or addable pool list
    const refMat = makeMaterial({
      id: 'ref-upload-1',
      status: 'ready',
      role: 'reference',
      sourceUrl: 'local://ref-upload-1',
      title: '上传的训练参考视频',
    })
    const refUsedMat = makeMaterial({
      id: 'ref-upload-2',
      status: 'used',
      role: 'reference',
      sourceUrl: 'local://ref-upload-2',
      title: '旧状态误标的参考视频',
    })

    const list = deriveWorkbenchMaterials({
      materials: [m1, m2, m3, m4, m5, m6, refMat, refUsedMat],
      statsByMaterial: stats,
      tasks,
      exportsList,
      activeMaterialId: 'm2',
    })

    const ids = list.map((e) => e.id)
    assert.ok(ids.includes('m1'))
    assert.ok(ids.includes('m2'))
    assert.ok(ids.includes('m3'))
    assert.ok(ids.includes('m6'))
    assert.ok(!ids.includes('m4'))
    assert.ok(!ids.includes('m5'))
    assert.ok(!ids.includes('ref-upload-1'))
    assert.ok(!ids.includes('ref-upload-2'))
    assert.equal(list.find((e) => e.id === 'm1')?.status.key, 'exported')
    assert.equal(list.find((e) => e.id === 'm2')?.isActive, true)
    assert.equal(list.find((e) => e.id === 'm6')?.status.key, 'analyzing')

    // Addable candidates only include real ready source-role materials not in workbench
    const addable = deriveAddablePoolMaterials({
      materials: [
        m1,
        m2,
        m3,
        m4,
        refMat,
        makeMaterial({ id: 'demo', status: 'ready', role: 'reference', filePath: '/demo/demo.mp4', metadata: { isDemo: true } }),
      ],
      workbenchMaterialIds: new Set(ids),
      statsByMaterial: stats,
    })
    assert.deepEqual(
      addable.map((a) => a.id),
      ['m4']
    )
  })

  it('resets chapters/scripts/undo/redo cleanly on material switch', () => {
    const reset = createWorkbenchSwitchState('mat-2')
    assert.equal(reset.activeMaterialId, 'mat-2')
    assert.deepEqual(reset.chapters, [])
    assert.deepEqual(reset.workbenchScripts, [])
    assert.deepEqual(reset.edlPast, [])
    assert.deepEqual(reset.edlFuture, [])
    assert.equal(reset.exportQuality, null)
    assert.equal(reset.isWorkbenchLoading, true)
  })

  it('picks next material after deleting active entry', () => {
    const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    assert.equal(pickNextWorkbenchMaterialId(list, 'a'), 'b')
    assert.equal(pickNextWorkbenchMaterialId(list, 'b'), 'c')
    assert.equal(pickNextWorkbenchMaterialId(list, 'c'), 'b')
    assert.equal(pickNextWorkbenchMaterialId([{ id: 'only' }], 'only'), null)
  })

  it('guards auto-analyze for unanalyzed real videos only once', () => {
    const base = {
      isTauri: true,
      materialId: 'm-new',
      filePath: '/Users/demo/new.mp4',
      isDemo: false,
      statsLoaded: true,
      segmentsCount: 0,
      isWorkbenchLoading: false,
      hasActiveAnalyzeTask: false,
      hasFailedAnalyzeTask: false,
      alreadyAutoTriggered: false,
    }
    assert.equal(shouldAutoAnalyzeMaterial(base), true)
    assert.equal(shouldAutoAnalyzeMaterial({ ...base, isDemo: true }), false)
    assert.equal(shouldAutoAnalyzeMaterial({ ...base, filePath: '/demo/demo.mp4' }), false)
    assert.equal(shouldAutoAnalyzeMaterial({ ...base, segmentsCount: 3 }), false)
    assert.equal(shouldAutoAnalyzeMaterial({ ...base, hasActiveAnalyzeTask: true }), false)
    assert.equal(shouldAutoAnalyzeMaterial({ ...base, hasFailedAnalyzeTask: true }), false)
    assert.equal(shouldAutoAnalyzeMaterial({ ...base, alreadyAutoTriggered: true }), false)
    assert.equal(shouldAutoAnalyzeMaterial({ ...base, statsLoaded: false }), false)
    assert.equal(shouldAutoAnalyzeMaterial({ ...base, isWorkbenchLoading: true }), false)
  })

  it('parses both ?material= and ?materialId= deep links for workbench', () => {
    assert.equal(parseHashRoute('#/workbench?material=mat-a').materialId, 'mat-a')
    assert.equal(parseHashRoute('#/workbench?materialId=mat-b').materialId, 'mat-b')
    assert.equal(parseHashRoute('#/workbench?materialId=mat-b').page, 'workbench')
  })
})
