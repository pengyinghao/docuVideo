import * as React from 'react'
import { Maximize2, Pause, Play, Volume2 } from 'lucide-react'
import { Card } from '@/components/ui'
import { AudioWaveform } from '@/components/charts'

const SAMPLE_LINES = [
  '1. 这台车的问题，终于找到原因了！',
  '2. 巴铁师傅的维修，真是太硬核了！',
  '3. 这技术，必须点赞！',
]

const SAMPLE_SUBTITLES = [
  '这台车的问题，终于找到原因了！',
  '巴铁师傅的维修，真是太硬核了！',
  '这技术，必须点赞！',
]

export function SamplePreviewPanel() {
  const [activeLineIdx, setActiveLineIdx] = React.useState(2)
  const [playingAudio, setPlayingAudio] = React.useState(false)
  const [playingVideo, setPlayingVideo] = React.useState(false)

  return (
    <Card className="p-5 lg:col-span-4">
      <h2 className="mb-4 flex items-center gap-2 text-base font-bold text-[#173342]">
        <Play className="h-4 w-4 fill-[#0e9f8a] text-[#0e9f8a]" />
        试生成预览
      </h2>

      <div className="rounded-2xl border border-[#ddebe4] bg-[#f4faf7] p-3.5">
        <div className="mb-2 text-xs font-semibold text-[#173342]">示例解说稿（三句）</div>
        <div className="space-y-1.5">
          {SAMPLE_LINES.map((line, idx) => (
            <button
              key={line}
              type="button"
              onClick={() => setActiveLineIdx(idx)}
              className={`block w-full cursor-pointer rounded-lg px-2 py-1 text-left text-xs transition-colors ${
                activeLineIdx === idx
                  ? 'bg-white font-semibold text-[#0b6b5c] shadow-xs'
                  : 'text-[#46616e] hover:bg-white/70'
              }`}
            >
              {line}
            </button>
          ))}
        </div>
      </div>

      <div className="relative mt-3.5 overflow-hidden rounded-2xl bg-[#10222c]">
        <img loading="lazy" decoding="async"
          src="/images/result-preview.webp"
          alt="试生成视频预览"
          className="aspect-video w-full object-cover"
        />
        <span className="absolute right-2.5 top-2.5 rounded-md bg-black/55 px-2 py-1 text-[11px] font-medium text-white backdrop-blur-xs">
          字幕样式：大白字黑描边
        </span>
        <div className="pointer-events-none absolute inset-x-3 bottom-11 text-center">
          <span
            className="text-lg font-extrabold tracking-wide text-white"
            style={{
              textShadow:
                '-1.5px -1.5px 0 #000, 1.5px -1.5px 0 #000, -1.5px 1.5px 0 #000, 1.5px 1.5px 0 #000, 0 3px 8px rgba(0,0,0,0.65)',
            }}
          >
            {SAMPLE_SUBTITLES[activeLineIdx]}
          </span>
        </div>

        <div className="flex items-center justify-between bg-black/75 px-3 py-2 text-xs text-white">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setPlayingVideo((v) => !v)}
              className="cursor-pointer hover:text-[#6fe0c7]"
              aria-label="播放试生成预览"
            >
              {playingVideo ? (
                <Pause className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5 fill-current" />
              )}
            </button>
            <span className="tabular-nums">00:0{activeLineIdx * 3} / 00:08</span>
          </div>
          <div className="flex items-center gap-2.5 text-white/80">
            <Volume2 className="h-3.5 w-3.5" />
            <Maximize2 className="h-3.5 w-3.5" />
          </div>
        </div>
      </div>

      <div className="mt-3.5 flex items-center gap-3 rounded-2xl border border-[#dcece5] bg-[#f5fbf8] px-3.5 py-2.5">
        <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold text-[#173342]">
          <Volume2 className="h-4 w-4 text-[#0e9f8a]" />
          男声试听
        </span>
        <div className="flex-1 overflow-hidden">
          <AudioWaveform bars={28} playing={playingAudio} />
        </div>
        <button
          type="button"
          onClick={() => setPlayingAudio((v) => !v)}
          className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#0e9f8a] text-white shadow-sm transition-colors hover:bg-[#0b8573]"
          aria-label="试听男声"
        >
          {playingAudio ? (
            <Pause className="h-3.5 w-3.5" />
          ) : (
            <Play className="h-3.5 w-3.5 fill-current pl-0.5" />
          )}
        </button>
      </div>
    </Card>
  )
}
