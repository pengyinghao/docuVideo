import {
  Activity,
  CheckCircle2,
  Cloud,
  Cpu,
  Download,
  Play,
  RefreshCw,
  Server,
  Square,
  Trash2,
} from 'lucide-react'
import { Badge, Button, Card, Switch } from '@/components/ui'
import type {
  AppInfo,
  SidecarHealth,
  SidecarLogEvent,
  SidecarStatusInfo,
} from '@/lib/tauriBindings'
import type { AppSettings, LocalModelItem } from '@/types/app'

interface LocalModelCardProps {
  settings: AppSettings
  onUpdate: (patch: Partial<AppSettings>) => void
  onToggleModel: (modelId: string) => void
  isTauri?: boolean
  appInfo?: AppInfo | null
  sidecarStatus?: SidecarStatusInfo | null
  sidecarHealth?: SidecarHealth | null
  sidecarLogs?: SidecarLogEvent[]
  onStartSidecar?: () => void
  onStopSidecar?: () => void
  onCheckSidecarHealth?: () => void
  onRefreshSidecarStatus?: () => void
}

const ROLE_BADGE_VARIANT: Record<LocalModelItem['role'], 'info' | 'default' | 'warning' | 'neutral'> = {
  VLM: 'info',
  LLM: 'default',
  ASR: 'warning',
  TTS: 'neutral',
}

export function LocalModelCard({
  settings,
  onUpdate,
  onToggleModel,
  isTauri = false,
  appInfo,
  sidecarStatus,
  sidecarHealth,
  sidecarLogs = [],
  onStartSidecar,
  onStopSidecar,
  onCheckSidecarHealth,
  onRefreshSidecarStatus,
}: LocalModelCardProps) {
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

  return (
    <Card className="space-y-4 p-5 lg:col-span-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#ddf3ec] text-[#0e9f8a]">
            <Cpu className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-base font-bold text-[#173342]">模型与推理（本机 macOS 优先）</h2>
            <p className="mt-0.5 text-xs text-[#617981]">
              设备：{settings.deviceProfile} · 默认全流程本地推理，无需依赖云端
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

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {settings.localModels.map((model) => {
          const isReady = model.status === 'ready'
          return (
            <div
              key={model.id}
              className="flex items-start justify-between gap-3 rounded-2xl border border-[#e0efe8] bg-[#fafefd] p-3.5"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={ROLE_BADGE_VARIANT[model.role]} className="px-2 py-0 text-[10px]">
                    {model.role}
                  </Badge>
                  <span className="text-sm font-bold text-[#173342]">{model.name}</span>
                  <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                    {model.framework}
                  </Badge>
                  <Badge variant="neutral" className="px-1.5 py-0 text-[10px]">
                    {model.quantization}
                  </Badge>
                </div>
                <p className="text-xs text-[#617981]">{model.purpose}</p>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#7a929e] tabular-nums">
                  <span>磁盘占用：{model.sizeGb.toFixed(1)} GB</span>
                  <span>峰值内存：约 {model.memoryGb.toFixed(1)} GB</span>
                </div>
              </div>

              <div className="flex shrink-0 flex-col items-end gap-1.5">
                {isReady ? (
                  <>
                    <Badge variant="default" className="gap-1 text-[10px]">
                      <CheckCircle2 className="h-3 w-3" />
                      已下载
                    </Badge>
                    <button
                      type="button"
                      onClick={() => onToggleModel(model.id)}
                      className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-[#7a929e] hover:text-[#cc3d3d]"
                    >
                      <Trash2 className="h-3 w-3" />
                      移除权重
                    </button>
                  </>
                ) : (
                  <>
                    <Badge variant="warning" className="text-[10px]">
                      未下载
                    </Badge>
                    <Button size="sm" variant="secondary" className="h-7 px-2.5 text-[11px]" onClick={() => onToggleModel(model.id)}>
                      <Download className="h-3 w-3" />
                      下载
                    </Button>
                  </>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {isTauri && (
        <div className="space-y-2.5 rounded-2xl border border-[#dfede7] bg-[#f7fcfa] p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={isSidecarRunning ? 'default' : 'neutral'} className="text-[10px]">
                Python Sidecar：{sidecarStateLabel}
              </Badge>
              {sidecarHealth?.healthy && (
                <Badge variant="info" className="text-[10px] tabular-nums">
                  健康 · {sidecarHealth.latencyMs}ms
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
                  [{entry.stream}] {entry.line}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Card>
  )
}
