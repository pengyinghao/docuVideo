import * as React from 'react'
import { Clock, Info } from 'lucide-react'
import { Badge, Button, Card } from '@/components/ui'
import {
  ExportPreviewCard,
  QualityChecklistCard,
} from '@/components/features/export/ExportPreviewSection'
import {
  ExportSettingsCard,
  RightsGatePanel,
} from '@/components/features/export/ExportSettingsAndGate'
import {
  ExportPackageCard,
  ExportProgressCard,
} from '@/components/features/export/ExportOutputSection'
import type {
  ExportRecord,
  PublishMetadataInput,
  UpdateExportMetadataInput,
} from '@/lib/tauriBindings'
import { computeCutStats, detectDeAiFlags } from '@/lib/workbench'
import type { PublishStatus, WorkbenchChapter, WorkbenchScriptLine } from '@/types/app'

interface ExportGatePageProps {
  projectName: string
  chapters: WorkbenchChapter[]
  scripts: WorkbenchScriptLine[]
  rightsGateEnabled: boolean
  exportResolution: string
  exportsList?: ExportRecord[]
  isTauri?: boolean
  onConfirmExport?: (publishMeta?: PublishMetadataInput) => Promise<boolean>
  onUpdateExportMetadata?: (input: UpdateExportMetadataInput) => Promise<boolean>
  onChangeResolution: (val: string) => void
  onGoTasks: () => void
  onNotify: (msg: string) => void
}

