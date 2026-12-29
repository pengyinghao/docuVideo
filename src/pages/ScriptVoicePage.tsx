import * as React from 'react'
import { CheckCircle2, Pencil, Plus } from 'lucide-react'
import { Button, Card } from '@/components/ui'
import { CopySegmentRow } from '@/components/features/script-voice/CopySegmentRow'
import { VoiceProfilePanel } from '@/components/features/script-voice/VoiceProfilePanel'
import type { VoiceoverSegment } from '@/types/app'

interface ScriptVoicePageProps {
  segments: VoiceoverSegment[]
  onUpdateSegmentText: (id: string, text: string) => void
  onRewriteSegment: (id: string) => void
  onChangeTone: (id: string, tone: string) => void
  onAddSegment: () => void
  onGenerateVoiceover: () => void
}

const STRUCTURE_TABS = [
  { id: 'all', label: '全部' },
  { id: 'hook', label: '钩子' },
  { id: 'develop', label: '展开' },
  { id: 'twist', label: '转折' },
  { id: 'ending', label: '收尾' },
] as const

export function ScriptVoicePage({
  segments,
  onUpdateSegmentText,
  onRewriteSegment,
  onChangeTone,
  onAddSegment,
  onGenerateVoiceover,
}: ScriptVoicePageProps) {
  const [activeStructure, setActiveStructure] = React.useState<string>('all')
  const [editingId, setEditingId] = React.useState<string | null>(null)

  const visibleSegments = React.useMemo(
    () =>
      activeStructure === 'all'
        ? segments
        : segments.filter((seg) => seg.structure === activeStructure),
    [segments, activeStructure]
  )

  const totalSec = visibleSegments.reduce((acc, s) => acc + s.durationSec, 0)

  return (
    <div className="mx-auto max-w-[1440px]">
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <Card className="flex flex-col justify-between p-5 xl:col-span-8">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#edf5f1] pb-3.5">
              <div className="flex items-center gap-2">
                <h1 className="text-[22px] font-bold tracking-tight text-[#173342]">
                  夏日旅行 Vlog
                </h1>
                <Pencil className="h-4 w-4 text-[#7a929e]" />
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#e6f7f1] px-3 py-1 text-xs font-semibold text-[#0b6b5c]">
                <CheckCircle2 className="h-3.5 w-3.5 text-[#0e9f8a]" />
                文案基于画面原创撰写
              </span>
            </div>

            <div className="mt-3.5 flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-[#5a7280]">文案结构：</span>
              {STRUCTURE_TABS.map((tab) => {
                const active = activeStructure === tab.id
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveStructure(tab.id)}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-medium transition-colors ${
                      active
                        ? 'bg-[#dff5ed] text-[#0b6b5c] ring-1 ring-[#9fd8c9]'
                        : 'bg-[#f4f8f6] text-[#5a7280] hover:bg-[#e8f5ef]'
                    }`}
                  >
                    <span>{tab.label}</span>
                    {active && <CheckCircle2 className="h-3 w-3 text-[#0e9f8a]" />}
                  </button>
                )
              })}
            </div>

            <div className="mt-3 divide-y divide-[#edf5f1]">
              {visibleSegments.map((seg) => (
                <CopySegmentRow
                  key={seg.id}
                  segment={seg}
                  isEditing={editingId === seg.id}
                  onStartEdit={() => setEditingId(seg.id)}
                  onEndEdit={() => setEditingId(null)}
                  onUpdateText={(text) => onUpdateSegmentText(seg.id, text)}
                  onRewrite={() => onRewriteSegment(seg.id)}
                  onChangeTone={(tone) => onChangeTone(seg.id, tone)}
                />
              ))}
            </div>
          </div>

          <div className="mt-3 flex items-center justify-between border-t border-[#edf5f1] pt-3.5">
            <Button variant="outline" size="sm" onClick={onAddSegment}>
              <Plus className="h-4 w-4 text-[#0e9f8a]" />
              添加句子
            </Button>
            <span className="text-xs font-medium text-[#5a7280] tabular-nums">
              共 {visibleSegments.length} 句 · 预计 {totalSec.toFixed(1)} 秒
            </span>
          </div>
        </Card>

        <VoiceProfilePanel onGenerate={onGenerateVoiceover} />
      </div>
    </div>
  )
}
