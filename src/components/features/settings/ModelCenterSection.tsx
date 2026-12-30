import * as React from 'react'
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  FolderOpen,
  Globe,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Input,
  Progress,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@/components/ui'
import { ModelComparePanel } from './ModelComparePanel'
import { ModelOnlineDiscoveryPanel } from './ModelOnlineDiscoveryPanel'
import {
  assessModelHardwareFit,
  buildPostInstallUpgradePlan,
  computeRoleReadiness,
  findRunnableUpgradeModels,
  findSupersededInstalledModels,
  isModelReadyStatus,
  modelDiskBytes,
} from '@/lib/modelDiscovery'
import type {
  DeviceInfo,
  ModelCompareResult,
  ModelProgressEvent,
  ModelsDirInfo,
  ModelStatusSummary,
  OnlineModelsResponse,
} from '@/lib/tauriBindings'
import { formatBytes } from '@/lib/tauriMappers'
import type { AppSettings, LocalModelItem } from '@/types/app'

interface ReferenceVideoOption {
  id: string
  title: string
  filePath: string
}

interface ModelCenterSectionProps {
  settings: AppSettings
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
  deviceInfo?: DeviceInfo | null
  referenceVideos?: ReferenceVideoOption[]
  recentlyInstalledModelIds?: string[]
  onlineModels?: OnlineModelsResponse | null
  onlineLoading?: boolean
  pullingTag?: string | null
  comparing?: boolean
  compareResult?: ModelCompareResult | null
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
  onFetchOnlineModels?: (params?: { role?: string; query?: string }) => void | Promise<void>
  onPullOllamaModel?: (tag: string) => void | Promise<void>
  onCompareModels?: (params: {
    role: 'vlm' | 'llm'
    modelA: string
    modelB: string
    samplePath?: string | null
    sampleText?: string | null
  }) => void | Promise<void>
  onOpenModelsDir?: () => void
  onChangeModelsDir?: (path: string) => Promise<boolean>
  onOpenExternalUrl?: (url: string) => void | Promise<void>
  onStartSidecar?: () => void
  onNotify?: (message: string, tone?: 'success' | 'info' | 'warning' | 'error') => void
}

const ROLE_BADGE_VARIANT: Record<LocalModelItem['role'], 'info' | 'default' | 'warning' | 'neutral'> = {
  VLM: 'info',
  LLM: 'default',
  ASR: 'warning',
  TTS: 'neutral',
}

const ROLE_TITLES: Record<LocalModelItem['role'], string> = {
  VLM: '画面理解',
  LLM: '文案润色',
  ASR: '语音识别',
  TTS: '语音合成',
}

const ROLE_FILTERS: Array<{ id: 'ALL' | LocalModelItem['role']; label: string }> = [
  { id: 'ALL', label: '全部' },
  { id: 'VLM', label: 'VLM 视觉' },
  { id: 'LLM', label: 'LLM 文案' },
  { id: 'ASR', label: 'ASR 字幕' },
  { id: 'TTS', label: 'TTS 配音' },
]

