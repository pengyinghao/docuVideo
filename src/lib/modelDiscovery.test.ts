import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { LocalModelItem } from '../types/app.ts'
import {
  assessModelHardwareFit,
  buildPostInstallUpgradePlan,
  computeRoleReadiness,
  findRunnableUpgradeModels,
  findSupersededInstalledModels,
  selectOneClickUpgradeModels,
} from './modelDiscovery.ts'

function mkModel(overrides: Partial<LocalModelItem>): LocalModelItem {
  return {
    id: 'm',
    name: 'Model',
    role: 'VLM',
    framework: 'Ollama',
    quantization: 'Q4_K_M',
    sizeGb: 2,
    memoryGb: 4,
    status: 'missing',
    purpose: 'test',
    required: false,
    totalBytes: 2_000_000_000,
    installedBytes: 0,
    ...overrides,
  }
}

describe('modelDiscovery hardware-aware discovery & old-model cleanup', () => {
  const catalog: LocalModelItem[] = [
    mkModel({
      id: 'qwen3-vl-2b',
      name: 'Qwen3-VL 2B',
      role: 'VLM',
      required: true,
      status: 'installed',
      totalBytes: 1_926_805_856,
      installedBytes: 1_926_805_856,
      minMemoryGb: 8,
      recommendedMemoryGb: 16,
      tier: 1,
    }),
    mkModel({
      id: 'qwen3-vl-4b',
      name: 'Qwen3-VL 4B',
      role: 'VLM',
      required: false,
      status: 'installed',
      active: true,
      totalBytes: 3_333_462_976,
      installedBytes: 3_333_462_976,
      minMemoryGb: 12,
      recommendedMemoryGb: 16,
      tier: 2,
    }),
    mkModel({
      id: 'qwen3-vl-8b',
      name: 'Qwen3-VL 8B',
      role: 'VLM',
      required: false,
      status: 'missing',
      totalBytes: 6_186_815_904,
      minMemoryGb: 16,
      recommendedMemoryGb: 24,
      tier: 3,
    }),
    mkModel({
      id: 'qwen3-1.7b',
      name: 'Qwen3 1.7B',
      role: 'LLM',
      required: true,
      status: 'installed',
      totalBytes: 1_834_426_016,
      installedBytes: 1_834_426_016,
      minMemoryGb: 8,
      recommendedMemoryGb: 16,
      tier: 1,
    }),
    mkModel({
      id: 'qwen3-4b',
      name: 'Qwen3 4B',
      role: 'LLM',
      required: false,
      status: 'installed',
      active: true,
      totalBytes: 2_497_280_256,
      installedBytes: 2_497_280_256,
      minMemoryGb: 12,
      recommendedMemoryGb: 16,
      tier: 2,
    }),
    mkModel({
      id: 'qwen3-8b',
      name: 'Qwen3 8B',
      role: 'LLM',
      required: false,
      status: 'missing',
      totalBytes: 5_027_783_488,
      minMemoryGb: 16,
      recommendedMemoryGb: 24,
      tier: 3,
    }),
    mkModel({
      id: 'qwen3-14b',
      name: 'Qwen3 14B',
      role: 'LLM',
      required: false,
      status: 'missing',
      totalBytes: 9_001_752_960,
      minMemoryGb: 24,
      recommendedMemoryGb: 32,
      tier: 4,
    }),
    mkModel({
      id: 'faster-whisper-small',
      name: 'Faster Whisper Small',
      role: 'ASR',
      required: true,
      status: 'missing',
      totalBytes: 486_212_372,
      minMemoryGb: 8,
      recommendedMemoryGb: 8,
      tier: 1,
    }),
    mkModel({
      id: 'faster-whisper-large-v3-turbo',
      name: 'Faster Whisper Large V3 Turbo',
      role: 'ASR',
      required: false,
      status: 'installed',
      active: true,
      totalBytes: 1_621_665_983,
      installedBytes: 1_621_665_983,
      minMemoryGb: 8,
      recommendedMemoryGb: 16,
      tier: 2,
    }),
    mkModel({
      id: 'piper-huayan',
      name: 'Piper Huayan',
      role: 'TTS',
      required: true,
      status: 'missing',
      totalBytes: 176_612_094,
      minMemoryGb: 4,
      recommendedMemoryGb: 8,
      tier: 1,
    }),
    mkModel({
      id: 'kokoro-zh',
      name: 'Kokoro 1.1',
      role: 'TTS',
      required: false,
      status: 'installed',
      totalBytes: 176_390_815,
      installedBytes: 176_390_815,
      minMemoryGb: 4,
      recommendedMemoryGb: 8,
      tier: 2,
    }),
  ]

  const activeByRole = {
    VLM: 'qwen3-vl-4b',
    LLM: 'qwen3-4b',
    ASR: 'faster-whisper-large-v3-turbo',
  }

  it('classifies hardware fit accurately for 16GB vs 24GB unified memory', () => {
    const vl8b = catalog.find((m) => m.id === 'qwen3-vl-8b')!
    const llm14b = catalog.find((m) => m.id === 'qwen3-14b')!

    assert.equal(assessModelHardwareFit(vl8b, 24).level, 'recommended')
    assert.equal(assessModelHardwareFit(llm14b, 24).level, 'heavy')
    assert.equal(assessModelHardwareFit(llm14b, 24).canRun, true)
    assert.equal(assessModelHardwareFit(llm14b, 16).level, 'insufficient')
    assert.equal(assessModelHardwareFit(llm14b, 16).canRun, false)
  })

  it('discovers runnable stronger upgrades on 24GB Mac and excludes 14B on 16GB Mac', () => {
    const upgrades24 = findRunnableUpgradeModels(catalog, activeByRole, 24)
    assert.deepEqual(
      upgrades24.map((u) => u.model.id),
      ['qwen3-vl-8b', 'qwen3-8b', 'qwen3-14b']
    )

    const upgrades16 = findRunnableUpgradeModels(catalog, activeByRole, 16)
    assert.deepEqual(
      upgrades16.map((u) => u.model.id),
      ['qwen3-vl-8b', 'qwen3-8b']
    )
  })

  it('recommends uninstalling superseded older models with accurate reclaimable bytes', () => {
    const superseded = findSupersededInstalledModels(catalog, activeByRole)
    assert.deepEqual(
      superseded.items.map((s) => s.model.id),
      ['qwen3-vl-2b', 'qwen3-1.7b']
    )
    assert.equal(superseded.totalReclaimBytes, 1_926_805_856 + 1_834_426_016)
    assert.ok(superseded.items[0].reason.includes('Qwen3-VL 4B'))
  })

  it('selects at most one best fluent upgrade per role for one-click upgrade', () => {
    const selection24 = selectOneClickUpgradeModels(catalog, activeByRole, 24)
    // Picks Qwen3-VL 8B (VLM) and Qwen3 8B (LLM, fluent) without duplicating LLM with heavy 14B
    assert.deepEqual(
      selection24.items.map((i) => i.model.id),
      ['qwen3-vl-8b', 'qwen3-8b']
    )
    assert.equal(selection24.totalDownloadBytes, 6_186_815_904 + 5_027_783_488)
  })

  it('builds post-install upgrade plan to switch defaults and remove old models across upgraded roles', () => {
    const afterInstall = catalog.map((m) =>
      m.id === 'qwen3-vl-8b' || m.id === 'qwen3-8b'
        ? { ...m, status: 'installed' as const, installedBytes: m.totalBytes }
        : m
    )
    const plan = buildPostInstallUpgradePlan(['qwen3-vl-8b', 'qwen3-8b'], afterInstall, activeByRole)
    assert.ok(plan)
    assert.deepEqual(plan.switchTargets, [
      { role: 'vlm', modelId: 'qwen3-vl-8b' },
      { role: 'llm', modelId: 'qwen3-8b' },
    ])
    assert.deepEqual(
      plan.oldModelsToRemove.map((m) => m.id),
      ['qwen3-vl-2b', 'qwen3-vl-4b', 'qwen3-1.7b', 'qwen3-4b']
    )
    assert.equal(
      plan.reclaimBytes,
      1_926_805_856 + 3_333_462_976 + 1_834_426_016 + 2_497_280_256
    )
  })

  it('counts role readiness accurately even when superseded base models are uninstalled', () => {
    const readiness = computeRoleReadiness(catalog, activeByRole)
    assert.equal(readiness.totalRolesCount, 4)
    assert.equal(readiness.readyRolesCount, 4)
    assert.equal(readiness.missingBaseModels.length, 0)
  })
})
