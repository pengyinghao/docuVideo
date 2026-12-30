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
import { getClipOutputDuration, getClipSpeed } from '@/lib/edl'
import { formatAppError } from '@/lib/tauriMappers'
import {
  applyDeAiReplacements,
  detectDeAiFlags,
  estimateSpeechSeconds,
  getDurationMatchStatus,
} from '@/lib/workbench'
import type { ModelStatusSummary, ScriptCandidatesResult, TaskRecord } from '@/lib/tauriBindings'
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
  defaultVoiceSpeed?: number
  defaultPauseLevel?: number
  defaultEmotionLevel?: number
  styleVersion?: number
  onGoSettings?: () => void
  onSelectVoiceId: (voiceId: string) => void
  onSelectChapter: (id: string) => void
  onUpdateChapterScript: (id: string, text: string) => void
  onToggleChapter: (id: string) => void
  onAuditionChapter: (ch: WorkbenchChapter) => void
  onGenerateScriptCandidates?: (
    segmentId: string,
    instruction?: string,
    draft?: string
  ) => Promise<ScriptCandidatesResult>
  onGenerateSegmentVoice?: (params: {
    segmentId: string
    text: string
    voiceId?: string
    regenerate?: boolean
    speed?: number
    pitch?: number
    pauseMs?: number
  }) => Promise<TaskRecord | null>
  onNotify: (
    msg: string,
    tone?: ToastNotice['tone'],
    action?: { label: string; onAction: () => void }
  ) => void
}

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

