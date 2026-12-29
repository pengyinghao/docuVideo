import { LocalModelCard } from '@/components/features/settings/LocalModelCard'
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
  SidecarHealth,
  SidecarLogEvent,
  SidecarStatusInfo,
} from '@/lib/tauriBindings'
import type { AppSettings, VoicePresetItem } from '@/types/app'

interface SettingsPageProps {
  settings: AppSettings
  voicePresets?: VoicePresetItem[]
  isTauri?: boolean
  appInfo?: AppInfo | null
  sidecarStatus?: SidecarStatusInfo | null
  sidecarHealth?: SidecarHealth | null
  sidecarLogs?: SidecarLogEvent[]
  onUpdateSettings: (patch: Partial<AppSettings>) => void
  onToggleLocalModel: (modelId: string) => void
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
  isTauri,
  appInfo,
  sidecarStatus,
  sidecarHealth,
  sidecarLogs,
  onUpdateSettings,
  onToggleLocalModel,
  onClearCache,
  onClearModelCache,
  onStartSidecar,
  onStopSidecar,
  onCheckSidecarHealth,
  onRefreshSidecarStatus,
  onNotify,
}: SettingsPageProps) {
  return (
    <div className="mx-auto max-w-[1440px] space-y-5">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-[30px] font-bold tracking-tight text-[#173342]">设置</h1>
        <p className="text-sm text-[#5a7280]">管理本机 macOS 开源模型推理、预设声线与导出偏好</p>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <LocalModelCard
          settings={settings}
          onUpdate={onUpdateSettings}
          onToggleModel={onToggleLocalModel}
          isTauri={isTauri}
          appInfo={appInfo}
          sidecarStatus={sidecarStatus}
          sidecarHealth={sidecarHealth}
          sidecarLogs={sidecarLogs}
          onStartSidecar={onStartSidecar}
          onStopSidecar={onStopSidecar}
          onCheckSidecarHealth={onCheckSidecarHealth}
          onRefreshSidecarStatus={onRefreshSidecarStatus}
        />
        <VoiceSettingsCard
          settings={settings}
          voicePresets={voicePresets}
          onUpdate={onUpdateSettings}
        />
        <ApiBudgetCard
          settings={settings}
          isTauri={isTauri}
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
        />
      </div>
    </div>
  )
}
