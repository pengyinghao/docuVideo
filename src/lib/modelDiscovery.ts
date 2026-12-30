import type { LocalModelItem } from '@/types/app'

export type HardwareFitLevel = 'recommended' | 'compatible' | 'heavy' | 'insufficient'

export interface ModelHardwareFit {
  level: HardwareFitLevel
  label: string
  canRun: boolean
  minMemoryGb: number
  recommendedMemoryGb: number
}

export interface SupersededModelSuggestion {
  model: LocalModelItem
  replacedBy: LocalModelItem
  reclaimBytes: number
  reason: string
}

export interface PostInstallUpgradePlan {
  installedModels: LocalModelItem[]
  switchTargets: Array<{ role: 'vlm' | 'llm' | 'asr'; modelId: string }>
  oldModelsToRemove: LocalModelItem[]
  reclaimBytes: number
}

export interface OneClickUpgradeSelection {
  items: Array<{
    model: LocalModelItem
    fit: ModelHardwareFit
    currentBest: LocalModelItem | null
  }>
  totalDownloadBytes: number
}

export interface RoleReadinessSummary {
  readyRolesCount: number
  totalRolesCount: number
  missingBaseModels: LocalModelItem[]
}

export type ActiveModelByRole = {
  VLM: string | null
  LLM: string | null
  ASR: string | null
  TTS?: string | null
}

const ROLE_ORDER: Record<LocalModelItem['role'], number> = {
  VLM: 0,
  LLM: 1,
  ASR: 2,
  TTS: 3,
}

export function isModelReadyStatus(status: LocalModelItem['status']): boolean {
  return status === 'installed' || status === 'ready'
}

export function inferModelTier(model: LocalModelItem): number {
  if (typeof model.tier === 'number' && Number.isFinite(model.tier) && model.tier >= 1) {
    return model.tier
  }
  const id = `${model.id} ${model.ollamaModel ?? ''}`.toLowerCase()
  if (/\b14b\b|:14b|-14b/.test(id)) return 4
  if (/\b(7b|8b|9b)\b|:(7b|8b|9b)|-(7b|8b|9b)/.test(id)) return 3
  if (/\b4b\b|:4b|-4b|large-v3|turbo|kokoro/.test(id)) return 2
  if (model.sizeGb >= 7.5) return 4
  if (model.sizeGb >= 4.0) return 3
  if (model.sizeGb >= 2.2) return 2
  return 1
}

export function inferMemoryRequirement(model: LocalModelItem): {
  minMemoryGb: number
  recommendedMemoryGb: number
} {
  if (
    typeof model.minMemoryGb === 'number' &&
    model.minMemoryGb > 0 &&
    typeof model.recommendedMemoryGb === 'number' &&
    model.recommendedMemoryGb >= model.minMemoryGb
  ) {
    return {
      minMemoryGb: model.minMemoryGb,
      recommendedMemoryGb: model.recommendedMemoryGb,
    }
  }
  const gb = model.totalBytes && model.totalBytes > 0 ? model.totalBytes / (1024 ** 3) : model.sizeGb
  if (model.role === 'TTS') return { minMemoryGb: 4, recommendedMemoryGb: 8 }
  if (model.role === 'ASR') {
    return gb >= 1.0
      ? { minMemoryGb: 8, recommendedMemoryGb: 16 }
      : { minMemoryGb: 8, recommendedMemoryGb: 8 }
  }
  if (gb >= 7.5) return { minMemoryGb: 24, recommendedMemoryGb: 32 }
  if (gb >= 4.0) return { minMemoryGb: 16, recommendedMemoryGb: 24 }
  if (gb >= 2.1) return { minMemoryGb: 12, recommendedMemoryGb: 16 }
  return { minMemoryGb: 8, recommendedMemoryGb: 16 }
}

export function assessModelHardwareFit(
  model: LocalModelItem,
  totalMemoryGb?: number | null
): ModelHardwareFit {
  const { minMemoryGb, recommendedMemoryGb } = inferMemoryRequirement(model)
  if (!totalMemoryGb || !Number.isFinite(totalMemoryGb) || totalMemoryGb <= 0) {
    return {
      level: 'compatible',
      label: `需 ≥${minMemoryGb} GB 内存`,
      canRun: true,
      minMemoryGb,
      recommendedMemoryGb,
    }
  }
  if (totalMemoryGb < minMemoryGb) {
    return {
      level: 'insufficient',
      label: `内存不足（需 ≥${minMemoryGb} GB）`,
      canRun: false,
      minMemoryGb,
      recommendedMemoryGb,
    }
  }
  if (totalMemoryGb >= recommendedMemoryGb) {
    return {
      level: 'recommended',
      label: '本机流畅',
      canRun: true,
      minMemoryGb,
      recommendedMemoryGb,
    }
  }
  return {
    level: 'heavy',
    label: '本机可跑 · 较占内存',
    canRun: true,
    minMemoryGb,
    recommendedMemoryGb,
  }
}

