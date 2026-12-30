import {
  Activity,
  Play,
  RefreshCw,
  Server,
  Square,
} from 'lucide-react'
import { Badge, Button, Card, Switch } from '@/components/ui'
import type {
  AppInfo,
  SidecarHealth,
  SidecarLogEvent,
  SidecarStatusInfo,
} from '@/lib/tauriBindings'
import type { AppSettings } from '@/types/app'

interface RuntimeStatusCardProps {
  settings: AppSettings
  isTauri?: boolean
  appInfo?: AppInfo | null
  sidecarStatus?: SidecarStatusInfo | null
  sidecarHealth?: SidecarHealth | null
  sidecarLogs?: SidecarLogEvent[]
  onUpdate: (patch: Partial<AppSettings>) => void
  onStartSidecar?: () => void
  onStopSidecar?: () => void
  onCheckSidecarHealth?: () => void
  onRefreshSidecarStatus?: () => void
}

export function RuntimeStatusCard({
  settings,
  isTauri = false,
  appInfo,
  sidecarStatus,
  sidecarHealth,
  sidecarLogs = [],
  onUpdate,
  onStartSidecar,
  onStopSidecar,
  onCheckSidecarHealth,
  onRefreshSidecarStatus,
}: RuntimeStatusCardProps) {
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
    <Card className="space-y-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#ddf3ec] text-[#0e9f8a]">
            <Server className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-base font-bold text-[#173342]">本地推理服务与运行态</h2>
            <p className="mt-0.5 text-xs text-[#617981]">
              设备：{settings.deviceProfile} · 管理 Python Sidecar、Ollama 推理后端与健康检查
            </p>
          </div>
        </div>

        <div className="inline-flex items-center gap-2 rounded-full border border-[#d6ebe2] bg-[#f4fbf8] px-3 py-1.5 text-xs">
          <Server className="h-3.5 w-3.5 text-[#0e9f8a]" />
          <span className="font-medium text-[#173342]">本地服务 {sidecarStateLabel}</span>
          <span className="font-mono text-[11px] text-[#617981]">:{settings.localServicePort}</span>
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
      </div>

      <div className="space-y-3 rounded-2xl border border-[#dfede7] bg-[#f7fcfa] p-3.5 text-xs">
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
              >
                Ollama：{sidecarHealth.ollama.healthy ? `在线 ${sidecarHealth.ollama.latencyMs}ms` : '未就绪'}
              </Badge>
            )}
            {sidecarHealth?.bridge && (
              <Badge
                variant={sidecarHealth.bridge.healthy ? 'default' : 'warning'}
                className="text-[10px] tabular-nums"
              >
                推理桥：{sidecarHealth.bridge.healthy ? `在线 ${sidecarHealth.bridge.latencyMs}ms` : '未就绪'}
              </Badge>
            )}
          </div>
          {isTauri && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant="secondary" className="px-3" onClick={onStartSidecar}>
                <Play className="h-3 w-3" />
                启动
              </Button>
              <Button size="sm" variant="outline" className="px-3" onClick={onStopSidecar}>
                <Square className="h-3 w-3" />
                停止
              </Button>
              <Button size="sm" variant="outline" className="px-3" onClick={onCheckSidecarHealth}>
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
          )}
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
          <div className="max-h-36 overflow-y-auto rounded-xl bg-[#0d1c24] p-2.5 font-mono text-[10px] leading-relaxed text-[#cfe7df]">
            {sidecarLogs.slice(-24).map((entry, idx) => (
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
    </Card>
  )
}
