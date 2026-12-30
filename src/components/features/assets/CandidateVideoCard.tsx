import * as React from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  Flame,
  Info,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Tag,
  Tv,
} from 'lucide-react'
import { Badge, Button, Card, Progress } from '@/components/ui'
import { MediaThumb } from '@/components/shared/MediaThumb'
import {
  describeSimilarMethod,
  formatDurationMmSs,
  formatHistoryStatusLabel,
  formatShortHistoryDate,
  formatSimilarityPercent,
} from '@/lib/tauriMappers'
import type { SimilarSearchResult } from '@/lib/tauriBindings'
import type { CandidateVideoItem } from '@/types/app'

interface CandidateVideoCardProps {
  candidates: CandidateVideoItem[]
  loading?: boolean
  errorMessage?: string | null
  mode?: 'similar' | 'manual'
  similarResult?: SimilarSearchResult | null
  onRetry?: () => void
  onRefresh: () => void
  onAddToPool: (candidateId: string) => void
  onSwitchToPool: () => void
  onResetSimilar?: () => void
  onShowCreatedCandidates?: () => void
  onPreviewCandidate?: (candidate: CandidateVideoItem) => void
}

function rightsBadge(status: CandidateVideoItem['rightsStatus']) {
  if (status === 'cc') {
    return (
      <Badge variant="default" className="gap-1">
        <ShieldCheck className="h-3 w-3" />
        CC 可二创
      </Badge>
    )
  }
  if (status === 'restricted') {
    return (
      <Badge variant="warning" className="gap-1">
        <ShieldAlert className="h-3 w-3" />
        需人工复核
      </Badge>
    )
  }
  return (
    <Badge variant="danger" className="gap-1">
      <ShieldAlert className="h-3 w-3" />
      权利未知
    </Badge>
  )
}

function similarityTone(pct: number, isHeuristic: boolean) {
  if (isHeuristic) {
    return {
      badge: 'warning' as const,
      indicator: 'bg-[#d98a22]',
      track: 'bg-[#f8ebd5]',
    }
  }
  if (pct >= 75) {
    return {
      badge: 'default' as const,
      indicator: 'bg-[#0e9f8a]',
      track: 'bg-[#dceee6]',
    }
  }
  if (pct >= 45) {
    return {
      badge: 'neutral' as const,
      indicator: 'bg-[#3b82a6]',
      track: 'bg-[#e3eef4]',
    }
  }
  return {
    badge: 'warning' as const,
    indicator: 'bg-[#d98a22]',
    track: 'bg-[#f8ebd5]',
  }
}

