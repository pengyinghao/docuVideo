import * as React from 'react'
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
} from 'lucide-react'
import { Badge, Button, Card, Input } from '@/components/ui'
import {
  findRunnableUpgradeModels,
  selectOneClickUpgradeModels,
  type ActiveModelByRole,
} from '@/lib/modelDiscovery'
import type {
  DeviceInfo,
  ModelProgressEvent,
  OnlineModelsResponse,
} from '@/lib/tauriBindings'
import { formatBytes } from '@/lib/tauriMappers'
import type { LocalModelItem } from '@/types/app'

interface ModelOnlineDiscoveryPanelProps {
  models: LocalModelItem[]
  activeByRole: ActiveModelByRole
  deviceInfo?: DeviceInfo | null
  modelProgressMap?: Record<string, ModelProgressEvent>
  upgradingRecommended?: boolean
  onlineModels?: OnlineModelsResponse | null
  onlineLoading?: boolean
  pullingTag?: string | null
  onDownloadModel?: (modelId: string) => void
  onUpgradeRecommended?: (modelIds: string[]) => void
  onFetchOnlineModels?: (params?: { role?: string; query?: string }) => void | Promise<void>
  onPullOllamaModel?: (tag: string) => void | Promise<void>
  onOpenExternalUrl?: (url: string) => void | Promise<void>
}

const ROLE_BADGE_VARIANT: Record<string, 'info' | 'default' | 'warning' | 'neutral'> = {
  VLM: 'info',
  LLM: 'default',
  ASR: 'warning',
  TTS: 'neutral',
}

const QUICK_OLLAMA_TAGS = [
  { tag: 'qwen3-vl:8b', label: 'qwen3-vl:8b（视觉）' },
  { tag: 'qwen2.5vl:7b', label: 'qwen2.5vl:7b（视觉）' },
  { tag: 'gemma3:12b', label: 'gemma3:12b（多模态）' },
  { tag: 'minicpm-v:8b', label: 'minicpm-v:8b（视觉）' },
  { tag: 'deepseek-r1:8b', label: 'deepseek-r1:8b（文本）' },
]

