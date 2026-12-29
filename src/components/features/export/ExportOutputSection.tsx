import { CheckCircle2, FileCode2, FileText, Film, Rocket } from 'lucide-react'
import { Badge, Card, Progress } from '@/components/ui'

export function ExportPackageCard({
  tags,
  projectName,
  collectionName = '合集',
  episodeLabel = 'E001',
  revision = 1,
  needsAttribution = false,
}: {
  tags: string[]
  projectName: string
  collectionName?: string
  episodeLabel?: string
  revision?: number
  needsAttribution?: boolean
}) {
  const safeProj = projectName.replace(/[\s<>:"/\\|?*]+/g, '_') || 'docuvideo'
  const safeColl = collectionName.replace(/[\s<>:"/\\|?*]+/g, '_') || '默认合集'
  const epCode = episodeLabel.startsWith('E') ? episodeLabel : `E${String(episodeLabel).padStart(3, '0')}`
  const revCode = `r${String(Math.max(1, revision)).padStart(2, '0')}`
  const packageDir = `${safeProj}-${safeColl}-${epCode}-${revCode}`

  return (
    <Card className="p-5">
      <h2 className="mb-3.5 flex items-center gap-2 text-base font-bold text-[#173342]">
        <CheckCircle2 className="h-4 w-4 text-[#0e9f8a]" />
        导出包清单
      </h2>
      <div className="space-y-2.5">
        <div className="flex items-center gap-3 rounded-xl bg-[#f7fcfa] p-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#ddf3ec] text-[#0e9f8a]">
            <Film className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#173342]">
              <span>成片视频</span>
              <Badge variant="default" className="px-1.5 py-0 text-[10px]">
                mp4
              </Badge>
            </div>
            <div className="truncate font-mono text-[11px] text-[#617981]">
              {packageDir}/video.mp4
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3 rounded-xl bg-[#f7fcfa] p-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#e7f1ff] text-[#2d7ff9]">
            <FileText className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#173342]">
              <span>外挂中文字幕</span>
              <Badge variant="info" className="px-1.5 py-0 text-[10px]">
                srt
              </Badge>
            </div>
            <div className="truncate font-mono text-[11px] text-[#617981]">
              {packageDir}/zh-Hans.srt
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3 rounded-xl bg-[#f7fcfa] p-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#fef4db] text-[#d48b17]">
            <FileCode2 className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#173342]">
              <span>元数据与质检报告</span>
              <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                meta.json
              </Badge>
            </div>
            <div className="truncate font-mono text-[11px] text-[#617981]">
              {packageDir}/meta.json
            </div>
          </div>
        </div>

        {needsAttribution && (
          <div className="flex items-center gap-3 rounded-xl bg-[#edf9f4] p-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#ddf3ec] text-[#0e9f8a]">
              <FileText className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#173342]">
                <span>许可署名文件</span>
                <Badge variant="default" className="px-1.5 py-0 text-[10px]">
                  CC 必填
                </Badge>
              </div>
              <div className="truncate font-mono text-[11px] text-[#617981]">
                {packageDir}/attribution.txt
              </div>
            </div>
          </div>
        )}

        <div className="rounded-xl border border-[#e3f0ea] bg-white px-3 py-2 text-[11px] text-[#526c78]">
          <div className="font-semibold text-[#173342]">命名规则（对齐 docs/10）</div>
          <div className="mt-0.5 font-mono text-[10px] text-[#7a929e]">
            {'{项目}-{合集}-E003-r02/'}
          </div>
          <div className="mt-1.5 text-[11px] text-[#617981]">
            标签：{tags.join(' / ')}
          </div>
        </div>
      </div>
    </Card>
  )
}

export function ExportProgressCard({ progress }: { progress: number }) {
  const stageText =
    progress >= 100
      ? '成片包已导出至本地输出目录'
      : progress >= 90
        ? '正在写入 zh-Hans.srt 与 meta.json 清单...'
        : progress > 0
          ? '正在执行 FFmpeg 渲染与音画封装...'
          : '尚未开始导出，确认门禁后提交任务'

  return (
    <Card className="p-5">
      <h2 className="mb-4 flex items-center gap-2 text-base font-bold text-[#173342]">
        <Rocket className="h-4 w-4 text-[#0e9f8a]" />
        导出进度
      </h2>

      <div className="flex items-baseline justify-between">
        <span className="text-[40px] font-extrabold leading-none text-[#0e9f8a] tabular-nums">
          {progress}%
        </span>
        <span className="text-xs text-[#617981] tabular-nums">
          {progress >= 100 ? '已完成导出' : progress > 0 ? '任务执行中...' : '待提交'}
        </span>
      </div>

      <Progress value={progress} className="mt-4" trackClassName="h-2.5" />

      <div className="mt-3.5 flex items-center gap-2 text-xs font-medium text-[#46616e]">
        <span className="h-2 w-2 rounded-full bg-[#0e9f8a]" />
        <span>{stageText}</span>
      </div>
    </Card>
  )
}
