import * as React from 'react'
import { CheckCircle2, Eye, Pencil, Rocket } from 'lucide-react'
import { Badge, Button, Card, Input } from '@/components/ui'
import { formatMmSs } from '@/lib/workbench'

interface WorkbenchHeaderProps {
  title: string
  projectName: string
  styleLabel: string
  sourceTotalSec: number
  keptTotalSec: number
  compressionRatio: number
  isPlaying: boolean
  onTitleChange: (val: string) => void
  onTogglePreview: () => void
  onGoExport: () => void
}

export function WorkbenchHeader({
  title,
  projectName,
  styleLabel,
  sourceTotalSec,
  keptTotalSec,
  compressionRatio,
  isPlaying,
  onTitleChange,
  onTogglePreview,
  onGoExport,
}: WorkbenchHeaderProps) {
  const [editingTitle, setEditingTitle] = React.useState(false)

  return (
    <Card className="flex flex-wrap items-center justify-between gap-4 px-5 py-3">
      <div className="flex items-center gap-3.5">
        <img
          src="/images/train-banner.webp"
          alt={title}
          className="h-11 w-20 rounded-xl object-cover ring-1 ring-[#ddebe4]"
        />
        <div>
          <div className="flex flex-wrap items-center gap-2">
            {editingTitle ? (
              <Input
                value={title}
                onChange={(e) => onTitleChange(e.target.value)}
                onBlur={() => setEditingTitle(false)}
                onKeyDown={(e) => e.key === 'Enter' && setEditingTitle(false)}
                className="h-8 w-64 text-base font-bold"
                autoFocus
              />
            ) : (
              <>
                <h1 className="text-[20px] font-bold tracking-tight text-[#173342]">{title}</h1>
                <button
                  type="button"
                  onClick={() => setEditingTitle(true)}
                  className="cursor-pointer rounded-md p-1 text-[#7a929e] hover:bg-[#eff7f3] hover:text-[#0e9f8a]"
                  aria-label="编辑标题"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              </>
            )}
            <Badge variant="default" className="px-2 py-0.5 text-[11px]">
              解说配音工作台
            </Badge>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#617981] tabular-nums">
            <span>项目：{projectName}</span>
            <span className="text-[#c7ddd3]">|</span>
            <span>风格：{styleLabel}</span>
            <span className="text-[#c7ddd3]">|</span>
            <span className="font-semibold text-[#0b6b5c]">
              原片 {formatMmSs(sourceTotalSec)} → 删减后 {formatMmSs(keptTotalSec)}（压缩{' '}
              {compressionRatio}%）
            </span>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0e9f8a] tabular-nums">
          <CheckCircle2 className="h-4 w-4" />
          已自动保存 14:32
        </span>
        <Button variant="outline" onClick={onTogglePreview}>
          <Eye className="h-4 w-4 text-[#0e9f8a]" />
          {isPlaying ? '暂停预览' : '预览'}
        </Button>
        <Button onClick={onGoExport}>
          <Rocket className="h-4 w-4" />
          导出成片
        </Button>
      </div>
    </Card>
  )
}
