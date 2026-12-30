import * as React from 'react'
import {
  Cloud,
  Cpu,
  Download,
  Mic,
  Server,
} from 'lucide-react'
import { ModelCenterSection } from '@/components/features/settings/ModelCenterSection'
import { RuntimeStatusCard } from '@/components/features/settings/RuntimeStatusCard'
import { ExternalAgentsSection } from '@/components/features/settings/ExternalAgentsCard'
import {
  ApiBudgetCard,
  VoiceSettingsCard,
} from '@/components/features/settings/VoiceAndBudgetCards'
import {
  ExportSpecCard,
  RightsAndStorageCards,
  YoutubeCrawlCard,
} from '@/components/features/settings/SystemPreferenceCards'
import { findRunnableUpgradeModels, findSupersededInstalledModels } from '@/lib/modelDiscovery'
import type {
  AppInfo,
  DeviceInfo,
  ModelCompareResult,
  ModelProgressEvent,
  ModelsDirInfo,
  ModelStatusSummary,
  OnlineModelsResponse,
  SidecarHealth,
  SidecarLogEvent,
  SidecarStatusInfo,
} from '@/lib/tauriBindings'
import type { AppSettings, LocalModelItem, VoicePresetItem } from '@/types/app'

export type SettingsSectionId =
  | 'models'
  | 'voice'
  | 'capture-export'
  | 'cloud-budget'
  | 'runtime-storage'

interface ReferenceVideoOption {
  id: string
  title: string
  filePath: string
}

interface SettingsPageProps {
  settings: AppSettings
  voicePresets?: VoicePresetItem[]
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
  referenceVideos?: ReferenceVideoOption[]
  recentlyInstalledModelIds?: string[]
  onlineModels?: OnlineModelsResponse | null
  onlineLoading?: boolean
  pullingTag?: string | null
  comparingModels?: boolean
  compareResult?: ModelCompareResult | null
  sidecarStatus?: SidecarStatusInfo | null
  sidecarHealth?: SidecarHealth | null
  sidecarLogs?: SidecarLogEvent[]
  quotasLoading?: boolean
  onRefreshQuotas?: () => void
  onUpdateSettings: (patch: Partial<AppSettings>) => void
  onVoicePresetsLoaded?: (voices: VoicePresetItem[]) => void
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
  onClearCache: () => void
  onClearModelCache: () => void
  onStartSidecar?: () => void
  onStopSidecar?: () => void
  onCheckSidecarHealth?: () => void
  onRefreshSidecarStatus?: () => void
  onNotify?: (message: string, tone?: 'success' | 'info' | 'warning' | 'error') => void
}

const SECTIONS: Array<{
  id: SettingsSectionId
  label: string
  subtitle: string
  icon: React.ComponentType<{ className?: string }>
}> = [
  { id: 'models', label: '模型中心', subtitle: '对比 · 发现 · 清理', icon: Cpu },
  { id: 'voice', label: '声线与配音', subtitle: '预置声线 · 语速停顿', icon: Mic },
  { id: 'capture-export', label: '采集与导出', subtitle: '画质 · 编码 · 版权', icon: Download },
  { id: 'cloud-budget', label: '云端与预算', subtitle: '可选 API · 费用上限', icon: Cloud },
  { id: 'runtime-storage', label: '运行与系统', subtitle: '服务日志 · 缓存 · 智能体', icon: Server },
]