export function ModelCenterSection({
  settings,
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
  deviceInfo,
  referenceVideos = [],
  recentlyInstalledModelIds = [],
  onlineModels = null,
  onlineLoading = false,
  pullingTag = null,
  comparing = false,
  compareResult = null,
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
  onFetchOnlineModels,
  onPullOllamaModel,
  onCompareModels,
  onOpenModelsDir,
  onChangeModelsDir,
  onOpenExternalUrl,
  onStartSidecar,
  onNotify,
}: ModelCenterSectionProps) {
  const [subTab, setSubTab] = React.useState<'installed' | 'discover' | 'storage'>('installed')
  const [roleFilter, setRoleFilter] = React.useState<'ALL' | LocalModelItem['role']>('ALL')
  const [copiedPath, setCopiedPath] = React.useState(false)
  const [editingDir, setEditingDir] = React.useState(false)
  const [dirDraft, setDirDraft] = React.useState(modelsDirInfo?.modelsRoot ?? settings.modelsRoot ?? '')
  const [confirmDeleteId, setConfirmDeleteId] = React.useState<string | null>(null)
  const [confirmCleanupAll, setConfirmCleanupAll] = React.useState(false)
  const fetchedOnlineOnceRef = React.useRef(false)

  React.useEffect(() => {
    setDirDraft(modelsDirInfo?.modelsRoot ?? settings.modelsRoot ?? '')
  }, [modelsDirInfo?.modelsRoot, settings.modelsRoot])

  React.useEffect(() => {
    if (subTab === 'discover' && !onlineModels && !onlineLoading && !fetchedOnlineOnceRef.current) {
      fetchedOnlineOnceRef.current = true
      void onFetchOnlineModels?.({ role: 'vlm' })
    }
  }, [subTab, onlineModels, onlineLoading, onFetchOnlineModels])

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

  const totalMemoryGb = deviceInfo?.totalMemoryGb ?? null
  const roleReadiness = React.useMemo(
    () => computeRoleReadiness(models, activeByRole),
    [models, activeByRole]
  )
  const runnableUpgrades = React.useMemo(
    () => findRunnableUpgradeModels(models, activeByRole, totalMemoryGb),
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

  const activeDownloadCount = models.filter(
    (m) => m.status === 'downloading' || m.status === 'verifying' || m.status === 'deleting'
  ).length

  const installedModels = React.useMemo(
    () =>
      models.filter((m) => {
        const live = (modelProgressMap[m.id]?.status ?? m.status) as LocalModelItem['status']
        return (
          isModelReadyStatus(live) ||
          live === 'downloading' ||
          live === 'verifying' ||
          live === 'deleting' ||
          live === 'partial' ||
          live === 'invalid'
        )
      }),
    [models, modelProgressMap]
  )

  const filteredInstalled = React.useMemo(
    () =>
      roleFilter === 'ALL'
        ? installedModels
        : installedModels.filter((m) => m.role === roleFilter),
    [installedModels, roleFilter]
  )

  const missingCatalogModels = React.useMemo(
    () =>
      models.filter((m) => {
        const live = modelProgressMap[m.id]?.status ?? m.status
        return live === 'missing' || live === 'cancelled' || live === 'failed'
      }),
    [models, modelProgressMap]
  )

  const primaryByRole = React.useMemo(() => {
    return (['VLM', 'LLM', 'ASR', 'TTS'] as const).map((role) => {
      const roleModels = models.filter((m) => m.role === role && isModelReadyStatus(m.status))
      const activeId = role === 'TTS' ? null : activeByRole[role]
      const primary =
        roleModels.find((m) => m.active || (activeId && m.id === activeId)) ??
        roleModels[0] ??
        null
      const hasUpgrade = runnableUpgrades.some((u) => u.model.role === role)
      return { role, primary, installedCount: roleModels.length, hasUpgrade }
    })
  }, [models, activeByRole, runnableUpgrades])

  const fallbackNotices = modelStatus?.fallbackNotices ?? []
  const overallRequiredPct =
    roleReadiness.totalRolesCount > 0
      ? Math.round((roleReadiness.readyRolesCount / roleReadiness.totalRolesCount) * 100)
      : 100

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

  const renderModelCard = (model: LocalModelItem) => {
    const liveEvt = modelProgressMap[model.id]
    const status = (liveEvt?.status ?? model.status) as LocalModelItem['status']
    const progress = Math.max(
      0,
      Math.min(100, liveEvt?.progress ?? model.progress ?? (isModelReadyStatus(status) ? 100 : 0))
    )
    const stageMsg = liveEvt?.message || model.stage
    const errorMsg = liveEvt?.error || model.errorMessage
    const isInstalled = isModelReadyStatus(status)
    const isDownloading = status === 'downloading'
    const isVerifying = status === 'verifying'
    const isDeleting = status === 'deleting'
    const isBusy = isDownloading || isVerifying || isDeleting
    const isPartial = status === 'partial'
    const isInvalid = status === 'invalid' || status === 'failed'
    const isConfirmingDelete = confirmDeleteId === model.id
    const selectableRole =
      model.role === 'VLM' ? 'vlm' : model.role === 'LLM' ? 'llm' : model.role === 'ASR' ? 'asr' : null
    const isActiveModel = Boolean(
      selectableRole && (model.active || activeByRole[model.role as 'VLM' | 'LLM' | 'ASR'] === model.id)
    )
    const fit = assessModelHardwareFit(model, totalMemoryGb)
    const displayTotal =
      model.totalBytes && model.totalBytes > 0 ? formatBytes(model.totalBytes) : `${model.sizeGb.toFixed(1)} GB`

    return (
      <div
        key={model.id}
        className={`flex flex-col justify-between gap-2.5 rounded-2xl border p-3.5 transition-colors ${
          isActiveModel && isInstalled
            ? 'border-[#0e9f8a] bg-[#f4fcf9] ring-1 ring-[#0e9f8a]/20'
            : isInstalled
              ? 'border-[#d6ebe2] bg-[#fafefd]'
              : isInvalid
                ? 'border-[#f1c4c4] bg-[#fffafa]'
                : isDownloading
                  ? 'border-[#9ad8cc] bg-[#f2fbf8]'
                  : 'border-[#e7ecea] bg-white'
        }`}
      >
        <div className="flex items-start justify-between gap-2.5">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant={ROLE_BADGE_VARIANT[model.role]} className="px-2 py-0 text-[10px]">
                {model.role}
              </Badge>
              <span className="text-sm font-bold text-[#173342]">{model.name}</span>
              {model.discovered && (
                <Badge variant="info" className="px-1.5 py-0 text-[10px]">
                  本机自动发现
                </Badge>
              )}
              {isActiveModel && (
                <Badge variant="default" className="px-1.5 py-0 text-[10px]">
                  当前主力
                </Badge>
              )}
              {totalMemoryGb ? (
                <Badge
                  variant={fit.level === 'insufficient' ? 'danger' : fit.level === 'heavy' ? 'warning' : 'neutral'}
                  className="px-1.5 py-0 text-[10px]"
                >
                  {fit.label}
                </Badge>
              ) : null}
            </div>
            <p className="text-xs leading-relaxed text-[#617981]">{model.purpose}</p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[#6d8591] tabular-nums">
              <span>体积：{displayTotal}</span>
              {model.ollamaModel && (
                <span className="font-mono text-[10px] text-[#4c6f7e]">{model.ollamaModel}</span>
              )}
              {model.license && <span>许可：{model.license}</span>}
            </div>
          </div>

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
                {progress}%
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
                卸载中
              </Badge>
            )}
            {isPartial && <Badge variant="warning" className="text-[10px]">文件残缺</Badge>}
            {isInvalid && (
              <Badge variant="danger" className="text-[10px]">
                {status === 'invalid' ? '校验失败' : '下载失败'}
              </Badge>
            )}
            {(status === 'missing' || status === 'cancelled') && (
              <Badge variant="neutral" className="text-[10px]">
                未安装
              </Badge>
            )}
          </div>
        </div>

        {isBusy && (
          <div className="space-y-1">
            <Progress value={progress} trackClassName="h-1.5" />
            <div className="flex items-center justify-between text-[10px] text-[#46616e] tabular-nums">
              <span className="truncate">{stageMsg || '正在处理…'}</span>
              <span>{progress}%</span>
            </div>
          </div>
        )}

        {!isBusy && errorMsg && (
          <div className="rounded-lg bg-[#fff2f2] px-2.5 py-1.5 text-[11px] text-[#b33838]">
            失败原因：{errorMsg}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-[#eef5f2] pt-2">
          {isDownloading ? (
            <Button size="sm" variant="outline" className="px-3" onClick={() => onCancelModelDownload?.(model.id)}>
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
                  title="当前为主力模型，请先切换到其他已安装模型后再卸载"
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
                    确认卸载
                  </Button>
                  <Button size="sm" variant="ghost" className="px-2.5" onClick={() => setConfirmDeleteId(null)}>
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
                  卸载
                </Button>
              )}
            </>
          ) : (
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
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* Compact Header & 4-role Active Overview Strip */}
      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#ddf3ec] text-[#0e9f8a]">
              <Cpu className="h-5 w-5" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-[#173342]">模型中心</h2>
                <Badge
                  variant={roleReadiness.missingBaseModels.length === 0 ? 'default' : 'warning'}
                  className="px-2 py-0 text-[10px] tabular-nums"
                >
                  必需角色 {roleReadiness.readyRolesCount}/{roleReadiness.totalRolesCount} 已就绪
                </Badge>
                {totalMemoryGb ? (
                  <Badge variant="info" className="px-2 py-0 text-[10px] tabular-nums">
                    {deviceInfo?.cpuBrand ? `${deviceInfo.cpuBrand} · ` : ''}
                    {totalMemoryGb} GB 统一内存
                  </Badge>
                ) : null}
              </div>
              <p className="mt-0.5 text-xs text-[#617981]">
                联网发现更强开源模型、真机对比画面理解与文案效果，随时切换或卸载旧模型释放空间
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={modelsLoading}
            onClick={onRefreshModels}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${modelsLoading ? 'animate-spin' : ''}`} />
            刷新状态
          </Button>
        </div>

        {/* 4-role current active overview */}
        <div className="grid grid-cols-2 gap-2.5 xl:grid-cols-4">
          {primaryByRole.map(({ role, primary, installedCount, hasUpgrade }) => (
            <div
              key={role}
              className="flex flex-col justify-between gap-1.5 rounded-xl border border-[#dfede7] bg-[#f8fcfa] px-3 py-2.5"
            >
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5">
                  <Badge variant={ROLE_BADGE_VARIANT[role]} className="px-1.5 py-0 text-[10px]">
                    {role}
                  </Badge>
                  <span className="text-[11px] font-semibold text-[#46616e]">{ROLE_TITLES[role]}</span>
                </div>
                {hasUpgrade ? (
                  <button
                    type="button"
                    onClick={() => setSubTab('discover')}
                    className="h-[26px] cursor-pointer rounded-md bg-[#e3f7ef] px-1.5 text-[10px] font-semibold text-[#0a7c6b] hover:bg-[#d1f2e5]"
                  >
                    有更强可升
                  </button>
                ) : (
                  <span className="text-[10px] text-[#7a929e] tabular-nums">已装 {installedCount}</span>
                )}
              </div>
              <div className="truncate text-xs font-bold text-[#173342]" title={primary?.name ?? '未安装'}>
                {primary ? primary.name : '未安装'}
              </div>
              <div className="text-[10px] text-[#6d8591] tabular-nums">
                {primary ? `体积 ${formatBytes(modelDiskBytes(primary))}` : '请前往下载'}
              </div>
            </div>
          ))}
        </div>

        {/* Missing required roles callout */}
        {roleReadiness.missingBaseModels.length > 0 && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#f2d69f] bg-[#fffaf0] px-3.5 py-2.5 text-xs text-[#7c4d03]"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center gap-2 font-bold">
                <AlertTriangle className="h-4 w-4 shrink-0 text-[#c97e0a]" />
                <span>还缺 {roleReadiness.missingBaseModels.length} 个必需角色模型，部分 AI 功能暂不可用</span>
              </div>
              <Progress value={overallRequiredPct} trackClassName="h-1.5 bg-[#f7e7c5]" />
            </div>
            <Button
              size="sm"
              disabled={downloadingAll || activeDownloadCount > 0}
              onClick={onDownloadAllMissing}
            >
              <Download className="h-3.5 w-3.5" />
              一键补齐缺失 ({roleReadiness.missingBaseModels.length})
            </Button>
          </div>
        )}

        {/* Sidecar offline banner */}
        {isTauri && !sidecarAvailable && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#d7e6f0] bg-[#f4f9fc] px-3.5 py-2.5 text-xs text-[#365568]">
            <span>{modelsMessage || '本地推理服务未启动，启动后支持联网发现、拉取与真机对比。'}</span>
            <Button
              size="sm"
              variant="secondary"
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

        {/* Fallback notices */}
        {fallbackNotices.length > 0 && (
          <div className="flex items-start gap-2 rounded-xl border border-[#c9e0f5] bg-[#f2f8fe] px-3.5 py-2 text-xs text-[#23527c]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#2d7ff9]" />
            <div className="space-y-0.5">
              {fallbackNotices.map((n) => (
                <div key={n}>{n}</div>
              ))}
            </div>
          </div>
        )}

        {/* Post-install immediate upgrade & cleanup suggestion */}
        {postInstallPlan && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#9fdac8] bg-[#edfbf5] px-4 py-3 text-xs text-[#104c41]"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5 font-bold text-[#0c5a4d]">
                <Sparkles className="h-4 w-4 shrink-0 text-[#0e9f8a]" />
                <span>
                  新模型「{postInstallPlan.installedModels.map((m) => m.name).join('、')}」已安装完成
                  {postInstallPlan.reclaimBytes > 0
                    ? `，可先对比再切换，或一键卸载旧版释放 ${formatBytes(postInstallPlan.reclaimBytes)}`
                    : ''}
                </span>
              </div>
              {postInstallPlan.oldModelsToRemove.length > 0 && (
                <div className="text-[11px] text-[#2c665b]">
                  可清理旧模型：{postInstallPlan.oldModelsToRemove.map((m) => m.name).join('、')}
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
                    : '设为默认'}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setSubTab('installed')}>
                先试跑对比
              </Button>
              <Button size="sm" variant="ghost" onClick={onDismissRecentlyInstalledModels}>
                暂不处理
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* 3 Focused Tabs */}
      <Tabs value={subTab} onValueChange={(v) => setSubTab(v as 'installed' | 'discover' | 'storage')}>
        <TabsList className="w-full justify-start bg-[#e8f3ee]">
          <TabsTrigger value="installed" className="gap-1.5">
            <ArrowLeftRight className="h-3.5 w-3.5" />
            <span>已安装与对比</span>
            <span className="rounded-full bg-white/80 px-1.5 py-0 text-[10px] font-semibold text-[#0b6b5c] tabular-nums">
              {installedModels.length}
            </span>
          </TabsTrigger>
          <TabsTrigger value="discover" className="gap-1.5">
            <Globe className="h-3.5 w-3.5" />
            <span>联网发现与拉取</span>
            {runnableUpgrades.length > 0 && (
              <span className="rounded-full bg-[#0e9f8a] px-1.5 py-0 text-[10px] font-semibold text-white tabular-nums">
                +{runnableUpgrades.length}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="storage" className="gap-1.5">
            <HardDrive className="h-3.5 w-3.5" />
            <span>空间与旧模型清理</span>
            {supersededSummary.items.length > 0 && (
              <span className="rounded-full bg-[#f5e1b5] px-1.5 py-0 text-[10px] font-semibold text-[#7c4d03] tabular-nums">
                可省 {formatBytes(supersededSummary.totalReclaimBytes)}
              </span>
            )}
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Installed & Side-by-Side Compare */}
        <TabsContent value="installed" className="mt-3 space-y-4">
          <ModelComparePanel
            models={models}
            activeByRole={activeByRole}
            totalMemoryGb={totalMemoryGb}
            referenceVideos={referenceVideos}
            comparing={comparing}
            compareResult={compareResult}
            onCompare={onCompareModels}
            onSwitchAndUninstallOld={onSwitchAndUninstallOld}
            onSelectActiveModel={onSelectActiveModel}
            onDeleteModel={onDeleteModel}
            onGoDiscover={() => setSubTab('discover')}
          />

          <Card className="space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-bold text-[#173342]">
                本机已安装模型（含 Ollama 自动发现）
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {ROLE_FILTERS.map((f) => {
                  const active = roleFilter === f.id
                  const count =
                    f.id === 'ALL'
                      ? installedModels.length
                      : installedModels.filter((m) => m.role === f.id).length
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
            </div>

            {filteredInstalled.length > 0 ? (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {filteredInstalled.map(renderModelCard)}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-[#cde2d8] bg-[#f8fcfa] px-4 py-6 text-center text-xs text-[#617981]">
                当前筛选下暂无已安装模型，请前往「联网发现与拉取」安装。
              </div>
            )}
          </Card>
        </TabsContent>

        {/* Tab 2: Online Discovery & Custom Pull */}
        <TabsContent value="discover" className="mt-3">
          <ModelOnlineDiscoveryPanel
            models={models}
            activeByRole={activeByRole}
            deviceInfo={deviceInfo}
            modelProgressMap={modelProgressMap}
            upgradingRecommended={upgradingRecommended}
            onlineModels={onlineModels}
            onlineLoading={onlineLoading}
            pullingTag={pullingTag}
            onDownloadModel={onDownloadModel}
            onUpgradeRecommended={onUpgradeRecommended}
            onFetchOnlineModels={onFetchOnlineModels}
            onPullOllamaModel={onPullOllamaModel}
            onOpenExternalUrl={onOpenExternalUrl}
          />
        </TabsContent>

        {/* Tab 3: Storage & Old-Model Cleanup */}
        <TabsContent value="storage" className="mt-3 space-y-4">
          {/* Directory bar */}
          <Card className="space-y-3 p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <HardDrive className="h-4 w-4 shrink-0 text-[#0e9f8a]" />
                <span className="shrink-0 font-bold text-[#173342]">统一模型目录：</span>
                {editingDir ? (
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <Input
                      value={dirDraft}
                      onChange={(e) => setDirDraft(e.target.value)}
                      className="h-[32px] flex-1 font-mono text-[12px]"
                      placeholder="输入可写的绝对路径，例如 ~/Movies/docuVideo-models"
                    />
                    <Button size="sm" onClick={() => void handleSaveDir()}>保存</Button>
                    <Button size="sm" variant="ghost" onClick={() => { setEditingDir(false); setDirDraft(effectiveRoot) }}>取消</Button>
                  </div>
                ) : (
                  <code className="min-w-0 truncate rounded bg-[#f5faf8] px-2 py-0.5 font-mono text-[11px] text-[#355361] ring-1 ring-[#e0efe8]">
                    {effectiveRoot}
                  </code>
                )}
              </div>
              {!editingDir && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button size="sm" variant="ghost" onClick={() => void handleCopyPath()}>
                    {copiedPath ? <Check className="h-3 w-3 text-[#0e9f8a]" /> : <Copy className="h-3 w-3" />}
                    {copiedPath ? '已复制' : '复制'}
                  </Button>
                  {isTauri && onChangeModelsDir && (
                    <Button size="sm" variant="outline" onClick={() => setEditingDir(true)}>
                      更改目录
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => (isTauri ? onOpenModelsDir?.() : onNotify?.('浏览器预览模式无法打开本地文件夹', 'info'))}
                  >
                    <FolderOpen className="h-3 w-3" />
                    打开目录
                  </Button>
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#617981] tabular-nums">
              <span>子目录：{subdirs.map((s) => `${s}/`).join(' · ')}</span>
              <div className="flex items-center gap-3">
                <span>
                  模型总占用：<strong className="text-[#173342]">{totalInstalledBytes > 0 ? formatBytes(totalInstalledBytes) : `${settings.modelCacheGb.toFixed(1)} GB`}</strong>
                </span>
                {diskFreeBytes > 0 && (
                  <span>
                    磁盘可用：<strong className="text-[#0e9f8a]">{formatBytes(diskFreeBytes)}</strong>
                  </span>
                )}
              </div>
            </div>
          </Card>

          {/* Superseded old models cleanup card */}
          <Card className="space-y-3 border-[#eeddb8] bg-[#fffdf7] p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Trash2 className="h-4 w-4 text-[#c97e0a]" />
                <span className="text-sm font-bold text-[#6c4507]">
                  {supersededSummary.items.length > 0
                    ? `检测到 ${supersededSummary.items.length} 个已被替代的旧模型，可释放 ${formatBytes(supersededSummary.totalReclaimBytes)}`
                    : '当前无冗余旧模型'}
                </span>
              </div>
              {supersededSummary.items.length > 0 && (
                <div className="flex items-center gap-1.5">
                  {confirmCleanupAll ? (
                    <>
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={() => {
                          setConfirmCleanupAll(false)
                          onDeleteModelsBatch?.(supersededSummary.items.map((i) => i.model.id))
                        }}
                      >
                        确认卸载全部 ({supersededSummary.items.length})
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirmCleanupAll(false)}>
                        取消
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      className="border-[#e3c384] bg-white text-[#7c4d03] hover:bg-[#fff6e2]"
                      onClick={() => setConfirmCleanupAll(true)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      一键卸载旧模型
                    </Button>
                  )}
                </div>
              )}
            </div>

            {supersededSummary.items.length > 0 ? (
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
            ) : (
              <p className="text-[11px] text-[#6d8591]">
                每个角色当前仅保留主力模型；下次安装新模型对比并切换后，旧版本会自动出现在这里供一键清理。
              </p>
            )}
          </Card>

          {/* Other uninstalled manifest models (for easy re-download if ever wanted) */}
          {missingCatalogModels.length > 0 && (
            <Card className="space-y-3 p-4">
              <div className="text-xs font-bold text-[#173342]">
                未安装的官方受管模型（按需下载）
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {missingCatalogModels.map(renderModelCard)}
              </div>
            </Card>
          )}
        </TabsContent>
      </Tabs>
    </div>
  )
}
