import { Sparkles } from 'lucide-react'
import { Badge, Card } from '@/components/ui'

const FEATURE_CHANGES = [
  {
    badge: '新增',
    title: '巴基斯坦维修特写',
    desc: '更贴近目标风格，增强地域特色与真实感',
    img: '/images/workbench-main.webp',
  },
  {
    badge: '强化',
    title: '原创解说节奏优化',
    desc: '提升口语自然度与叙事紧凑感，去 AI 味更彻底',
    img: '/images/result-preview.webp',
  },
  {
    badge: '优化',
    title: '冲突已解决',
    desc: '去除审核风险，内容更稳定',
    img: '/images/ep-26.webp',
  },
]

export function FeatureChangesPanel() {
  return (
    <Card className="p-5 lg:col-span-4">
      <h2 className="mb-4 flex items-center gap-2 text-base font-bold text-[#173342]">
        <Sparkles className="h-4 w-4 text-[#0e9f8a]" />
        特征变化 (v2 → v3)
      </h2>
      <div className="space-y-4">
        {FEATURE_CHANGES.map((item) => (
          <div
            key={item.title}
            className="flex items-center gap-3.5 rounded-2xl border border-[#e8f2ed] bg-[#fbfefd] p-3"
          >
            <img loading="lazy" decoding="async"
              src={item.img}
              alt={item.title}
              className="h-[68px] w-[88px] shrink-0 rounded-xl object-cover ring-1 ring-[#ddebe4]"
            />
            <div className="min-w-0 flex-1">
              <Badge variant="solid" className="mb-1.5 px-2 py-0.5 text-[11px]">
                {item.badge}
              </Badge>
              <div className="text-[15px] font-bold text-[#173342]">{item.title}</div>
              <p className="mt-0.5 text-xs leading-relaxed text-[#617981]">{item.desc}</p>
            </div>
          </div>
        ))}
      </div>
    </Card>
  )
}
