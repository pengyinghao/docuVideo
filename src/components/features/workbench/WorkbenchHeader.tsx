import * as React from 'react'
import { CheckCircle2, Eye, Pencil, Rocket, ShieldCheck } from 'lucide-react'
import { Badge, Button, Card, Input, Switch } from '@/components/ui'
import { MediaThumb } from '@/components/shared/MediaThumb'
import { formatMmSs } from '@/lib/workbench'

interface WorkbenchHeaderProps {
  title: string
  projectName: string
  styleLabel: string
  styleVersion?: number
  thumbnail?: string
  sourceTotalSec: number
  keptTotalSec: number
  compressionRatio: number
  fullFidelity?: boolean
  onToggleFullFidelity?: (next: boolean) => void
  isPlaying: boolean
  lastSavedLabel?: string
  onTitleChange: (val: string) => void
  onTogglePreview: () => void
  onGoExport: () => void
}

export const WorkbenchHeader = React.memo(function WorkbenchHeader({
  title,
  projectName,
  styleLabel,
  styleVersion,
  thumbnail,
  sourceTotalSec,
  keptTotalSec,
  compressionRatio,
  fullFidelity = false,
  onToggleFullFidelity,
  isPlaying,
  lastSavedLabel,
  onTitleChange,
  onTogglePreview,
  onGoExport,
}: WorkbenchHeaderProps) {
  const [editingTitle, setEditingTitle] = React.useState(false)

  return (
    <Card className="flex flex-wrap items-center justify-between gap-3 px-4 py-2">
      <div className="flex items-center gap-3.5">
        <MediaThumb
          src={thumbnail}
          alt={title}
          className="h-9 w-16 rounded-lg object-cover ring-1 ring-[#ddebe4]"
          iconClassName="h-4 w-4"
        />
        <div>
          <div className="flex flex-wrap items-center gap-2">
            {editingTitle ? (
              <Input
                value={title}
                onChange={(e) => onTitleChange(e.target.value)}
                onBlur={() => setEditingTitle(false)}
                onKeyDown={(e) => e.key === 'Enter' && setEditingTitle(false)}
                className="h-[32px] w-64 text-[14px] font-bold"
                autoFocus
              />
            ) : (
              <>
                <h1 className="text-[19px] font-bold tracking-tight text-[#173342]">{title}</h1>
                <button
                  type="button"
                  onClick={() => setEditingTitle(true)}
                  className="inline-flex h-[28px] w-[28px] cursor-pointer items-center justify-center rounded-[7px] text-[#7a929e] hover:bg-[#eff7f3] hover:text-[#0e9f8a]"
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
            <span className="inline-flex items-center gap-1">
              风格：{styleLabel}
              {styleVersion && styleVersion > 0 ? (
                <Badge variant="default" className="px-1.5 py-0 text-[10px]">
                  档案 v{styleVersion} 生效中
                </Badge>
              ) : (
                <Badge variant="neutral" className="px-1.5 py-0 text-[10px]">
                  默认风格
                </Badge>
              )}
            </span>
            <span className="text-[#c7ddd3]">|</span>
            <span className="font-semibold text-[#0b6b5c]">
              {fullFidelity
                ? `完全保真：原片 ${formatMmSs(sourceTotalSec)} → 预计成片 ${formatMmSs(keptTotalSec)}（保留全部源画面）`
                : `原片 ${formatMmSs(sourceTotalSec)} → 删减后 ${formatMmSs(keptTotalSec)}（压缩 ${compressionRatio}%）`}
            </span>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {onToggleFullFidelity && (
          <label
            className={`inline-flex h-[32px] cursor-pointer items-center gap-2 rounded-[8px] border px-2.5 text-[12px] font-medium transition-colors ${
              fullFidelity
                ? 'border-[#0e9f8a] bg-[#e6f7f2] text-[#0b6b5c]'
                : 'border-[#d7e6df] bg-[#f8fcfb] text-[#46616e]'
            }`}
            title="开启后忽略删减、裁边、重排与单段变速，导出完整源画面；关闭后恢复原有编辑方案，不丢失编辑数据。"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-[#0e9f8a]" />
            <span>完全保真</span>
            <Switch
              checked={fullFidelity}
              onCheckedChange={(checked) => onToggleFullFidelity(Boolean(checked))}
              aria-label="完全保真（保留全部源画面，不删减）"
            />
          </label>
        )}
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0e9f8a] tabular-nums">
          <CheckCircle2 className="h-3.5 w-3.5" />
          {lastSavedLabel ?? '已实时同步本地数据库'}
        </span>
        <Button variant="outline" size="sm" onClick={onTogglePreview}>
          <Eye className="h-[15px] w-[15px] text-[#0e9f8a]" />
          {isPlaying ? '暂停预览' : '预览'}
        </Button>
        <Button size="default" onClick={onGoExport}>
          <Rocket className="h-[15px] w-[15px]" />
          导出成片
        </Button>
      </div>
    </Card>
  )
})
