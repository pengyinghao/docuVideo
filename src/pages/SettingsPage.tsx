import { LocalModelCard } from '@/components/features/settings/LocalModelCard'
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
import type {
  AppInfo,
  ModelProgressEvent,
  ModelsDirInfo,
  ModelStatusSummary,
  SidecarHealth,
  SidecarLogEvent,
  SidecarStatusInfo,
} from '@/lib/tauriBindings'
import type { AppSettings, LocalModelItem, VoicePresetItem } from '@/types/app'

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
  isTauri?: boolean
  appInfo?: AppInfo | null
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
  onCancelModelDownload?: (modelId: string) => void
  onVerifyModel?: (modelId: string) => void
  onDeleteModel?: (modelId: string) => void
  onSelectActiveModel?: (role: 'vlm' | 'llm' | 'asr', modelId: string) => void
  onOpenModelsDir?: () => void
  onChangeModelsDir?: (path: string) => Promise<boolean>
  onClearCache: () => void
  onClearModelCache: () => void
  onStartSidecar?: () => void
  onStopSidecar?: () => void
  onCheckSidecarHealth?: () => void
  onRefreshSidecarStatus?: () => void
  onNotify?: (message: string, tone?: 'success' | 'info' | 'warning' | 'error') => void
}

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
  isTauri,
  appInfo,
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
  onCancelModelDownload,
  onVerifyModel,
  onDeleteModel,
  onSelectActiveModel,
  onOpenModelsDir,
  onChangeModelsDir,
  onClearCache,
  onClearModelCache,
  onStartSidecar,
  onStopSidecar,
  onCheckSidecarHealth,
  onRefreshSidecarStatus,
  onNotify,
}: SettingsPageProps) {
  const installedCount = models.filter(
    (m) => m.status === 'installed' || m.status === 'ready'
  ).length

  return (
    <div className="mx-auto max-w-[1440px] space-y-5">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-[30px] font-bold tracking-tight text-[#173342]">设置</h1>
        <p className="text-sm text-[#5a7280]">管理本机统一模型目录、开源模型、声线试听、云端回退与外部智能体（Codex / AGY）</p>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <LocalModelCard
          settings={settings}
          onUpdate={onUpdateSettings}
          models={models}
          modelsDirInfo={modelsDirInfo}
          modelStatus={modelStatus}
          modelProgressMap={modelProgressMap}
          sidecarAvailable={sidecarAvailable}
          modelsMessage={modelsMessage}
          modelsLoading={modelsLoading}
          downloadingAll={downloadingAll}
          isTauri={isTauri}
          appInfo={appInfo}
          sidecarStatus={sidecarStatus}
          sidecarHealth={sidecarHealth}
          sidecarLogs={sidecarLogs}
          onRefreshModels={onRefreshModels}
          onDownloadModel={onDownloadModel}
          onDownloadAllMissing={onDownloadAllMissing}
          onCancelModelDownload={onCancelModelDownload}
          onVerifyModel={onVerifyModel}
          onDeleteModel={onDeleteModel}
          onSelectActiveModel={onSelectActiveModel}
          onOpenModelsDir={onOpenModelsDir}
          onChangeModelsDir={onChangeModelsDir}
          onStartSidecar={onStartSidecar}
          onStopSidecar={onStopSidecar}
          onCheckSidecarHealth={onCheckSidecarHealth}
          onRefreshSidecarStatus={onRefreshSidecarStatus}
          onNotify={onNotify}
        />
        <VoiceSettingsCard
          settings={settings}
          voicePresets={voicePresets}
          isTauri={isTauri}
          onUpdate={onUpdateSettings}
          onVoicePresetsLoaded={onVoicePresetsLoaded}
          onNotify={onNotify}
        />
        <ApiBudgetCard
          settings={settings}
          isTauri={isTauri}
          sidecarHealth={sidecarHealth}
          onUpdate={onUpdateSettings}
          onNotify={onNotify}
        />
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
    </div>
  )
}
