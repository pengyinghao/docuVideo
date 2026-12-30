import * as React from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Coins,
  KeyRound,
  Loader2,
  Mic,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  Wifi,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Input,
  Progress,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Slider,
  Switch,
} from '@/components/ui'
import { AudioWaveform } from '@/components/charts'
import { resolveMediaSrc } from '@/lib/media'
import type {
  BudgetSummary,
  CloudApiTestResult,
  SecretInfo,
  SidecarHealth,
} from '@/lib/tauriBindings'
import { tauriApi } from '@/lib/tauriBridge'
import { formatAppError, mapVoicePresetFromRust } from '@/lib/tauriMappers'
import type { AppSettings, VoicePresetItem } from '@/types/app'

export function VoiceSettingsCard({
  settings,
  voicePresets = [],
  isTauri = false,
  onUpdate,
  onVoicePresetsLoaded,
  onNotify,
}: {
  settings: AppSettings
  voicePresets?: VoicePresetItem[]
  isTauri?: boolean
  onUpdate: (patch: Partial<AppSettings>) => void
  onVoicePresetsLoaded?: (voices: VoicePresetItem[]) => void
  onNotify?: (message: string, tone?: 'success' | 'info' | 'warning' | 'error') => void
}) {
  const [liveVoices, setLiveVoices] = React.useState<VoicePresetItem[]>(voicePresets)
  const [syncing, setSyncing] = React.useState(false)
  const [loadingVoiceId, setLoadingVoiceId] = React.useState<string | null>(null)
  const [playingVoiceId, setPlayingVoiceId] = React.useState<string | null>(null)
  const [previewError, setPreviewError] = React.useState<string | null>(null)
  const [lastPreviewMeta, setLastPreviewMeta] = React.useState<{
    voiceId: string
    cached: boolean
  } | null>(null)
  const audioRef = React.useRef<HTMLAudioElement | null>(null)

  React.useEffect(() => {
    setLiveVoices(voicePresets)
  }, [voicePresets])

  const syncVoices = React.useCallback(async () => {
    if (!isTauri) return
    setSyncing(true)
    try {
      const rows = await tauriApi.syncVoicePresets()
      const mapped = rows.map(mapVoicePresetFromRust)
      setLiveVoices(mapped)
      onVoicePresetsLoaded?.(mapped)
    } catch {
      // Fall back to existing voicePresets without breaking UI
    } finally {
      setSyncing(false)
    }
  }, [isTauri, onVoicePresetsLoaded])

  React.useEffect(() => {
    void syncVoices()
  }, [syncVoices])

  React.useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause()
        audioRef.current.src = ''
      }
    }
  }, [])

  const stopAudio = React.useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current.currentTime = 0
    }
    setPlayingVoiceId(null)
  }, [])

  const handlePreview = async (voice: VoicePresetItem) => {
    setPreviewError(null)
    if (playingVoiceId === voice.id) {
      stopAudio()
      return
    }
    const verified = Boolean(voice.rightsVerified) && voice.licenseStatus !== 'unverified'
    if (!verified) {
      setPreviewError(`声线「${voice.name}」版权/许可尚未核验，无法选择或试听`)
      return
    }
    stopAudio()

    if (!isTauri) {
      setPlayingVoiceId(voice.id)
      setLastPreviewMeta({ voiceId: voice.id, cached: false })
      onNotify?.(`演示模式：模拟试听「${voice.name}」（桌面端调用 sidecar 真实合成）`, 'info')
      return
    }

    setLoadingVoiceId(voice.id)
    try {
      const res = await tauriApi.previewVoice(voice.id, voice.sampleText)
      const src = resolveMediaSrc(res.audioPath)
      const audio = audioRef.current ?? new Audio()
      audioRef.current = audio
      audio.src = src
      audio.onended = () => setPlayingVoiceId(null)
      audio.onerror = () => {
        setPlayingVoiceId(null)
        setPreviewError(`音频加载失败：${res.audioPath}`)
      }
      await audio.play()
      setPlayingVoiceId(voice.id)
      setLastPreviewMeta({ voiceId: voice.id, cached: res.cached })
    } catch (err) {
      const msg = formatAppError(err, '声线试听失败')
      setPreviewError(msg)
      onNotify?.(msg, 'error')
    } finally {
      setLoadingVoiceId(null)
    }
  }

  return (
    <Card className="flex flex-col justify-between space-y-4 p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#ddf3ec] text-[#0e9f8a]">
            <Mic className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-base font-bold text-[#173342]">声线管理（预设真人声线）</h2>
            <p className="mt-0.5 text-xs text-[#617981]">
              {isTauri
                ? '合并 SQLite 声线表与 sidecar /voices 实时核验状态'
                : '浏览器演示模式：模拟声线与试听（桌面端真实调用 sidecar 合成）'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {isTauri && (
            <Button
              variant="ghost"
              size="sm"
              className="h-[38px] w-[38px] p-0"
              disabled={syncing}
              onClick={() => void syncVoices()}
              aria-label="刷新声线状态"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            </Button>
          )}
          <Badge variant="default" className="shrink-0 gap-1 text-[10px]">
            <ShieldCheck className="h-3 w-3" />
            无声音克隆
          </Badge>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {liveVoices.map((voice) => {
          const verified = Boolean(voice.rightsVerified) && voice.licenseStatus !== 'unverified'
          const available = voice.available !== false
          const selectable = verified
          const selected = selectable && voice.id === settings.defaultVoiceId
          const playing = playingVoiceId === voice.id
          const loading = loadingVoiceId === voice.id

          return (
            <div
              key={voice.id}
              onClick={() => {
                if (!selectable) {
                  setPreviewError(`声线「${voice.name}」许可未核验（unverified），已禁止选择`)
                  return
                }
                setPreviewError(null)
                onUpdate({
                  defaultVoiceId: voice.id,
                  voiceProfile: `${voice.name} · ${voice.description}`,
                })
              }}
              className={`rounded-xl border p-2.5 transition-colors ${
                !selectable
                  ? 'cursor-not-allowed border-[#ececec] bg-[#f7f9f8] opacity-70'
                  : selected
                    ? 'cursor-pointer border-[#0e9f8a] bg-[#edf9f4]'
                    : 'cursor-pointer border-[#e3f0ea] bg-[#fafefd] hover:border-[#cbe4da]'
              }`}
              title={
                !selectable
                  ? '该声线版权/训练数据许可尚未核验，不可选、不可试听'
                  : voice.description
              }
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-xs font-bold text-[#173342]">
                      {voice.name}
                    </span>
                    {verified ? (
                      available ? (
                        voice.licenseStatus === 'preset' ? (
                          <Badge variant="info" className="px-1.5 py-0 text-[9px]">
                            可用 · 预置
                          </Badge>
                        ) : (
                          <Badge variant="default" className="px-1.5 py-0 text-[9px]">
                            可用
                          </Badge>
                        )
                      ) : (
                        <Badge variant="warning" className="px-1.5 py-0 text-[9px]">
                          待装模型
                        </Badge>
                      )
                    ) : (
                      <Badge variant="neutral" className="gap-0.5 px-1.5 py-0 text-[9px]">
                        <ShieldAlert className="h-2.5 w-2.5" />
                        未核验
                      </Badge>
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-[10px] text-[#7a929e]">
                    {voice.styleTag} · {voice.engineLabel}
                  </div>
                  {!verified && (
                    <div className="mt-0.5 text-[10px] text-[#a06a14]">
                      许可未核验，暂不可选或试听
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  disabled={!selectable || loading}
                  onClick={(e) => {
                    e.stopPropagation()
                    void handlePreview(voice)
                  }}
                  className={`flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full transition-colors ${
                    !selectable
                      ? 'cursor-not-allowed bg-[#eceff0] text-[#9aa9b0]'
                      : playing
                        ? 'cursor-pointer bg-[#0e9f8a] text-white'
                        : 'cursor-pointer bg-white text-[#0b6b5c] ring-1 ring-[#cce4db] hover:bg-[#edf9f4]'
                  }`}
                  aria-label={playing ? `停止试听${voice.name}` : `试听${voice.name}`}
                >
                  {loading ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : playing ? (
                    <Square className="h-2.5 w-2.5 fill-current" />
                  ) : (
                    <Play className="h-3 w-3 fill-current pl-0.5" />
                  )}
                </button>
              </div>
              {playing && (
                <div className="mt-1.5 flex items-center gap-2">
                  <AudioWaveform bars={22} playing className="h-4 flex-1" />
                  <span className="shrink-0 text-[10px] text-[#0e9f8a]">
                    {!isTauri
                      ? '演示播放'
                      : lastPreviewMeta?.voiceId === voice.id && lastPreviewMeta.cached
                        ? '缓存播放'
                        : '播放中'}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      stopAudio()
                    }}
                    className="cursor-pointer rounded p-0.5 text-[#5a7280] hover:bg-white"
                    aria-label="停止播放"
                  >
                    <Pause className="h-3 w-3" />
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </div>

      {previewError && (
        <div className="flex items-start gap-2 rounded-xl border border-[#f2c6c6] bg-[#fff5f5] px-3 py-2 text-[11px] text-[#b33838]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{previewError}</span>
        </div>
      )}

      <div className="space-y-2 border-t border-[#ebf3ef] pt-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <div className="text-xs font-medium text-[#5a7280]">默认语速</div>
            <Select
              value={settings.voiceSpeed}
              onValueChange={(v) => onUpdate({ voiceSpeed: v ?? settings.voiceSpeed })}
            >
              <SelectTrigger className="w-full">
                <SelectValue>{settings.voiceSpeed}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="0.9×（舒缓）">0.9×（舒缓）</SelectItem>
                <SelectItem value="1.0×（正常）">1.0×（正常）</SelectItem>
                <SelectItem value="1.15×（紧凑）">1.15×（紧凑）</SelectItem>
                <SelectItem value="1.25×（快节奏）">1.25×（快节奏）</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-medium text-[#5a7280]">
              <span>停顿/气口</span>
              <span className="tabular-nums text-[#173342]">
                {settings.defaultPauseLevel}% ({Math.round(settings.defaultPauseLevel * 8)}ms)
              </span>
            </div>
            <Slider
              value={settings.defaultPauseLevel}
              min={0}
              max={100}
              onValueChange={(v) =>
                onUpdate({ defaultPauseLevel: Array.isArray(v) ? v[0] : v })
              }
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-medium text-[#5a7280]">
              <span>情绪强度</span>
              <span className="tabular-nums text-[#173342]">{settings.defaultEmotionLevel}%</span>
            </div>
            <Slider
              value={settings.defaultEmotionLevel}
              min={0}
              max={100}
              onValueChange={(v) =>
                onUpdate({ defaultEmotionLevel: Array.isArray(v) ? v[0] : v })
              }
            />
          </div>
        </div>
        <p className="text-[10px] text-[#7a929e]">
          参数映射：调用 sidecar <code className="font-mono">pipeline.voice</code> 时映射为规范键{' '}
          <code className="font-mono">{'{speed, pitch: 0, pauseMs}'}</code>（停顿 0–100% → 0–800ms）；情绪强度仅持久化备用，不传非法键。
        </p>
      </div>
    </Card>
  )
}

export function ApiBudgetCard({
  settings,
  isTauri = false,
  sidecarHealth,
  onUpdate,
  onNotify,
}: {
  settings: AppSettings
  isTauri?: boolean
  sidecarHealth?: SidecarHealth | null
  onUpdate: (patch: Partial<AppSettings>) => void
  onNotify?: (message: string, tone?: 'success' | 'info' | 'warning' | 'error') => void
}) {
  const [editingEpisodeCap, setEditingEpisodeCap] = React.useState(false)
  const [editingMonthlyCap, setEditingMonthlyCap] = React.useState(false)
  const [budgetSummary, setBudgetSummary] = React.useState<BudgetSummary | null>(null)
  const [secretInfo, setSecretInfo] = React.useState<SecretInfo | null>(null)
  const [apiKeyDraft, setApiKeyDraft] = React.useState('')
  const [baseUrlDraft, setBaseUrlDraft] = React.useState(settings.cloudApiBaseUrl ?? '')
  const [modelDraft, setModelDraft] = React.useState(settings.cloudApiModel ?? '')
  const [secretBusy, setSecretBusy] = React.useState(false)
  const [configBusy, setConfigBusy] = React.useState(false)
  const [testing, setTesting] = React.useState(false)
  const [testResult, setTestResult] = React.useState<CloudApiTestResult | null>(null)

  React.useEffect(() => {
    setBaseUrlDraft(settings.cloudApiBaseUrl ?? '')
  }, [settings.cloudApiBaseUrl])

  React.useEffect(() => {
    setModelDraft(settings.cloudApiModel ?? '')
  }, [settings.cloudApiModel])

  const loadBudgetSummary = React.useCallback(async () => {
    if (!isTauri) return
    try {
      const summary = await tauriApi.getBudgetSummary()
      setBudgetSummary(summary)
    } catch {
      // Ignore transient errors
    }
  }, [isTauri])

  React.useEffect(() => {
    if (!isTauri) return
    let cancelled = false
    void loadBudgetSummary()
    tauriApi
      .getSecret('cloud_api_key')
      .then((info) => {
        if (!cancelled) setSecretInfo(info)
      })
      .catch(() => {
        // Keychain may be unavailable in headless environments
      })
    return () => {
      cancelled = true
    }
  }, [isTauri, loadBudgetSummary, settings.episodeBudgetLimit, settings.monthlyBudgetLimit])

  const cloudConfigured =
    Boolean(baseUrlDraft.trim()) && Boolean(modelDraft.trim()) && Boolean(secretInfo?.exists)

  const handleSaveSecret = async () => {
    const trimmed = apiKeyDraft.trim()
    if (!trimmed) return
    if (!isTauri) {
      onNotify?.('浏览器预览模式无法写入系统钥匙串，请在 Tauri 桌面端配置', 'info')
      return
    }
    setSecretBusy(true)
    try {
      const saved = await tauriApi.setSecret('cloud_api_key', trimmed)
      setSecretInfo(saved)
      setApiKeyDraft('')
      onNotify?.('API Key 已写入系统钥匙串（SQLite 不保存明文）')
    } catch (err) {
      onNotify?.(formatAppError(err, '保存密钥失败'), 'error')
    } finally {
      setSecretBusy(false)
    }
  }

  const handleDeleteSecret = async () => {
    if (!isTauri) return
    setSecretBusy(true)
    try {
      await tauriApi.deleteSecret('cloud_api_key')
      setSecretInfo({ key: 'cloud_api_key', exists: false, maskedValue: null, updatedAt: null })
      if (settings.cloudApiEnabled) {
        const res = await tauriApi.saveCloudApiConfig({
          baseUrl: baseUrlDraft.trim() || undefined,
          model: modelDraft.trim() || undefined,
          enabled: false,
        })
        onUpdate({
          cloudApiEnabled: res.settings.cloudApiEnabled,
          cloudApiBaseUrl: res.settings.cloudApiBaseUrl ?? '',
          cloudApiModel: res.settings.cloudApiModel ?? '',
        })
      }
      onNotify?.('已从系统钥匙串删除 cloud_api_key 并关闭云端开关')
    } catch (err) {
      onNotify?.(formatAppError(err, '删除密钥失败'), 'error')
    } finally {
      setSecretBusy(false)
    }
  }

  const handleSaveCloudConfig = async (nextEnabled?: boolean) => {
    if (!isTauri) {
      onNotify?.('浏览器预览模式无法保存云端配置，请在 Tauri 桌面端操作', 'info')
      return
    }
    const targetEnabled = nextEnabled !== undefined ? nextEnabled : settings.cloudApiEnabled
    setConfigBusy(true)
    try {
      const res = await tauriApi.saveCloudApiConfig({
        baseUrl: baseUrlDraft.trim() || undefined,
        model: modelDraft.trim() || undefined,
        enabled: targetEnabled,
      })
      onUpdate({
        cloudApiEnabled: res.settings.cloudApiEnabled,
        cloudApiBaseUrl: res.settings.cloudApiBaseUrl ?? '',
        cloudApiModel: res.settings.cloudApiModel ?? '',
      })
      onNotify?.(res.message, res.cloudEnvActive ? 'success' : 'info')
    } catch (err) {
      onNotify?.(formatAppError(err, '保存云端配置失败'), 'error')
    } finally {
      setConfigBusy(false)
    }
  }

  const handleTestConnection = async () => {
    if (!isTauri) {
      onNotify?.('浏览器预览模式无法测试连接，请在 Tauri 桌面端操作', 'info')
      return
    }
    setTesting(true)
    setTestResult(null)
    try {
      const res = await tauriApi.testCloudApiConnection({
        baseUrl: baseUrlDraft.trim() || undefined,
        model: modelDraft.trim() || undefined,
      })
      setTestResult(res)
      onNotify?.(res.message, res.ok ? 'success' : 'warning')
    } catch (err) {
      onNotify?.(formatAppError(err, '连接测试失败'), 'error')
    } finally {
      setTesting(false)
    }
  }

  const monthlyUsed = budgetSummary ? budgetSummary.monthlyUsed : 0
  const monthlyReserved = budgetSummary ? budgetSummary.monthlyReserved : 0
  const monthlyRemaining = budgetSummary
    ? budgetSummary.monthlyRemaining
    : Math.max(0, settings.monthlyBudgetLimit - monthlyUsed)
  const monthlyPct = Math.min(
    100,
    Math.round(((monthlyUsed + monthlyReserved) / Math.max(settings.monthlyBudgetLimit, 0.01)) * 100)
  )

  return (
    <Card className="flex flex-col justify-between space-y-4 p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#eef3ff] text-[#4c6ef5]">
            <Coins className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-base font-bold text-[#173342]">云端 API 与预算（可选）</h2>
            <p className="mt-0.5 text-xs text-[#617981]">
              默认关闭；启用后，本地模型不可用时 sidecar 可走云端 OpenAI 兼容 LLM（脚本/润色等）
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {settings.cloudApiEnabled ? (
            <Badge variant="default" className="gap-1 px-2.5 py-1 text-[10px] font-semibold">
              <CheckCircle2 className="h-3 w-3" />
              已启用（回退可用）
            </Badge>
          ) : cloudConfigured ? (
            <Badge variant="info" className="gap-1 px-2.5 py-1 text-[10px] font-semibold">
              <Cloud className="h-3 w-3" />
              已配置未启用
            </Badge>
          ) : (
            <Badge variant="neutral" className="gap-1 px-2.5 py-1 text-[10px] font-semibold">
              <Cloud className="h-3 w-3" />
              默认关闭（本地模式）
            </Badge>
          )}
        </div>
      </div>

      {/* Budget Row — real SQLite task aggregations */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <div className="text-xs font-medium text-[#5a7280]">单集云端上限</div>
          <div className="mt-1 flex items-center gap-2">
            {editingEpisodeCap ? (
              <Input
                type="number"
                step="0.1"
                min="0"
                max="100"
                prefix="$"
                value={settings.episodeBudgetLimit}
                onChange={(e) =>
                  onUpdate({ episodeBudgetLimit: Math.max(0, Number(e.target.value) || 0) })
                }
                onBlur={() => setEditingEpisodeCap(false)}
                className="w-28 font-bold tabular-nums"
                autoFocus
              />
            ) : (
              <>
                <span className="text-2xl font-extrabold text-[#0e9f8a] tabular-nums">
                  ${settings.episodeBudgetLimit.toFixed(2)}
                </span>
                <button
                  type="button"
                  onClick={() => setEditingEpisodeCap(true)}
                  className="inline-flex h-[36px] w-[36px] cursor-pointer items-center justify-center rounded-lg text-[#7a929e] hover:bg-[#eff7f3] hover:text-[#0e9f8a]"
                  aria-label="编辑单集预算上限"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
          <div className="mt-1 text-[11px] text-[#7a929e]">
            {budgetSummary?.currencyNote ?? '美元（USD）· 仅在开启云端 API 时计费'}
          </div>
        </div>

        <div className="sm:border-l sm:border-[#ebf3ef] sm:pl-4">
          <div className="flex items-center justify-between text-xs font-medium text-[#5a7280]">
            <span>月度云端上限{budgetSummary?.month ? `（${budgetSummary.month}）` : ''}</span>
            {isTauri && (
              <button
                type="button"
                onClick={() => void loadBudgetSummary()}
                className="inline-flex h-[36px] w-[36px] cursor-pointer items-center justify-center rounded-lg text-[#7a929e] hover:bg-[#eff7f3] hover:text-[#0e9f8a]"
                aria-label="刷新预算统计"
              >
                <RefreshCw className="h-3 w-3" />
              </button>
            )}
          </div>
          <div className="mt-1 flex items-center gap-2">
            {editingMonthlyCap ? (
              <Input
                type="number"
                step="5"
                min="0"
                max="1000"
                prefix="$"
                value={settings.monthlyBudgetLimit}
                onChange={(e) =>
                  onUpdate({ monthlyBudgetLimit: Math.max(0, Number(e.target.value) || 0) })
                }
                onBlur={() => setEditingMonthlyCap(false)}
                className="w-28 font-bold tabular-nums"
                autoFocus
              />
            ) : (
              <>
                <span className="text-2xl font-extrabold text-[#0e9f8a] tabular-nums">
                  ${settings.monthlyBudgetLimit.toFixed(2)}
                </span>
                <button
                  type="button"
                  onClick={() => setEditingMonthlyCap(true)}
                  className="inline-flex h-[36px] w-[36px] cursor-pointer items-center justify-center rounded-lg text-[#7a929e] hover:bg-[#eff7f3] hover:text-[#0e9f8a]"
                  aria-label="编辑月度预算上限"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
          <div className="mt-1 text-[11px] text-[#617981] tabular-nums">
            已用 ${monthlyUsed.toFixed(2)} · 预留 ${monthlyReserved.toFixed(2)} · 剩余 $
            {monthlyRemaining.toFixed(2)} ({monthlyPct}%)
          </div>
          <Progress value={monthlyPct} className="mt-1.5" trackClassName="h-1.5" />
        </div>
      </div>

      {/* Cloud API Endpoint + Keychain */}
      <div className="space-y-3 border-t border-[#ebf3ef] pt-3.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 font-medium text-[#5a7280]">
            <KeyRound className="h-3.5 w-3.5 text-[#4c6ef5]" />
            <span>OpenAI 兼容接口配置</span>
            {sidecarHealth?.cloudEnabled !== undefined && sidecarHealth?.cloudEnabled !== null && (
              <Badge variant="neutral" className="text-[9px]">
                sidecar: {sidecarHealth.cloudEnabled ? 'cloud enabled' : 'local only'}
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-[#5a7280]">启用云端回退</span>
            <Switch
              checked={settings.cloudApiEnabled}
              disabled={!isTauri || configBusy || (!settings.cloudApiEnabled && !cloudConfigured)}
              onCheckedChange={(checked) => void handleSaveCloudConfig(Boolean(checked))}
              aria-label="启用云端 API 回退"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Input
            value={baseUrlDraft}
            onChange={(e) => setBaseUrlDraft(e.target.value)}
            placeholder="Base URL（如 https://api.openai.com/v1）"
            disabled={!isTauri || configBusy}
            className="h-10 font-mono text-[13px]"
          />
          <Input
            value={modelDraft}
            onChange={(e) => setModelDraft(e.target.value)}
            placeholder="模型名（如 gpt-4o-mini）"
            disabled={!isTauri || configBusy}
            className="h-10 font-mono text-[13px]"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-[#5a7280]">API Key（系统钥匙串）：</span>
            {isTauri ? (
              secretInfo?.exists ? (
                <Badge variant="default" className="font-mono text-[10px]">
                  {secretInfo.maskedValue ?? '****'}
                </Badge>
              ) : (
                <Badge variant="neutral" className="text-[10px]">
                  未配置
                </Badge>
              )
            ) : (
              <Badge variant="warning" className="text-[10px]">
                预览模式已禁用
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              className="h-[38px] gap-1.5 px-3.5 text-[13px]"
              disabled={!isTauri || testing || !baseUrlDraft.trim()}
              onClick={() => void handleTestConnection()}
            >
              {testing ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Wifi className="h-3 w-3" />
              )}
              测试连接
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="h-[36px] px-3.5 text-[13px]"
              disabled={!isTauri || configBusy}
              onClick={() => void handleSaveCloudConfig()}
            >
              保存配置
            </Button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Input
            type="password"
            value={apiKeyDraft}
            onChange={(e) => setApiKeyDraft(e.target.value)}
            placeholder={
              !isTauri
                ? '浏览器预览模式不可写入系统钥匙串'
                : secretInfo?.exists
                  ? '输入新密钥以更新系统钥匙串（不回显明文）'
                  : '填写 API Key 后点击存入钥匙串'
            }
            disabled={!isTauri || secretBusy}
            className="h-10 flex-1 text-[13px]"
            autoComplete="off"
          />
          <Button
            variant="secondary"
            size="sm"
            disabled={!isTauri || secretBusy || !apiKeyDraft.trim()}
            onClick={() => void handleSaveSecret()}
          >
            存入钥匙串
          </Button>
          {secretInfo?.exists && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!isTauri || secretBusy}
              onClick={() => void handleDeleteSecret()}
              aria-label="删除云端 API Key"
            >
              <Trash2 className="h-3.5 w-3.5 text-[#7a929e]" />
            </Button>
          )}
        </div>

        {testResult && (
          <div
            className={`rounded-lg px-3 py-1.5 text-[11px] ${
              testResult.ok
                ? 'bg-[#edf9f4] text-[#0b6b5c]'
                : 'bg-[#fff5f5] text-[#b33838]'
            }`}
          >
            {testResult.message}
          </div>
        )}

        <p className="text-[10px] text-[#7a929e]">
          启用需填好 Base URL、模型名与钥匙串密钥；保存后若 sidecar 正在运行会自动重启 bridge/engine 并仅通过子进程内存环境变量注入（不落 SQLite/日志/前端 IPC）。
        </p>
      </div>
    </Card>
  )
}