export function ModelOnlineDiscoveryPanel({
  models,
  activeByRole,
  deviceInfo,
  modelProgressMap = {},
  upgradingRecommended = false,
  onlineModels = null,
  onlineLoading = false,
  pullingTag = null,
  onDownloadModel,
  onUpgradeRecommended,
  onFetchOnlineModels,
  onPullOllamaModel,
  onOpenExternalUrl,
}: ModelOnlineDiscoveryPanelProps) {
  const [onlineRole, setOnlineRole] = React.useState<'all' | 'vlm' | 'llm' | 'asr'>('vlm')
  const [onlineQuery, setOnlineQuery] = React.useState('')
  const [customTag, setCustomTag] = React.useState('')

  const totalMemoryGb = deviceInfo?.totalMemoryGb ?? null
  const runnableUpgrades = React.useMemo(
    () => findRunnableUpgradeModels(models, activeByRole, totalMemoryGb),
    [models, activeByRole, totalMemoryGb]
  )
  const oneClickSelection = React.useMemo(
    () => selectOneClickUpgradeModels(models, activeByRole, totalMemoryGb),
    [models, activeByRole, totalMemoryGb]
  )
  const activeDownloadCount = models.filter(
    (m) => m.status === 'downloading' || m.status === 'verifying' || m.status === 'deleting'
  ).length

  const activePullEvents = React.useMemo(
    () =>
      Object.values(modelProgressMap).filter(
        (e) => e.modelId.startsWith('ollama:') && e.status === 'downloading'
      ),
    [modelProgressMap]
  )

  const handleSearchOnline = (e?: React.FormEvent) => {
    e?.preventDefault()
    void onFetchOnlineModels?.({
      role: onlineRole === 'all' ? undefined : onlineRole,
      query: onlineQuery.trim() || undefined,
    })
  }

  const handlePullCustom = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = customTag.trim()
    if (!trimmed) return
    void onPullOllamaModel?.(trimmed)
    setCustomTag('')
  }

  return (
    <div className="space-y-4">
      {/* 1. Hardware-matched curated upgrades + One-Click Upgrade */}
      {runnableUpgrades.length > 0 && (
        <Card className="space-y-3 border-[#cce8df] bg-[#f4fcf9] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#0e9f8a]" />
              <span className="text-sm font-bold text-[#173342]">
                已按本机硬件自动发现 {runnableUpgrades.length} 个更强可运行模型
              </span>
              {totalMemoryGb ? (
                <Badge variant="info" className="px-2 py-0 text-[10px] tabular-nums">
                  {deviceInfo?.cpuBrand ? `${deviceInfo.cpuBrand} · ` : ''}
                  {totalMemoryGb} GB 内存适配
                </Badge>
              ) : null}
            </div>
            {oneClickSelection.items.length > 0 && (
              <Button
                size="sm"
                disabled={upgradingRecommended || activeDownloadCount > 0}
                title={`将依次下载并校验：${oneClickSelection.items.map((i) => i.model.name).join('、')}（每角色自动精选本机最流畅版本）`}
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
          </div>
          <p className="text-xs text-[#55727d]">
            下载完成后不会强行替换你当前的模型；你可以先在「已安装与对比」里真机试跑，满意再切换并卸载旧版释放空间。
          </p>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
            {runnableUpgrades.map(({ model, fit, currentBest }) => (
              <div
                key={`upgrade-${model.id}`}
                className="flex flex-col justify-between gap-2.5 rounded-xl border border-[#d7ede5] bg-white p-3"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant={ROLE_BADGE_VARIANT[model.role] ?? 'neutral'} className="px-1.5 py-0 text-[10px]">
                      {model.role}
                    </Badge>
                    <span className="text-xs font-bold text-[#173342]">{model.name}</span>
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
                  <p className="text-[11px] leading-relaxed text-[#617981]">{model.purpose}</p>
                  {currentBest && (
                    <div className="text-[10px] text-[#6d8591]">强于当前：{currentBest.name}</div>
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
        </Card>
      )}

      {/* 2. Custom Ollama Tag One-Click Pull (future-proof for any newly released model) */}
      <Card className="space-y-3 border-[#e2ece8] bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-[#0e9f8a]" />
            <h3 className="text-sm font-bold text-[#173342]">自定义 Ollama 标签一键拉取</h3>
            <Badge variant="neutral" className="px-2 py-0 text-[10px]">
              新模型免改代码直接装
            </Badge>
          </div>
        </div>
        <p className="text-xs text-[#617981]">
          以后发布更强的开源视觉或文案模型时，直接输入任意 Ollama 标签（或 `hf.co/作者/GGUF仓库`）即可拉取到统一模型目录，拉完自动识别视觉/文本能力，不覆盖当前默认。
        </p>
        <form onSubmit={handlePullCustom} className="flex flex-wrap items-center gap-2">
          <Input
            value={customTag}
            onChange={(e) => setCustomTag(e.target.value)}
            placeholder="输入 Ollama 标签，如 qwen3-vl:8b、gemma3:12b、qwen2.5vl:7b"
            className="min-w-[260px] flex-1 font-mono text-xs"
            disabled={Boolean(pullingTag)}
          />
          <Button type="submit" size="sm" disabled={!customTag.trim() || Boolean(pullingTag)}>
            {pullingTag ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            {pullingTag ? `正在拉取 ${pullingTag}…` : '拉取到本机'}
          </Button>
        </form>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-[#6d8591]">热门直拉：</span>
          {QUICK_OLLAMA_TAGS.map((item) => (
            <button
              key={item.tag}
              type="button"
              disabled={Boolean(pullingTag)}
              onClick={() => setCustomTag(item.tag)}
              className="h-[26px] cursor-pointer rounded-md border border-[#dbeae3] bg-[#f7fcfa] px-2 font-mono text-[11px] text-[#2c5360] transition-colors hover:border-[#0e9f8a] hover:bg-[#eaf8f3] disabled:opacity-50"
            >
              {item.label}
            </button>
          ))}
        </div>
        {activePullEvents.length > 0 && (
          <div className="space-y-1.5 rounded-xl border border-[#bfe3d6] bg-[#f2fbf8] p-2.5 text-xs">
            {activePullEvents.map((evt) => (
              <div key={evt.modelId} className="flex items-center justify-between gap-2 tabular-nums">
                <span className="inline-flex min-w-0 items-center gap-1.5 text-[#173342]">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#0e9f8a]" />
                  <span className="truncate font-mono">{evt.modelId.replace(/^ollama:/, '')}</span>
                  <span className="truncate text-[#55727d]">{evt.message}</span>
                </span>
                <span className="shrink-0 font-semibold text-[#0b6b5c]">{evt.progress}%</span>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* 3. Live Online Model Catalog (Ollama Library + HuggingFace Hub) */}
      <Card className="space-y-3 border-[#e2ece8] bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Globe className="h-4 w-4 text-[#0e9f8a]" />
            <h3 className="text-sm font-bold text-[#173342]">联网发现最新开源模型</h3>
            <Badge variant={onlineModels?.onlineReachable ? 'default' : 'neutral'} className="px-2 py-0 text-[10px]">
              {onlineModels?.onlineReachable ? 'Ollama + HuggingFace 实时同步' : 'Ollama 推荐库 + HuggingFace 检索'}
            </Badge>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={onlineLoading}
            onClick={() => handleSearchOnline()}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${onlineLoading ? 'animate-spin' : ''}`} />
            {onlineLoading ? '联网刷新中…' : '联网刷新'}
          </Button>
        </div>

        <form onSubmit={handleSearchOnline} className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1 rounded-lg bg-[#f1f8f5] p-1">
            {([
              ['vlm', 'VLM 视觉'],
              ['llm', 'LLM 文案'],
              ['asr', 'ASR 语音'],
              ['all', '全部'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setOnlineRole(key)
                  void onFetchOnlineModels?.({
                    role: key === 'all' ? undefined : key,
                    query: onlineQuery.trim() || undefined,
                  })
                }}
                className={`h-[28px] cursor-pointer rounded-md px-2.5 text-[12px] font-medium transition-colors ${
                  onlineRole === key
                    ? 'bg-white text-[#0c6658] shadow-xs'
                    : 'text-[#55727d] hover:text-[#173342]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <Input
            value={onlineQuery}
            onChange={(e) => setOnlineQuery(e.target.value)}
            size="small"
            placeholder="联网搜索模型关键词，如 Qwen3-VL、Gemma-3、InternVL、DeepSeek…"
            prefix={<Search />}
            allowClear
            className="min-w-[240px] flex-1"
          />
          <Button type="submit" size="sm" variant="secondary" disabled={onlineLoading}>
            搜索
          </Button>
        </form>

        {onlineModels?.sourceNote && (
          <div className="text-[11px] text-[#5a7280]">{onlineModels.sourceNote}</div>
        )}

        {onlineLoading && !onlineModels ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-[#617981]">
            <Loader2 className="h-4 w-4 animate-spin text-[#0e9f8a]" />
            <span>正在联网查询 HuggingFace 与 Ollama 最新开源模型…</span>
          </div>
        ) : onlineModels && onlineModels.models.length > 0 ? (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {onlineModels.models.map((item) => {
              const roleUpper = item.role.toUpperCase()
              const fitLabel =
                item.fitLevel === 'recommended'
                  ? '本机流畅'
                  : item.fitLevel === 'heavy'
                    ? '本机可跑 · 较占内存'
                    : item.fitLevel === 'insufficient'
                      ? `内存不足（需 ≥${item.minMemoryGb} GB）`
                      : `需 ≥${item.minMemoryGb} GB`
              const fitVariant =
                item.fitLevel === 'recommended'
                  ? 'default'
                  : item.fitLevel === 'heavy'
                    ? 'warning'
                    : item.fitLevel === 'insufficient'
                      ? 'danger'
                      : 'neutral'

              return (
                <div
                  key={item.id}
                  className={`flex flex-col justify-between gap-2 rounded-xl border p-3 ${
                    item.canRun ? 'border-[#dfede7] bg-[#fafefd]' : 'border-[#eceeef] bg-[#f8f9fa] opacity-75'
                  }`}
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant={ROLE_BADGE_VARIANT[roleUpper] ?? 'neutral'} className="px-1.5 py-0 text-[10px]">
                          {roleUpper}
                        </Badge>
                        <span className="text-xs font-bold text-[#173342]">{item.name}</span>
                      </div>
                      <Badge variant={fitVariant} className="px-1.5 py-0 text-[10px]">
                        {fitLabel}
                      </Badge>
                    </div>
                    <p className="text-[11px] leading-relaxed text-[#617981]">{item.summary}</p>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-[#6d8591] tabular-nums">
                      <span>预估体积：{formatBytes(item.estimatedBytes)}</span>
                      <span>许可：{item.license}</span>
                      {typeof item.downloads === 'number' && item.downloads > 0 && (
                        <span>下载：{item.downloads.toLocaleString()}</span>
                      )}
                      {item.ollamaTag && (
                        <span className="font-mono text-[#3b636e]">{item.ollamaTag}</span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-1.5 border-t border-[#eef5f2] pt-2">
                    {item.url && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="px-2.5 text-[#55727d]"
                        onClick={() => void onOpenExternalUrl?.(item.url!)}
                      >
                        <ExternalLink className="h-3 w-3" />
                        模型页
                      </Button>
                    )}
                    {item.alreadyInstalled ? (
                      <Badge variant="default" className="gap-1 px-2.5 py-1 text-[10px]">
                        <CheckCircle2 className="h-3 w-3" />
                        本机已安装
                      </Badge>
                    ) : item.ollamaTag ? (
                      <Button
                        size="sm"
                        variant={item.canRun ? 'secondary' : 'outline'}
                        disabled={!item.canRun || Boolean(pullingTag)}
                        title={item.canRun ? `通过本机 Ollama 拉取 ${item.ollamaTag}` : `本机内存低于最低要求 ${item.minMemoryGb} GB`}
                        onClick={() => void onPullOllamaModel?.(item.ollamaTag!)}
                      >
                        <Download className="h-3 w-3" />
                        {item.canRun ? '拉取到本机' : '内存不足'}
                      </Button>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-[#cde2d8] bg-[#f8fcfa] px-4 py-6 text-center text-xs text-[#617981]">
            点击右上角「联网刷新」或输入关键词，即可实时发现 HuggingFace 与 Ollama 最新开源模型。
          </div>
        )}
      </Card>
    </div>
  )
}