export function ExportGatePage({
  projectName,
  chapters,
  scripts,
  rightsGateEnabled,
  exportResolution,
  exportsList = [],
  isTauri = false,
  onConfirmExport,
  onUpdateExportMetadata,
  onChangeResolution,
  onGoTasks,
  onNotify,
}: ExportGatePageProps) {
  const latestExport = exportsList[0]
  const [publishTitle, setPublishTitle] = React.useState(
    latestExport?.title || `${projectName} 第27集：断轴重卡山路抢修`
  )
  const [tags, setTags] = React.useState<string[]>(
    latestExport?.tags?.length ? latestExport.tags : [projectName, '第27集']
  )
  const [coverPath, setCoverPath] = React.useState(
    latestExport?.coverPath || '/demo/frames/ch-1.jpg'
  )
  const [aiDisclosure, setAiDisclosure] = React.useState(
    latestExport?.aiDisclosure ?? true
  )
  const [aiDisclosureText, setAiDisclosureText] = React.useState(
    latestExport?.aiDisclosureText || '本视频包含 AI 辅助生成的解说配音与文案'
  )
  const [publishStatus, setPublishStatus] = React.useState<PublishStatus>(
    latestExport?.publishStatus ?? 'ready'
  )
  const [savingMeta, setSavingMeta] = React.useState(false)
  const [gateOpen, setGateOpen] = React.useState(false)
  const [gateConfirmed, setGateConfirmed] = React.useState(!rightsGateEnabled)
  const [progress, setProgress] = React.useState(72)

  React.useEffect(() => {
    if (!latestExport) return
    if (latestExport.title) setPublishTitle(latestExport.title)
    if (latestExport.tags?.length) setTags(latestExport.tags)
    if (latestExport.coverPath) setCoverPath(latestExport.coverPath)
    setAiDisclosure(latestExport.aiDisclosure)
    if (latestExport.aiDisclosureText) setAiDisclosureText(latestExport.aiDisclosureText)
    setPublishStatus(latestExport.publishStatus)
  }, [latestExport?.id])

  const keptChapters = React.useMemo(
    () => chapters.filter((c) => c.status === 'keep'),
    [chapters]
  )
  const cutStats = React.useMemo(() => computeCutStats(chapters), [chapters])
  const deAiHitCount = React.useMemo(() => {
    const texts = keptChapters.some((c) => c.scriptText)
      ? keptChapters.map((c) => c.scriptText ?? '')
      : scripts.map((s) => s.text)
    return texts.reduce((acc, t) => acc + detectDeAiFlags(t).length, 0)
  }, [keptChapters, scripts])
  const originalityAvg = React.useMemo(() => {
    const scores = keptChapters.some((c) => c.scriptText)
      ? keptChapters.map((c) => c.originalityScore ?? 94)
      : scripts.map((s) => s.originalityScore ?? 94)
    if (scores.length === 0) return 95
    return Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
  }, [keptChapters, scripts])

  const buildPublishMeta = (): PublishMetadataInput => ({
    title: publishTitle.trim(),
    tags,
    coverPath: coverPath.trim(),
    aiDisclosure,
    aiDisclosureText: aiDisclosureText.trim(),
    publishStatus,
  })

  const handleSaveMeta = () => {
    if (!latestExport || !onUpdateExportMetadata || savingMeta) {
      onNotify('元数据已暂存，确认导出时将一并写入记录')
      return
    }
    setSavingMeta(true)
    void onUpdateExportMetadata({
      exportId: latestExport.id,
      ...buildPublishMeta(),
    }).finally(() => setSavingMeta(false))
  }

  const handleConfirmRights = () => {
    const run = async () => {
      if (isTauri && onConfirmExport) {
        const ok = await onConfirmExport(buildPublishMeta())
        if (!ok) {
          setGateOpen(false)
          return
        }
        setGateConfirmed(true)
        setGateOpen(false)
        setProgress(100)
        return
      }
      setGateConfirmed(true)
      setGateOpen(false)
      onNotify('已确认权利风险授权，正在封装 mp4 + srt + meta.json ...')
      window.setTimeout(() => setProgress(84), 350)
      window.setTimeout(() => setProgress(93), 750)
      window.setTimeout(() => {
        setProgress(100)
        onNotify('第27集成片包（mp4 + srt + meta.json）导出完成')
      }, 1150)
    }
    void run()
  }

  return (
    <div className="mx-auto max-w-[1440px] space-y-5">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="space-y-5 lg:col-span-5">
          <ExportPreviewCard projectName={projectName} keptTotalSec={cutStats.keptTotalSec} />
          <QualityChecklistCard
            sourceTotalSec={cutStats.sourceTotalSec}
            keptTotalSec={cutStats.keptTotalSec}
            deletedCount={cutStats.deletedCount}
            deAiHitCount={deAiHitCount}
            originalityAvg={originalityAvg}
          />
        </div>

        <div className="space-y-5 lg:col-span-4">
          <ExportSettingsCard
            resolution={exportResolution}
            tags={tags}
            publishTitle={publishTitle}
            coverPath={coverPath}
            aiDisclosure={aiDisclosure}
            aiDisclosureText={aiDisclosureText}
            publishStatus={publishStatus}
            onChangeResolution={onChangeResolution}
            onChangePublishTitle={setPublishTitle}
            onChangeCoverPath={setCoverPath}
            onChangeAiDisclosure={setAiDisclosure}
            onChangeAiDisclosureText={setAiDisclosureText}
            onChangePublishStatus={setPublishStatus}
            onAddTag={(tag) => setTags((prev) => (prev.includes(tag) ? prev : [...prev, tag]))}
            onRemoveTag={(tag) => setTags((prev) => prev.filter((t) => t !== tag))}
            onSaveMeta={isTauri ? handleSaveMeta : undefined}
            savingMeta={savingMeta}
          />
          <RightsGatePanel
            confirmed={gateConfirmed}
            dialogOpen={gateOpen}
            onDialogOpenChange={setGateOpen}
            onConfirm={handleConfirmRights}
          />
        </div>

        <div className="space-y-5 lg:col-span-3">
          <ExportPackageCard tags={tags} projectName={projectName} />
          <ExportProgressCard progress={progress} />
        </div>
      </div>

      {isTauri && (
        <Card className="p-4">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#173342]">导出历史记录（SQLite）</h3>
            <Badge variant="neutral" className="tabular-nums text-[10px]">
              共 {exportsList.length} 条
            </Badge>
          </div>
          {exportsList.length === 0 ? (
            <div className="py-3 text-xs text-[#7a929e]">
              暂无导出记录，确认权利门禁后将写入导出占位记录与封面/发布元数据。
            </div>
          ) : (
            <div className="divide-y divide-[#edf5f1]">
              {exportsList.map((rec) => (
                <div
                  key={rec.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[#173342]">
                        {rec.title || '未命名导出'}
                      </span>
                      <Badge variant="neutral" className="text-[10px]">
                        {rec.publishStatus}
                      </Badge>
                      {rec.aiDisclosure && (
                        <Badge variant="info" className="text-[10px]">
                          已标注 AI 生成
                        </Badge>
                      )}
                    </div>
                    <div className="truncate font-mono text-[11px] text-[#5a7280]">
                      {rec.packagePath}
                    </div>
                    <div className="text-[10px] text-[#7a929e]">
                      {rec.format} · 封面：{rec.coverPath || '默认'} · 标签：
                      {rec.tags?.join(' / ') || '无'} · {rec.createdAt}
                    </div>
                  </div>
                  <Badge
                    variant={rec.status === 'completed' ? 'default' : 'warning'}
                    className="text-[10px]"
                  >
                    {rec.status}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      <Card className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5">
        <div className="flex items-center gap-2 text-sm text-[#5a7280]">
          <Info className="h-4 w-4 text-[#0e9f8a]" />
          <span>导出后可在任务中心查看结果，或直接打开本地输出目录获取 mp4 / srt / meta.json。</span>
        </div>
        <Button variant="secondary" onClick={onGoTasks}>
          <Clock className="h-4 w-4" />
          查看任务中心
        </Button>
      </Card>
    </div>
  )
}
