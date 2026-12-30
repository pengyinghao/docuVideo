import * as React from 'react'
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Cpu,
  Download,
  FolderOpen,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import { Badge, Button, Card, Input, Progress, Switch } from '@/components/ui'
import type {
  AppInfo,
  DeviceInfo,
  ModelProgressEvent,
  ModelsDirInfo,
  ModelStatusSummary,
  SidecarHealth,
  SidecarLogEvent,
  SidecarStatusInfo,
} from '@/lib/tauriBindings'
import {
  assessModelHardwareFit,
  buildPostInstallUpgradePlan,
  computeRoleReadiness,
  findRunnableUpgradeModels,
  findSupersededInstalledModels,
  selectOneClickUpgradeModels,
} from '@/lib/modelDiscovery'
import { formatBytes } from '@/lib/tauriMappers'
import type { AppSettings, LocalModelItem } from '@/types/app'

interface LocalModelCardProps {
  settings: AppSettings
  onUpdate: (patch: Partial<AppSettings>) => void
  models: LocalModelItem[]
  modelsDirInfo?: ModelsDirInfo | null
  modelStatus?: ModelStatusSummary | null
  modelProgressMap?: Record<string, ModelProgressEvent>
  sidecarAvailable?: boolean
  modelsMessage?: string | null
  modelsLoading?: boolean
  downloadingAll?: boolean
  upgradingRecommended?: boolean
  isTauri?: boolean
  appInfo?: AppInfo | null
  deviceInfo?: DeviceInfo | null
  recentlyInstalledModelIds?: string[]
  sidecarStatus?: SidecarStatusInfo | null
  sidecarHealth?: SidecarHealth | null
  sidecarLogs?: SidecarLogEvent[]
  onRefreshModels?: () => void
  onDownloadModel?: (modelId: string) => void
  onDownloadAllMissing?: () => void
  onUpgradeRecommended?: (modelIds: string[]) => void
  onCancelModelDownload?: (modelId: string) => void
  onVerifyModel?: (modelId: string) => void
  onDeleteModel?: (modelId: string) => void
  onDeleteModelsBatch?: (modelIds: string[]) => void
  onSelectActiveModel?: (role: 'vlm' | 'llm' | 'asr', modelId: string) => void
  onSwitchAndUninstallOld?: (
    switchTargets: Array<{ role: 'vlm' | 'llm' | 'asr'; modelId: string }>,
    oldModelIds: string[]
  ) => void
  onDismissRecentlyInstalledModels?: () => void
  onOpenModelsDir?: () => void
  onChangeModelsDir?: (path: string) => Promise<boolean>
  onStartSidecar?: () => void
  onStopSidecar?: () => void
  onCheckSidecarHealth?: () => void
  onRefreshSidecarStatus?: () => void
  onNotify?: (message: string, tone?: 'success' | 'info' | 'warning' | 'error') => void
}

const ROLE_BADGE_VARIANT: Record<LocalModelItem['role'], 'info' | 'default' | 'warning' | 'neutral'> = {
  VLM: 'info',
  LLM: 'default',
  ASR: 'warning',
  TTS: 'neutral',
}

const ROLE_FILTERS: Array<{ id: 'ALL' | LocalModelItem['role']; label: string }> = [
  { id: 'ALL', label: '全部' },
  { id: 'VLM', label: 'VLM 视觉' },
  { id: 'LLM', label: 'LLM 文案' },
  { id: 'ASR', label: 'ASR 字幕' },
  { id: 'TTS', label: 'TTS 配音' },
]

