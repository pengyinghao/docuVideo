import { Sparkles } from 'lucide-react'
import { Card } from '@/components/ui'
import { StyleRadarChart } from '@/components/charts'
import { STYLE_CORE_TAGS, STYLE_RADAR_DATA } from '@/data/mockData'

interface StyleRadarPanelProps {
  selectedTags: string[]
  onToggleTag: (tag: string) => void
}

export function StyleRadarPanel({ selectedTags, onToggleTag }: StyleRadarPanelProps) {
  return (
    <Card className="flex flex-col p-5 lg:col-span-4">
      <div className="mb-2 flex items-center justify-between">
        <div className="flex items-center gap-2 text-base font-bold text-[#173342]">
          <Sparkles className="h-4 w-4 text-[#0e9f8a]" />
          <span>风格特征</span>
        </div>
        <div className="flex flex-col gap-1 text-[11px] text-[#5a7280]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#0e9f8a]" />
            本次训练
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#9fd8c9]" />
            上一个版本
          </span>
        </div>
      </div>

      <div className="my-2 flex flex-1 items-center justify-center">
        <StyleRadarChart data={STYLE_RADAR_DATA} />
      </div>

      <div className="mt-3 border-t border-[#edf5f1] pt-4">
        <div className="mb-2.5 text-xs font-semibold text-[#46616e]">+ 核心特征</div>
        <div className="flex flex-wrap gap-2">
          {STYLE_CORE_TAGS.map((tag) => {
            const active = selectedTags.includes(tag)
            return (
              <button
                key={tag}
                type="button"
                onClick={() => onToggleTag(tag)}
                className={`cursor-pointer rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[#e1f5ee] text-[#0b6b5c] ring-1 ring-[#b7e2d4]'
                    : 'bg-[#f4f8f6] text-[#7a929e] hover:bg-[#e9f4ef]'
                }`}
              >
                {tag}
              </button>
            )
          })}
        </div>
      </div>
    </Card>
  )
}
