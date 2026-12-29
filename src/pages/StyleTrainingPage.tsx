import * as React from 'react'
import { Check, Lightbulb, Play } from 'lucide-react'
import { Button, Card } from '@/components/ui'
import { PageBanner } from '@/components/shared/PageBanner'
import { ReferenceVideoCard } from '@/components/features/training/ReferenceVideoCard'
import { StyleRadarPanel } from '@/components/features/training/StyleRadarPanel'
import { TrainingSummaryPanel } from '@/components/features/training/TrainingSummaryPanel'
import {
  ScoreDetailDialog,
  VersionRollbackDialog,
} from '@/components/features/training/TrainingDialogs'
import { STYLE_CORE_TAGS } from '@/data/mockData'
import type { ReferenceVideo } from '@/types/app'

interface StyleTrainingPageProps {
  videos: ReferenceVideo[]
  onToggleVideo: (id: string, included: boolean) => void
  onStartTraining: () => void
  onApplyToProject: () => void
  onRollbackVersion: (version: string) => void
}

export function StyleTrainingPage({
  videos,
  onToggleVideo,
  onStartTraining,
  onApplyToProject,
  onRollbackVersion,
}: StyleTrainingPageProps) {
  const [selectedTags, setSelectedTags] = React.useState<string[]>(STYLE_CORE_TAGS)
  const [detailVideo, setDetailVideo] = React.useState<ReferenceVideo | null>(null)
  const [rollbackOpen, setRollbackOpen] = React.useState(false)
  const [isTraining, setIsTraining] = React.useState(false)

  const includedCount = videos.filter((v) => v.included).length
  const confidence = Math.min(96, Math.max(76, 78 + includedCount * 7))

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]
    )
  }

  const handleTrainClick = () => {
    setIsTraining(true)
    window.setTimeout(() => {
      setIsTraining(false)
      onStartTraining()
    }, 550)
  }

  return (
    <div className="mx-auto max-w-[1440px] space-y-5">
      <PageBanner className="justify-start">
        <img loading="lazy" decoding="async"
          src="/images/train-banner.webp"
          alt="巴铁硬核维修风格档案"
          className="h-[82px] w-[156px] rounded-[14px] object-cover ring-2 ring-white"
        />
        <div className="min-w-0 flex-1">
          <h1 className="text-[28px] font-bold tracking-tight text-[#173342]">
            巴铁硬核维修 <span className="mx-1.5 font-normal text-[#8aa3ad]">|</span> 风格档案v3
          </h1>
          <p className="mt-1.5 text-sm text-[#5a7280]">
            学习巴基斯坦卡车维修与非洲运盐的独特风格，打造更具地域特色的二创视频
          </p>
        </div>
      </PageBanner>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <Card className="flex flex-col p-5 lg:col-span-4">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2 text-base font-bold text-[#173342]">
              <Play className="h-4 w-4 fill-[#0e9f8a] text-[#0e9f8a]" />
              <span>参考视频列表</span>
            </div>
            <span className="text-xs font-medium text-[#617981] tabular-nums">
              共{videos.length}条
            </span>
          </div>

          <div className="flex flex-1 flex-col gap-3.5">
            {videos.map((video) => (
              <ReferenceVideoCard
                key={video.id}
                video={video}
                onToggle={onToggleVideo}
                onOpenDetail={setDetailVideo}
              />
            ))}
          </div>
        </Card>

        <StyleRadarPanel selectedTags={selectedTags} onToggleTag={toggleTag} />

        <TrainingSummaryPanel
          confidence={confidence}
          onOpenRollback={() => setRollbackOpen(true)}
        />
      </div>

      <Card className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="flex items-center gap-2 text-sm text-[#5a7280]">
          <Lightbulb className="h-4 w-4 text-[#0e9f8a]" />
          <span>训练完成后，系统将自动应用到对应项目，提升视频生成效果</span>
        </div>
        <div className="flex items-center gap-3">
          <Button size="lg" onClick={handleTrainClick} disabled={isTraining} className="min-w-[144px]">
            <Play className="h-4 w-4 fill-current" />
            {isTraining ? '训练中...' : '开始训练'}
          </Button>
          <Button variant="secondary" size="lg" onClick={onApplyToProject} className="min-w-[144px]">
            <Check className="h-4 w-4" />
            应用到项目
          </Button>
        </div>
      </Card>

      <ScoreDetailDialog video={detailVideo} onClose={() => setDetailVideo(null)} />
      <VersionRollbackDialog
        open={rollbackOpen}
        onOpenChange={setRollbackOpen}
        onRollback={onRollbackVersion}
      />
    </div>
  )
}