export function LocalModelCard({
  settings,
  onUpdate,
  models,
  modelsDirInfo,
  modelStatus,
  modelProgressMap = {},
  sidecarAvailable = false,
  modelsMessage,
  modelsLoading = false,
  downloadingAll = false,
  upgradingRecommended = false,
  isTauri = false,
  appInfo,
  deviceInfo,
  recentlyInstalledModelIds = [],
  sidecarStatus,
  sidecarHealth,
  sidecarLogs = [],
  onRefreshModels,
  onDownloadModel,
  onDownloadAllMissing,
  onUpgradeRecommended,
  onCancelModelDownload,
  onVerifyModel,
  onDeleteModel,
  onDeleteModelsBatch,
  onSelectActiveModel,
  onSwitchAndUninstallOld,
  onDismissRecentlyInstalledModels,
  onOpenModelsDir,
  onChangeModelsDir,
  onStartSidecar,
  onStopSidecar,
  onCheckSidecarHealth,
  onRefreshSidecarStatus,
  onNotify,
}: LocalModelCardProps) {
  const [roleFilter, setRoleFilter] = React.useState<'ALL' | LocalModelItem['role']>('ALL')
  const [copiedPath, setCopiedPath] = React.useState(false)
  const [editingDir, setEditingDir] = React.useState(false)
  const [dirDraft, setDirDraft] = React.useState(modelsDirInfo?.modelsRoot ?? settings.modelsRoot ?? '')
  const [confirmDeleteId, setConfirmDeleteId] = React.useState<string | null>(null)
  const [confirmCleanupAll, setConfirmCleanupAll] = React.useState(false)
  const [cleanupDismissed, setCleanupDismissed] = React.useState(false)

  React.useEffect(() => {
    setDirDraft(modelsDirInfo?.modelsRoot ?? settings.modelsRoot ?? '')
  }, [modelsDirInfo?.modelsRoot, settings.modelsRoot])

  const effectiveRoot =
    modelsDirInfo?.modelsRoot || settings.modelsRoot || '应用数据目录/models'
  const diskFreeBytes = modelStatus?.diskFreeBytes ?? modelsDirInfo?.diskFreeBytes ?? 0
  const totalInstalledBytes =
    modelStatus?.totalInstalledBytes ?? modelsDirInfo?.totalInstalledBytes ?? 0
  const subdirs = modelsDirInfo?.subdirs?.length
    ? modelsDirInfo.subdirs
    : ['vlm', 'llm', 'asr', 'tts', 'ollama']

  const activeByRole = React.useMemo(
    () => ({
      VLM: modelStatus?.activeVlmModelId || settings.activeVlmModelId || 'qwen3-vl-2b',
      LLM: modelStatus?.activeLlmModelId || settings.activeLlmModelId || 'qwen3-1.7b',
      ASR: modelStatus?.activeAsrModelId || settings.activeAsrModelId || 'faster-whisper-small',
    }),
    [
      modelStatus?.activeVlmModelId,
      modelStatus?.activeLlmModelId,
      modelStatus?.activeAsrModelId,
      settings.activeVlmModelId,
      settings.activeLlmModelId,
      settings.activeAsrModelId,
    ]
  )

  const roleReadiness = React.useMemo(
    () => computeRoleReadiness(models, activeByRole),
    [models, activeByRole]
  )
  const requiredInstalled = roleReadiness.readyRolesCount
  const requiredTotalCount = roleReadiness.totalRolesCount
  const missingRequired = roleReadiness.missingBaseModels

  const totalMemoryGb = deviceInfo?.totalMemoryGb ?? null
  const runnableUpgrades = React.useMemo(
    () => findRunnableUpgradeModels(models, activeByRole, totalMemoryGb),
    [models, activeByRole, totalMemoryGb]
  )
  const oneClickSelection = React.useMemo(
    () => selectOneClickUpgradeModels(models, activeByRole, totalMemoryGb),
    [models, activeByRole, totalMemoryGb]
  )
  const supersededSummary = React.useMemo(
    () => findSupersededInstalledModels(models, activeByRole),
    [models, activeByRole]
  )
  const postInstallPlan = React.useMemo(
    () => buildPostInstallUpgradePlan(recentlyInstalledModelIds, models, activeByRole),
    [recentlyInstalledModelIds, models, activeByRole]
  )

  const filteredModels = React.useMemo(
    () => (roleFilter === 'ALL' ? models : models.filter((m) => m.role === roleFilter)),
    [models, roleFilter]
  )
  const filteredRequired = React.useMemo(
    () => filteredModels.filter((m) => m.required !== false),
    [filteredModels]
  )
  const filteredDiscovered = React.useMemo(
    () => filteredModels.filter((m) => m.required === false && m.discovered),
    [filteredModels]
  )
  const filteredOptional = React.useMemo(
    () => filteredModels.filter((m) => m.required === false && !m.discovered),
    [filteredModels]
  )

  const fallbackNotices = modelStatus?.fallbackNotices ?? []
  const getActiveIdForRole = (role: LocalModelItem['role']): string | null => {
    if (role === 'VLM') return activeByRole.VLM
    if (role === 'LLM') return activeByRole.LLM
    if (role === 'ASR') return activeByRole.ASR
    return null
  }

  const activeDownloadCount = models.filter(
    (m) => m.status === 'downloading' || m.status === 'verifying' || m.status === 'deleting'
  ).length

  const isSidecarRunning = sidecarStatus
    ? sidecarStatus.state === 'running'
    : settings.localServiceRunning
  const sidecarStateLabel = sidecarStatus
    ? sidecarStatus.state === 'running'
      ? `运行中${sidecarStatus.pid ? ` (PID ${sidecarStatus.pid})` : ''}`
      : sidecarStatus.state === 'exited'
        ? `已退出${sidecarStatus.lastExitCode !== null ? ` (${sidecarStatus.lastExitCode})` : ''}`
        : '已停止'
    : settings.localServiceRunning
      ? '运行中'
      : '已停止'

  const handleCopyPath = async () => {
    try {
      await navigator.clipboard.writeText(effectiveRoot)
      setCopiedPath(true)
      onNotify?.('已复制模型根目录路径')
      window.setTimeout(() => setCopiedPath(false), 1800)
    } catch {
      onNotify?.('复制路径失败，请手动选中复制', 'warning')
    }
  }

  const handleSaveDir = async () => {
    const trimmed = dirDraft.trim()
    if (!trimmed || !onChangeModelsDir) return
    const ok = await onChangeModelsDir(trimmed)
    if (ok) setEditingDir(false)
  }

  const overallRequiredPct =
    requiredTotalCount > 0
      ? Math.round((requiredInstalled / requiredTotalCount) * 100)
      : 100

  return (
    <Card className="space-y-4 p-5 lg:col-span-2">
      {/* Header row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#ddf3ec] text-[#0e9f8a]">
            <Cpu className="h-5 w-5" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-[#173342]">模型与推理（本机统一目录）</h2>
              {!isTauri && (
                <Badge variant="warning" className="px-2 py-0 text-[10px]">
                  演示数据（浏览器预览）
                </Badge>
              )}
              <Badge
                variant={missingRequired.length === 0 ? 'default' : 'warning'}
                className="px-2 py-0 text-[10px] tabular-nums"
              >
                必需角色 {requiredInstalled}/{requiredTotalCount} 已就绪
              </Badge>
            </div>
            <p className="mt-0.5 text-xs text-[#617981]">
              设备：{settings.deviceProfile} · 所有模型权重与 Ollama 缓存统一存放于同一根目录
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex items-center gap-2 rounded-full border border-[#d6ebe2] bg-[#f4fbf8] px-3 py-1.5 text-xs">
            <Server className="h-3.5 w-3.5 text-[#0e9f8a]" />
            <span className="font-medium text-[#173342]">
              本地推理服务 {sidecarStateLabel}
            </span>
            <span className="font-mono text-[11px] text-[#617981]">
              :{settings.localServicePort}
            </span>
            <Switch
              checked={isSidecarRunning}
              onCheckedChange={(checked) => {
                if (isTauri) {
                  if (checked) onStartSidecar?.()
                  else onStopSidecar?.()
                } else {
                  onUpdate({ localServiceRunning: Boolean(checked) })
                }
              }}
              aria-label="切换本地推理服务"
            />
          </div>

          <div className="inline-flex items-center gap-2 rounded-full border border-[#e3ece8] bg-white px-3 py-1.5 text-xs">
            <Cloud className="h-3.5 w-3.5 text-[#7a929e]" />
            <span className="font-medium text-[#46616e]">云端 API（可选，默认关闭）</span>
            <Switch
              checked={settings.cloudApiEnabled}
              onCheckedChange={(checked) => onUpdate({ cloudApiEnabled: Boolean(checked) })}
              aria-label="开启可选云端 API"
            />
          </div>
        </div>
      </div>

      {/* Unified model directory bar */}
      <div className="space-y-2.5 rounded-2xl border border-[#dfede7] bg-[#f7fcfa] p-3.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <HardDrive className="h-4 w-4 shrink-0 text-[#0e9f8a]" />
            <span className="shrink-0 font-semibold text-[#173342]">模型根目录：</span>
            {editingDir ? (
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Input
                  value={dirDraft}
                  onChange={(e) => setDirDraft(e.target.value)}
                  className="h-[32px] flex-1 font-mono text-[12.5px]"
                  placeholder="输入可写的绝对路径，例如 ~/Movies/docuVideo-models"
                />
                <Button size="sm" className="px-3" onClick={() => void handleSaveDir()}>
                  保存
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="px-3"
                  onClick={() => {
                    setEditingDir(false)
                    setDirDraft(effectiveRoot)
                  }}
                >
                  取消
                </Button>
              </div>
            ) : (
              <code className="min-w-0 truncate rounded bg-white px-2 py-0.5 font-mono text-[11px] text-[#355361] ring-1 ring-[#e0efe8]">
                {effectiveRoot}
              </code>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {!editingDir && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  className="px-3"
                  onClick={() => void handleCopyPath()}
                >
                  {copiedPath ? <Check className="h-3 w-3 text-[#0e9f8a]" /> : <Copy className="h-3 w-3" />}
                  {copiedPath ? '已复制' : '复制'}
                </Button>
                {isTauri && onChangeModelsDir && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="px-3"
                    onClick={() => setEditingDir(true)}
                  >
                    更改目录
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  className="px-3"
                  onClick={() => {
                    if (isTauri) {
                      onOpenModelsDir?.()
                    } else {
                      onNotify?.('浏览器预览模式无法打开本地文件夹', 'info')
                    }
                  }}
                >
                  <FolderOpen className="h-3 w-3" />
                  打开模型目录
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="px-3"
                  disabled={modelsLoading}
                  onClick={onRefreshModels}
                  aria-label="刷新模型状态"
                >
                  <RefreshCw className={`h-3 w-3 ${modelsLoading ? 'animate-spin' : ''}`} />
                </Button>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#617981] tabular-nums">
          <div className="flex flex-wrap items-center gap-3">
            <span>子目录：{subdirs.map((s) => `${s}/`).join(' · ')}</span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span>
              已占用：
              <strong className="text-[#173342]">
                {totalInstalledBytes > 0
                  ? formatBytes(totalInstalledBytes)
                  : `${settings.modelCacheGb.toFixed(1)} GB`}
              </strong>
            </span>
            {diskFreeBytes > 0 && (
              <span>
                磁盘可用：<strong className="text-[#0e9f8a]">{formatBytes(diskFreeBytes)}</strong>
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Missing required models prominent callout */}
      {missingRequired.length > 0 && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#f2d69f] bg-[#fffaf0] px-4 py-3 text-xs text-[#7c4d03]"
        >
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex items-center gap-2 font-bold text-[#7c4d03]">
              <AlertTriangle className="h-4 w-4 shrink-0 text-[#c97e0a]" />
              <span>
                还缺 {missingRequired.length} 个必需模型，无法开始画面分析、文案生成、配音与导出等 AI 功能
              </span>
            </div>
            <div className="text-[11px] text-[#8f6015]">
              缺失：{missingRequired.map((m) => m.name).join('、')}
            </div>
            <Progress value={overallRequiredPct} trackClassName="h-1.5 bg-[#f7e7c5]" />
          </div>
          <Button
            size="sm"
            disabled={downloadingAll || activeDownloadCount > 0}
            onClick={onDownloadAllMissing}
            className="shrink-0"
          >
            {downloadingAll ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                队列下载中...
              </>
            ) : (
              <>
                <Download className="h-3.5 w-3.5" />
                下载必需模型 ({missingRequired.length})
              </>
            )}
          </Button>
        </div>
      )}

      {/* Sidecar unavailable hint when scanning locally */}
      {isTauri && !sidecarAvailable && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#d7e6f0] bg-[#f4f9fc] px-3.5 py-2.5 text-xs text-[#365568]">
          <span>
            {modelsMessage || '本地推理服务未启动，当前显示目录扫描状态。启动后可查看完整清单并下载模型。'}
          </span>
          <Button
            size="sm"
            variant="secondary"
            className="px-3"
            onClick={() => {
              onStartSidecar?.()
              window.setTimeout(() => onRefreshModels?.(), 1500)
            }}
          >
            <Play className="h-3 w-3" />
            启动并检查
          </Button>
        </div>
      )}

      {/* Fallback notice when an optional selected model is not installed */}
      {fallbackNotices.length > 0 && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl border border-[#c9e0f5] bg-[#f2f8fe] px-3.5 py-2.5 text-xs text-[#23527c]"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#2d7ff9]" />
          <div className="space-y-0.5">
            {fallbackNotices.map((notice) => (
              <div key={notice}>{notice}</div>
            ))}
          </div>
        </div>
      )}

      {/* Post-install immediate upgrade & old-model uninstall recommendation */}
      {postInstallPlan && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#9fdac8] bg-[#edfbf5] px-4 py-3 text-xs text-[#104c41]"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2 font-bold text-[#0c5a4d]">
              <Sparkles className="h-4 w-4 shrink-0 text-[#0e9f8a]" />
              <span>
                新模型「{postInstallPlan.installedModels.map((m) => m.name).join('、')}」已安装完成
                {postInstallPlan.reclaimBytes > 0
                  ? `，推荐卸载旧模型释放 ${formatBytes(postInstallPlan.reclaimBytes)}`
                  : '，推荐立即设为默认启用'}
              </span>
            </div>
            {postInstallPlan.oldModelsToRemove.length > 0 && (
              <div className="text-[11px] text-[#2c665b]">
                同角色已安装的旧模型：{postInstallPlan.oldModelsToRemove.map((m) => m.name).join('、')}
              </div>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              onClick={() =>
                onSwitchAndUninstallOld?.(
                  postInstallPlan.switchTargets,
                  postInstallPlan.oldModelsToRemove.map((m) => m.id)
                )
              }
            >
              <Trash2 className="h-3.5 w-3.5" />
              {postInstallPlan.switchTargets.length > 0 && postInstallPlan.oldModelsToRemove.length > 0
                ? `一键设为默认并卸载旧模型（释放 ${formatBytes(postInstallPlan.reclaimBytes)}）`
                : postInstallPlan.oldModelsToRemove.length > 0
                  ? `卸载旧模型（释放 ${formatBytes(postInstallPlan.reclaimBytes)}）`
                  : '一键设为默认'}
            </Button>
            {postInstallPlan.switchTargets.length > 0 && postInstallPlan.oldModelsToRemove.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => onSwitchAndUninstallOld?.(postInstallPlan.switchTargets, [])}
              >
                仅设为默认
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={onDismissRecentlyInstalledModels}
            >
              暂不处理
            </Button>
          </div>
        </div>
      )}

      {/* Auto-discovered stronger runnable models matched to this machine's RAM */}
      {runnableUpgrades.length > 0 && (
        <div className="space-y-2.5 rounded-2xl border border-[#cce8df] bg-[#f4fcf9] p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#0e9f8a]" />
              <span className="font-bold text-[#173342]">
                已按本机硬件自动发现 {runnableUpgrades.length} 个更强可运行模型
              </span>
              {totalMemoryGb ? (
                <Badge variant="info" className="px-2 py-0 text-[10px] tabular-nums">
                  {deviceInfo?.cpuBrand ? `${deviceInfo.cpuBrand} · ` : ''}
                  {totalMemoryGb} GB 内存适配
                </Badge>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {oneClickSelection.items.length > 0 && (
                <Button
                  size="sm"
                  disabled={upgradingRecommended || activeDownloadCount > 0}
                  title={`将依次下载并校验：${oneClickSelection.items.map((i) => i.model.name).join('、')}（每角色自动精选本机最流畅的高配版）`}
                  onClick={() =>
                    onUpgradeRecommended?.(oneClickSelection.items.map((i) => i.model.id))
                  }
                >
                  {upgradingRecommended ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  {upgradingRecommended
                    ? '正在加入升级队列…'
                    : `一键升级（${oneClickSelection.items.length} 个 · ${formatBytes(oneClickSelection.totalDownloadBytes)}）`}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="px-2.5 text-[#3b636e]"
                disabled={modelsLoading}
                onClick={onRefreshModels}
              >
                <RefreshCw className={`h-3 w-3 ${modelsLoading ? 'animate-spin' : ''}`} />
                重新扫描
              </Button>
            </div>
          </div>
          <p className="text-[11px] text-[#55727d]">
            根据当前统一内存自动筛选出比在用版本更强的开源模型（同时支持自动扫描本机 Ollama 已拉取的自定义模型）；安装后将自动推荐卸载同角色旧版本释放空间。
          </p>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
            {runnableUpgrades.slice(0, 3).map(({ model, fit, currentBest }) => (
              <div
                key={`upgrade-${model.id}`}
                className="flex flex-col justify-between gap-2 rounded-xl border border-[#d7ede5] bg-white px-3 py-2.5"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant={ROLE_BADGE_VARIANT[model.role]} className="px-1.5 py-0 text-[10px]">
                      {model.role}
                    </Badge>
                    <span className="font-semibold text-[#173342]">{model.name}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    <Badge
                      variant={fit.level === 'recommended' ? 'default' : 'warning'}
                      className="px-1.5 py-0 text-[10px]"
                    >
                      {fit.label}
                    </Badge>
                    <span className="text-[#617981] tabular-nums">
                      {model.totalBytes ? formatBytes(model.totalBytes) : `${model.sizeGb.toFixed(1)} GB`}
                    </span>
                  </div>
                  {currentBest && (
                    <div className="text-[10px] text-[#6d8591]">
                      强于当前：{currentBest.name}
                    </div>
                  )}
                </div>
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    variant="secondary"
                    className="px-3"
                    disabled={activeDownloadCount > 0}
                    onClick={() => onDownloadModel?.(model.id)}
                  >
                    <Download className="h-3 w-3" />
                    下载升级
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Persistent superseded old-model cleanup recommendation */}
      {!cleanupDismissed && supersededSummary.items.length > 0 && (
        <div className="space-y-2.5 rounded-2xl border border-[#eeddb8] bg-[#fffcf4] p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <HardDrive className="h-4 w-4 text-[#c97e0a]" />
              <span className="font-bold text-[#6c4507]">
                检测到 {supersededSummary.items.length} 个已被替代的旧模型，推荐卸载以释放{' '}
                {formatBytes(supersededSummary.totalReclaimBytes)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {confirmCleanupAll ? (
                <>
                  <Button
                    size="sm"
                    variant="destructive"
                    className="px-3"
                    onClick={() => {
                      setConfirmCleanupAll(false)
                      onDeleteModelsBatch?.(supersededSummary.items.map((i) => i.model.id))
                    }}
                  >
                    确认卸载全部 ({supersededSummary.items.length})
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="px-2.5"
                    onClick={() => setConfirmCleanupAll(false)}
                  >
                    取消
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    className="border-[#e3c384] bg-white px-3 text-[#7c4d03] hover:bg-[#fff6e2]"
                    onClick={() => setConfirmCleanupAll(true)}
                  >
                    <Trash2 className="h-3 w-3" />
                    一键卸载旧模型
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="px-2 text-[#8a6d3b]"
                    onClick={() => setCleanupDismissed(true)}
                  >
                    忽略
                  </Button>
                </>
              )}
            </div>
          </div>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {supersededSummary.items.map((item) => (
              <div
                key={`old-${item.model.id}`}
                className="flex items-center justify-between gap-2 rounded-xl border border-[#f2e4c7] bg-white px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <Badge variant={ROLE_BADGE_VARIANT[item.model.role]} className="px-1.5 py-0 text-[10px]">
                      {item.model.role}
                    </Badge>
                    <span className="truncate font-semibold text-[#173342]">{item.model.name}</span>
                    <span className="shrink-0 text-[11px] font-medium text-[#8f6015] tabular-nums">
                      {formatBytes(item.reclaimBytes)}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate text-[10px] text-[#7a643d]">{item.reason}</div>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  className="shrink-0 px-2.5 text-[#a04133] hover:bg-[#fff1ef] hover:text-[#b33838]"
                  onClick={() => onDeleteModel?.(item.model.id)}
                >
                  <Trash2 className="h-3 w-3" />
                  卸载
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Role filter pills */}
      <div className="flex flex-wrap items-center gap-1.5">
        {ROLE_FILTERS.map((f) => {
          const active = roleFilter === f.id
          const count =
            f.id === 'ALL' ? models.length : models.filter((m) => m.role === f.id).length
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => setRoleFilter(f.id)}
              className={`inline-flex h-[30px] cursor-pointer items-center gap-1 rounded-full px-3 text-[12px] font-medium transition-colors ${
                active
                  ? 'bg-[#0e9f8a] text-white'
                  : 'bg-[#f1f8f5] text-[#46616e] hover:bg-[#e1f2eb]'
              }`}
            >
              <span>{f.label}</span>
              <span className={`tabular-nums text-[10px] ${active ? 'text-white/85' : 'text-[#7a929e]'}`}>
                {count}
              </span>
            </button>
          )
        })}
      </div>

      {/* Model list grouped: Required vs Optional */}
      {(() => {
        const renderModelCard = (model: LocalModelItem) => {
          const liveEvt = modelProgressMap[model.id]
          const status = liveEvt?.status ?? model.status
          const progress = Math.max(
            0,
            Math.min(100, liveEvt?.progress ?? model.progress ?? (status === 'installed' || status === 'ready' ? 100 : 0))
          )
          const stageMsg = liveEvt?.message || model.stage
          const errorMsg = liveEvt?.error || model.errorMessage

          const isInstalled = status === 'installed' || status === 'ready'
          const isDownloading = status === 'downloading'
          const isVerifying = status === 'verifying'
          const isDeleting = status === 'deleting'
          const isBusy = isDownloading || isVerifying || isDeleting
          const isPartial = status === 'partial'
          const isInvalid = status === 'invalid' || status === 'failed'
          const isConfirmingDelete = confirmDeleteId === model.id
          const selectableRole =
            model.role === 'VLM'
              ? 'vlm'
              : model.role === 'LLM'
                ? 'llm'
                : model.role === 'ASR'
                  ? 'asr'
                  : null
          const isActiveModel = Boolean(
            selectableRole && (model.active || getActiveIdForRole(model.role) === model.id)
          )

          const fit = assessModelHardwareFit(model, totalMemoryGb)
          const displayTotal =
            model.totalBytes && model.totalBytes > 0
              ? formatBytes(model.totalBytes)
              : `${model.sizeGb.toFixed(1)} GB`
          const displayInstalled =
            model.installedBytes && model.installedBytes > 0
              ? formatBytes(model.installedBytes)
              : isInstalled
                ? displayTotal
                : '0 B'

          return (
            <div
              key={model.id}
              className={`flex flex-col justify-between gap-2.5 rounded-2xl border p-3.5 transition-colors ${
                isActiveModel && isInstalled
                  ? 'border-[#0e9f8a] bg-[#f4fcf9] ring-1 ring-[#0e9f8a]/25'
                  : isInstalled
                    ? 'border-[#d6ebe2] bg-[#fafefd]'
                    : isInvalid
                      ? 'border-[#f1c4c4] bg-[#fffafa]'
                      : isDownloading
                        ? 'border-[#9ad8cc] bg-[#f2fbf8]'
                        : 'border-[#e7ecea] bg-white'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant={ROLE_BADGE_VARIANT[model.role]} className="px-2 py-0 text-[10px]">
                      {model.role}
                    </Badge>
                    <span className="text-sm font-bold text-[#173342]">{model.name}</span>
                    {model.required !== false ? (
                      <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                        必需
                      </Badge>
                    ) : model.discovered ? (
                      <Badge variant="info" className="px-1.5 py-0 text-[10px]">
                        本机自动发现
                      </Badge>
                    ) : (
                      <Badge variant="neutral" className="px-1.5 py-0 text-[10px]">
                        可选
                      </Badge>
                    )}
                    {isActiveModel && (
                      <Badge variant="default" className="px-1.5 py-0 text-[10px]">
                        当前默认
                      </Badge>
                    )}
                    {totalMemoryGb ? (
                      <Badge
                        variant={
                          fit.level === 'insufficient'
                            ? 'danger'
                            : fit.level === 'heavy'
                              ? 'warning'
                              : 'neutral'
                        }
                        className="px-1.5 py-0 text-[10px]"
                      >
                        {fit.label}
                      </Badge>
                    ) : null}
                    <Badge variant="neutral" className="px-1.5 py-0 text-[10px]">
                      {model.quantization}
                    </Badge>
                  </div>
                  <p className="text-xs leading-relaxed text-[#617981]">{model.purpose}</p>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[#6d8591] tabular-nums">
                    <span>大小：{displayTotal}</span>
                    <span>已占：{displayInstalled}</span>
                    {model.ollamaModel && (
                      <span className="font-mono text-[10px] text-[#4c6f7e]">
                        {model.ollamaModel}
                      </span>
                    )}
                  </div>
                  {(model.source || model.license) && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-[#7a929e]">
                      {model.source && <span className="truncate">来源：{model.source}</span>}
                      {model.license && <span>许可：{model.license}</span>}
                    </div>
                  )}
                </div>

                {/* Status badge */}
                <div className="shrink-0">
                  {isInstalled && (
                    <Badge variant="default" className="gap-1 text-[10px]">
                      <CheckCircle2 className="h-3 w-3" />
                      已安装
                    </Badge>
                  )}
                  {isDownloading && (
                    <Badge variant="info" className="gap-1 text-[10px] tabular-nums">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      下载中 {progress}%
                    </Badge>
                  )}
                  {isVerifying && (
                    <Badge variant="info" className="gap-1 text-[10px]">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      校验中
                    </Badge>
                  )}
                  {isDeleting && (
                    <Badge variant="neutral" className="gap-1 text-[10px]">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      删除中
                    </Badge>
                  )}
                  {isPartial && (
                    <Badge variant="warning" className="text-[10px]">
                      文件残缺
                    </Badge>
                  )}
                  {isInvalid && (
                    <Badge variant="danger" className="text-[10px]">
                      {status === 'invalid' ? '校验失败' : '下载失败'}
                    </Badge>
                  )}
                  {(status === 'missing' || status === 'cancelled') && (
                    <Badge variant="warning" className="text-[10px]">
                      {status === 'cancelled' ? '已取消' : '未安装'}
                    </Badge>
                  )}
                </div>
              </div>

              {/* Active progress bar */}
              {isBusy && (
                <div className="space-y-1">
                  <Progress value={progress} trackClassName="h-1.5" />
                  <div className="flex items-center justify-between text-[10px] text-[#46616e] tabular-nums">
                    <span className="truncate">{stageMsg || '正在处理…'}</span>
                    <span>{progress}%</span>
                  </div>
                </div>
              )}

              {/* Failure reason */}
              {!isBusy && errorMsg && (
                <div className="rounded-lg bg-[#fff2f2] px-2.5 py-1.5 text-[11px] text-[#b33838]">
                  失败原因：{errorMsg}
                </div>
              )}

              {/* Action buttons */}
              <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-[#eef5f2] pt-2">
                {isDownloading ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="px-3"
                    onClick={() => onCancelModelDownload?.(model.id)}
                  >
                    <X className="h-3 w-3" />
                    取消下载
                  </Button>
                ) : isInstalled ? (
                  <>
                    {selectableRole && !isActiveModel && onSelectActiveModel && (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="px-3"
                        disabled={isBusy}
                        onClick={() => onSelectActiveModel(selectableRole, model.id)}
                      >
                        <Check className="h-3 w-3" />
                        设为默认
                      </Button>
                    )}
                    {!model.discovered && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="px-3"
                        disabled={isBusy}
                        onClick={() => onVerifyModel?.(model.id)}
                      >
                        <ShieldCheck className="h-3 w-3" />
                        校验
                      </Button>
                    )}
                    {isActiveModel ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="px-3 text-[#9aaeb7]"
                        disabled
                        title="当前正被设为默认在用模型，请先切换到其他已安装模型后再删除"
                      >
                        <Trash2 className="h-3 w-3" />
                        使用中
                      </Button>
                    ) : isConfirmingDelete ? (
                      <div className="inline-flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="destructive"
                          className="px-3"
                          onClick={() => {
                            setConfirmDeleteId(null)
                            onDeleteModel?.(model.id)
                          }}
                        >
                          确认删除
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="px-3"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          取消
                        </Button>
                      </div>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-[#7a929e] hover:text-[#cc3d3d]"
                        disabled={isBusy}
                        onClick={() => setConfirmDeleteId(model.id)}
                      >
                        <Trash2 className="h-3 w-3" />
                        删除
                      </Button>
                    )}
                  </>
                ) : (
                  <>
                    {(isPartial || isInvalid) && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="px-3"
                        disabled={isBusy}
                        onClick={() => onVerifyModel?.(model.id)}
                      >
                        <ShieldCheck className="h-3 w-3" />
                        重新校验
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      className="px-3"
                      disabled={isBusy}
                      onClick={() => onDownloadModel?.(model.id)}
                    >
                      <Download className="h-3 w-3" />
                      {isInvalid || status === 'cancelled' || isPartial ? '重试下载' : '下载'}
                    </Button>
                  </>
                )}
              </div>
            </div>
          )
        }

        return (
          <div className="space-y-4">
            {filteredRequired.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#173342]">
                  <span>必需模型</span>
                  <span className="text-[11px] font-normal text-[#617981]">
                    缺失会阻塞对应 AI 功能
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {filteredRequired.map(renderModelCard)}
                </div>
              </div>
            )}
            {filteredDiscovered.length > 0 && (
              <div className="space-y-2 border-t border-[#ebf3ef] pt-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#173342]">
                  <span>本机 Ollama 自动发现模型</span>
                  <Badge variant="info" className="px-1.5 py-0 text-[10px]">
                    自动扫描
                  </Badge>
                  <span className="text-[11px] font-normal text-[#617981]">
                    从本机 Ollama 自动识别视觉/文本能力，可直接「设为默认」使用
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {filteredDiscovered.map(renderModelCard)}
                </div>
              </div>
            )}
            {filteredOptional.length > 0 && (
              <div className="space-y-2 border-t border-[#ebf3ef] pt-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#173342]">
                  <span>可选增强模型</span>
                  <Badge variant="neutral" className="px-1.5 py-0 text-[10px]">
                    非必需
                  </Badge>
                  <span className="text-[11px] font-normal text-[#617981]">
                    缺失不阻塞使用；已按本机内存标注流畅度，安装后推荐卸载旧版本释放空间
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {filteredOptional.map(renderModelCard)}
                </div>
              </div>
            )}
          </div>
        )
      })()}

      {/* Sidecar supervision controls (Tauri mode) */}
      {isTauri && (
        <div className="space-y-2.5 rounded-2xl border border-[#dfede7] bg-[#f7fcfa] p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={isSidecarRunning ? 'default' : 'neutral'} className="text-[10px]">
                Python Sidecar：{sidecarStateLabel}
              </Badge>
              {sidecarHealth?.healthy && (
                <Badge variant="info" className="text-[10px] tabular-nums">
                  引擎健康 · {sidecarHealth.latencyMs}ms
                </Badge>
              )}
              {sidecarHealth?.ollama && (
                <Badge
                  variant={sidecarHealth.ollama.healthy ? 'default' : 'warning'}
                  className="text-[10px] tabular-nums"
                  title={`${sidecarHealth.ollama.endpoint} · ${sidecarHealth.ollama.message}`}
                >
                  Ollama：{sidecarHealth.ollama.healthy ? `在线 ${sidecarHealth.ollama.latencyMs}ms` : '未就绪'}
                </Badge>
              )}
              {sidecarHealth?.bridge && (
                <Badge
                  variant={sidecarHealth.bridge.healthy ? 'default' : 'warning'}
                  className="text-[10px] tabular-nums"
                  title={`${sidecarHealth.bridge.endpoint} · ${sidecarHealth.bridge.message}`}
                >
                  推理桥：{sidecarHealth.bridge.healthy ? `在线 ${sidecarHealth.bridge.latencyMs}ms` : '未就绪'}
                </Badge>
              )}
              {sidecarStatus && !sidecarStatus.binaryPath && sidecarStatus.state === 'stopped' && (
                <span className="text-[11px] text-[#7a929e]">
                  未探测到 sidecar 二进制（启动时将尝试查找）
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant="secondary"
                className="px-3"
                onClick={onStartSidecar}
              >
                <Play className="h-3 w-3" />
                启动
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="px-3"
                onClick={onStopSidecar}
              >
                <Square className="h-3 w-3" />
                停止
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="px-3"
                onClick={onCheckSidecarHealth}
              >
                <Activity className="h-3 w-3" />
                健康检查
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="px-3"
                onClick={onRefreshSidecarStatus}
                aria-label="刷新 sidecar 状态"
              >
                <RefreshCw className="h-3 w-3" />
              </Button>
            </div>
          </div>

          {(sidecarHealth?.ollama || sidecarHealth?.bridge) && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {sidecarHealth.ollama && (
                <div className="rounded-xl border border-[#e3efe9] bg-white px-3 py-2 text-[11px]">
                  <div className="flex items-center justify-between gap-2 font-semibold text-[#173342]">
                    <span>Ollama 服务</span>
                    <span className={sidecarHealth.ollama.healthy ? 'text-[#0b6b5c]' : 'text-[#b45309]'}>
                      {sidecarHealth.ollama.healthy ? '可达' : '不可用'}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[10px] text-[#617981]">
                    {sidecarHealth.ollama.endpoint}
                  </div>
                  <div className="mt-0.5 text-[10px] text-[#5a7280]">{sidecarHealth.ollama.message}</div>
                </div>
              )}
              {sidecarHealth.bridge && (
                <div className="rounded-xl border border-[#e3efe9] bg-white px-3 py-2 text-[11px]">
                  <div className="flex items-center justify-between gap-2 font-semibold text-[#173342]">
                    <span>推理桥 (bridge)</span>
                    <span className={sidecarHealth.bridge.healthy ? 'text-[#0b6b5c]' : 'text-[#b45309]'}>
                      {sidecarHealth.bridge.healthy ? '可达' : '不可用'}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[10px] text-[#617981]">
                    {sidecarHealth.bridge.endpoint}
                  </div>
                  <div className="mt-0.5 text-[10px] text-[#5a7280]">{sidecarHealth.bridge.message}</div>
                </div>
              )}
            </div>
          )}

          {appInfo && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[10px] text-[#617981]">
              <span>SQLite Schema v{appInfo.schemaVersion}</span>
              <span className="truncate">DB：{appInfo.dbPath}</span>
            </div>
          )}

          {sidecarLogs.length > 0 && (
            <div className="max-h-28 overflow-y-auto rounded-xl bg-[#0d1c24] p-2.5 font-mono text-[10px] leading-relaxed text-[#cfe7df]">
              {sidecarLogs.slice(-20).map((entry, idx) => (
                <div
                  key={`${entry.timestamp}-${idx}`}
                  className={entry.stream === 'stderr' ? 'text-[#f8b4b4]' : undefined}
                >
                  [{entry.name}/{entry.stream}] {entry.line}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Card>
  )
}
