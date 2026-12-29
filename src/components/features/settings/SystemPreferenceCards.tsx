import * as React from 'react'
import { HardDrive, Info, Play, ShieldCheck, Tv, Youtube } from 'lucide-react'
import {
  Button,
  Card,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Progress,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from '@/components/ui'
import type { AppSettings } from '@/types/app'

export function YoutubeCrawlCard({
  settings,
  onUpdate,
}: {
  settings: AppSettings
  onUpdate: (patch: Partial<AppSettings>) => void
}) {
  return (
    <Card className="flex flex-col justify-between p-5">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#fdecec] text-[#e53935]">
          <Youtube className="h-5 w-5" />
        </span>
        <div>
          <h2 className="text-base font-bold text-[#173342]">YouTube 抓取配置</h2>
          <p className="mt-0.5 text-xs text-[#617981]">从 YouTube 获取素材的参数设置</p>
        </div>
      </div>

      <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-[#5a7280]">清晰度</div>
          <Select
            value={settings.ytQuality}
            onValueChange={(v) => onUpdate({ ytQuality: v ?? settings.ytQuality })}
          >
            <SelectTrigger className="w-full">
              <SelectValue>{settings.ytQuality}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="1080p（推荐）">1080p（推荐）</SelectItem>
              <SelectItem value="4K 超清">4K 超清</SelectItem>
              <SelectItem value="720p 省流">720p 省流</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-[#5a7280]">并发数量</div>
          <Select
            value={settings.ytConcurrency}
            onValueChange={(v) => onUpdate({ ytConcurrency: v ?? settings.ytConcurrency })}
          >
            <SelectTrigger className="w-full">
              <SelectValue>{settings.ytConcurrency}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="1 路（推荐）">1 路（推荐）</SelectItem>
              <SelectItem value="2 路">2 路</SelectItem>
              <SelectItem value="3 路">3 路</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-[#5a7280]">兜底方案</div>
          <div className="flex h-8 items-center gap-2.5">
            <Switch
              checked={settings.ytManualFallback}
              onCheckedChange={(checked) => onUpdate({ ytManualFallback: Boolean(checked) })}
              aria-label="开启手动上传兜底"
            />
            <span className="text-sm font-medium text-[#173342]">手动上传</span>
          </div>
        </div>
      </div>
    </Card>
  )
}

export function ExportSpecCard({
  settings,
  onUpdate,
}: {
  settings: AppSettings
  onUpdate: (patch: Partial<AppSettings>) => void
}) {
  return (
    <Card className="flex items-center justify-between gap-4 p-5">
      <div className="min-w-0 flex-1 space-y-4">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#ddf3ec] text-[#0e9f8a]">
            <Tv className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-base font-bold text-[#173342]">导出默认规格</h2>
            <p className="mt-0.5 text-xs text-[#617981]">设置默认的视频输出规格</p>
          </div>
        </div>

        <Select
          value={settings.exportResolution}
          onValueChange={(v) => onUpdate({ exportResolution: v ?? settings.exportResolution })}
        >
          <SelectTrigger className="w-full max-w-[260px]">
            <SelectValue>{settings.exportResolution}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="1920 × 1080（跟随源视频 16:9）">1920 × 1080（跟随源视频 16:9）</SelectItem>
            <SelectItem value="1080 × 1920（竖屏裁切 9:16）">1080 × 1920（竖屏裁切 9:16）</SelectItem>
            <SelectItem value="3840 × 2160（4K 横屏）">3840 × 2160（4K 横屏）</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="relative hidden h-[100px] w-[164px] shrink-0 overflow-hidden rounded-2xl bg-[#10222c] sm:block">
        <img loading="lazy" decoding="async"
          src="/images/cat-docu.webp"
          alt="16:9 默认导出预览"
          className="h-full w-full object-cover"
        />
        <span className="absolute right-2 top-2 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
          16:9
        </span>
        <span className="absolute left-1/2 top-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white/85 text-[#173342] shadow-sm">
          <Play className="h-4 w-4 fill-current pl-0.5" />
        </span>
      </div>
    </Card>
  )
}

export function RightsAndStorageCards({
  settings,
  onUpdate,
  onClearCache,
  onClearModelCache,
  onOpenModelsDir,
  modelsRoot,
  installedModelCount,
  isTauri = false,
}: {
  settings: AppSettings
  onUpdate: (patch: Partial<AppSettings>) => void
  onClearCache: () => void
  onClearModelCache: () => void
  onOpenModelsDir?: () => void
  modelsRoot?: string
  installedModelCount?: number
  isTauri?: boolean
}) {
  const [confirmClearOpen, setConfirmClearOpen] = React.useState(false)
  const totalGb = settings.cacheGb + settings.modelCacheGb
  const effectiveRoot = modelsRoot || settings.modelsRoot || '应用数据目录/models'
  return (
    <>
      <Card className="flex flex-col justify-between p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#ddf3ec] text-[#0e9f8a]">
              <ShieldCheck className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-base font-bold text-[#173342]">权利门禁</h2>
              <p className="mt-0.5 text-xs text-[#617981]">
                保护您的内容合规性 · 未知素材确认后可导出
              </p>
            </div>
          </div>
          <Switch
            checked={settings.rightsGateEnabled}
            onCheckedChange={(checked) => onUpdate({ rightsGateEnabled: Boolean(checked) })}
            aria-label="开启权利门禁"
          />
        </div>

        <div className="mt-4 flex items-center gap-2 rounded-xl bg-[#edf9f4] px-3.5 py-2.5 text-xs text-[#46616e]">
          <Info className="h-4 w-4 shrink-0 text-[#0e9f8a]" />
          <span>开启后，系统会对未知版权素材进行提示，确认后方可导出。</span>
        </div>
      </Card>

      <Card className="flex flex-col justify-between p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#ddf3ec] text-[#0e9f8a]">
              <HardDrive className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-base font-bold text-[#173342]">存储与模型目录管理</h2>
              <p className="mt-0.5 text-xs text-[#617981]">
                统一目录管理临时渲染缓存与本地模型权重
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={onClearCache}
              disabled={settings.cacheGb === 0}
              className="px-3"
            >
              清临时缓存
            </Button>
            {isTauri && onOpenModelsDir ? (
              <Button variant="outline" size="sm" onClick={onOpenModelsDir} className="px-3">
                打开模型目录
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setConfirmClearOpen(true)}
                disabled={settings.modelCacheGb === 0}
                className="px-3"
              >
                清空演示模型
              </Button>
            )}
          </div>
        </div>

        <Dialog open={confirmClearOpen} onOpenChange={setConfirmClearOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>确认清空演示模型状态？</DialogTitle>
              <DialogDescription>
                仅重置当前浏览器预览模式的模拟模型状态。在桌面端删除已安装模型请在上方模型列表逐项确认，以免误删大体积权重文件。
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirmClearOpen(false)}>
                取消
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  setConfirmClearOpen(false)
                  onClearModelCache()
                }}
              >
                确认清空
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <div className="mt-4 space-y-2.5">
          <div className="truncate rounded-lg bg-[#f5fbf8] px-3 py-1.5 font-mono text-[11px] text-[#46616e]">
            模型根目录：{effectiveRoot}
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs tabular-nums">
            <div className="rounded-xl bg-[#f5fbf8] px-3 py-2">
              <div className="text-[#617981]">临时文件缓存</div>
              <div className="mt-0.5 text-sm font-bold text-[#173342]">
                {settings.cacheGb.toFixed(1)} GB
              </div>
            </div>
            <div className="rounded-xl bg-[#f5fbf8] px-3 py-2">
              <div className="text-[#617981]">
                本地模型占用{typeof installedModelCount === 'number' ? ` (${installedModelCount} 个已装)` : ''}
              </div>
              <div className="mt-0.5 text-sm font-bold text-[#173342]">
                {settings.modelCacheGb.toFixed(1)} GB
              </div>
            </div>
          </div>
          <div className="flex items-baseline gap-1.5 text-xs text-[#46616e] tabular-nums">
            <span>合计占用：</span>
            <span className="font-bold text-[#173342]">{totalGb.toFixed(1)} GB</span>
            <span className="text-[#7a929e]">（删除模型请在上方模型列表逐项确认，防止误删）</span>
          </div>
          <Progress value={Math.min(100, Math.round((totalGb / 36) * 100))} trackClassName="h-2" />
        </div>
      </Card>
    </>
  )
}