export function modelDiskBytes(model: LocalModelItem): number {
  if (model.installedBytes && model.installedBytes > 0) return model.installedBytes
  if (model.totalBytes && model.totalBytes > 0) return model.totalBytes
  return Math.round(model.sizeGb * 1_000_000_000)
}

/**
 * Finds stronger runnable models for this machine that are not yet installed.
 */
export function findRunnableUpgradeModels(
  models: LocalModelItem[],
  activeByRole: ActiveModelByRole,
  totalMemoryGb?: number | null
): Array<{ model: LocalModelItem; fit: ModelHardwareFit; currentBest: LocalModelItem | null }> {
  const byRole = new Map<LocalModelItem['role'], LocalModelItem[]>()
  for (const m of models) {
    const arr = byRole.get(m.role) ?? []
    arr.push(m)
    byRole.set(m.role, arr)
  }

  const results: Array<{
    model: LocalModelItem
    fit: ModelHardwareFit
    currentBest: LocalModelItem | null
  }> = []

  for (const [role, roleModels] of byRole.entries()) {
    const installed = roleModels.filter((m) => isModelReadyStatus(m.status))
    const activeId = activeByRole[role] ?? null
    const activeModel = installed.find((m) => m.id === activeId || m.active) ?? null
    const currentBest =
      activeModel ??
      installed.slice().sort((a, b) => inferModelTier(b) - inferModelTier(a))[0] ??
      null
    const currentTier = currentBest ? inferModelTier(currentBest) : 0

    for (const candidate of roleModels) {
      if (isModelReadyStatus(candidate.status) || candidate.status === 'downloading') continue
      const fit = assessModelHardwareFit(candidate, totalMemoryGb)
      if (!fit.canRun) continue
      if (inferModelTier(candidate) > currentTier) {
        results.push({ model: candidate, fit, currentBest })
      }
    }
  }

  return results.sort((a, b) => {
    const roleDiff = ROLE_ORDER[a.model.role] - ROLE_ORDER[b.model.role]
    if (roleDiff !== 0) return roleDiff
    const fitRank = (f: HardwareFitLevel) => (f === 'recommended' ? 0 : f === 'compatible' ? 1 : 2)
    const fitDiff = fitRank(a.fit.level) - fitRank(b.fit.level)
    if (fitDiff !== 0) return fitDiff
    return inferModelTier(b.model) - inferModelTier(a.model)
  })
}

/**
 * Finds already-installed older/redundant models in the same role that can safely be
 * uninstalled because a newer/active model is already installed for that role.
 */
export function findSupersededInstalledModels(
  models: LocalModelItem[],
  activeByRole: ActiveModelByRole
): { items: SupersededModelSuggestion[]; totalReclaimBytes: number } {
  const byRole = new Map<LocalModelItem['role'], LocalModelItem[]>()
  for (const m of models) {
    if (!isModelReadyStatus(m.status)) continue
    const arr = byRole.get(m.role) ?? []
    arr.push(m)
    byRole.set(m.role, arr)
  }

  const items: SupersededModelSuggestion[] = []
  for (const [role, installed] of byRole.entries()) {
    if (installed.length < 2) continue
    const activeId = activeByRole[role] ?? null
    const primary =
      installed.find((m) => m.id === activeId || m.active) ??
      installed.slice().sort((a, b) => inferModelTier(b) - inferModelTier(a))[0]
    if (!primary) continue

    const primaryTier = inferModelTier(primary)
    for (const candidate of installed) {
      if (candidate.id === primary.id) continue
      const candTier = inferModelTier(candidate)
      const reason =
        candTier < primaryTier
          ? `已被更强的「${primary.name}」替代`
          : `同角色已有「${primary.name}」生效，可按需卸载释放空间`
      items.push({
        model: candidate,
        replacedBy: primary,
        reclaimBytes: modelDiskBytes(candidate),
        reason,
      })
    }
  }

  items.sort((a, b) => b.reclaimBytes - a.reclaimBytes)
  const totalReclaimBytes = items.reduce((sum, item) => sum + item.reclaimBytes, 0)
  return { items, totalReclaimBytes }
}

/**
 * Picks at most ONE best runnable upgrade per role for "One-Click Upgrade"
 * so we never waste disk downloading both 8B and 14B for the same role.
 * Prefers `recommended` (fluent on this machine) highest tier first, falling
 * back to `heavy` only when no fluent upgrade exists for that role.
 */
