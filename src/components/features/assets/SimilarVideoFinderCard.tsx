import * as React from 'react'
import {
  AlertTriangle,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clock,
  Film,
  History,
  Loader2,
  Plus,
  RotateCcw,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { Badge, Button, Card, Input, Progress, Switch } from '@/components/ui'
import { MediaThumb } from '@/components/shared/MediaThumb'
import { parseExtraSimilarQueries } from '@/lib/tauriMappers'
import type { SimilarSearchProgressEvent } from '@/lib/tauriBindings'
import type { SimilarSeedItem } from '@/types/app'

interface SimilarVideoFinderCardProps {
  seeds: SimilarSeedItem[]
  selectedSeedKeys: string[]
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
  onToggleSeed: (key: string) => void
  onSelectDefaultSeeds: () => void
  onClearSeeds: () => void
  onPickLocalSeeds: () => void | Promise<string[] | void>
  onRemoveLocalSeed: (filePath: string) => void
  onSearch: (params: { limit: number; queries: string[] }) => void | Promise<void>
  onCancel: () => void | Promise<void>
  onRetry: () => void | Promise<void>
  onGoSettings?: () => void
  onGoManualSearch?: () => void
  onGoPool?: () => void
}

const LIMIT_OPTIONS = [5, 10, 20] as const
const MAX_SEEDS = 5

const SOURCE_BADGE: Record<
  SimilarSeedItem['source'],
  { label: string; variant: 'default' | 'neutral' | 'warning' }
> = {
  material: { label: '项目素材', variant: 'default' },
  style_reference: { label: '风格参考', variant: 'neutral' },
  local: { label: '新选本地', variant: 'warning' },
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
  selectedSeedKeys,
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
  onToggleSeed,
  onSelectDefaultSeeds,
  onClearSeeds,
  onPickLocalSeeds,
  onRemoveLocalSeed,
  onSearch,
  onCancel,
  onRetry,
  onGoSettings,
  onGoManualSearch,
  onGoPool,
}: SimilarVideoFinderCardProps) {
  const [showAdvanced, setShowAdvanced] = React.useState(false)
  const [limit, setLimit] = React.useState<number>(10)
  const [extraQueriesRaw, setExtraQueriesRaw] = React.useState('')

  const usableSeeds = React.useMemo(() => seeds.filter((s) => !s.disabled), [seeds])
  const disabledSeeds = React.useMemo(() => seeds.filter((s) => Boolean(s.disabled)), [seeds])
  const usableKeySet = React.useMemo(() => new Set(usableSeeds.map((s) => s.key)), [usableSeeds])
  const validSelectedKeys = React.useMemo(
    () => selectedSeedKeys.filter((k) => usableKeySet.has(k)),
    [selectedSeedKeys, usableKeySet]
  )
  const selectedCount = validSelectedKeys.length
  const selectedSet = React.useMemo(() => new Set(validSelectedKeys), [validSelectedKeys])
  const activeStep = resolveActiveStep(progress)
  const parsedExtraQueries = React.useMemo(
    () => parseExtraSimilarQueries(extraQueriesRaw),
    [extraQueriesRaw]
  )

  const handleSubmit = () => {
    if (selectedCount === 0 || isSearching || isUploadingSeed) return
    void onSearch({ limit, queries: parsedExtraQueries })
  }

  return (
    <Card className="space-y-4 border-[#d6ebe2] bg-white p-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#0e9f8a]" />
            <h2 className="text-base font-bold text-[#173342]">
              从项目视频发现相似 YouTube 视频并推荐
            </h2>
            <Badge variant="default" className="text-[11px] tabular-nums">
              已选 {selectedCount}/{MAX_SEEDS} 条种子
            </Badge>
          </div>
          <p className="text-xs text-[#5a7280]">
            自动选取项目素材池中已就绪视频与风格训练参考样本作为种子，理解画面并检索相似 YouTube 候选；不自动下载视频，不抓取源站字幕/文案。
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void onPickLocalSeeds()}
            disabled={isSearching || isUploadingSeed}
          >
            {isUploadingSeed ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            {isUploadingSeed ? '正在导入种子…' : '上传本地视频作种子'}
          </Button>
          {usableSeeds.length > 0 && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onSelectDefaultSeeds}
                disabled={isSearching || isUploadingSeed}
              >
                全选可用
              </Button>
              {selectedCount > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onClearSeeds}
                  disabled={isSearching || isUploadingSeed}
                >
                  清空
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Empty Guide when no usable real seed exists */}
      {usableSeeds.length === 0 && (
        <div className="flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-[#cde2d8] bg-[#f8fcfa] px-4 py-7 text-center">
          <Film className="h-7 w-7 text-[#8fb4a7]" />
          <div className="text-sm font-semibold text-[#173342]">
            {disabledSeeds.length > 0
              ? '当前项目没有可用于相似推荐的真实视频'
              : '当前项目暂无可用于推荐的本地种子视频'}
          </div>
          <p className="max-w-xl text-xs leading-relaxed text-[#617981]">
            {disabledSeeds.length > 0
              ? '下方标有「示例素材」或未关联本地文件的条目仅用于界面演示，不能用于相似视频推荐。请先上传本地视频（会自动导入项目素材池）或前往抓取/手动搜索。'
              : '请点击「上传本地视频作种子」（会自动导入到当前项目素材池），或先在「素材池」抓取 YouTube 视频、在「手动搜索/链接」发现候选。'}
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
                <Plus className="h-3.5 w-3.5" />
              )}
              {isUploadingSeed ? '正在导入种子…' : '上传本地视频作种子'}
            </Button>
            {onGoPool && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onGoPool}
                disabled={isSearching}
              >
                去素材池抓取/导入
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

      {/* Seed Picker List */}
      {seeds.length > 0 && (
        <div className="grid max-h-[228px] grid-cols-1 gap-2.5 overflow-y-auto pr-1 md:grid-cols-2 xl:grid-cols-3">
          {seeds.map((seed) => {
            const isDisabledSeed = Boolean(seed.disabled)
            const isSelected = !isDisabledSeed && selectedSet.has(seed.key)
            const disabledAdd = isDisabledSeed || (!isSelected && selectedCount >= MAX_SEEDS)
            const badgeMeta = SOURCE_BADGE[seed.source]

            return (
              <div
                key={seed.key}
                role="checkbox"
                aria-checked={isSelected}
                aria-disabled={isSearching || disabledAdd}
                tabIndex={isDisabledSeed ? -1 : 0}
                onClick={() => {
                  if (!isSearching && !disabledAdd) {
                    onToggleSeed(seed.key)
                  }
                }}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' || e.key === ' ') && !isSearching && !disabledAdd) {
                    e.preventDefault()
                    onToggleSeed(seed.key)
                  }
                }}
                className={`group flex items-center gap-2.5 rounded-xl border p-2.5 transition-colors ${
                  isDisabledSeed
                    ? 'cursor-not-allowed border-[#e7ecea] bg-[#f7f9f8] opacity-65'
                    : isSelected
                      ? 'cursor-pointer border-[#0e9f8a] bg-[#f1fbf7]'
                      : disabledAdd
                        ? 'cursor-not-allowed border-[#e6eeeb] bg-[#f7faf9] opacity-60'
                        : 'cursor-pointer border-[#e3efe9] bg-[#fbfefd] hover:border-[#9ed5c3]'
                }`}
              >
                <span className="shrink-0 text-[#0e9f8a]">
                  {isSelected ? (
                    <CheckSquare className="h-4 w-4" />
                  ) : (
                    <Square className="h-4 w-4 text-[#9ab1aa]" />
                  )}
                </span>

                <div className="relative h-12 w-20 shrink-0 overflow-hidden rounded-lg bg-[#162730]">
                  <MediaThumb
                    src={seed.thumbnail}
                    alt={seed.label}
                    className="h-full w-full object-cover"
                    placeholderClassName="from-[#1b333f] to-[#12242d] text-white/45"
                    iconClassName="h-4 w-4"
                  />
                  {seed.duration && (
                    <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1 py-0.5 text-[9px] font-semibold text-white tabular-nums">
                      {seed.duration}
                    </span>
                  )}
                </div>

                <div className="min-w-0 flex-1 space-y-1">
                  <div
                    className="truncate text-xs font-semibold text-[#173342]"
                    title={seed.label}
                  >
                    {seed.label}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[#617981]">
                    {isDisabledSeed ? (
                      <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                        {seed.isDemo ? '示例素材' : '不可用'}
                      </Badge>
                    ) : (
                      <Badge variant={badgeMeta.variant} className="px-1.5 py-0 text-[10px]">
                        {badgeMeta.label}
                      </Badge>
                    )}
                    {seed.duration && (
                      <span className="inline-flex items-center gap-0.5 tabular-nums">
                        <Clock className="h-2.5 w-2.5" />
                        {seed.duration}
                      </span>
                    )}
                    <span className="truncate text-[#7a929e]">{seed.statusLabel}</span>
                  </div>
                  {isDisabledSeed && seed.disabledReason && (
                    <div
                      className="truncate text-[10px] font-medium text-[#9a5b00]"
                      title={seed.disabledReason}
                    >
                      {seed.disabledReason}
                    </div>
                  )}
                </div>

                {seed.source === 'local' && (
                  <button
                    type="button"
                    aria-label={`移除本地种子 ${seed.label}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      if (!isSearching) onRemoveLocalSeed(seed.filePath)
                    }}
                    className="shrink-0 rounded-md p-1 text-[#99aeb4] hover:bg-[#feeeee] hover:text-[#b33838]"
                    disabled={isSearching}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* Advanced Options & Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#e8f2ee] pt-3">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-[#46616e] hover:text-[#0e9f8a]"
          >
            <Settings2 className="h-3.5 w-3.5" />
            <span>高级设置</span>
            <span className="text-[11px] text-[#7a929e] tabular-nums">
              （返回 {limit} 条{parsedExtraQueries.length > 0 ? ` · 附加 ${parsedExtraQueries.length} 词` : ''}）
            </span>
            {showAdvanced ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>

          {onToggleHideCreated && (
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[#e0efe8] bg-[#f7fcfa] px-2.5 py-1 text-xs text-[#35515e]">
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
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                showHistoryPanel
                  ? 'border-[#0e9f8a] bg-[#eaf8f3] text-[#0b6b5c]'
                  : 'border-[#dcece5] bg-white text-[#46616e] hover:border-[#0e9f8a]'
              }`}
            >
              <History className="h-3.5 w-3.5" />
              <span className="tabular-nums">查看已做过的（{createdHistoryCount}）</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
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
            onClick={handleSubmit}
            disabled={isSearching || selectedCount === 0}
            className="min-w-[180px]"
          >
            {isSearching ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
            {isSearching ? '正在发现相似视频…' : '从项目视频发现相似'}
          </Button>
        </div>
      </div>

      {showAdvanced && (
        <div className="grid grid-cols-1 gap-3 rounded-xl border border-[#e5f1eb] bg-[#f8fcfa] p-3 md:grid-cols-12">
          <div className="space-y-1.5 md:col-span-4">
            <div className="text-xs font-semibold text-[#173342]">推荐结果数量</div>
            <div className="flex items-center gap-1.5">
              {LIMIT_OPTIONS.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  disabled={isSearching}
                  onClick={() => setLimit(opt)}
                  className={`cursor-pointer rounded-lg border px-3 py-1 text-xs font-medium tabular-nums transition-colors ${
                    limit === opt
                      ? 'border-[#0e9f8a] bg-[#e6f7f2] text-[#0b6b5c]'
                      : 'border-[#d8e7e1] bg-white text-[#46616e] hover:border-[#0e9f8a]'
                  }`}
                >
                  {opt} 条
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5 md:col-span-8">
            <div className="text-xs font-semibold text-[#173342]">
              附加关键词（可选，逗号分隔，最多 8 个）
            </div>
            <Input
              value={extraQueriesRaw}
              onChange={(e) => setExtraQueriesRaw(e.target.value)}
              disabled={isSearching}
              placeholder="例如：diesel repair, workshop overhaul（留空则完全由种子视频自动生成）"
              allowClear
            />
          </div>
        </div>
      )}

      {/* Live Progress */}
      {isSearching && (
        <div className="space-y-2.5 rounded-xl border border-[#b7e2d4] bg-[#f4fbf8] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-2 font-semibold text-[#173342]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0e9f8a]" />
              {progress?.message || '正在分析种子视频并检索相似候选…'}
            </span>
            <span className="font-semibold text-[#0b6b5c] tabular-nums">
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
                      ? 'bg-[#e1f5ee] font-semibold text-[#0b6b5c]'
                      : isDone
                        ? 'text-[#0e9f8a]'
                        : 'text-[#8aa0a8]'
                  }`}
                >
                  <span
                    className={`inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] ${
                      isCurrent
                        ? 'bg-[#0e9f8a] text-white'
                        : isDone
                          ? 'bg-[#b9e6d8] text-[#0b6b5c]'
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
                  上传本地视频作种子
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
                disabled={selectedCount === 0}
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
