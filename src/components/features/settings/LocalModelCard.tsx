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
  Square,
  Trash2,
  X,
} from 'lucide-react'
import { Badge, Button, Card, Input, Progress, Switch } from '@/components/ui'
import type {
  AppInfo,
  ModelProgressEvent,
  ModelsDirInfo,
  ModelStatusSummary,
  SidecarHealth,
  SidecarLogEvent,
  SidecarStatusInfo,
} from '@/lib/tauriBindings'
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
  isTauri?: boolean
  appInfo?: AppInfo | null
  sidecarStatus?: SidecarStatusInfo | null
  sidecarHealth?: SidecarHealth | null
  sidecarLogs?: SidecarLogEvent[]
  onRefreshModels?: () => void
  onDownloadModel?: (modelId: string) => void
  onDownloadAllMissing?: () => void
  onCancelModelDownload?: (modelId: string) => void
  onVerifyModel?: (modelId: string) => void
  onDeleteModel?: (modelId: string) => void
  onSelectActiveModel?: (role: 'vlm' | 'llm' | 'asr', modelId: string) => void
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
  isTauri = false,
  appInfo,
  sidecarStatus,
  sidecarHealth,
  sidecarLogs = [],
  onRefreshModels,
  onDownloadModel,
  onDownloadAllMissing,
  onCancelModelDownload,
  onVerifyModel,
  onDeleteModel,
  onSelectActiveModel,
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

  const requiredModels = React.useMemo(
    () => models.filter((m) => m.required !== false),
    [models]
  )
  const requiredInstalled = requiredModels.filter(
    (m) => m.status === 'installed' || m.status === 'ready'
  ).length
  const missingRequired = requiredModels.filter(
    (m) => m.status !== 'installed' && m.status !== 'ready'
  )

  const filteredModels = React.useMemo(
    () => (roleFilter === 'ALL' ? models : models.filter((m) => m.role === roleFilter)),
    [models, roleFilter]
  )
  const filteredRequired = React.useMemo(
    () => filteredModels.filter((m) => m.required !== false),
    [filteredModels]
  )
  const filteredOptional = React.useMemo(
    () => filteredModels.filter((m) => m.required === false),
    [filteredModels]
  )

  const fallbackNotices = modelStatus?.fallbackNotices ?? []
  const getActiveIdForRole = (role: LocalModelItem['role']): string | null => {
    if (role === 'VLM') return modelStatus?.activeVlmModelId || settings.activeVlmModelId || 'qwen3-vl-2b'
    if (role === 'LLM') return modelStatus?.activeLlmModelId || settings.activeLlmModelId || 'qwen3-1.7b'
    if (role === 'ASR') return modelStatus?.activeAsrModelId || settings.activeAsrModelId || 'faster-whisper-small'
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
    requiredModels.length > 0
      ? Math.round((requiredInstalled / requiredModels.length) * 100)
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
                必需 {requiredInstalled}/{requiredModels.length} 已安装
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
                  className="h-7 flex-1 font-mono text-[11px]"
                  placeholder="输入可写的绝对路径，例如 ~/Movies/docuVideo-models"
                />
                <Button size="sm" className="h-7 px-2.5 text-[11px]" onClick={() => void handleSaveDir()}>
                  保存
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-[11px]"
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
                  className="h-7 px-2 text-[11px]"
                  onClick={() => void handleCopyPath()}
                >
                  {copiedPath ? <Check className="h-3 w-3 text-[#0e9f8a]" /> : <Copy className="h-3 w-3" />}
                  {copiedPath ? '已复制' : '复制'}
                </Button>
                {isTauri && onChangeModelsDir && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2.5 text-[11px]"
                    onClick={() => setEditingDir(true)}
                  >
                    更改目录
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-7 px-2.5 text-[11px]"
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
                  className="h-7 px-2 text-[11px]"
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
            className="h-7 px-2.5 text-[11px]"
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
              className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition-colors ${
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
                    className="h-7 px-2.5 text-[11px]"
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
                        className="h-7 px-2.5 text-[11px]"
                        disabled={isBusy}
                        onClick={() => onSelectActiveModel(selectableRole, model.id)}
                      >
                        <Check className="h-3 w-3" />
                        设为默认
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2.5 text-[11px]"
                      disabled={isBusy}
                      onClick={() => onVerifyModel?.(model.id)}
                    >
                      <ShieldCheck className="h-3 w-3" />
                      校验
                    </Button>
                    {isActiveModel ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2.5 text-[11px] text-[#9aaeb7]"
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
                          className="h-7 px-2.5 text-[11px]"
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
                          className="h-7 px-2 text-[11px]"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          取消
                        </Button>
                      </div>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2.5 text-[11px] text-[#7a929e] hover:text-[#cc3d3d]"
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
                        className="h-7 px-2.5 text-[11px]"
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
                      className="h-7 px-2.5 text-[11px]"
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
            {filteredOptional.length > 0 && (
              <div className="space-y-2 border-t border-[#ebf3ef] pt-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#173342]">
                  <span>可选增强模型</span>
                  <Badge variant="neutral" className="px-1.5 py-0 text-[10px]">
                    非必需
                  </Badge>
                  <span className="text-[11px] font-normal text-[#617981]">
                    缺失不阻塞使用；已安装后可点击「设为默认」切换并自动重启推理服务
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
                className="h-7 px-2.5 text-[11px]"
                onClick={onStartSidecar}
              >
                <Play className="h-3 w-3" />
                启动
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2.5 text-[11px]"
                onClick={onStopSidecar}
              >
                <Square className="h-3 w-3" />
                停止
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2.5 text-[11px]"
                onClick={onCheckSidecarHealth}
              >
                <Activity className="h-3 w-3" />
                健康检查
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[11px]"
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
