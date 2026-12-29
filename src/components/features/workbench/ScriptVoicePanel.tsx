import * as React from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileText,
  Loader2,
  Mic,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Slider,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from '@/components/ui'
import { AudioWaveform } from '@/components/charts'
import { VOICE_PRESETS } from '@/data/mockData'
import { getClipDuration } from '@/lib/edl'
import {
  applyDeAiReplacements,
  detectDeAiFlags,
  estimateSpeechSeconds,
  getDurationMatchStatus,
} from '@/lib/workbench'
import type { ModelStatusSummary } from '@/lib/tauriBindings'
import type { ToastNotice, VoicePresetItem, WorkbenchChapter } from '@/types/app'

interface ScriptVoicePanelProps {
  chapters: WorkbenchChapter[]
  activeChapterId: string
  activeSceneSummary: string
  selectedVoiceId: string
  voicePresets?: VoicePresetItem[]
  auditioningChapterId: string | null
  isTauri?: boolean
  modelStatus?: ModelStatusSummary | null
  onGoSettings?: () => void
  onSelectVoiceId: (voiceId: string) => void
  onSelectChapter: (id: string) => void
  onUpdateChapterScript: (id: string, text: string) => void
  onToggleChapter: (id: string) => void
  onAuditionChapter: (ch: WorkbenchChapter) => void
  onNotify: (
    msg: string,
    tone?: ToastNotice['tone'],
    action?: { label: string; onAction: () => void }
  ) => void
}

const REGEN_POOL = [
  '重卡停在坡边不敢再动一步，师傅俯身盯着锈死的轮毂，心里已经盘算好拆解顺序。',
  '加长套筒卡上去纹丝不动，他干脆点起喷枪给轴承升温，铁屑与白烟瞬间腾起来。',
  '车床飞速旋转削出银亮铁屑，一把游标卡尺来回比对，把险些报废的轴套救了回来。',
]

function renderHighlightedText(text: string) {
  const flags = detectDeAiFlags(text)
  if (flags.length === 0) return text
  const parts: React.ReactNode[] = []
  let cursor = 0
  let key = 0
  while (cursor < text.length) {
    let bestIdx = -1
    let bestPhrase = ''
    for (const rule of flags) {
      const idx = text.indexOf(rule.phrase, cursor)
      if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
        bestIdx = idx
        bestPhrase = rule.phrase
      }
    }
    if (bestIdx === -1) {
      parts.push(text.slice(cursor))
      break
    }
    if (bestIdx > cursor) {
      parts.push(text.slice(cursor, bestIdx))
    }
    parts.push(
      <mark
        key={key++}
        className="rounded bg-[#fef0c7] px-1 py-0.5 font-semibold text-[#9a5b00]"
      >
        {bestPhrase}
      </mark>
    )
    cursor = bestIdx + bestPhrase.length
  }
  return parts
}

