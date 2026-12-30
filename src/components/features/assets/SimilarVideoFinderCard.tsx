import * as React from 'react'
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Clock,
  Film,
  History,
  Loader2,
  Play,
  RotateCcw,
  Settings2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { Badge, Button, Card, Input, Progress, Switch } from '@/components/ui'
import { MediaThumb } from '@/components/shared/MediaThumb'
import { MAX_AUTO_SIMILAR_SEEDS, parseExtraSimilarQueries } from '@/lib/tauriMappers'
import type { SimilarSearchProgressEvent } from '@/lib/tauriBindings'
import type { SimilarSeedItem } from '@/types/app'

interface SimilarVideoFinderCardProps {
  seeds: SimilarSeedItem[]
  isSearching: boolean
  isUploadingSeed?: boolean
  progress: SimilarSearchProgressEvent | null
  errorMessage: string | null
  errorCode?: string | null
  hideCreatedVideos?: boolean
  createdHistoryCount?: number
  showHistoryPanel?: boolean
  onToggleHideCreated?: (enabled: boolean) => void | Promise<void>
  onToggleHistoryPanel?: () => void
  onPickLocalSeeds: () => void | Promise<string[] | void>
  onDeleteSeed?: (seed: SimilarSeedItem) => void
  onRemoveLocalSeed?: (filePath: string) => void
  onSearch: (params: {
    limit: number
    queries: string[]
    excludedKeys?: string[]
  }) => void | Promise<void>
  onCancel: () => void | Promise<void>
  onRetry: () => void | Promise<void>
  onGoSettings?: () => void
  onGoManualSearch?: () => void
  onGoPool?: () => void
  onGoManageVideos?: () => void
  onPreviewSeed?: (seed: SimilarSeedItem) => void
}

const LIMIT_OPTIONS = [5, 10, 20] as const

const SOURCE_BADGE: Record<
  SimilarSeedItem['source'],
  { label: string; variant: 'default' | 'neutral' | 'warning' }
> = {
  material: { label: '参考视频', variant: 'default' },
  style_reference: { label: '风格参考', variant: 'neutral' },
  local: { label: '本地参考', variant: 'warning' },
}

function resolveActiveStep(progress: SimilarSearchProgressEvent | null): 0 | 1 | 2 {
  const stage = (progress?.stage ?? '').toLowerCase()
  const pct = progress?.progress ?? 0
  if (
    stage.includes('rerank') ||
    stage.includes('rank') ||
    stage.includes('score') ||
    (stage.includes('simil') && pct >= 60)
  ) {
    return 2
  }
  if (stage.includes('search') || stage.includes('youtube') || stage.includes('yt')) {
    return 1
  }
  if (stage.includes('analyze') || stage.includes('understand')) {
    return 0
  }
  if (pct >= 60) return 2
  if (pct >= 30) return 1
  return 0
}