export function selectOneClickUpgradeModels(
  models: LocalModelItem[],
  activeByRole: ActiveModelByRole,
  totalMemoryGb?: number | null
): OneClickUpgradeSelection {
  const candidates = findRunnableUpgradeModels(models, activeByRole, totalMemoryGb)
  const pickedByRole = new Map<
    LocalModelItem['role'],
    { model: LocalModelItem; fit: ModelHardwareFit; currentBest: LocalModelItem | null }
  >()

  for (const item of candidates) {
    if (!pickedByRole.has(item.model.role)) {
      pickedByRole.set(item.model.role, item)
    }
  }

  const items = Array.from(pickedByRole.values()).sort(
    (a, b) => ROLE_ORDER[a.model.role] - ROLE_ORDER[b.model.role]
  )
  const totalDownloadBytes = items.reduce((sum, item) => sum + modelDiskBytes(item.model), 0)
  return { items, totalDownloadBytes }
}

/**
 * Builds the immediate post-install upgrade & old-model uninstall recommendation
 * for one or more newly installed models (e.g. after single download or one-click upgrade).
 */
export function buildPostInstallUpgradePlan(
  installedModelIds: string[],
  models: LocalModelItem[],
  activeByRole: ActiveModelByRole
): PostInstallUpgradePlan | null {
  const idSet = new Set(installedModelIds.filter(Boolean))
  if (idSet.size === 0) return null

  const installedModels = models.filter(
    (m) => idSet.has(m.id) && isModelReadyStatus(m.status)
  )
  if (installedModels.length === 0) return null

  // Pick the highest-tier newly installed model per role as the target default
  const bestNewByRole = new Map<LocalModelItem['role'], LocalModelItem>()
  for (const m of installedModels) {
    const prev = bestNewByRole.get(m.role)
    if (!prev || inferModelTier(m) > inferModelTier(prev)) {
      bestNewByRole.set(m.role, m)
    }
  }

  const switchTargets: Array<{ role: 'vlm' | 'llm' | 'asr'; modelId: string }> = []
  const oldMap = new Map<string, LocalModelItem>()

  for (const [role, newest] of bestNewByRole.entries()) {
    const sameRoleOld = models.filter(
      (m) => m.role === role && m.id !== newest.id && isModelReadyStatus(m.status)
    )
    for (const old of sameRoleOld) {
      oldMap.set(old.id, old)
    }
    const selectableRole: 'vlm' | 'llm' | 'asr' | null =
      role === 'VLM' ? 'vlm' : role === 'LLM' ? 'llm' : role === 'ASR' ? 'asr' : null
    if (selectableRole) {
      const activeId = activeByRole[role] ?? null
      const isAlreadyActive = newest.active === true || activeId === newest.id
      if (!isAlreadyActive) {
        switchTargets.push({ role: selectableRole, modelId: newest.id })
      }
    }
  }

  const oldModelsToRemove = Array.from(oldMap.values())
  if (oldModelsToRemove.length === 0 && switchTargets.length === 0) {
    return null
  }

  const reclaimBytes = oldModelsToRemove.reduce((sum, m) => sum + modelDiskBytes(m), 0)
  return {
    installedModels: Array.from(bestNewByRole.values()),
    switchTargets,
    oldModelsToRemove,
    reclaimBytes,
  }
}

/**
 * Role-based readiness matching Rust `summarize_models_with_settings`:
 * a required role is satisfied when either its base required model OR any
 * installed model in that role (e.g. upgraded 4B/8B/Turbo/Kokoro) is installed.
 */
export function computeRoleReadiness(
  models: LocalModelItem[],
  activeByRole: ActiveModelByRole
): RoleReadinessSummary {
  const requiredBase = models.filter((m) => m.required !== false)
  const missingBaseModels: LocalModelItem[] = []
  for (const base of requiredBase) {
    if (isModelReadyStatus(base.status)) continue
    const activeId = activeByRole[base.role] ?? null
    const satisfiedByActive =
      activeId !== null &&
      models.some((cand) => cand.id === activeId && isModelReadyStatus(cand.status))
    const satisfiedBySameRole = models.some(
      (cand) => cand.role === base.role && isModelReadyStatus(cand.status)
    )
    if (!satisfiedByActive && !satisfiedBySameRole) {
      missingBaseModels.push(base)
    }
  }
  return {
    readyRolesCount: Math.max(0, requiredBase.length - missingBaseModels.length),
    totalRolesCount: requiredBase.length,
    missingBaseModels,
  }
}
