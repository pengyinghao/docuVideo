import * as React from 'react'
import {
  Bot,
  Check,
  CheckCircle2,
  Copy,
  FolderOpen,
  Loader2,
  RefreshCw,
  Save,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react'
import { Badge, Button, Card, Input, Switch } from '@/components/ui'
import type { ExternalAgentInfo } from '@/lib/tauriBindings'
import { tauriApi } from '@/lib/tauriBridge'
import { formatAppError } from '@/lib/tauriMappers'

const DEMO_AGENTS: ExternalAgentInfo[] = [
  {
    id: 'codex',
    enabled: false,
    executablePath: null,
    homeDir: null,
    model: null,
    extraArgs: [],
    detectedVersion: 'codex-cli 0.180.0 (演示)',
    loginStatus: 'logged_in',
    loginIdentity: 'ChatGPT (演示)',
    lastCheckedAt: null,
    lastMessage: '浏览器预览模式演示数据；请在 Tauri 桌面端执行真实检测。',
    updatedAt: '',
    defaultExecutablePath: '/Users/demo/Library/pnpm/bin/codex',
    defaultHomeDir: '/Users/demo/.codex',
    effectiveExecutablePath: '/Users/demo/Library/pnpm/bin/codex',
    executableFound: true,
    suggestedLoginCommand: 'codex login',
  },
  {
    id: 'agy',
    enabled: false,
    executablePath: null,
    homeDir: null,
    model: null,
    extraArgs: [],
    detectedVersion: '1.6.4 (演示)',
    loginStatus: 'logged_out',
    loginIdentity: null,
    lastCheckedAt: null,
    lastMessage: '浏览器预览模式演示数据；请在 Tauri 桌面端执行真实检测。',
    updatedAt: '',
    defaultExecutablePath: '/Users/demo/.local/bin/agy',
    defaultHomeDir: null,
    effectiveExecutablePath: '/Users/demo/.local/bin/agy',
    executableFound: true,
    suggestedLoginCommand: 'agy login',
  },
]

interface AgentDraft {
  enabled: boolean
  executablePath: string
  homeDir: string
  model: string
  extraArgsText: string
}

function toDraft(agent: ExternalAgentInfo): AgentDraft {
  return {
    enabled: agent.enabled,
    executablePath: agent.executablePath ?? '',
    homeDir: agent.homeDir ?? '',
    model: agent.model ?? '',
    extraArgsText: (agent.extraArgs ?? []).join(' '),
  }
}

function formatCheckedTime(iso: string | null): string {
  if (!iso) return '尚未检测'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('zh-CN', { hour12: false })
}

export function ExternalAgentsSection({
  isTauri = false,
  showCodexQuota = true,
  showGeminiQuota = true,
  quotasLoading = false,
  onToggleCodexQuota,
  onToggleGeminiQuota,
  onRefreshQuotas,
  onNotify,
}: {
  isTauri?: boolean
  showCodexQuota?: boolean
  showGeminiQuota?: boolean
  quotasLoading?: boolean
  onToggleCodexQuota?: (checked: boolean) => void
  onToggleGeminiQuota?: (checked: boolean) => void
  onRefreshQuotas?: () => void
  onNotify?: (message: string, tone?: 'success' | 'info' | 'warning' | 'error') => void
}) {
  const [agents, setAgents] = React.useState<ExternalAgentInfo[]>(isTauri ? [] : DEMO_AGENTS)
  const [drafts, setDrafts] = React.useState<Record<string, AgentDraft>>(() =>
    isTauri
      ? {}
      : Object.fromEntries(DEMO_AGENTS.map((a) => [a.id, toDraft(a)]))
  )
  const [loading, setLoading] = React.useState(isTauri)
  const [savingId, setSavingId] = React.useState<string | null>(null)
  const [checkingId, setCheckingId] = React.useState<string | null>(null)
  const [copiedId, setCopiedId] = React.useState<string | null>(null)
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null)

  const loadAgents = React.useCallback(async () => {
    if (!isTauri) {
      setAgents(DEMO_AGENTS)
      setDrafts(Object.fromEntries(DEMO_AGENTS.map((a) => [a.id, toDraft(a)])))
      setLoading(false)
      return
    }
    setLoading(true)
    setErrorMsg(null)
    try {
      const list = await tauriApi.listExternalAgents()
      setAgents(list)
      setDrafts(Object.fromEntries(list.map((a) => [a.id, toDraft(a)])))
    } catch (err) {
      setErrorMsg(formatAppError(err, '加载外部智能体配置失败'))
    } finally {
      setLoading(false)
    }
  }, [isTauri])

  React.useEffect(() => {
    void loadAgents()
  }, [loadAgents])

  const patchDraft = (agentId: string, patch: Partial<AgentDraft>) => {
    setDrafts((prev) => ({
      ...prev,
      [agentId]: {
        ...(prev[agentId] ?? {
          enabled: false,
          executablePath: '',
          homeDir: '',
          model: '',
          extraArgsText: '',
        }),
        ...patch,
      },
    }))
  }

  const handleSave = async (agentId: string) => {
    const draft = drafts[agentId]
    if (!draft) return
    if (!isTauri) {
      onNotify?.('浏览器预览模式无法写入 SQLite，请在 Tauri 桌面端保存配置', 'info')
      return
    }
    setSavingId(agentId)
    try {
      const extraArgs = draft.extraArgsText
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean)
      const updated = await tauriApi.updateExternalAgentConfig(agentId, {
        enabled: draft.enabled,
        executablePath: draft.executablePath.trim(),
        homeDir: draft.homeDir.trim(),
        model: draft.model.trim(),
        extraArgs,
      })
      setAgents((prev) => prev.map((a) => (a.id === agentId ? updated : a)))
      setDrafts((prev) => ({ ...prev, [agentId]: toDraft(updated) }))
      onNotify?.(`已保存 ${agentId.toUpperCase()} 配置`)
    } catch (err) {
      onNotify?.(formatAppError(err, `保存 ${agentId.toUpperCase()} 配置失败`), 'error')
    } finally {
      setSavingId(null)
    }
  }

  const handleCheck = async (agentId: string) => {
    if (!isTauri) {
      onNotify?.('浏览器预览模式无法调用本机 CLI，请在 Tauri 桌面端执行检测', 'info')
      return
    }
    setCheckingId(agentId)
    try {
      const updated = await tauriApi.checkExternalAgent(agentId)
      setAgents((prev) => prev.map((a) => (a.id === agentId ? updated : a)))
      setDrafts((prev) => ({ ...prev, [agentId]: toDraft(updated) }))
      const tone =
        updated.loginStatus === 'logged_in'
          ? 'success'
          : updated.loginStatus === 'logged_out'
            ? 'warning'
            : 'info'
      onNotify?.(
        `${agentId.toUpperCase()} 检测完成：${
          updated.loginStatus === 'logged_in'
            ? `已登录${updated.loginIdentity ? `（${updated.loginIdentity}）` : ''}`
            : updated.loginStatus === 'logged_out'
              ? '未登录'
              : '状态未知'
        }`,
        tone
      )
    } catch (err) {
      onNotify?.(formatAppError(err, `检测 ${agentId.toUpperCase()} 失败`), 'error')
    } finally {
      setCheckingId(null)
    }
  }

  const handlePickExecutable = async (agentId: string) => {
    if (!isTauri) return
    try {
      const picked = await tauriApi.pickFile('executable')
      if (picked) {
        patchDraft(agentId, { executablePath: picked })
      }
    } catch (err) {
      onNotify?.(formatAppError(err, '选择可执行文件失败'), 'error')
    }
  }

  const handlePickHomeDir = async (agentId: string) => {
    if (!isTauri) return
    try {
      const picked = await tauriApi.pickFile('directory')
      if (picked) {
        patchDraft(agentId, { homeDir: picked })
      }
    } catch (err) {
      onNotify?.(formatAppError(err, '选择状态目录失败'), 'error')
    }
  }

  const handleCopyLogin = async (agent: ExternalAgentInfo) => {
    const cmd = agent.suggestedLoginCommand
    try {
      await navigator.clipboard.writeText(cmd)
      setCopiedId(agent.id)
      onNotify?.(`已复制登录命令：${cmd}`)
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === agent.id ? null : cur))
      }, 2000)
    } catch {
      onNotify?.(`请手动复制执行：${cmd}`, 'info')
    }
  }

  return (
    <div className="space-y-3 lg:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#ddf3ec] text-[#0e9f8a]">
            <Terminal className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-base font-bold text-[#173342]">外部智能体（Codex / AGY）</h2>
            <p className="text-xs text-[#617981]">
              官方 CLI 自身管理凭据，docuVideo 不读取、不复制或保存任何 OAuth 令牌
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {!isTauri && (
            <Badge variant="warning" className="text-[10px]">
              演示模式（桌面端真实检测）
            </Badge>
          )}
          <Badge variant="neutral" className="gap-1 text-[10px]">
            <ShieldCheck className="h-3 w-3" />
            无 shell 注入
          </Badge>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void loadAgents()}
            disabled={!isTauri || loading}
            aria-label="刷新外部智能体状态"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-[#f2c6c6] bg-[#fff5f5] px-4 py-2.5 text-xs text-[#b33838]">
          {errorMsg}
        </div>
      )}

      <Card className="flex flex-wrap items-center justify-between gap-4 border-[#d7ebe2] bg-[#f6fcf9] px-5 py-3.5">
        <div className="space-y-0.5">
          <div className="text-xs font-bold text-[#173342]">侧栏底部额度显示</div>
          <p className="text-[11px] text-[#617981]">
            额度来自本机官方 CLI 实时查询，不读取或保存令牌；两个都关闭时隐藏底部额度区域
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-[#173342]">
            <Switch
              checked={showCodexQuota}
              onCheckedChange={(checked) => onToggleCodexQuota?.(Boolean(checked))}
              aria-label="底部显示 Codex 剩余额度"
            />
            <span>底部显示 Codex 剩余额度</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-[#173342]">
            <Switch
              checked={showGeminiQuota}
              onCheckedChange={(checked) => onToggleGeminiQuota?.(Boolean(checked))}
              aria-label="底部显示 Gemini 剩余额度"
            />
            <span>底部显示 Gemini 剩余额度</span>
          </label>
          <Button
            variant="outline"
            size="sm"
            disabled={quotasLoading}
            onClick={() => onRefreshQuotas?.()}
            className="h-8 gap-1.5"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${quotasLoading ? 'animate-spin' : ''}`} />
            立即刷新
          </Button>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {agents.map((agent) => {
          const isCodex = agent.id === 'codex'
          const draft = drafts[agent.id] ?? toDraft(agent)
          const busySave = savingId === agent.id
          const busyCheck = checkingId === agent.id
          const statusBadge =
            agent.loginStatus === 'logged_in' ? (
              <Badge variant="default" className="gap-1 text-[10px]">
                <CheckCircle2 className="h-3 w-3" />
                已登录{agent.loginIdentity ? ` · ${agent.loginIdentity}` : ''}
              </Badge>
            ) : agent.loginStatus === 'logged_out' ? (
              <Badge variant="warning" className="gap-1 text-[10px]">
                <XCircle className="h-3 w-3" />
                未登录
              </Badge>
            ) : (
              <Badge variant="neutral" className="text-[10px]">
                未检测
              </Badge>
            )

          return (
            <Card key={agent.id} className="flex flex-col justify-between space-y-4 p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                      isCodex ? 'bg-[#e7f4ef] text-[#0b6b5c]' : 'bg-[#eef3ff] text-[#4c6ef5]'
                    }`}
                  >
                    <Bot className="h-5 w-5" />
                  </span>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-bold text-[#173342]">
                        {isCodex ? 'Codex CLI' : 'AGY CLI'}
                      </h3>
                      {statusBadge}
                    </div>
                    <p className="mt-0.5 text-xs text-[#617981]">
                      {isCodex
                        ? '支持自定义 CODEX_HOME 状态目录；默认 ~/.codex'
                        : '留空继承本机现有 AGY 登录；指定目录则启用独立隔离 HOME'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-[#5a7280]">启用</span>
                  <Switch
                    checked={draft.enabled}
                    onCheckedChange={(checked) =>
                      patchDraft(agent.id, { enabled: Boolean(checked) })
                    }
                    aria-label={`启用 ${agent.id}`}
                  />
                </div>
              </div>

              <div className="space-y-3 text-xs">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[#5a7280]">
                    <span className="font-medium">可执行文件路径</span>
                    <span className="truncate font-mono text-[10px] text-[#7a929e]">
                      自动检测：{agent.defaultExecutablePath ?? '未在 PATH 找到'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Input
                      value={draft.executablePath}
                      onChange={(e) =>
                        patchDraft(agent.id, { executablePath: e.target.value })
                      }
                      placeholder={agent.defaultExecutablePath ?? `留空则自动探测 ${agent.id}`}
                      className="h-8 flex-1 font-mono text-[11px]"
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!isTauri}
                      onClick={() => void handlePickExecutable(agent.id)}
                      className="h-8 px-2.5"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      选择
                    </Button>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[#5a7280]">
                    <span className="font-medium">状态目录（可选）</span>
                    <span className="truncate font-mono text-[10px] text-[#7a929e]">
                      {isCodex
                        ? `默认：${agent.defaultHomeDir ?? '~/.codex'}`
                        : '留空 = 本机现有登录'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Input
                      value={draft.homeDir}
                      onChange={(e) => patchDraft(agent.id, { homeDir: e.target.value })}
                      placeholder={
                        isCodex
                          ? '留空使用 ~/.codex，或选择独立 CODEX_HOME'
                          : '留空继承本机登录，或选择独立隔离 HOME 目录'
                      }
                      className="h-8 flex-1 font-mono text-[11px]"
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!isTauri}
                      onClick={() => void handlePickHomeDir(agent.id)}
                      className="h-8 px-2.5"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      选择
                    </Button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <div className="font-medium text-[#5a7280]">默认模型（可选）</div>
                    <Input
                      value={draft.model}
                      onChange={(e) => patchDraft(agent.id, { model: e.target.value })}
                      placeholder={isCodex ? '如 o3 / gpt-5-codex' : '留空使用 CLI 默认'}
                      className="h-8 font-mono text-[11px]"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="font-medium text-[#5a7280]">额外参数（白名单）</div>
                    <Input
                      value={draft.extraArgsText}
                      onChange={(e) =>
                        patchDraft(agent.id, { extraArgsText: e.target.value })
                      }
                      placeholder={isCodex ? '如 --full-auto' : '如 --quiet'}
                      className="h-8 font-mono text-[11px]"
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-1.5 rounded-xl bg-[#f5fbf8] px-3.5 py-2.5 text-[11px] text-[#46616e]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    版本：
                    <span className="font-mono font-semibold text-[#173342]">
                      {agent.detectedVersion ?? '未检测'}
                    </span>
                  </span>
                  <span className="text-[#7a929e]">
                    最后检测：{formatCheckedTime(agent.lastCheckedAt)}
                  </span>
                </div>
                {agent.lastMessage && (
                  <div className="break-all text-[#5a7280]">{agent.lastMessage}</div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#ebf3ef] pt-3">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void handleCopyLogin(agent)}
                  className="h-8 gap-1.5 px-2.5 text-xs"
                >
                  {copiedId === agent.id ? (
                    <Check className="h-3.5 w-3.5 text-[#0e9f8a]" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  复制登录命令
                </Button>
                <div className="flex items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busyCheck || !isTauri}
                    onClick={() => void handleCheck(agent.id)}
                    className="h-8 gap-1.5"
                  >
                    {busyCheck ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    检测
                  </Button>
                  <Button
                    size="sm"
                    disabled={busySave || !isTauri}
                    onClick={() => void handleSave(agent.id)}
                    className="h-8 gap-1.5"
                  >
                    {busySave ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    保存
                  </Button>
                </div>
              </div>
            </Card>
          )
        })}
      </div>
    </div>
  )
}