export function SettingsPage({
  settings,
  voicePresets,
  models,
  modelsDirInfo,
  modelStatus,
  modelProgressMap,
  sidecarAvailable,
  modelsMessage,
  modelsLoading,
  downloadingAll,
  upgradingRecommended,
  isTauri,
  appInfo,
  deviceInfo,
  referenceVideos,
  recentlyInstalledModelIds,
  onlineModels,
  onlineLoading,
  pullingTag,
  comparingModels,
  compareResult,
  sidecarStatus,
  sidecarHealth,
  sidecarLogs,
  quotasLoading,
  onRefreshQuotas,
  onUpdateSettings,
  onVoicePresetsLoaded,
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
  onClearCache,
  onClearModelCache,
  onStartSidecar,
  onStopSidecar,
  onCheckSidecarHealth,
  onRefreshSidecarStatus,
  onNotify,
}: SettingsPageProps) {
  const [activeSection, setActiveSection] = React.useState<SettingsSectionId>('models')

  const installedCount = models.filter(
    (m) => m.status === 'installed' || m.status === 'ready'
  ).length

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
  const upgradeCount = React.useMemo(
    () => findRunnableUpgradeModels(models, activeByRole, deviceInfo?.totalMemoryGb ?? null).length,
    [models, activeByRole, deviceInfo?.totalMemoryGb]
  )
  const oldCount = React.useMemo(
    () => findSupersededInstalledModels(models, activeByRole).items.length,
    [models, activeByRole]
  )

  return (
    <div className="mx-auto max-w-[1440px] space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="text-[28px] font-bold tracking-tight text-[#173342]">设置</h1>
          <p className="text-xs text-[#5a7280]">
            按功能分区管理本地开源模型、声线配音、采集导出、预算与运行状态
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
        {/* Left Settings Sub-Navigation Rail */}
        <nav
          aria-label="设置分区"
          className="flex shrink-0 flex-row gap-1 overflow-x-auto rounded-2xl border border-[#dfede7] bg-white p-2 lg:sticky lg:top-4 lg:w-[208px] lg:flex-col"
        >
          {SECTIONS.map((sec) => {
            const Icon = sec.icon
            const active = activeSection === sec.id
            return (
              <button
                key={sec.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveSection(sec.id)}
                className={`flex shrink-0 cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 text-left transition-colors lg:w-full ${
                  active
                    ? 'bg-[#e8f6f1] text-[#0a6b5c] shadow-[inset_0_0_0_1px_rgba(14,159,138,0.16)]'
                    : 'text-[#46616e] hover:bg-[#f4fbf8] hover:text-[#173342]'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active ? 'text-[#0e9f8a]' : 'text-[#738d97]'
                  }`}
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-semibold leading-tight">{sec.label}</span>
                  <span className="mt-0.5 hidden truncate text-[10px] text-[#738d97] lg:block">
                    {sec.subtitle}
                  </span>
                </span>
                {sec.id === 'models' && (upgradeCount > 0 || oldCount > 0) && (
                  <span className="rounded-full bg-[#0e9f8a] px-1.5 py-0.5 text-[10px] font-semibold text-white tabular-nums">
                    {upgradeCount > 0 ? `+${upgradeCount}` : oldCount}
                  </span>
                )}
              </button>
            )
          })}
        </nav>

        {/* Right Focused Content Area */}
        <div className="min-w-0 flex-1 space-y-5">
          {activeSection === 'models' && (
            <ModelCenterSection
              settings={settings}
              models={models}
              modelsDirInfo={modelsDirInfo}
              modelStatus={modelStatus}
              modelProgressMap={modelProgressMap}
              sidecarAvailable={sidecarAvailable}
              modelsMessage={modelsMessage}
              modelsLoading={modelsLoading}
              downloadingAll={downloadingAll}
              upgradingRecommended={upgradingRecommended}
              isTauri={isTauri}
              deviceInfo={deviceInfo}
              referenceVideos={referenceVideos}
              recentlyInstalledModelIds={recentlyInstalledModelIds}
              onlineModels={onlineModels}
              onlineLoading={onlineLoading}
              pullingTag={pullingTag}
              comparing={comparingModels}
              compareResult={compareResult}
              onRefreshModels={onRefreshModels}
              onDownloadModel={onDownloadModel}
              onDownloadAllMissing={onDownloadAllMissing}
              onUpgradeRecommended={onUpgradeRecommended}
              onCancelModelDownload={onCancelModelDownload}
              onVerifyModel={onVerifyModel}
              onDeleteModel={onDeleteModel}
              onDeleteModelsBatch={onDeleteModelsBatch}
              onSelectActiveModel={onSelectActiveModel}
              onSwitchAndUninstallOld={onSwitchAndUninstallOld}
              onDismissRecentlyInstalledModels={onDismissRecentlyInstalledModels}
              onFetchOnlineModels={onFetchOnlineModels}
              onPullOllamaModel={onPullOllamaModel}
              onCompareModels={onCompareModels}
              onOpenModelsDir={onOpenModelsDir}
              onChangeModelsDir={onChangeModelsDir}
              onOpenExternalUrl={onOpenExternalUrl}
              onStartSidecar={onStartSidecar}
              onNotify={onNotify}
            />
          )}

          {activeSection === 'voice' && (
            <VoiceSettingsCard
              settings={settings}
              voicePresets={voicePresets}
              isTauri={isTauri}
              onUpdate={onUpdateSettings}
              onVoicePresetsLoaded={onVoicePresetsLoaded}
              onNotify={onNotify}
            />
          )}

          {activeSection === 'capture-export' && (
            <div className="space-y-5">
              <YoutubeCrawlCard settings={settings} onUpdate={onUpdateSettings} />
              <ExportSpecCard settings={settings} onUpdate={onUpdateSettings} />
              <RightsAndStorageCards
                settings={settings}
                onUpdate={onUpdateSettings}
                onClearCache={onClearCache}
                onClearModelCache={onClearModelCache}
                onOpenModelsDir={onOpenModelsDir}
                modelsRoot={modelsDirInfo?.modelsRoot}
                installedModelCount={installedCount}
                storageRefreshKey={installedCount}
                appInfo={appInfo}
                isTauri={isTauri}
                onNotify={onNotify}
              />
            </div>
          )}

          {activeSection === 'cloud-budget' && (
            <ApiBudgetCard
              settings={settings}
              isTauri={isTauri}
              sidecarHealth={sidecarHealth}
              onUpdate={onUpdateSettings}
              onNotify={onNotify}
            />
          )}

          {activeSection === 'runtime-storage' && (
            <div className="space-y-5">
              <RuntimeStatusCard
                settings={settings}
                isTauri={isTauri}
                appInfo={appInfo}
                sidecarStatus={sidecarStatus}
                sidecarHealth={sidecarHealth}
                sidecarLogs={sidecarLogs}
                onUpdate={onUpdateSettings}
                onStartSidecar={onStartSidecar}
                onStopSidecar={onStopSidecar}
                onCheckSidecarHealth={onCheckSidecarHealth}
                onRefreshSidecarStatus={onRefreshSidecarStatus}
              />
              <ExternalAgentsSection
                isTauri={isTauri}
                showCodexQuota={settings.showCodexQuota ?? true}
                showGeminiQuota={settings.showGeminiQuota ?? true}
                quotasLoading={quotasLoading}
                onToggleCodexQuota={(showCodexQuota) => onUpdateSettings({ showCodexQuota })}
                onToggleGeminiQuota={(showGeminiQuota) => onUpdateSettings({ showGeminiQuota })}
                onRefreshQuotas={onRefreshQuotas}
                onNotify={onNotify}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
