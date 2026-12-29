import * as React from 'react'
import { CheckCircle2, Minus, Pause, Play, Plus, Star, Volume2, Wand2 } from 'lucide-react'
import { Button, Card, Popover, PopoverContent, PopoverTrigger, Slider } from '@/components/ui'
import { EmotionCurve } from '@/components/charts'

const VOICE_OPTIONS = [
  {
    id: 'female' as const,
    name: '自然女声',
    desc: '温柔自然',
    initials: '柔',
    bg: 'from-[#f4e4dc] to-[#e9d0c4]',
  },
  {
    id: 'male' as const,
    name: '沉稳男声',
    desc: '磁性有力',
    initials: '稳',
    bg: 'from-[#dceaf2] to-[#c7dde9]',
  },
]

export function VoiceProfilePanel({ onGenerate }: { onGenerate: () => void }) {
  const [selectedVoice, setSelectedVoice] = React.useState<'female' | 'male'>('female')
  const [wordsPerMin, setWordsPerMin] = React.useState(220)
  const [pauseLevel, setPauseLevel] = React.useState(50)
  const [audioVolume, setAudioVolume] = React.useState(75)
  const [isPlayingPreview, setIsPlayingPreview] = React.useState(false)

  const pauseLabel = pauseLevel < 35 ? '紧凑' : pauseLevel > 68 ? '舒缓' : '适中'

  return (
    <Card className="flex flex-col justify-between p-4 xl:col-span-4">
      <div className="space-y-3.5">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-base font-bold text-[#173342]">
            <Wand2 className="h-4 w-4 text-[#0e9f8a]" />
            声音档案
          </h2>
          <Popover>
            <PopoverTrigger className="cursor-pointer text-xs font-medium text-[#617981] outline-none hover:text-[#0e9f8a]">
              试听历史 &gt;
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-3">
              <div className="mb-2 text-xs font-semibold text-[#173342]">最近试听记录</div>
              <div className="space-y-2 text-xs">
                {[
                  { voice: '自然女声 · 220字/分', time: '刚刚', score: '4.3分' },
                  { voice: '沉稳男声 · 200字/分', time: '12分钟前', score: '4.5分' },
                ].map((h) => (
                  <div
                    key={h.voice}
                    className="flex items-center justify-between rounded-xl bg-[#f5fbf8] px-2.5 py-2"
                  >
                    <div>
                      <div className="font-medium text-[#173342]">{h.voice}</div>
                      <div className="text-[11px] text-[#7a929e]">{h.time}</div>
                    </div>
                    <span className="font-semibold text-[#0e9f8a] tabular-nums">{h.score}</span>
                  </div>
                ))}
              </div>
            </PopoverContent>
          </Popover>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          {VOICE_OPTIONS.map((voice) => {
            const active = selectedVoice === voice.id
            return (
              <button
                key={voice.id}
                type="button"
                onClick={() => setSelectedVoice(voice.id)}
                className={`relative flex cursor-pointer flex-col items-center rounded-2xl border p-3 text-center transition-colors ${
                  active
                    ? 'border-[#0e9f8a] bg-[#eaf9f3] shadow-[0_6px_18px_rgba(14,159,138,0.12)]'
                    : 'border-[#e2efe9] bg-[#f8fcfa] hover:border-[#9fd8c9]'
                }`}
              >
                {active && (
                  <span className="absolute right-2 top-2 flex h-4.5 w-4.5 items-center justify-center rounded-full bg-[#0e9f8a] text-white">
                    <CheckCircle2 className="h-3 w-3" />
                  </span>
                )}
                <span
                  className={`flex h-11 w-11 items-center justify-center rounded-full bg-gradient-to-br ${voice.bg} text-base font-bold text-[#173342] ring-2 ring-white`}
                >
                  {voice.initials}
                </span>
                <span className="mt-2 text-sm font-bold text-[#173342]">{voice.name}</span>
                <span className="text-[11px] text-[#617981]">{voice.desc}</span>
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-2.5 rounded-2xl border border-[#e3efe9] bg-[#f7fcfa] px-3 py-2">
          <button
            type="button"
            onClick={() => setIsPlayingPreview((p) => !p)}
            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#0e9f8a] text-white hover:bg-[#0b8573]"
            aria-label="播放试听"
          >
            {isPlayingPreview ? (
              <Pause className="h-3.5 w-3.5" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current pl-0.5" />
            )}
          </button>
          <span className="text-xs font-medium text-[#5a7280] tabular-nums">
            {isPlayingPreview ? '00:05' : '00:00'} / 00:12
          </span>
          <Volume2 className="ml-auto h-3.5 w-3.5 text-[#0e9f8a]" />
          <div className="w-18">
            <Slider
              value={audioVolume}
              min={0}
              max={100}
              onValueChange={(v) => setAudioVolume(Array.isArray(v) ? v[0] : v)}
            />
          </div>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-xs font-semibold text-[#173342]">
            <span>语速：{wordsPerMin} 字/分钟</span>
            <span className="rounded-md bg-[#eef7f3] px-2 py-0.5 text-[#0b6b5c] tabular-nums">
              {wordsPerMin}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setWordsPerMin((w) => Math.max(140, w - 10))}
              className="cursor-pointer rounded-md p-1 text-[#617981] hover:bg-[#eff7f3]"
              aria-label="降低语速"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <div className="flex-1">
              <Slider
                value={wordsPerMin}
                min={140}
                max={300}
                step={5}
                onValueChange={(v) => setWordsPerMin(Array.isArray(v) ? v[0] : v)}
              />
            </div>
            <button
              type="button"
              onClick={() => setWordsPerMin((w) => Math.min(300, w + 10))}
              className="cursor-pointer rounded-md p-1 text-[#617981] hover:bg-[#eff7f3]"
              aria-label="加快语速"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="space-y-1">
          <div className="text-xs font-semibold text-[#173342]">停顿：{pauseLabel}</div>
          <div className="flex items-center gap-2.5">
            <span className="text-xs text-[#7a929e]">少</span>
            <div className="flex-1">
              <Slider
                value={pauseLevel}
                min={0}
                max={100}
                onValueChange={(v) => setPauseLevel(Array.isArray(v) ? v[0] : v)}
              />
            </div>
            <span className="text-xs text-[#7a929e]">多</span>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-semibold text-[#173342]">情绪曲线：平稳自然</div>
          <div className="rounded-2xl border border-[#e3efe9] bg-[#f8fcfa] px-3 py-1">
            <EmotionCurve />
          </div>
        </div>

        <div className="flex items-center justify-between rounded-xl bg-[#f7fcfa] px-3 py-2">
          <div className="flex items-baseline gap-2">
            <span className="text-xs text-[#617981]">自然度评分</span>
            <span className="text-xl font-bold text-[#0e9f8a] tabular-nums">
              4.3 <span className="text-xs font-medium text-[#5a7280]">分</span>
            </span>
          </div>
          <div className="flex items-center gap-0.5">
            {[1, 2, 3, 4, 5].map((star) => (
              <Star
                key={star}
                className={`h-3.5 w-3.5 ${
                  star <= 4 ? 'fill-[#e7b84b] text-[#e7b84b]' : 'fill-[#e2ece7] text-[#e2ece7]'
                }`}
              />
            ))}
          </div>
        </div>
      </div>

      <Button variant="pill" size="lg" onClick={onGenerate} className="mt-4 w-full">
        一键生成配音
      </Button>
    </Card>
  )
}