export function ScriptVoicePanel({
  chapters,
  activeChapterId,
  activeSceneSummary,
  selectedVoiceId,
  voicePresets = VOICE_PRESETS,
  auditioningChapterId,
  isTauri = false,
  modelStatus = null,
  onGoSettings,
  onSelectVoiceId,
  onSelectChapter,
  onUpdateChapterScript,
  onToggleChapter,
  onAuditionChapter,
  onNotify,
}: ScriptVoicePanelProps) {
  const [editingId, setEditingId] = React.useState<string | null>(null)
  const [polishDrafts, setPolishDrafts] = React.useState<Record<string, string>>({})
  const [showStyleParams, setShowStyleParams] = React.useState(false)
  const [protagonist, setProtagonist] = React.useState('巴铁老师傅')
  const [narrationStyle, setNarrationStyle] = React.useState('纪实硬核')

  const [speechRate, setSpeechRate] = React.useState(1.0)
  const [pauseLevel, setPauseLevel] = React.useState(55)
  const [emotionLevel, setEmotionLevel] = React.useState(60)
  const [bgmDucking, setBgmDucking] = React.useState(65)
  const [auditionVoiceId, setAuditionVoiceId] = React.useState<string | null>(null)
  const [regenVoiceStatus, setRegenVoiceStatus] = React.useState<
    Record<string, 'idle' | 'generating' | 'done'>
  >({})
  const [isRegenAll, setIsRegenAll] = React.useState(false)

  const selectedVoice =
    voicePresets.find((v) => v.id === selectedVoiceId) ?? voicePresets[0] ?? VOICE_PRESETS[0]

  const naturalnessScore = React.useMemo(() => {
    let score = 95
    if (speechRate > 1.25 || speechRate < 0.8) score -= 12
    if (emotionLevel > 85) score -= 9
    if (pauseLevel < 25 || pauseLevel > 88) score -= 7
    return Math.max(68, score)
  }, [speechRate, emotionLevel, pauseLevel])
  const naturalnessPass = naturalnessScore >= 82

  const handleOpenPolish = (ch: WorkbenchChapter) => {
    const text = ch.scriptText ?? ''
    const cleaned = applyDeAiReplacements(text)
    const draft =
      cleaned !== text
        ? cleaned
        : `${text.replace(/。$/, '')}——这一手细节看下来，真得服老匠人的经验！`
    setPolishDrafts((prev) => ({ ...prev, [ch.id]: draft }))
  }

  const handleApplyPolish = (id: string) => {
    const draft = polishDrafts[id]
    if (!draft) return
    onUpdateChapterScript(id, draft)
    setPolishDrafts((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    onNotify('已采用 AI 润色文案，字幕预览已同步更新')
  }

  const handleDiscardPolish = (id: string) => {
    setPolishDrafts((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const ensureModelReady = (keywords: string[], actionLabel: string): boolean => {
    if (!isTauri || !modelStatus || modelStatus.allRequiredReady) return true
    const missing = modelStatus.missingRequiredNames.filter((name) =>
      keywords.some((k) => name.toLowerCase().includes(k.toLowerCase()))
    )
    if (missing.length > 0) {
      onNotify(
        `无法执行「${actionLabel}」：缺少必需模型 ${missing.join('、')}，请先下载模型`,
        'warning',
        onGoSettings ? { label: '前往下载', onAction: onGoSettings } : undefined
      )
      return false
    }
    return true
  }

  const handleRegenSegmentScript = (id: string) => {
    if (!ensureModelReady(['qwen3 1.7b', 'qwen3-1.7b', 'llm'], '重新生成文案')) return
    const nextText = REGEN_POOL[Math.floor(Math.random() * REGEN_POOL.length)]
    onUpdateChapterScript(id, nextText)
    setPolishDrafts((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    onNotify('已基于当前画面重新生成该段解说文案')
  }

  const handleRegenSegmentVoice = (id: string) => {
    if (!ensureModelReady(['piper', 'huayan', 'g2pw', 'tts'], '重配本段')) return
    setRegenVoiceStatus((prev) => ({ ...prev, [id]: 'generating' }))
    window.setTimeout(() => {
      setRegenVoiceStatus((prev) => ({ ...prev, [id]: 'done' }))
      onNotify(`已使用「${selectedVoice.name}」重生成该段配音`)
    }, 650)
  }

  const handleRegenAllVoices = () => {
    if (!ensureModelReady(['piper', 'huayan', 'g2pw', 'tts'], '生成本集配音')) return
    const kept = chapters.filter((c) => c.status === 'keep')
    setIsRegenAll(true)
    const generatingMap: Record<string, 'generating'> = {}
    kept.forEach((c) => {
      generatingMap[c.id] = 'generating'
    })
    setRegenVoiceStatus(generatingMap)
    window.setTimeout(() => {
      const doneMap: Record<string, 'done'> = {}
      kept.forEach((c) => {
        doneMap[c.id] = 'done'
      })
      setRegenVoiceStatus(doneMap)
      setIsRegenAll(false)
      onNotify(`已用「${selectedVoice.name}」重新生成全部 ${kept.length} 个保留段配音`)
    }, 900)
  }

  return (
    <Card className="flex min-w-0 flex-col overflow-hidden p-3.5 xl:col-span-4">
      <Tabs defaultValue="script" className="flex flex-1 flex-col">
        <TabsList className="w-full">
          <TabsTrigger value="script" className="flex-1">
            <FileText className="h-4 w-4" />
            原创文案
          </TabsTrigger>
          <TabsTrigger value="voice" className="flex-1">
            <Mic className="h-4 w-4" />
            真人配音
          </TabsTrigger>
        </TabsList>

        <TabsContent value="script" className="mt-3 flex flex-1 flex-col gap-2.5">
          <div className="max-h-[210px] space-y-2 overflow-y-auto pr-0.5">
            {chapters.map((ch, idx) => {
              const selected = ch.id === activeChapterId
              const isDeleted = ch.status === 'delete'
              const isEditing = editingId === ch.id
              const text = ch.scriptText ?? ''
              const flags = detectDeAiFlags(text)
              const realClipSec = getClipDuration(ch)
              const estSec = estimateSpeechSeconds(text, speechRate)
              const match = getDurationMatchStatus(estSec, realClipSec)
              const draft = polishDrafts[ch.id]
              const voiceState = regenVoiceStatus[ch.id] ?? 'idle'
              const isAuditioning = auditioningChapterId === ch.id

              return (
                <div
                  key={ch.id}
                  onClick={() => onSelectChapter(ch.id)}
                  className={`cursor-pointer rounded-2xl border p-2.5 transition-colors ${
                    selected
                      ? 'border-[#0e9f8a] bg-[#edf9f4] ring-1 ring-[#0e9f8a]/20'
                      : isDeleted
                        ? 'border-[#f1dede] bg-[#fffafa] opacity-70 hover:opacity-100'
                        : 'border-[#e6f1ec] bg-[#fafefd] hover:border-[#cde5dc]'
                  }`}
                >
                  <div className="flex items-start gap-2">
                    <span
                      className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold tabular-nums ${
                        selected
                          ? 'bg-[#0e9f8a] text-white'
                          : isDeleted
                            ? 'bg-[#f4dada] text-[#b34444]'
                            : 'bg-[#dceee7] text-[#46616e]'
                      }`}
                    >
                      {idx + 1}
                    </span>

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="truncate text-[11px] font-bold text-[#173342]">
                          {ch.title}
                        </span>
                        <div className="flex items-center gap-1">
                          {isDeleted && (
                            <Badge variant="danger" className="px-1.5 py-0 text-[10px]">
                              已删·跳过
                            </Badge>
                          )}
                          <span className="text-[10px] text-[#7a929e] tabular-nums">
                            {ch.range}
                          </span>
                        </div>
                      </div>

                      {isEditing ? (
                        <Textarea
                          size="small"
                          value={text}
                          onChange={(e) => onUpdateChapterScript(ch.id, e.target.value)}
                          onBlur={() => setEditingId(null)}
                          rows={3}
                          autoFocus
                        />
                      ) : (
                        <p className="text-xs leading-relaxed text-[#173342]">
                          {text ? renderHighlightedText(text) : <span className="text-[var(--ink-subtle)]">点击编辑按钮撰写本段解说文案</span>}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] tabular-nums">
                        <Badge variant="neutral" className="px-1.5 py-0 text-[10px]">
                          {text.replace(/\s+/g, '').length} 字
                        </Badge>
                        <Badge variant={match.variant} className="px-1.5 py-0 text-[10px]">
                          朗读 {estSec}s / 片段 {realClipSec.toFixed(1)}s · {match.label}
                        </Badge>
                        <Badge variant="default" className="px-1.5 py-0 text-[10px]">
                          原创 {ch.originalityScore ?? 94}%
                        </Badge>
                        {voiceState === 'done' && (
                          <Badge variant="info" className="px-1.5 py-0 text-[10px]">
                            配音已更新
                          </Badge>
                        )}
                      </div>

                      {flags.length > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg bg-[#fff8e6] px-2 py-1 text-[10px] text-[#9a5b00]">
                          <span className="inline-flex items-center gap-1">
                            <AlertTriangle className="h-3 w-3 shrink-0" />
                            去 AI 味命中：{flags.map((f) => f.phrase.replace(/[，,]$/, '')).join('、')}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              onUpdateChapterScript(ch.id, applyDeAiReplacements(text))
                              onNotify('已一键替换 AI 套话为自然口语，字幕已更新')
                            }}
                            className="cursor-pointer font-bold text-[#0b6b5c] underline"
                          >
                            一键替换
                          </button>
                        </div>
                      )}

                      {draft && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="space-y-1.5 rounded-xl border border-[#b7e2d4] bg-white p-2 text-[11px]"
                        >
                          <div className="flex items-center justify-between font-semibold text-[#0b6b5c]">
                            <span className="inline-flex items-center gap-1">
                              <Sparkles className="h-3 w-3" />
                              AI 润色建议对比
                            </span>
                          </div>
                          <p className="rounded bg-[#f7faf9] px-2 py-1 text-[#7a929e] line-through">
                            {text}
                          </p>
                          <p className="rounded bg-[#edf9f4] px-2 py-1 text-[#173342]">
                            {draft}
                          </p>
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-6 px-2 text-[11px]"
                              onClick={() => handleDiscardPolish(ch.id)}
                            >
                              放弃
                            </Button>
                            <Button
                              size="sm"
                              className="h-6 px-2.5 text-[11px]"
                              onClick={() => handleApplyPolish(ch.id)}
                            >
                              采用改写
                            </Button>
                          </div>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleOpenPolish(ch)
                          }}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-[#0b6b5c] ring-1 ring-[#cce4db] hover:bg-[#e5f5ee]"
                        >
                          <Sparkles className="h-2.5 w-2.5" />
                          AI 辅助润色
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleRegenSegmentScript(ch.id)
                          }}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-[#5a7280] ring-1 ring-[#dce8e3] hover:text-[#0e9f8a]"
                        >
                          <RefreshCw className="h-2.5 w-2.5" />
                          重新生成文案
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleRegenSegmentVoice(ch.id)
                          }}
                          disabled={voiceState === 'generating'}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-[#5a7280] ring-1 ring-[#dce8e3] hover:text-[#0e9f8a] disabled:opacity-60"
                        >
                          {voiceState === 'generating' ? (
                            <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          ) : (
                            <Mic className="h-2.5 w-2.5" />
                          )}
                          {voiceState === 'generating' ? '配音中' : '重配本段'}
                        </button>
                        {ch.audioSrc && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              onAuditionChapter(ch)
                            }}
                            className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                              isAuditioning
                                ? 'bg-[#0e9f8a] text-white'
                                : 'bg-white text-[#0b6b5c] ring-1 ring-[#cce4db] hover:bg-[#e5f5ee]'
                            }`}
                          >
                            {isAuditioning ? (
                              <Pause className="h-2.5 w-2.5" />
                            ) : (
                              <Play className="h-2.5 w-2.5 fill-current" />
                            )}
                            {isAuditioning ? '停止' : '试听'}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-col gap-0.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          setEditingId(isEditing ? null : ch.id)
                        }}
                        className="cursor-pointer rounded-md p-1 text-[#7a929e] hover:bg-white hover:text-[#0e9f8a]"
                        aria-label="编辑解说词"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          onToggleChapter(ch.id)
                        }}
                        className="cursor-pointer rounded-md p-1 text-[#7a929e] hover:bg-white hover:text-[#cc3d3d]"
                        aria-label={isDeleted ? '恢复该段' : '删除该段'}
                        title={isDeleted ? '恢复到成片' : '从成片删除（可恢复）'}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>

          <div className="rounded-xl border border-[#e7f1ec] bg-[#f8fcfb] px-2.5 py-1.5">
            <button
              type="button"
              onClick={() => setShowStyleParams((v) => !v)}
              className="flex w-full cursor-pointer items-center justify-between text-[11px] font-medium text-[#5a7280]"
            >
              <span>可选解说风格参数（称呼：{protagonist} · {narrationStyle}）</span>
              {showStyleParams ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
            {showStyleParams && (
              <div className="mt-2 grid grid-cols-2 gap-2 border-t border-[#e5efeb] pt-2">
                <Select value={protagonist} onValueChange={(v) => setProtagonist(v ?? '巴铁老师傅')}>
                  <SelectTrigger size="small" className="w-full text-xs">
                    <SelectValue>{protagonist}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="巴铁老师傅">称呼：巴铁老师傅</SelectItem>
                    <SelectItem value="修车大哥">称呼：修车大哥</SelectItem>
                    <SelectItem value="硬核老张">称呼：硬核老张</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={narrationStyle} onValueChange={(v) => setNarrationStyle(v ?? '纪实硬核')}>
                  <SelectTrigger size="small" className="w-full text-xs">
                    <SelectValue>{narrationStyle}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="纪实硬核">风格：纪实硬核</SelectItem>
                    <SelectItem value="轻松口语">风格：轻松口语</SelectItem>
                    <SelectItem value="冷静科普">风格：冷静科普</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
            <p className="mt-1 truncate text-[10px] text-[#7a929e]">
              当前参考画面：{activeSceneSummary}
            </p>
          </div>
        </TabsContent>

        <TabsContent value="voice" className="mt-3 flex flex-1 flex-col gap-3">
          <div className="flex items-center justify-between rounded-xl bg-[#eef9f5] px-3 py-1.5 text-[11px] font-medium text-[#0b6b5c]">
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="h-3.5 w-3.5 text-[#0e9f8a]" />
              开源 TTS 现成真人声线多选
            </span>
            <span className="text-[10px] text-[#5a7280]">不做声音克隆</span>
          </div>

          <div className="max-h-[210px] space-y-1.5 overflow-y-auto pr-0.5">
            {voicePresets.map((voice) => {
              const selected = voice.id === selectedVoice.id
              const playing = auditionVoiceId === voice.id
              return (
                <div
                  key={voice.id}
                  onClick={() => onSelectVoiceId(voice.id)}
                  className={`cursor-pointer rounded-xl border p-2.5 transition-colors ${
                    selected
                      ? 'border-[#0e9f8a] bg-[#edf9f4]'
                      : 'border-[#e4f0ea] bg-[#fafefd] hover:border-[#cbe4da]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-bold text-[#173342]">{voice.name}</span>
                        <Badge variant={selected ? 'solid' : 'neutral'} className="px-1.5 py-0 text-[10px]">
                          {voice.styleTag}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-[11px] text-[#617981]">{voice.description}</p>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setAuditionVoiceId(playing ? null : voice.id)
                      }}
                      className={`flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors ${
                        playing
                          ? 'bg-[#0e9f8a] text-white'
                          : 'bg-white text-[#0b6b5c] ring-1 ring-[#cce4db] hover:bg-[#ddf3ec]'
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
                  {playing && (
                    <div className="mt-2">
                      <AudioWaveform bars={28} playing />
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          <div className="space-y-2 rounded-xl border border-[#e6f1ec] bg-[#fafefd] p-2.5 text-xs">
            <div className="flex items-center justify-between gap-3">
              <span className="w-16 shrink-0 font-medium text-[#46616e]">语速</span>
              <div className="flex-1">
                <Slider
                  value={Math.round(speechRate * 10)}
                  min={7}
                  max={15}
                  onValueChange={(v) => setSpeechRate((Array.isArray(v) ? v[0] : v) / 10)}
                />
              </div>
              <span className="w-10 text-right font-semibold text-[#173342] tabular-nums">
                {speechRate.toFixed(1)}×
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="w-16 shrink-0 font-medium text-[#46616e]">停顿/气口</span>
              <div className="flex-1">
                <Slider
                  value={pauseLevel}
                  min={0}
                  max={100}
                  onValueChange={(v) => setPauseLevel(Array.isArray(v) ? v[0] : v)}
                />
              </div>
              <span className="w-10 text-right font-semibold text-[#173342] tabular-nums">
                {pauseLevel}%
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="w-16 shrink-0 font-medium text-[#46616e]">情绪强度</span>
              <div className="flex-1">
                <Slider
                  value={emotionLevel}
                  min={0}
                  max={100}
                  onValueChange={(v) => setEmotionLevel(Array.isArray(v) ? v[0] : v)}
                />
              </div>
              <span className="w-10 text-right font-semibold text-[#173342] tabular-nums">
                {emotionLevel}%
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="w-16 shrink-0 font-medium text-[#46616e]">环境闪避</span>
              <div className="flex-1">
                <Slider
                  value={bgmDucking}
                  min={20}
                  max={90}
                  onValueChange={(v) => setBgmDucking(Array.isArray(v) ? v[0] : v)}
                />
              </div>
              <span className="w-10 text-right font-semibold text-[#0e9f8a] tabular-nums">
                {bgmDucking}%
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-[#dcece5] bg-white px-3 py-2">
            <div className="flex items-center gap-2 text-xs">
              {naturalnessPass ? (
                <CheckCircle2 className="h-4 w-4 text-[#0e9f8a]" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-[#d48b17]" />
              )}
              <span className="font-semibold text-[#173342]">自然度检测</span>
              <span className="text-[11px] text-[#617981] tabular-nums">{naturalnessScore} 分</span>
            </div>
            <Badge variant={naturalnessPass ? 'default' : 'warning'} className="text-[10px]">
              {naturalnessPass ? '通过' : '需优化（调低语速或情绪）'}
            </Badge>
          </div>

          <Button className="w-full" onClick={handleRegenAllVoices} disabled={isRegenAll}>
            {isRegenAll ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                正在合成全集配音...
              </>
            ) : (
              <>
                <Mic className="h-4 w-4" />
                重新生成本集配音（{selectedVoice.name}）
              </>
            )}
          </Button>
        </TabsContent>
      </Tabs>
    </Card>
  )
}