export function SimilarVideoFinderCard({
  seeds,
  isSearching,
  isUploadingSeed = false,
  progress,
  errorMessage,
  errorCode,
  hideCreatedVideos = true,
  createdHistoryCount = 0,
  showHistoryPanel = false,
  onToggleHideCreated,
  onToggleHistoryPanel,
  onPickLocalSeeds,
  onDeleteSeed,
  onRemoveLocalSeed,
  onSearch,
  onCancel,
  onRetry,
  onGoSettings,
  onGoManualSearch,
  onGoPool,
  onGoManageVideos,
  onPreviewSeed,
}: SimilarVideoFinderCardProps) {
  const [showAdvanced, setShowAdvanced] = React.useState(false)
  const [showSeedList, setShowSeedList] = React.useState(false)
  const [limit, setLimit] = React.useState<number>(10)
  const [extraQueriesRaw, setExtraQueriesRaw] = React.useState('')
  const [excludedKeys, setExcludedKeys] = React.useState<string[]>([])

  const usableSeeds = React.useMemo(() => seeds.filter((s) => !s.disabled), [seeds])
  const disabledSeeds = React.useMemo(() => seeds.filter((s) => Boolean(s.disabled)), [seeds])

  // Drop stale excluded keys whenever the project video list changes
  React.useEffect(() => {
    const valid = new Set(usableSeeds.map((s) => s.key))
    setExcludedKeys((prev) => prev.filter((k) => valid.has(k)))
  }, [usableSeeds])

  const excludedSet = React.useMemo(() => new Set(excludedKeys), [excludedKeys])
  const activeSeeds = React.useMemo(
    () => usableSeeds.filter((s) => !excludedSet.has(s.key)),
    [usableSeeds, excludedSet]
  )
  const willAnalyzeCount = Math.min(activeSeeds.length, MAX_AUTO_SIMILAR_SEEDS)
  const activeStep = resolveActiveStep(progress)
  const parsedExtraQueries = React.useMemo(
    () => parseExtraSimilarQueries(extraQueriesRaw),
    [extraQueriesRaw]
  )

  const handleToggleExclude = (key: string) => {
    setExcludedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    )
  }

  const handleSubmit = () => {
    if (activeSeeds.length === 0 || isSearching || isUploadingSeed) return
    void onSearch({
      limit,
      queries: parsedExtraQueries,
      ...(excludedKeys.length > 0 ? { excludedKeys } : {}),
    })
  }

  return (
    <Card className="space-y-4 border-[#d6ebe2] bg-white p-5">
      {/* Compact Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#0a7c6b]" />
            <h2 className="text-base font-bold text-[#173342]">相似 YouTube 推荐</h2>
            {usableSeeds.length > 0 && (
              <Badge variant="default" className="text-[11px] tabular-nums">
                {activeSeeds.length > MAX_AUTO_SIMILAR_SEEDS
                  ? `自动分析前 ${willAnalyzeCount}/${activeSeeds.length} 条参考视频`
                  : `训练参考视频 ${activeSeeds.length} 条 · 自动参与分析`}
              </Badge>
            )}
            <Badge variant="info" className="text-[11px]">
              默认仅外语 / 排除中文
            </Badge>
            <Badge variant="neutral" className="text-[11px] tabular-nums">
              时长 ≥10 分钟
            </Badge>
            {excludedKeys.length > 0 && (
              <Badge variant="neutral" className="text-[11px] tabular-nums">
                已排除 {excludedKeys.length} 条
              </Badge>
            )}
          </div>
          {usableSeeds.length > 0 && (
            <p className="text-xs text-[#5a7280]">
              仅基于上传的训练参考视频分析并推荐外语 YouTube 相似长视频（自动排除中文频道/标题与不足 10 分钟的短视频，便于二次裁剪；仅获取元数据，不自动下载）。
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {usableSeeds.length > 0 && (
            <>
              {isSearching && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void onCancel()}
                >
                  <X className="h-3.5 w-3.5" />
                  取消
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                onClick={handleSubmit}
                disabled={isSearching || activeSeeds.length === 0 || isUploadingSeed}
                className="min-w-[104px]"
              >
                {isSearching ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                {isSearching ? '正在分析推荐…' : '重新推荐'}
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Compact playable thumbnail strip (default collapsed grid avoids duplication) */}
      {usableSeeds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[#e0efe8] bg-[#f8fcfa] px-2.5 py-1.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex items-center -space-x-2">
              {usableSeeds.slice(0, 4).map((seed) => (
                <button
                  key={seed.key}
                  type="button"
                  onClick={() => onPreviewSeed?.(seed)}
                  title={`播放：${seed.label}`}
                  className="group relative h-[36px] w-[56px] shrink-0 cursor-pointer overflow-hidden rounded-[7px] border-2 border-white bg-[#162730] shadow-xs transition-transform hover:z-10 hover:scale-105"
                >
                  <MediaThumb
                    src={seed.thumbnail}
                    alt={seed.label}
                    className="h-full w-full object-cover"
                    placeholderClassName="from-[#1b333f] to-[#12242d] text-white/45"
                    iconClassName="h-3 w-3"
                  />
                  <span className="absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 transition-opacity group-hover:opacity-100">
                    <Play className="h-3 w-3 fill-white text-white" />
                  </span>
                </button>
              ))}
              {usableSeeds.length > 4 && (
                <span className="inline-flex h-[36px] w-[36px] items-center justify-center rounded-[7px] border-2 border-white bg-[#e4f2ec] text-[10px] font-bold text-[#0a7c6b] tabular-nums">
                  +{usableSeeds.length - 4}
                </span>
              )}
            </div>
            <span className="truncate text-[12.5px] text-[#35515e]">
              训练参考视频 <strong className="tabular-nums">{usableSeeds.length}</strong> 条 · 点击缩略图可直接预览
            </span>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-[#46616e]"
              onClick={() => setShowSeedList((v) => !v)}
            >
              {showSeedList ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
              {showSeedList ? '收起详情' : '展开视频列表'}
            </Button>
            {onGoManageVideos && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onGoManageVideos}
              >
                查看/管理项目视频
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Empty Guide when no usable real project video exists */}
      {usableSeeds.length === 0 && (
        <div className="flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-[#cde2d8] bg-[#f8fcfa] px-4 py-8 text-center">
          <Film className="h-8 w-8 text-[#8fb4a7]" />
          <div className="text-sm font-semibold text-[#173342]">
            {disabledSeeds.length > 0
              ? '当前项目暂无可用于相似推荐的训练参考视频'
              : '当前项目还没有上传训练参考视频'}
          </div>
          <p className="max-w-xl text-xs leading-relaxed text-[#617981]">
            {disabledSeeds.length > 0
              ? '演示示例或缺失本地文件的条目不会参与分析。请上传本地参考视频（仅用于风格训练与推荐，不会进入剪辑工作台）。'
              : '上传本地参考视频后，将仅用于风格训练与相似外语 YouTube 推荐（默认排除中文频道/标题），不会进入工作台剪辑。'}
          </p>
          <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => void onPickLocalSeeds()}
              disabled={isSearching || isUploadingSeed}
            >
              {isUploadingSeed ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              {isUploadingSeed ? '正在导入…' : '上传训练参考视频'}
            </Button>
            {onGoPool && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onGoPool}
                disabled={isSearching}
              >
                去素材池抓取
              </Button>
            )}
            {onGoManualSearch && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onGoManualSearch}
                disabled={isSearching}
              >
                去手动搜索/链接
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Read-friendly project video overview strip */}
      {usableSeeds.length > 0 && showSeedList && (
        <div className="space-y-2">
          <div className="grid max-h-[220px] grid-cols-1 gap-2 overflow-y-auto pr-1 md:grid-cols-2 xl:grid-cols-3">
            {usableSeeds.map((seed) => {
              const isExcluded = excludedSet.has(seed.key)
              const badgeMeta = SOURCE_BADGE[seed.source]

              return (
                <div
                  key={seed.key}
                  className={`flex items-center gap-2.5 rounded-xl border p-2 transition-colors ${
                    isExcluded
                      ? 'border-[#e6ece9] bg-[#f7f9f8] opacity-60'
                      : 'border-[#e0efe8] bg-[#f9fdfb]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onPreviewSeed?.(seed)}
                    title={`播放：${seed.label}`}
                    className="group relative h-11 w-18 shrink-0 cursor-pointer overflow-hidden rounded-lg bg-[#162730]"
                  >
                    <MediaThumb
                      src={seed.thumbnail}
                      alt={seed.label}
                      className="h-full w-full object-cover"
                      placeholderClassName="from-[#1b333f] to-[#12242d] text-white/45"
                      iconClassName="h-4 w-4"
                    />
                    <span className="absolute inset-0 flex items-center justify-center bg-black/30 opacity-0 transition-opacity group-hover:opacity-100">
                      <Play className="h-4 w-4 fill-white text-white" />
                    </span>
                    {seed.duration && (
                      <span className="absolute bottom-0.5 right-0.5 rounded bg-black/75 px-1 py-0.5 text-[9px] font-semibold text-white tabular-nums">
                        {seed.duration}
                      </span>
                    )}
                  </button>

                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div
                      className="truncate text-xs font-semibold text-[#173342]"
                      title={seed.label}
                    >
                      {seed.label}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[#617981]">
                      <Badge variant={badgeMeta.variant} className="px-1.5 py-0 text-[10px]">
                        {isExcluded ? '本次已排除' : badgeMeta.label}
                      </Badge>
                      {seed.duration && (
                        <span className="inline-flex items-center gap-0.5 tabular-nums">
                          <Clock className="h-2.5 w-2.5" />
                          {seed.duration}
                        </span>
                      )}
                      <span className="truncate text-[#7a929e]">{seed.statusLabel}</span>
                    </div>
                  </div>

                  {showAdvanced && (
                    <button
                      type="button"
                      onClick={() => handleToggleExclude(seed.key)}
                      disabled={isSearching}
                      className="shrink-0 cursor-pointer rounded-md border border-[#d6e7df] bg-white px-2 py-0.5 text-[10px] font-medium text-[#46616e] hover:border-[#0a7c6b] hover:text-[#0a7c6b]"
                    >
                      {isExcluded ? '恢复' : '排除'}
                    </button>
                  )}

                  {seed.materialId && onDeleteSeed ? (
                    <button
                      type="button"
                      aria-label={`删除 ${seed.label}`}
                      title="从项目中删除此视频"
                      onClick={() => !isSearching && onDeleteSeed(seed)}
                      className="inline-flex h-[30px] w-[30px] shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-[#99aeb4] hover:bg-[#feeeee] hover:text-[#b33838]"
                      disabled={isSearching}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  ) : seed.source === 'local' && onRemoveLocalSeed ? (
                    <button
                      type="button"
                      aria-label={`移除本地视频 ${seed.label}`}
                      onClick={() => !isSearching && onRemoveLocalSeed(seed.filePath)}
                      className="inline-flex h-[30px] w-[30px] shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-[#99aeb4] hover:bg-[#feeeee] hover:text-[#b33838]"
                      disabled={isSearching}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </div>
              )
            })}
          </div>
          {activeSeeds.length > MAX_AUTO_SIMILAR_SEEDS && (
            <p className="text-[11px] text-[#617981]">
              提示：当前项目有 {activeSeeds.length} 条可用真实视频，单次分析将自动选取前 {MAX_AUTO_SIMILAR_SEEDS} 条代表样本进行多种子抽样检索。
            </p>
          )}
        </div>
      )}

      {/* Primary Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[#e8f2ee] pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="inline-flex h-[32px] cursor-pointer items-center gap-1.5 rounded-[8px] px-2.5 text-[12.5px] font-medium text-[#46616e] transition-colors hover:bg-[#eff7f3] hover:text-[#0a7c6b]"
          >
            <Settings2 className="h-[15px] w-[15px]" />
            <span>高级设置</span>
            <span className="text-[11px] text-[#7a929e] tabular-nums">
              （返回 {limit} 条
              {parsedExtraQueries.length > 0 ? ` · 附加 ${parsedExtraQueries.length} 词` : ''}
              {excludedKeys.length > 0 ? ` · 排除 ${excludedKeys.length} 条` : ''}）
            </span>
            {showAdvanced ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>

          {onToggleHideCreated && (
            <label className="inline-flex h-[32px] cursor-pointer items-center gap-2 rounded-[8px] border border-[#e0efe8] bg-[#f7fcfa] px-2.5 text-[12.5px] text-[#35515e]">
              <Switch
                checked={hideCreatedVideos}
                onCheckedChange={(checked) => void onToggleHideCreated(checked)}
                disabled={isSearching}
              />
              <span>隐藏已做过的视频</span>
            </label>
          )}

          {onToggleHistoryPanel && (
            <button
              type="button"
              onClick={onToggleHistoryPanel}
              className={`inline-flex h-[32px] cursor-pointer items-center gap-1.5 rounded-[8px] border px-3 text-[12.5px] font-medium transition-colors ${
                showHistoryPanel
                  ? 'border-[#0a7c6b] bg-[#eaf8f3] text-[#085e51]'
                  : 'border-[#dcece5] bg-white text-[#46616e] hover:border-[#0a7c6b]'
              }`}
            >
              <History className="h-3.5 w-3.5" />
              <span className="tabular-nums">查看已做过的（{createdHistoryCount}）</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void onPickLocalSeeds()}
            disabled={isSearching || isUploadingSeed}
            className="text-[12.5px] text-[#46616e]"
          >
            {isUploadingSeed ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            {isUploadingSeed ? '导入中…' : '导入更多视频'}
          </Button>
        </div>
      </div>

      {showAdvanced && (
        <div className="grid grid-cols-1 gap-3 rounded-xl border border-[#e5f1eb] bg-[#f8fcfa] p-3.5 md:grid-cols-12">
          <div className="space-y-1.5 md:col-span-4">
            <div className="text-xs font-semibold text-[#173342]">推荐结果数量</div>
            <div className="flex items-center gap-1.5">
              {LIMIT_OPTIONS.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  disabled={isSearching}
                  onClick={() => setLimit(opt)}
                  className={`inline-flex h-[30px] cursor-pointer items-center rounded-[7px] border px-3 text-[12px] font-medium tabular-nums transition-colors ${
                    limit === opt
                      ? 'border-[#0a7c6b] bg-[#e6f7f2] text-[#085e51]'
                      : 'border-[#d8e7e1] bg-white text-[#46616e] hover:border-[#0a7c6b]'
                  }`}
                >
                  {opt} 条
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5 md:col-span-8">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#173342]">
                附加关键词（可选，逗号分隔，最多 8 个）
              </span>
              {excludedKeys.length > 0 && (
                <button
                  type="button"
                  onClick={() => setExcludedKeys([])}
                  className="cursor-pointer text-[11px] font-medium text-[#0a7c6b] hover:underline"
                >
                  恢复全部已排除视频（{excludedKeys.length}）
                </button>
              )}
            </div>
            <Input
              value={extraQueriesRaw}
              onChange={(e) => setExtraQueriesRaw(e.target.value)}
              disabled={isSearching}
              placeholder="例如：diesel repair, workshop overhaul（留空则完全由项目视频自动生成）"
              allowClear
            />
          </div>
          <p className="text-[11px] text-[#617981] md:col-span-12">
            默认全量分析项目内全部真实视频；展开高级设置后，可在上方视频列表中临时排除个别条目（不影响项目素材）。
          </p>
        </div>
      )}

      {/* Live Progress */}
      {isSearching && (
        <div className="space-y-2.5 rounded-xl border border-[#b7e2d4] bg-[#f4fbf8] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-2 font-semibold text-[#173342]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0a7c6b]" />
              {progress?.message || '正在分析项目视频并检索相似候选…'}
            </span>
            <span className="font-semibold text-[#085e51] tabular-nums">
              {Math.max(5, Math.min(100, progress?.progress ?? 5))}%
            </span>
          </div>

          <Progress
            value={Math.max(5, Math.min(100, progress?.progress ?? 5))}
            trackClassName="h-2"
          />

          <div className="grid grid-cols-3 gap-2 pt-0.5 text-[11px]">
            {['理解画面', '搜索 YouTube', '计算相似度'].map((stepLabel, idx) => {
              const isDone = idx < activeStep
              const isCurrent = idx === activeStep
              return (
                <div
                  key={stepLabel}
                  className={`flex items-center gap-1.5 rounded-lg px-2 py-1 ${
                    isCurrent
                      ? 'bg-[#e1f5ee] font-semibold text-[#085e51]'
                      : isDone
                        ? 'text-[#0a7c6b]'
                        : 'text-[#8aa0a8]'
                  }`}
                >
                  <span
                    className={`inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] ${
                      isCurrent
                        ? 'bg-[#0a7c6b] text-white'
                        : isDone
                          ? 'bg-[#b9e6d8] text-[#085e51]'
                          : 'bg-[#e3ece8] text-[#7a929e]'
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <span>{stepLabel}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Error Banner */}
      {errorMessage && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#f2c6c6] bg-[#fff5f5] px-3.5 py-2.5 text-xs text-[#b33838]"
        >
          <span className="inline-flex min-w-0 items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span className="break-words">{errorMessage}</span>
          </span>
          <div className="flex shrink-0 items-center gap-2">
            {errorCode === 'MODEL_MISSING' && onGoSettings && (
              <Button variant="outline" size="sm" onClick={onGoSettings}>
                前往设置下载模型
              </Button>
            )}
            {errorCode === 'NO_REAL_SEED_VIDEO' ? (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void onPickLocalSeeds()}
                  disabled={isUploadingSeed}
                >
                  <Upload className="h-3.5 w-3.5" />
                  导入本地视频到项目
                </Button>
                {onGoManualSearch && (
                  <Button variant="outline" size="sm" onClick={onGoManualSearch}>
                    去手动搜索/链接
                  </Button>
                )}
              </>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void onRetry()}
                disabled={activeSeeds.length === 0}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                重试
              </Button>
            )}
          </div>
        </div>
      )}
    </Card>
  )
}