export function CandidateVideoCard({
  candidates,
  loading = false,
  errorMessage = null,
  mode = 'manual',
  similarResult = null,
  onRetry,
  onRefresh,
  onAddToPool,
  onSwitchToPool,
  onResetSimilar,
  onShowCreatedCandidates,
  onPreviewCandidate,
}: CandidateVideoCardProps) {
  const [showSeedDetails, setShowSeedDetails] = React.useState(false)
  const [showTechDetails, setShowTechDetails] = React.useState(false)
  const isSimilarMode = mode === 'similar'
  const methodMeta = similarResult ? describeSimilarMethod(similarResult.method) : null
  const usedFallbackBanner = Boolean(similarResult?.usedFallback || methodMeta?.isHeuristic)
  const seedReferences =
    similarResult && similarResult.references && similarResult.references.length > 0
      ? similarResult.references
      : similarResult?.reference
        ? [similarResult.reference]
        : []

  return (
    <Card className="p-5">
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-base font-bold text-[#173342]">
          {isSimilarMode ? (
            <Sparkles className="h-4 w-4 text-[#0e9f8a]" />
          ) : (
            <Flame className="h-4 w-4 fill-[#ea6a35] text-[#ea6a35]" />
          )}
          <span>{isSimilarMode ? '相似视频推荐结果' : '候选长视频区'}</span>
          <Badge variant="neutral" className="tabular-nums">
            {candidates.length} 条
          </Badge>
          <Badge variant="info" className="text-[11px]">
            仅外语 / 排除中文
          </Badge>
          <Badge variant="neutral" className="text-[11px] tabular-nums">
            时长 ≥10 分钟
          </Badge>
          {methodMeta && (
            <Badge variant={methodMeta.tone} className="text-[11px]">
              {methodMeta.label}
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-1 text-xs text-[#617981]">
          {isSimilarMode && onRetry && similarResult && (
            <button
              type="button"
              onClick={onRetry}
              disabled={loading}
              className="inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium text-[#46616e] hover:bg-[#eff7f3] hover:text-[#0e9f8a] disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              再次推荐
            </button>
          )}
          {isSimilarMode && onResetSimilar && similarResult && (
            <button
              type="button"
              onClick={onResetSimilar}
              disabled={loading}
              className="inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium text-[#46616e] hover:bg-[#eff7f3] hover:text-[#0e9f8a] disabled:opacity-50"
            >
              重新选择
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium text-[#46616e] hover:bg-[#eff7f3] hover:text-[#0e9f8a] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新去重状态
          </button>
        </div>
      </div>

      {/* Similar Search Context Summary: seeds, frames, generated queries, method notes */}
      {isSimilarMode && similarResult && (
        <div className="mb-4 space-y-3 rounded-2xl border border-[#e0efe8] bg-[#f7fcfa] p-3.5">
          {usedFallbackBanner && methodMeta && (
            <div className="flex items-start gap-2 rounded-xl border border-[#f2d69f] bg-[#fffaf0] px-3 py-2 text-xs text-[#7c4d03]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#c97e0a]" />
              <span>
                {methodMeta.isHeuristic
                  ? methodMeta.hint
                  : '本次推荐部分结果使用了降级/启发式评分（confidence=low），请结合候选画面与标题复核。'}
              </span>
            </div>
          )}

          {/* Compact one-line summary; reference seed cards & technical notes are collapsed by default */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#35515e]">
            <div className="flex flex-wrap items-center gap-2">
              {seedReferences.length > 0 && (
                <span className="font-medium tabular-nums">
                  参考 <strong>{seedReferences.length}</strong> 条项目视频
                </span>
              )}
              {similarResult.queries.length > 0 && (
                <span className="inline-flex items-center gap-1 text-[#5a7280] tabular-nums">
                  <Tag className="h-3 w-3 text-[#0e9f8a]" />
                  生成 <strong>{similarResult.queries.length}</strong> 个检索词
                </span>
              )}
              {typeof similarResult.excludedShortCount === 'number' &&
                similarResult.excludedShortCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-[#eef6f2] px-2 py-0.5 text-[11px] text-[#46616e] tabular-nums">
                    <Clock className="h-3 w-3 text-[#0e9f8a]" />
                    已过滤 <strong>{similarResult.excludedShortCount}</strong> 条 &lt;10 分钟短视频
                  </span>
                )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(seedReferences.length > 0 || similarResult.queries.length > 0) && (
                <button
                  type="button"
                  onClick={() => setShowSeedDetails((v) => !v)}
                  className="inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[12px] font-medium text-[#0a7c6b] hover:bg-[#e6f7f1]"
                >
                  {showSeedDetails ? (
                    <ChevronUp className="h-3 w-3" />
                  ) : (
                    <ChevronDown className="h-3 w-3" />
                  )}
                  {showSeedDetails ? '收起参考摘要' : '展开参考与检索词'}
                </button>
              )}
              {similarResult.notes.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowTechDetails((v) => !v)}
                  className="inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[12px] font-medium text-[#5a7280] hover:bg-[#ebf3ef]"
                >
                  <Info className="h-3 w-3" />
                  {showTechDetails ? '收起技术详情' : '技术详情'}
                </button>
              )}
            </div>
          </div>

          {showSeedDetails && seedReferences.length > 0 && (
            <div className="space-y-1.5 border-t border-[#e0efe8] pt-2.5">
              <div className="text-[11px] font-semibold text-[#46616e]">
                本次参考种子（{seedReferences.length} 条）
              </div>
              <div className="flex flex-wrap gap-2">
                {seedReferences.map((refItem, idx) => {
                  const thumb = refItem.thumbnail || refItem.framePaths?.[0] || ''
                  return (
                    <div
                      key={`${refItem.path ?? refItem.title ?? 'ref'}-${idx}`}
                      className="flex max-w-[320px] items-center gap-2 rounded-xl border border-[#dcece5] bg-white px-2.5 py-1.5 text-xs"
                    >
                      <MediaThumb
                        src={thumb}
                        alt={refItem.title ?? `种子 ${idx + 1}`}
                        className="h-9 w-14 rounded-md object-cover"
                        placeholderClassName="from-[#1b333f] to-[#12242d] text-white/45"
                        iconClassName="h-3.5 w-3.5"
                      />
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-[#173342]">
                          {refItem.title || `种子视频 #${idx + 1}`}
                        </div>
                        <div className="flex items-center gap-2 text-[10px] text-[#617981] tabular-nums">
                          {typeof refItem.durationSec === 'number' && refItem.durationSec > 0 && (
                            <span>{formatDurationMmSs(refItem.durationSec)}</span>
                          )}
                          {refItem.summary && (
                            <span className="truncate" title={refItem.summary}>
                              {refItem.summary}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {showSeedDetails && similarResult.queries.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="inline-flex items-center gap-1 font-semibold text-[#46616e]">
                <Tag className="h-3 w-3 text-[#0e9f8a]" />
                生成检索词：
              </span>
              {similarResult.queries.map((q) => (
                <span
                  key={q}
                  className="rounded-full border border-[#cce6dc] bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#0b6b5c]"
                >
                  {q}
                </span>
              ))}
            </div>
          )}

          {showTechDetails && similarResult.notes.length > 0 && (
            <div className="flex items-start gap-1.5 border-t border-[#e0efe8] pt-2 text-[11px] text-[#5a7280]">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0e9f8a]" />
              <div className="space-y-0.5">
                {similarResult.notes.map((note, idx) => (
                  <div key={`${idx}-${note.slice(0, 12)}`}>{note}</div>
                ))}
              </div>
            </div>
          )}

          {typeof similarResult.filteredCreatedCount === 'number' &&
            similarResult.filteredCreatedCount > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#cce6dc] bg-white px-3 py-1.5 text-[11px] text-[#35515e]">
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <CheckCircle2 className="h-3.5 w-3.5 text-[#0e9f8a]" />
                  <span>
                    已自动过滤 <strong>{similarResult.filteredCreatedCount}</strong> 条已做过的视频
                  </span>
                </span>
                {onShowCreatedCandidates && (
                  <button
                    type="button"
                    onClick={onShowCreatedCandidates}
                    className="cursor-pointer font-medium text-[#0e9f8a] hover:underline"
                  >
                    显示已做过并重新推荐
                  </button>
                )}
              </div>
            )}
        </div>
      )}

      {errorMessage && (
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#f2c6c6] bg-[#fff5f5] px-3.5 py-2.5 text-xs text-[#b33838]">
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{errorMessage}</span>
          </span>
          {onRetry && (
            <Button variant="outline" size="sm" onClick={onRetry}>
              重试
            </Button>
          )}
        </div>
      )}

      {loading && candidates.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 py-12 text-sm text-[#5a7280]">
          <Loader2 className="h-6 w-6 animate-spin text-[#0e9f8a]" />
          <span>
            {isSimilarMode
              ? '正在理解项目种子视频并从 YouTube 检索相似候选…'
              : '正在通过本地 sidecar / yt-dlp 检索候选视频...'}
          </span>
        </div>
      ) : candidates.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-[#cde2d8] bg-[#f8fcfa] py-12 text-center">
          <div className="text-sm font-semibold text-[#173342]">
            {isSimilarMode
              ? similarResult
                ? '未找到匹配的相似 YouTube 视频'
                : '尚未生成相似推荐'
              : '暂无候选视频'}
          </div>
          <p className="max-w-md text-xs text-[#617981]">
            {isSimilarMode
              ? similarResult
                ? '当前默认仅返回外语且时长 ≥10 分钟的长视频（已自动排除中文频道/标题与不足 10 分钟的短视频）。可尝试调整参考视频、补充英文附加关键词或增加返回数量后重试。'
                : '基于上传的训练参考视频自动推荐外语 YouTube 候选长视频（默认排除中文频道/标题与不足 10 分钟短视频）。'
              : '输入英文关键词搜索 YouTube（默认排除中文频道/标题，仅保留 ≥10 分钟长视频）或粘贴视频 URL 解析，发现结果将显示在此处。'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {candidates.map((item) => {
            const simPct = formatSimilarityPercent(item.similarity)
            const candIsHeuristic =
              item.method === 'heuristic' ||
              item.confidence === 'low' ||
              Boolean(methodMeta?.isHeuristic)
            const tone =
              simPct !== null ? similarityTone(simPct, candIsHeuristic) : null
            const matchedSeed =
              typeof item.seedIndex === 'number' && seedReferences[item.seedIndex]
                ? seedReferences[item.seedIndex]
                : null

            return (
              <div
                key={item.id}
                className="flex flex-col gap-4 rounded-2xl border border-[#e5f1eb] bg-[#fbfefd] p-3.5 md:flex-row md:items-center"
              >
                <button
                  type="button"
                  onClick={() => onPreviewCandidate?.(item)}
                  aria-label={`预览播放：${item.title}`}
                  title="点击在线预览播放"
                  className="group relative aspect-video w-full shrink-0 cursor-pointer overflow-hidden rounded-xl bg-[#162730] md:w-[228px]"
                >
                  <MediaThumb
                    src={item.thumbnail}
                    alt={item.title}
                    className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                    placeholderClassName="from-[#172f3b] to-[#10222c] text-white/45"
                    iconClassName="h-7 w-7"
                  />
                  <span className="absolute inset-0 flex items-center justify-center bg-black/20 transition-colors group-hover:bg-black/35">
                    <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/65 text-white shadow-md backdrop-blur-xs transition-transform group-hover:scale-110">
                      <Play className="ml-0.5 h-4 w-4 fill-white text-white" />
                    </span>
                  </span>
                  <span className="absolute bottom-2 right-2 rounded-md bg-black/75 px-2 py-0.5 text-[11px] font-semibold text-white tabular-nums">
                    {item.duration}
                  </span>
                  {item.isDemo && (
                    <span className="absolute left-2 top-2 rounded-md bg-[#b45309]/85 px-1.5 py-0.5 text-[10px] font-medium text-white">
                      演示
                    </span>
                  )}
                </button>

                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-base font-bold leading-snug text-[#173342]">
                      {item.title}
                    </h3>
                    {simPct !== null && tone && (
                      <div className="flex items-center gap-2">
                        <Badge variant={tone.badge} className="tabular-nums">
                          {candIsHeuristic ? '启发式估算' : '相似度'} {simPct}%
                        </Badge>
                        {item.confidence === 'low' && (
                          <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                            低置信
                          </Badge>
                        )}
                        <div className="hidden w-16 sm:block">
                          <Progress
                            value={simPct}
                            aria-label={`相似度 ${simPct}%`}
                            trackClassName={`h-1.5 ${tone.track}`}
                            indicatorClassName={tone.indicator}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs text-[#5a7280] tabular-nums">
                    <span className="font-medium text-[#35515e]">{item.channel}</span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5 text-[#7a929e]" />
                      {item.duration}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Eye className="h-3.5 w-3.5 text-[#7a929e]" />
                      {item.viewsLabel}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Tv className="h-3.5 w-3.5 text-[#7a929e]" />
                      {item.resolution}
                    </span>
                    {rightsBadge(item.rightsStatus)}
                  </div>

                  {item.similarityReason && (
                    <p className="text-xs font-medium leading-relaxed text-[#2c5360]">
                      相似理由：{item.similarityReason}
                      {matchedSeed && (
                        <span className="ml-2 text-[11px] font-normal text-[#617981]">
                          （最接近种子 #{(item.seedIndex ?? 0) + 1}：{matchedSeed.title || '参考视频'}）
                        </span>
                      )}
                    </p>
                  )}

                  {item.matchedQueries && item.matchedQueries.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#5a7280]">
                      <span>命中词：</span>
                      {item.matchedQueries.map((mq) => (
                        <span
                          key={mq}
                          className="rounded-md bg-[#ecf7f3] px-2 py-0.5 text-[10px] font-medium text-[#0b6b5c]"
                        >
                          {mq}
                        </span>
                      ))}
                    </div>
                  )}

                  <p className="break-all text-xs leading-relaxed text-[#617981]">
                    {item.summary}
                  </p>

                  {item.createdHistory && (
                    <div className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-[#f2d69f] bg-[#fffaf0] px-2.5 py-1 text-[11px] text-[#7c4d03] tabular-nums">
                      <AlertTriangle className="h-3 w-3 shrink-0 text-[#c97e0a]" />
                      <span className="font-semibold">
                        已做过 · {formatHistoryStatusLabel(item.createdHistory.status)}
                      </span>
                      <span>
                        项目：{item.createdHistory.lastProjectName || item.createdHistory.lastProjectId || '未知'}
                      </span>
                      <span>时间：{formatShortHistoryDate(item.createdHistory.lastUsedAt)}</span>
                      {item.createdHistory.exportCount > 0 && (
                        <span>导出 {item.createdHistory.exportCount} 次</span>
                      )}
                    </div>
                  )}

                  {item.dedupHint && (
                    <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#eef8f4] px-2.5 py-1 text-[11px] text-[#0b6b5c]">
                      <CheckCircle2 className="h-3 w-3 shrink-0 text-[#0e9f8a]" />
                      <span>去重提示：{item.dedupHint}</span>
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 flex-col gap-2 md:items-end">
                  {item.addedToPool ? (
                    <>
                      <Badge variant="default" className="gap-1 px-3 py-1">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        已加入素材池
                      </Badge>
                      <Button variant="outline" size="sm" onClick={onSwitchToPool}>
                        前往素材池查看
                      </Button>
                    </>
                  ) : item.createdHistory ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onAddToPool(item.id)}
                      className="min-w-[128px] border-[#e2c288] text-[#7c4d03] hover:bg-[#fff6e5]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      再次加入（已做过）
                    </Button>
                  ) : (
                    <Button size="sm" onClick={() => onAddToPool(item.id)} className="min-w-[116px]">
                      <Plus className="h-3.5 w-3.5" />
                      加入素材池
                    </Button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </Card>
  )
}
