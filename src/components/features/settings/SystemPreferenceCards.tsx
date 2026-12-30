import * as React from 'react'
import {
  Copy,
  Database,
  HardDrive,
  Info,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Tv,
  Youtube,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Progress,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from '@/components/ui'
import type { AppInfo, BackupRecord, StorageSummary } from '@/lib/tauriBindings'
import { tauriApi } from '@/lib/tauriBridge'
import {
  formatAppError,
  formatBytes,
  formatYtQualityLabel,
  normalizeYtQuality,
} from '@/lib/tauriMappers'
import type { AppSettings } from '@/types/app'

export function YoutubeCrawlCard({
  settings,
  onUpdate,
}: {
  settings: AppSettings
  onUpdate: (patch: Partial<AppSettings>) => void
}) {
  const realConcurrency = Math.max(1, settings.maxHeavyConcurrency ?? 1)
  const normalizedQuality = normalizeYtQuality(settings.ytQuality)
  const qualitySelectValue = normalizedQuality === 'best' ? '1080p' : normalizedQuality
  return (
    <Card className="flex flex-col justify-between p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#fdecec] text-[#e53935]">
            <Youtube className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-base font-bold text-[#173342]">YouTube 抓取配置</h2>
            <p className="mt-0.5 text-xs text-[#617981]">
              清晰度与兜底开关写入 SQLite 并随抓取任务传给 sidecar
            </p>
          </div>
        </div>
        <Badge variant="neutral" className="shrink-0 whitespace-nowrap text-[10px]">
          仅视频画面流
        </Badge>
      </div>

      <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="min-w-0 space-y-1.5">
          <div className="text-xs font-medium text-[#5a7280]">清晰度偏好</div>
          <Select
            value={qualitySelectValue}
            onValueChange={(v) => onUpdate({ ytQuality: normalizeYtQuality(v ?? qualitySelectValue) })}
          >
            <SelectTrigger className="w-full">
              <SelectValue>{formatYtQualityLabel(normalizedQuality)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="1080p">1080p（推荐）</SelectItem>
              <SelectItem value="4k">4K 超清</SelectItem>
              <SelectItem value="720p">720p 省流</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="min-w-0 space-y-1.5">
          <div className="text-xs font-medium text-[#5a7280]">并发槽位</div>
          <div className="flex min-h-8 items-center whitespace-nowrap rounded-lg border border-[#e3f0ea] bg-[#f5fbf8] px-3 py-1 text-xs font-semibold text-[#173342]">
            {realConcurrency} 路（本地单槽约束）
          </div>
          <div className="text-[10px] text-[#7a929e]">
            单机队列串行调度防风控与爆内存
          </div>
        </div>

        <div className="min-w-0 space-y-1.5">
          <div className="text-xs font-medium text-[#5a7280]">兜底方案</div>
          <div className="flex min-h-8 items-center gap-2.5">
            <Switch
              checked={settings.ytManualFallback}
              onCheckedChange={(checked) => onUpdate({ ytManualFallback: Boolean(checked) })}
              aria-label="开启手动上传兜底"
            />
            <span className="whitespace-nowrap text-sm font-medium text-[#173342]">手动上传</span>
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
  const isVertical = settings.exportResolution.includes('9:16') || settings.exportResolution.includes('1080 × 1920')
  return (
    <Card className="flex items-center justify-between gap-4 p-5">
      <div className="min-w-0 flex-1 space-y-4">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#ddf3ec] text-[#0e9f8a]">
            <Tv className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-base font-bold text-[#173342]">导出默认规格</h2>
            <p className="mt-0.5 text-xs text-[#617981]">
              持久化至 SQLite，发起导出任务时同步传入分辨率与竖屏参数
            </p>
          </div>
        </div>

        <Select
          value={settings.exportResolution}
          onValueChange={(v) => {
            const next = v ?? settings.exportResolution
            const vertical = next.includes('9:16') || next.includes('1080 × 1920')
            onUpdate({ exportResolution: next, exportVertical: vertical })
          }}
        >
          <SelectTrigger className="w-full max-w-[340px]">
            <SelectValue>{settings.exportResolution}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="1920 × 1080（跟随源视频 16:9）">
              1920 × 1080（跟随源视频 16:9）
            </SelectItem>
            <SelectItem value="1080 × 1920（竖屏裁切 9:16）">
              1080 × 1920（竖屏裁切 9:16）
            </SelectItem>
            <SelectItem value="3840 × 2160（4K 横屏）">3840 × 2160（4K 横屏）</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div
        className={`relative hidden shrink-0 overflow-hidden rounded-2xl border border-[#22434f] bg-gradient-to-br from-[#10222c] via-[#15303d] to-[#0f242c] sm:flex sm:flex-col sm:items-center sm:justify-center sm:gap-1.5 ${
          isVertical ? 'h-[112px] w-[72px]' : 'h-[100px] w-[164px]'
        }`}
        aria-label={`默认导出比例预览 ${isVertical ? '9:16 竖屏' : '16:9 横屏'}`}
      >
        <div
          className="pointer-events-none absolute inset-2 rounded-lg border border-dashed border-white/20"
          aria-hidden="true"
        />
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white/12 text-white/85 ring-1 ring-white/20">
          <Play className="h-3.5 w-3.5 fill-current pl-0.5" />
        </span>
        <span className="rounded bg-black/45 px-1.5 py-0.5 text-[10px] font-bold text-[#a9e8da] tabular-nums">
          {isVertical ? '9:16 · 1080×1920' : '16:9 · 1920×1080'}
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
  storageRefreshKey = 0,
  appInfo = null,
  isTauri = false,
  onNotify,
}: {
  settings: AppSettings
  onUpdate: (patch: Partial<AppSettings>) => void
  onClearCache: () => void
  onClearModelCache: () => void
  onOpenModelsDir?: () => void
  modelsRoot?: string
  installedModelCount?: number
  storageRefreshKey?: number
  appInfo?: AppInfo | null
  isTauri?: boolean
  onNotify?: (message: string, tone?: 'success' | 'info' | 'warning' | 'error') => void
}) {
  const [confirmClearOpen, setConfirmClearOpen] = React.useState(false)
  const [storage, setStorage] = React.useState<StorageSummary | null>(null)
  const [loadingStorage, setLoadingStorage] = React.useState(false)
  const [clearingCache, setClearingCache] = React.useState(false)
  const [cleaningHistory, setCleaningHistory] = React.useState(false)
  const [backups, setBackups] = React.useState<BackupRecord[]>([])
  const [backupNote, setBackupNote] = React.useState('')
  const [backupsLoading, setBackupsLoading] = React.useState(false)
  const [backupBusyId, setBackupBusyId] = React.useState<string | null>(null)

  const refreshBackups = React.useCallback(async () => {
    if (!isTauri) return
    setBackupsLoading(true)
    try {
      const list = await tauriApi.listBackups()
      setBackups(list)
    } catch (err) {
      onNotify?.(formatAppError(err, '读取备份列表失败'), 'error')
    } finally {
      setBackupsLoading(false)
    }
  }, [isTauri, onNotify])

  React.useEffect(() => {
    if (isTauri) {
      void refreshBackups()
    }
  }, [isTauri, refreshBackups])

  const handleCopyPath = async (text: string, label: string) => {
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(text)
      }
      onNotify?.(`已复制${label}`)
    } catch {
      onNotify?.(`请手动复制：${text}`, 'info')
    }
  }

  const handleCreateBackup = async () => {
    if (!isTauri) {
      onNotify?.('浏览器预览模式未挂载 SQLite，请在 Tauri 桌面端执行备份', 'info')
      return
    }
    setBackupBusyId('create')
    try {
      const created = await tauriApi.createBackup(backupNote.trim() || undefined)
      setBackupNote('')
      onNotify?.(`已创建校验通过的 WAL 备份：${created.id}`)
      await refreshBackups()
    } catch (err) {
      onNotify?.(formatAppError(err, '创建备份失败'), 'error')
    } finally {
      setBackupBusyId(null)
    }
  }

  const handleRestoreBackup = async (backupId: string) => {
    if (!isTauri) return
    setBackupBusyId(backupId)
    try {
      const res = await tauriApi.restoreBackup(backupId)
      onNotify?.(res.message)
      await refreshBackups()
    } catch (err) {
      onNotify?.(formatAppError(err, '恢复备份失败'), 'error')
    } finally {
      setBackupBusyId(null)
    }
  }

  const handleDeleteBackup = async (backupId: string) => {
    if (!isTauri) return
    setBackupBusyId(backupId)
    try {
      await tauriApi.deleteBackup(backupId)
      onNotify?.(`已删除备份 ${backupId}`)
      await refreshBackups()
    } catch (err) {
      onNotify?.(formatAppError(err, '删除备份失败'), 'error')
    } finally {
      setBackupBusyId(null)
    }
  }

  const refreshStorage = React.useCallback(async () => {
    if (!isTauri) return
    setLoadingStorage(true)
    try {
      const summary = await tauriApi.getStorageSummary()
      setStorage(summary)
    } catch {
      // keep previous snapshot
    } finally {
      setLoadingStorage(false)
    }
  }, [isTauri])

  React.useEffect(() => {
    void refreshStorage()
  }, [refreshStorage, storageRefreshKey, modelsRoot])

  const handleClearTempCache = async () => {
    if (!isTauri) {
      onClearCache()
      return
    }
    setClearingCache(true)
    try {
      const res = await tauriApi.clearTempCache()
      setStorage(res.storage)
      onNotify?.(
        `已清理 ${res.removedEntries} 项临时缓存，释放 ${formatBytes(res.freedBytes)}（模型/权利证据/导出不受影响）`
      )
    } catch (err) {
      onNotify?.(formatAppError(err, '清理临时缓存失败'), 'error')
    } finally {
      setClearingCache(false)
    }
  }

  const handleCleanupHistory = async () => {
    if (!isTauri) {
      onNotify?.('浏览器预览模式未挂载 SQLite，桌面端将按保留期清理过期回调与终态任务', 'info')
      return
    }
    setCleaningHistory(true)
    try {
      const rep = await tauriApi.cleanupHistoryAndCache()
      await refreshStorage()
      onNotify?.(
        `维护完成：清理回调事件 ${rep.removedCallbackEvents} 条、终态任务 ${rep.removedTasks} 条、试听缓存 ${rep.removedVoicePreviewFiles} 个、缩略图 ${rep.removedThumbFiles} 个，释放 ${formatBytes(rep.freedCacheBytes)}`
      )
    } catch (err) {
      onNotify?.(formatAppError(err, '清理过期历史失败'), 'error')
    } finally {
      setCleaningHistory(false)
    }
  }

  const retentionDays = settings.dataRetentionDays ?? 30
  const retentionLabel =
    retentionDays === 0 ? '不自动清理（永久保留）' : `保留 ${retentionDays} 天`

  const effectiveRoot = storage?.modelsRoot || modelsRoot || settings.modelsRoot || '应用数据目录/models'
  const tempBytes = storage ? storage.tempCacheBytes : settings.cacheGb * 1_000_000_000
  const modelsBytes = storage ? storage.modelsBytes : settings.modelCacheGb * 1_000_000_000
  const totalBytes = storage ? storage.totalBytes : tempBytes + modelsBytes
  const effectiveInstalledCount =
    storage !== null ? storage.installedModelCount : installedModelCount
  const diskTotalApprox = storage && storage.diskFreeBytes > 0 ? totalBytes + storage.diskFreeBytes : 36 * 1_000_000_000
  const usagePct = Math.min(100, Math.round((totalBytes / Math.max(diskTotalApprox, 1)) * 100))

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
                写入 SQLite，真实参与导出与抓取门禁拦截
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
          <span>
            {settings.rightsGateEnabled
              ? '已开启：导出阶段拦截 unknown / restricted 素材；抓取阶段拦截 restricted 素材。'
              : '已关闭：仅跳过本地默认门禁校验，请自行确保素材授权合规。'}
          </span>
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
                {isTauri
                  ? '实时统计应用数据 tmp/cache 与模型目录实际字节占用'
                  : '浏览器预览模式演示数据（桌面端实时统计真实磁盘占用）'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {isTauri && (
              <Button
                variant="ghost"
                size="sm"
                className="h-[32px] w-[32px] p-0"
                disabled={loadingStorage}
                onClick={() => void refreshStorage()}
                aria-label="刷新存储统计"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingStorage ? 'animate-spin' : ''}`} />
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleClearTempCache()}
              disabled={clearingCache || tempBytes === 0}
              className="gap-1 px-3"
            >
              {clearingCache && <Loader2 className="h-3 w-3 animate-spin" />}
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
                disabled={modelsBytes === 0}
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
              <div className="text-[#617981]">临时文件缓存（tmp/cache）</div>
              <div className="mt-0.5 text-sm font-bold text-[#173342]">
                {formatBytes(tempBytes)}
              </div>
            </div>
            <div className="rounded-xl bg-[#f5fbf8] px-3 py-2">
              <div className="text-[#617981]">
                本地模型占用
                {typeof effectiveInstalledCount === 'number'
                  ? `（${effectiveInstalledCount} 个已装）`
                  : ''}
              </div>
              <div className="mt-0.5 text-sm font-bold text-[#173342]">
                {formatBytes(modelsBytes)}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-[#46616e] tabular-nums">
            <div>
              <span>合计占用：</span>
              <span className="font-bold text-[#173342]">{formatBytes(totalBytes)}</span>
              {storage && storage.diskFreeBytes > 0 && (
                <span className="ml-2 text-[#7a929e]">
                  磁盘可用 {formatBytes(storage.diskFreeBytes)}
                </span>
              )}
            </div>
            <span className="text-[10px] text-[#7a929e]">
              清缓存不删模型、权利证据或正式导出
            </span>
          </div>
          <Progress value={usagePct} trackClassName="h-2" />

          <div className="space-y-2 rounded-xl border border-[#dcece5] bg-[#f7fcfa] p-3 text-[11px] text-[#46616e]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[#173342]">自动保留与 LRU 缓存策略</span>
              <div className="flex items-center gap-1.5">
                <Select
                  value={String(retentionDays)}
                  onValueChange={(v) => {
                    const parsed = Number(v)
                    if (Number.isFinite(parsed) && parsed >= 0) {
                      onUpdate({ dataRetentionDays: Math.min(3650, Math.round(parsed)) })
                    }
                  }}
                >
                  <SelectTrigger size="small" className="w-44 bg-white text-[12.5px]">
                    <SelectValue>{retentionLabel}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="7">保留 7 天</SelectItem>
                    <SelectItem value="30">保留 30 天（推荐）</SelectItem>
                    <SelectItem value="90">保留 90 天</SelectItem>
                    <SelectItem value="180">保留 180 天</SelectItem>
                    <SelectItem value="0">不自动清理（0 天）</SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  disabled={cleaningHistory}
                  onClick={() => void handleCleanupHistory()}
                >
                  {cleaningHistory && <Loader2 className="h-3 w-3 animate-spin" />}
                  清理过期历史
                </Button>
              </div>
            </div>
            <p className="leading-relaxed text-[#617981]">
              启动异步清理：声线试听（voice-previews）与缩略图（thumbs）各上限 100 个文件 / 50 MB，波形峰值（peaks）上限 200 个文件 / 50 MB（按 mtime LRU）；废弃素材同步清除其缩略图目录。SQLite 仅清理超期且终态任务的回调事件及无导出引用的旧任务，保留当月已结算预算记录，绝不删除模型、权利证据、正式导出或 WAL 备份。
            </p>
          </div>
        </div>
      </Card>

      <Card className="space-y-4 p-5 lg:col-span-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#ddf3ec] text-[#0e9f8a]">
              <Database className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-base font-bold text-[#173342]">本地数据库与 WAL 备份恢复</h2>
              <p className="mt-0.5 text-xs text-[#617981]">
                所有项目、分类、集数、EDL 剪辑与导出记录保存在本机 SQLite（WAL 模式）；备份前执行 checkpoint 与 integrity_check
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={backupNote}
              onChange={(e) => setBackupNote(e.target.value)}
              placeholder="可选备注（如：导出前快照）"
              className="h-[32px] w-52 text-[12.5px]"
              disabled={!isTauri || backupBusyId !== null}
            />
            <Button
              size="sm"
              onClick={() => void handleCreateBackup()}
              disabled={backupBusyId !== null}
              className="gap-1.5"
            >
              <Database className="h-3.5 w-3.5" />
              {backupBusyId === 'create' ? '备份中...' : '立即备份'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void refreshBackups()}
              disabled={!isTauri || backupsLoading}
              aria-label="刷新备份列表"
              className="h-[32px] w-[32px] p-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${backupsLoading ? 'animate-spin' : ''}`} />
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--border)] bg-[#f5fbf8] p-3.5 text-xs lg:grid-cols-3">
          <div className="flex items-center justify-between gap-2 lg:col-span-2">
            <div className="min-w-0">
              <div className="text-[10.5px] font-semibold text-[#5a7280]">SQLite 数据库路径</div>
              <code className="block truncate font-mono text-[11px] text-[#173342]">
                {appInfo?.dbPath ?? '浏览器预览模式（未挂载本地数据库）'}
              </code>
            </div>
            {appInfo?.dataDir && (
              <Button
                variant="ghost"
                size="sm"
                className="h-[32px] w-[32px] shrink-0 p-0"
                aria-label="复制数据目录路径"
                onClick={() => void handleCopyPath(appInfo.dataDir, '数据目录路径')}
              >
                <Copy className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
          <div className="flex items-center justify-between gap-2 lg:border-l lg:border-[#dcece5] lg:pl-4">
            <span className="text-[10.5px] font-semibold text-[#5a7280]">Schema 版本</span>
            <Badge variant={appInfo ? 'default' : 'neutral'} className="tabular-nums">
              {appInfo ? `v${appInfo.schemaVersion}` : '演示'}
            </Badge>
          </div>
        </div>

        {!isTauri ? (
          <div className="rounded-lg border border-dashed border-[#cce3d9] bg-[#f8fcfa] px-3.5 py-3 text-xs text-[#617981]">
            当前为浏览器预览模式（演示状态，未挂载本地 SQLite）；在 Tauri 桌面端可直接创建、查看并恢复 WAL 备份。
          </div>
        ) : backups.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#cce3d9] bg-[#f8fcfa] px-3.5 py-4 text-center text-xs text-[#617981]">
            {backupsLoading ? '正在扫描备份目录...' : '暂无备份记录，点击「立即备份」生成首个一致性快照。'}
          </div>
        ) : (
          <div className="divide-y divide-[#ebf3ef] rounded-xl border border-[#dcece5]">
            {backups.map((bkp) => (
              <div
                key={bkp.id}
                className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="font-mono font-semibold text-[#173342]">{bkp.id}</code>
                    <Badge variant="default" className="px-1.5 py-0 text-[10px] tabular-nums">
                      v{bkp.schemaVersion}
                    </Badge>
                    <span className="text-[#7a929e] tabular-nums">
                      {formatBytes(bkp.sizeBytes)}
                    </span>
                  </div>
                  <div className="text-[#617981]">
                    {bkp.note || '手动备份'} · {bkp.createdAt}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={backupBusyId !== null}
                    onClick={() => void handleRestoreBackup(bkp.id)}
                    className="gap-1.5"
                  >
                    <RotateCcw className="h-3 w-3" />
                    {backupBusyId === bkp.id ? '恢复中...' : '恢复'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={backupBusyId !== null}
                    onClick={() => void handleDeleteBackup(bkp.id)}
                    aria-label={`删除备份 ${bkp.id}`}
                    className="h-[32px] w-[32px] p-0"
                  >
                    <Trash2 className="h-3.5 w-3.5 text-[#7a929e]" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </>
  )
}