export const ScriptVoicePanel = React.memo(function ScriptVoicePanel({
  chapters,
  activeChapterId,
  activeSceneSummary,
  selectedVoiceId,
  voicePresets = [],
  auditioningChapterId,
  isTauri = false,
  modelStatus = null,
  defaultVoiceSpeed = 1.0,
  defaultPauseLevel = 55,
  defaultEmotionLevel = 60,
  styleVersion,
  onGoSettings,
  onSelectVoiceId,
  onSelectChapter,
  onUpdateChapterScript,
  onToggleChapter,
  onAuditionChapter,
  onGenerateScriptCandidates,
  onGenerateSegmentVoice,
  onNotify,
}: ScriptVoicePanelProps) {
  const [editingId, setEditingId] = React.useState<string | null>(null)
  const [polishDrafts, setPolishDrafts] = React.useState<
    Record<
      string,
      {
        candidates: string[]
        selectedIdx: number
        source?: string | null
        modelVersion?: string
        fallbackError?: string | null
        stub?: boolean
      }
    >
  >({})
  const [polishingId, setPolishingId] = React.useState<string | null>(null)
  const [regenScriptId, setRegenScriptId] = React.useState<string | null>(null)
  const [showStyleParams, setShowStyleParams] = React.useState(false)
  const [protagonist, setProtagonist] = React.useState('巴铁老师傅')
  const [narrationStyle, setNarrationStyle] = React.useState('纪实硬核')

  const [speechRate, setSpeechRate] = React.useState(defaultVoiceSpeed)
  const [pauseLevel, setPauseLevel] = React.useState(defaultPauseLevel)
  const [emotionLevel, setEmotionLevel] = React.useState(defaultEmotionLevel)
  const [bgmDucking, setBgmDucking] = React.useState(65)
  const [auditionVoiceId, setAuditionVoiceId] = React.useState<string | null>(null)
  const [regenVoiceStatus, setRegenVoiceStatus] = React.useState<
    Record<string, 'idle' | 'generating' | 'done'>
  >({})
  const [isRegenAll, setIsRegenAll] = React.useState(false)

  React.useEffect(() => {
    setSpeechRate(defaultVoiceSpeed)
  }, [defaultVoiceSpeed])
  React.useEffect(() => {
    setPauseLevel(defaultPauseLevel)
  }, [defaultPauseLevel])
  React.useEffect(() => {
    setEmotionLevel(defaultEmotionLevel)
  }, [defaultEmotionLevel])

  const selectedVoice =
    voicePresets.find((v) => v.id === selectedVoiceId) ?? voicePresets[0] ?? null
  const isVoiceUsable = (v: VoicePresetItem | null): boolean =>
    Boolean(v && (!isTauri || (v.rightsVerified && v.licenseStatus !== 'unverified' && v.available !== false)))

  const handleOpenPolish = (ch: WorkbenchChapter) => {
    const text = ch.scriptText ?? ''
    if (!onGenerateScriptCandidates) {
      onNotify('当前环境未接入文案生成接口', 'warning')
      return
    }
    setPolishingId(ch.id)
    const instruction = `称呼：${protagonist}；风格：${narrationStyle}；去 AI 套话、口语化润色`
    void onGenerateScriptCandidates(ch.id, instruction, text)
      .then((res) => {
        const fbMsg = res.fallbackError
          ? String((res.fallbackError as { message?: string }).message ?? '本地推理失败，已回退')
          : null
        setPolishDrafts((prev) => ({
          ...prev,
          [ch.id]: {
            candidates: res.candidates.map((c) => c.text),
            selectedIdx: 0,
            source: res.inferenceSource ?? null,
            modelVersion: res.modelVersion,
            fallbackError: fbMsg,
            stub: res.stub,
          },
        }))
        if (!isTauri) {
          onNotify('演示模式：已生成润色建议（桌面端调用 sidecar pipeline.script）', 'info')
        }
      })
      .catch((err) => {
        const msg = formatAppError(err, 'AI 辅助润色失败')
        onNotify(
          msg,
          'error',
          msg.includes('MODEL_MISSING') && onGoSettings
            ? { label: '前往下载', onAction: onGoSettings }
            : undefined
        )
      })
      .finally(() => setPolishingId(null))
  }

  const handleApplyPolish = (id: string) => {
    const entry = polishDrafts[id]
    const draft = entry?.candidates[entry.selectedIdx]
    if (!draft) return
    onUpdateChapterScript(id, draft)
    setPolishDrafts((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    onNotify('已采用润色文案并写回本地数据库，字幕预览已同步更新')
  }

  const handleDiscardPolish = (id: string) => {
    setPolishDrafts((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const handleRegenSegmentScript = (ch: WorkbenchChapter) => {
    if (!onGenerateScriptCandidates) {
      onNotify('当前环境未接入文案生成接口', 'warning')
      return
    }
    setRegenScriptId(ch.id)
    const instruction = `重新生成该段原创口播解说；称呼：${protagonist}；风格：${narrationStyle}；画面简述：${ch.sceneSummary}`
    void onGenerateScriptCandidates(ch.id, instruction, ch.scriptText ?? '')
      .then((res) => {
        const first = res.candidates[0]?.text
        if (!first) {
          onNotify('未返回可用候选文案', 'warning')
          return
        }
        onUpdateChapterScript(ch.id, first)
        setPolishDrafts((prev) => {
          const next = { ...prev }
          delete next[ch.id]
          return next
        })
        const srcLabel = res.inferenceSource === 'cloud' ? '云端回退' : res.stub ? '占位模板' : '本地模型'
        onNotify(
          isTauri
            ? `已重新生成文案并落库（来源：${srcLabel} · ${res.modelVersion}）`
            : '演示模式：已重新生成文案（桌面端调用 sidecar 真实生成）',
          isTauri ? 'success' : 'info'
        )
      })
      .catch((err) => {
        const msg = formatAppError(err, '重新生成文案失败')
        onNotify(
          msg,
          'error',
          msg.includes('MODEL_MISSING') && onGoSettings
            ? { label: '前往下载', onAction: onGoSettings }
            : undefined
        )
      })
      .finally(() => setRegenScriptId(null))
  }

  const computeVoiceParams = () => ({
    speed: speechRate,
    pitch: Math.round(((emotionLevel - 50) / 50) * 2),
    pauseMs: Math.round(pauseLevel * 8),
  })

  const handleRegenSegmentVoice = (ch: WorkbenchChapter) => {
    if (!selectedVoice || !isVoiceUsable(selectedVoice)) {
      onNotify('所选声线尚未核验或模型未就绪，请先前往设置同步声线与下载模型', 'warning', onGoSettings ? { label: '前往设置', onAction: onGoSettings } : undefined)
      return
    }
    if (!onGenerateSegmentVoice) {
      onNotify('当前环境未接入配音任务接口', 'warning')
      return
    }
    const text = (ch.scriptText ?? '').trim()
    if (!text) {
      onNotify('请先撰写该段解说文案后再生成配音', 'warning')
      return
    }
    setRegenVoiceStatus((prev) => ({ ...prev, [ch.id]: 'generating' }))
    const vp = computeVoiceParams()
    void onGenerateSegmentVoice({
      segmentId: ch.id,
      text,
      voiceId: selectedVoice.id,
      regenerate: true,
      speed: vp.speed,
      pitch: vp.pitch,
      pauseMs: vp.pauseMs,
    })
      .then((task) => {
        if (!task) {
          setRegenVoiceStatus((prev) => ({ ...prev, [ch.id]: 'idle' }))
          return
        }
        setRegenVoiceStatus((prev) => ({ ...prev, [ch.id]: 'done' }))
        onNotify(`已提交「${selectedVoice.name}」重配任务（完成后自动刷新波形与试听）`, 'info')
      })
      .catch(() => {
        setRegenVoiceStatus((prev) => ({ ...prev, [ch.id]: 'idle' }))
      })
  }

  const handleRegenAllVoices = () => {
    if (!selectedVoice || !isVoiceUsable(selectedVoice)) {
      onNotify('所选声线尚未核验或模型未就绪，请先前往设置同步声线与下载模型', 'warning', onGoSettings ? { label: '前往设置', onAction: onGoSettings } : undefined)
      return
    }
    if (!onGenerateSegmentVoice) {
      onNotify('当前环境未接入配音任务接口', 'warning')
      return
    }
    const kept = chapters.filter((c) => c.status === 'keep' && (c.scriptText ?? '').trim().length > 0)
    if (kept.length === 0) {
      onNotify('没有含解说文案的保留段可配音', 'warning')
      return
    }
    setIsRegenAll(true)
    const vp = computeVoiceParams()
    const run = async () => {
      let okCount = 0
      for (const ch of kept) {
        setRegenVoiceStatus((prev) => ({ ...prev, [ch.id]: 'generating' }))
        const task = await onGenerateSegmentVoice({
          segmentId: ch.id,
          text: (ch.scriptText ?? '').trim(),
          voiceId: selectedVoice.id,
          regenerate: true,
          speed: vp.speed,
          pitch: vp.pitch,
          pauseMs: vp.pauseMs,
        })
        if (task) {
          okCount += 1
          setRegenVoiceStatus((prev) => ({ ...prev, [ch.id]: 'done' }))
        } else {
          setRegenVoiceStatus((prev) => ({ ...prev, [ch.id]: 'idle' }))
          break
        }
      }
      if (okCount > 0) {
        onNotify(`已提交 ${okCount} 个保留段的配音任务至单槽调度队列`, 'info')
      }
    }
    void run().finally(() => setIsRegenAll(false))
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
              const realClipSec = getClipOutputDuration(ch)
              const clipSpeed = getClipSpeed(ch)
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
                          朗读 {estSec}s / 片段 {realClipSec.toFixed(1)}s
                          {Math.abs(clipSpeed - 1) > 0.01 ? `(${clipSpeed}×)` : ''} · {match.label}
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
                          <div className="flex flex-wrap items-center justify-between gap-1 font-semibold text-[#0b6b5c]">
                            <span className="inline-flex items-center gap-1">
                              <Sparkles className="h-3 w-3" />
                              {draft.stub && !isTauri ? '演示润色建议' : 'AI 润色建议对比'}
                            </span>
                            <div className="flex items-center gap-1">
                              {draft.source === 'cloud' && (
                                <Badge variant="info" className="px-1.5 py-0 text-[9px]">
                                  云端回退
                                </Badge>
                              )}
                              {draft.source === 'local' && !draft.stub && (
                                <Badge variant="default" className="px-1.5 py-0 text-[9px]">
                                  本地模型
                                </Badge>
                              )}
                              {draft.stub && (
                                <Badge variant="warning" className="px-1.5 py-0 text-[9px]">
                                  {isTauri ? '占位模板' : '演示数据'}
                                </Badge>
                              )}
                            </div>
                          </div>
                          {draft.fallbackError && (
                            <p className="rounded bg-[#fff8e6] px-2 py-1 text-[10px] text-[#9a5b00]">
                              回退说明：{draft.fallbackError}
                            </p>
                          )}
                          <p className="rounded bg-[#f7faf9] px-2 py-1 text-[#7a929e] line-through">
                            {text}
                          </p>
                          {draft.candidates.map((cand, cIdx) => (
                            <button
                              key={cIdx}
                              type="button"
                              onClick={() =>
                                setPolishDrafts((prev) => ({
                                  ...prev,
                                  [ch.id]: { ...draft, selectedIdx: cIdx },
                                }))
                              }
                              className={`block w-full cursor-pointer rounded px-2 py-1 text-left text-[#173342] transition-colors ${
                                cIdx === draft.selectedIdx
                                  ? 'bg-[#edf9f4] ring-1 ring-[#0e9f8a]'
                                  : 'bg-[#f8fcfb] hover:bg-[#edf9f4]'
                              }`}
                            >
                              {cand}
                            </button>
                          ))}
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-[36px] px-3 text-[13px]"
                              onClick={() => handleDiscardPolish(ch.id)}
                            >
                              放弃
                            </Button>
                            <Button
                              size="sm"
                              className="h-[36px] px-3.5 text-[13px]"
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
                          disabled={polishingId === ch.id}
                          onClick={(e) => {
                            e.stopPropagation()
                            handleOpenPolish(ch)
                          }}
                          className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-[12px] font-semibold text-[#0b6b5c] ring-1 ring-[#cce4db] hover:bg-[#e5f5ee] disabled:opacity-60"
                        >
                          {polishingId === ch.id ? (
                            <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          ) : (
                            <Sparkles className="h-2.5 w-2.5" />
                          )}
                          {polishingId === ch.id ? '润色中' : 'AI 辅助润色'}
                        </button>
                        <button
                          type="button"
                          disabled={regenScriptId === ch.id}
                          onClick={(e) => {
                            e.stopPropagation()
                            handleRegenSegmentScript(ch)
                          }}
                          className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-[12px] font-medium text-[#5a7280] ring-1 ring-[#dce8e3] hover:text-[#0e9f8a] disabled:opacity-60"
                        >
                          {regenScriptId === ch.id ? (
                            <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          ) : (
                            <RefreshCw className="h-2.5 w-2.5" />
                          )}
                          {regenScriptId === ch.id ? '生成中' : '重新生成文案'}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleRegenSegmentVoice(ch)
                          }}
                          disabled={voiceState === 'generating' || !selectedVoice || !isVoiceUsable(selectedVoice)}
                          className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-[12px] font-medium text-[#5a7280] ring-1 ring-[#dce8e3] hover:text-[#0e9f8a] disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {voiceState === 'generating' ? (
                            <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          ) : (
                            <Mic className="h-2.5 w-2.5" />
                          )}
                          {voiceState === 'generating' ? '提交中' : '重配本段'}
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
                        className="inline-flex h-[34px] w-[34px] cursor-pointer items-center justify-center rounded-lg text-[#7a929e] hover:bg-white hover:text-[#0e9f8a]"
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
                        className="inline-flex h-[34px] w-[34px] cursor-pointer items-center justify-center rounded-lg text-[#7a929e] hover:bg-white hover:text-[#cc3d3d]"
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
              className="flex min-h-[38px] w-full cursor-pointer items-center justify-between text-[12px] font-medium text-[#5a7280]"
            >
              <span>
                可选解说风格参数（称呼：{protagonist} · {narrationStyle}
                {styleVersion && styleVersion > 0 ? ` · 档案 v${styleVersion}` : ''}）
              </span>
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
            {voicePresets.length === 0 && (
              <div className="rounded-xl border border-dashed border-[#d7e8e0] bg-[#fafefd] p-4 text-center text-xs text-[#7a929e]">
                暂无可用声线，请先启动 Python sidecar 并在设置页同步声线。
              </div>
            )}
            {voicePresets.map((voice) => {
              const usable = isVoiceUsable(voice)
              const selected = selectedVoice?.id === voice.id
              const playing = auditionVoiceId === voice.id
              return (
                <div
                  key={voice.id}
                  onClick={() => {
                    if (!usable) {
                      onNotify('该声线尚未核验或对应模型未安装，已禁用选择', 'warning')
                      return
                    }
                    onSelectVoiceId(voice.id)
                  }}
                  className={`rounded-xl border p-2.5 transition-colors ${
                    !usable
                      ? 'cursor-not-allowed border-[#ebeef0] bg-[#f8fafa] opacity-65'
                      : selected
                        ? 'cursor-pointer border-[#0e9f8a] bg-[#edf9f4]'
                        : 'cursor-pointer border-[#e4f0ea] bg-[#fafefd] hover:border-[#cbe4da]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-bold text-[#173342]">{voice.name}</span>
                        <Badge variant={selected ? 'solid' : 'neutral'} className="px-1.5 py-0 text-[10px]">
                          {voice.styleTag}
                        </Badge>
                        {!usable && (
                          <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                            {voice.available === false ? '未就绪' : '未核验'}
                          </Badge>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-[#617981]">{voice.description}</p>
                    </div>
                    <button
                      type="button"
                      disabled={!usable}
                      onClick={(e) => {
                        e.stopPropagation()
                        setAuditionVoiceId(playing ? null : voice.id)
                      }}
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                        playing
                          ? 'cursor-pointer bg-[#0e9f8a] text-white'
                          : 'cursor-pointer bg-white text-[#0b6b5c] ring-1 ring-[#cce4db] hover:bg-[#ddf3ec]'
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
              <CheckCircle2 className="h-4 w-4 text-[#0e9f8a]" />
              <span className="font-semibold text-[#173342]">自然度检测</span>
              <span className="text-[11px] text-[#617981]">合成完成后由 sidecar 实时评分</span>
            </div>
            <Badge variant="neutral" className="text-[10px]">
              {modelStatus?.allRequiredReady ? '待检测' : '未就绪'}
            </Badge>
          </div>

          <Button
            className="w-full"
            onClick={handleRegenAllVoices}
            disabled={isRegenAll || !selectedVoice || !isVoiceUsable(selectedVoice)}
          >
            {isRegenAll ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                正在提交全集配音任务...
              </>
            ) : (
              <>
                <Mic className="h-4 w-4" />
                重新生成本集配音（{selectedVoice?.name ?? '未选择声线'}）
              </>
            )}
          </Button>
        </TabsContent>
      </Tabs>
    </Card>
  )
})
