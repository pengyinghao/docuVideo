import * as React from 'react'
import { CheckCircle2, Cloud, Coins, KeyRound, Mic, Pause, Pencil, Play, ShieldCheck, Trash2 } from 'lucide-react'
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
} from '@/components/ui'
import { AudioWaveform } from '@/components/charts'
import { VOICE_PRESETS } from '@/data/mockData'
import type { SecretInfo } from '@/lib/tauriBindings'
import { tauriApi } from '@/lib/tauriBridge'
import { formatAppError } from '@/lib/tauriMappers'
import type { AppSettings, VoicePresetItem } from '@/types/app'

export function VoiceSettingsCard({
  settings,
  voicePresets = VOICE_PRESETS,
  onUpdate,
}: {
  settings: AppSettings
  voicePresets?: VoicePresetItem[]
  onUpdate: (patch: Partial<AppSettings>) => void
}) {
  const [playingVoiceId, setPlayingVoiceId] = React.useState<string | null>(null)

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
              选择开源 TTS 现成真人声线与默认语速/停顿/情绪预设
            </p>
          </div>
        </div>
        <Badge variant="default" className="shrink-0 gap-1 text-[10px]">
          <ShieldCheck className="h-3 w-3" />
          无声音克隆
        </Badge>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {voicePresets.map((voice) => {
          const selected = voice.id === settings.defaultVoiceId
          const playing = playingVoiceId === voice.id
          return (
            <div
              key={voice.id}
              onClick={() =>
                onUpdate({
                  defaultVoiceId: voice.id,
                  voiceProfile: `${voice.name} · ${voice.description}`,
                })
              }
              className={`cursor-pointer rounded-xl border p-2.5 transition-colors ${
                selected
                  ? 'border-[#0e9f8a] bg-[#edf9f4]'
                  : 'border-[#e3f0ea] bg-[#fafefd] hover:border-[#cbe4da]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-xs font-bold text-[#173342]">{voice.name}</div>
                  <div className="text-[10px] text-[#7a929e]">{voice.styleTag}</div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    setPlayingVoiceId(playing ? null : voice.id)
                  }}
                  className={`flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full ${
                    playing
                      ? 'bg-[#0e9f8a] text-white'
                      : 'bg-white text-[#0b6b5c] ring-1 ring-[#cce4db]'
                  }`}
                  aria-label={`试听${voice.name}`}
                >
                  {playing ? (
                    <Pause className="h-3 w-3" />
                  ) : (
                    <Play className="h-3 w-3 fill-current pl-0.5" />
                  )}
                </button>
              </div>
              {playing && <AudioWaveform bars={22} playing className="mt-1.5 h-5" />}
            </div>
          )
        })}
      </div>

      <div className="grid grid-cols-1 gap-3 border-t border-[#ebf3ef] pt-3 sm:grid-cols-3">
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
            <span className="tabular-nums text-[#173342]">{settings.defaultPauseLevel}%</span>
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
    </Card>
  )
}

export function ApiBudgetCard({
  settings,
  isTauri = false,
  onUpdate,
  onNotify,
}: {
  settings: AppSettings
  isTauri?: boolean
  onUpdate: (patch: Partial<AppSettings>) => void
  onNotify?: (message: string, tone?: 'success' | 'info' | 'warning' | 'error') => void
}) {
  const [editingEpisodeCap, setEditingEpisodeCap] = React.useState(false)
  const [editingMonthlyCap, setEditingMonthlyCap] = React.useState(false)
  const [secretInfo, setSecretInfo] = React.useState<SecretInfo | null>(null)
  const [apiKeyDraft, setApiKeyDraft] = React.useState('')
  const [secretBusy, setSecretBusy] = React.useState(false)

  React.useEffect(() => {
    if (!isTauri) return
    let cancelled = false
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
  }, [isTauri])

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
      onNotify?.('已从系统钥匙串删除 cloud_api_key')
    } catch (err) {
      onNotify?.(formatAppError(err, '删除密钥失败'), 'error')
    } finally {
      setSecretBusy(false)
    }
  }

  const monthlyPct = Math.min(
    100,
    Math.round((settings.monthlyBudgetUsed / Math.max(settings.monthlyBudgetLimit, 1)) * 100)
  )

  return (
    <Card
      className={`flex flex-col justify-between p-5 transition-opacity ${
        settings.cloudApiEnabled ? '' : 'opacity-80'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#eef3ff] text-[#4c6ef5]">
            <Coins className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-base font-bold text-[#173342]">云端 API 与预算（可选）</h2>
            <p className="mt-0.5 text-xs text-[#617981]">
              默认关闭；仅在本地显存/内存不足或需回退云端模型时启用
            </p>
          </div>
        </div>
        {settings.cloudApiEnabled ? (
          <Badge variant="default" className="gap-1 px-3 py-1 font-semibold">
            <CheckCircle2 className="h-3.5 w-3.5" />
            已启用
          </Badge>
        ) : (
          <Badge variant="neutral" className="gap-1 px-3 py-1 font-semibold">
            <Cloud className="h-3.5 w-3.5" />
            默认关闭（本地模式）
          </Badge>
        )}
      </div>

      <div className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-2">
        <div>
          <div className="text-xs font-medium text-[#5a7280]">单集云端上限</div>
          <div className="mt-1 flex items-center gap-2">
            {editingEpisodeCap ? (
              <Input
                type="number"
                step="0.1"
                min="0.5"
                max="20"
                prefix="$"
                value={settings.episodeBudgetLimit}
                onChange={(e) =>
                  onUpdate({ episodeBudgetLimit: Math.max(0.5, Number(e.target.value) || 1.5) })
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
                  disabled={!settings.cloudApiEnabled}
                  onClick={() => setEditingEpisodeCap(true)}
                  className="cursor-pointer rounded-md p-1 text-[#7a929e] hover:bg-[#eff7f3] hover:text-[#0e9f8a] disabled:opacity-40"
                  aria-label="编辑单集预算上限"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
          <div className="mt-1.5 text-xs text-[#7a929e]">仅在开启可选云端 API 时生效</div>
        </div>

        <div className="sm:border-l sm:border-[#ebf3ef] sm:pl-5">
          <div className="text-xs font-medium text-[#5a7280]">月度云端上限</div>
          <div className="mt-1 flex items-center gap-2">
            {editingMonthlyCap ? (
              <Input
                type="number"
                step="5"
                min="10"
                max="500"
                prefix="$"
                value={settings.monthlyBudgetLimit}
                onChange={(e) =>
                  onUpdate({ monthlyBudgetLimit: Math.max(10, Number(e.target.value) || 50) })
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
                  disabled={!settings.cloudApiEnabled}
                  onClick={() => setEditingMonthlyCap(true)}
                  className="cursor-pointer rounded-md p-1 text-[#7a929e] hover:bg-[#eff7f3] hover:text-[#0e9f8a] disabled:opacity-40"
                  aria-label="编辑月度预算上限"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
          <div className="mt-1.5 text-xs text-[#617981] tabular-nums">
            本月已用 ${settings.monthlyBudgetUsed.toFixed(2)} ({monthlyPct}%)
          </div>
          <Progress value={monthlyPct} className="mt-1.5" trackClassName="h-1.5" />
        </div>
      </div>

      <div className="mt-4 border-t border-[#ebf3ef] pt-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="inline-flex items-center gap-1.5 font-medium text-[#5a7280]">
            <KeyRound className="h-3.5 w-3.5 text-[#4c6ef5]" />
            <span>云端 API Key（系统钥匙串存储）</span>
          </div>
          {isTauri ? (
            secretInfo?.exists ? (
              <Badge variant="default" className="gap-1 font-mono text-[10px]">
                {secretInfo.maskedValue ?? '****'}
              </Badge>
            ) : (
              <Badge variant="neutral" className="text-[10px]">
                未配置
              </Badge>
            )
          ) : (
            <Badge variant="neutral" className="text-[10px]">
              预览模式
            </Badge>
          )}
        </div>
        <div className="mt-2 flex items-center gap-2">
          <Input
            type="password"
            value={apiKeyDraft}
            onChange={(e) => setApiKeyDraft(e.target.value)}
            placeholder={
              secretInfo?.exists
                ? '输入新密钥以更新系统钥匙串（不回显明文）'
                : '仅在启用可选云端 API 时填写'
            }
            disabled={!isTauri || secretBusy}
            className="h-8 flex-1 text-xs"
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
      </div>
    </Card>
  )
}
