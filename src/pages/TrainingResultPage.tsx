import { CheckCircle2, Gem, RotateCcw } from 'lucide-react'
import { Badge, Button } from '@/components/ui'
import { PageBanner } from '@/components/shared/PageBanner'
import { InclusionChecklistPanel } from '@/components/features/training/InclusionChecklistPanel'
import { FeatureChangesPanel } from '@/components/features/training/FeatureChangesPanel'
import { SamplePreviewPanel } from '@/components/features/training/SamplePreviewPanel'

interface TrainingResultPageProps {
  onApplyToProject: () => void
  onRollbackV2: () => void
}

export function TrainingResultPage({ onApplyToProject, onRollbackV2 }: TrainingResultPageProps) {
  return (
    <div className="mx-auto max-w-[1440px] space-y-5">
      <PageBanner className="px-6 py-5">
        <div className="flex items-center gap-4">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#0e9f8a] text-white shadow-[0_8px_20px_rgba(14,159,138,0.28)]">
            <CheckCircle2 className="h-7 w-7" />
          </span>
          <div>
            <h1 className="flex flex-wrap items-baseline gap-2 text-[28px] font-bold tracking-tight text-[#173342]">
              <span>训练结果</span>
              <span className="font-normal text-[#8aa3ad]">|</span>
              <span>风格档案v3</span>
              <span className="text-lg font-medium text-[#46616e]">置信度</span>
              <span className="text-[32px] font-bold text-[#0e9f8a] tabular-nums">92%</span>
            </h1>
            <p className="mt-1 text-sm text-[#5a7280]">
              已成功学习您的参考视频风格，推荐应用到项目使用
            </p>
          </div>
        </div>
        <Badge variant="default" className="gap-1.5 px-3.5 py-1.5 text-xs font-semibold">
          <Gem className="h-3.5 w-3.5" />
          专业版
        </Badge>
      </PageBanner>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <InclusionChecklistPanel />
        <FeatureChangesPanel />
        <SamplePreviewPanel />
      </div>

      <div className="flex flex-wrap items-center justify-center gap-4 pt-2">
        <Button variant="pill" size="lg" onClick={onApplyToProject} className="min-w-[180px]">
          <CheckCircle2 className="h-4 w-4" />
          应用到项目
        </Button>
        <Button variant="pillOutline" size="lg" onClick={onRollbackV2} className="min-w-[160px]">
          <RotateCcw className="h-4 w-4" />
          回滚 v2
        </Button>
      </div>
    </div>
  )
}
