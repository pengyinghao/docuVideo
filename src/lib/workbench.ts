import type { CutReasonType, WorkbenchChapter } from '@/types/app'

export function parseClockToSeconds(clock: string): number {
  const parts = clock.trim().split(':').map((p) => Number(p))
  if (parts.some((n) => Number.isNaN(n))) return 0
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  return 0
}

export function parseRangeSeconds(range: string): number {
  const [start, end] = range.split('-').map((s) => s.trim())
  if (!start || !end) return 0
  return Math.max(0, parseClockToSeconds(end) - parseClockToSeconds(start))
}

export function formatMmSs(totalSeconds: number): string {
  const sec = Math.max(0, Math.round(totalSeconds))
  const mm = String(Math.floor(sec / 60)).padStart(2, '0')
  const ss = String(sec % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

export function formatTimecode(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds))
  const hh = String(Math.floor(sec / 3600)).padStart(2, '0')
  const mm = String(Math.floor((sec % 3600) / 60)).padStart(2, '0')
  const ss = String(sec % 60).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

function chapterDurationSec(ch: WorkbenchChapter): number {
  if (typeof ch.srcIn === 'number' && typeof ch.srcOut === 'number' && ch.srcOut > ch.srcIn) {
    return ch.srcOut - ch.srcIn
  }
  return parseRangeSeconds(ch.range)
}

export function computeCutStats(chapters: WorkbenchChapter[], mediaDurationSec?: number) {
  const sumSec = chapters.reduce((acc, ch) => acc + chapterDurationSec(ch), 0)
  const maxOut = chapters.reduce((acc, ch) => Math.max(acc, ch.srcOut ?? 0), 0)
  const sourceTotalSec = Math.max(mediaDurationSec ?? 0, maxOut, sumSec)
  const keptTotalSec = chapters
    .filter((ch) => ch.status === 'keep')
    .reduce((acc, ch) => acc + chapterDurationSec(ch), 0)
  const deletedChapters = chapters.filter((ch) => ch.status === 'delete')
  const deletedSec = deletedChapters.reduce((acc, ch) => acc + chapterDurationSec(ch), 0)
  const suggestedChapters = chapters.filter((ch) => ch.aiSuggestedDelete)
  const suggestedSavedSec = suggestedChapters.reduce(
    (acc, ch) => acc + (ch.estimatedSavedSec || chapterDurationSec(ch)),
    0
  )
  // RV-06 / docs: compression ratio denominator is the full source duration (consistent with Rust & Python).
  const denom = sourceTotalSec > 0 ? sourceTotalSec : sumSec
  const compressionRatio =
    denom > 0 ? Math.max(0, Math.min(100, Math.round(((denom - keptTotalSec) / denom) * 100))) : 0

  return {
    sourceTotalSec,
    keptTotalSec,
    deletedCount: deletedChapters.length,
    deletedSec,
    suggestedCount: suggestedChapters.length,
    suggestedSavedSec,
    compressionRatio,
  }
}

export const CUT_REASON_META: Record<
  CutReasonType,
  { label: string; badgeVariant: 'warning' | 'danger' | 'neutral' | 'info' | 'default' }
> = {
  filler: { label: '废话', badgeVariant: 'danger' },
  repeat: { label: '重复', badgeVariant: 'warning' },
  noInfo: { label: '无信息', badgeVariant: 'neutral' },
  slow: { label: '拖时长', badgeVariant: 'info' },
  keep: { label: '保留', badgeVariant: 'default' },
}

export interface DeAiRule {
  phrase: string
  replacement: string
  hint: string
}

export const DE_AI_RULES: DeAiRule[] = [
  { phrase: '首先，', replacement: '先看这里，', hint: '开场连接词生硬' },
  { phrase: '其次，', replacement: '紧接着，', hint: '列举式过渡' },
  { phrase: '总而言之，', replacement: '说到底，', hint: 'AI 总结套话' },
  { phrase: '综上所述，', replacement: '这么一看，', hint: '论文腔结尾' },
  { phrase: '不仅如此，', replacement: '更绝的是，', hint: '书面递进词' },
  { phrase: '值得注意的是，', replacement: '仔细看这个细节，', hint: '机械提示语' },
  { phrase: '换句话说，', replacement: '直白点讲，', hint: '书面解释腔' },
  { phrase: '显而易见，', replacement: '一眼就能看出，', hint: '书面判断词' },
  { phrase: '首先', replacement: '先看', hint: '列举套话' },
  { phrase: '其次', replacement: '接着', hint: '列举套话' },
  { phrase: '总而言之', replacement: '说白了', hint: 'AI 总结套话' },
  { phrase: '不仅如此', replacement: '更有意思的是', hint: '书面递进词' },
  { phrase: '值得注意的是', replacement: '留意一下', hint: '机械提示语' },
]

export function detectDeAiFlags(text: string): DeAiRule[] {
  const matched: DeAiRule[] = []
  const seen = new Set<string>()
  for (const rule of DE_AI_RULES) {
    const base = rule.phrase.replace(/[，,]$/, '')
    if (seen.has(base)) continue
    if (text.includes(rule.phrase)) {
      matched.push(rule)
      seen.add(base)
    }
  }
  return matched
}

export function applyDeAiReplacements(text: string): string {
  let next = text
  for (const rule of detectDeAiFlags(text)) {
    next = next.split(rule.phrase).join(rule.replacement)
  }
  return next
}

export function estimateSpeechSeconds(text: string, speechRate = 1.0): number {
  const clean = text.replace(/\s+/g, '')
  // Aligned with docs/26 & Python sidecar default (3.5-4.0 Chinese chars/sec).
  const charsPerSec = 3.5 * Math.max(0.6, speechRate)
  return Number(Math.max(1, clean.length / charsPerSec).toFixed(1))
}

export function getDurationMatchStatus(
  estSec: number,
  targetSec?: number
): { label: string; variant: 'default' | 'warning' | 'danger' } {
  if (!targetSec || targetSec <= 0) {
    return { label: '时长待对齐', variant: 'default' }
  }
  const diff = estSec - targetSec
  if (diff > 0.05) {
    const isSevere = diff / targetSec > 0.15 || diff > 1.5
    return {
      label: `超时 +${diff.toFixed(1)}s`,
      variant: isSevere ? 'danger' : 'warning',
    }
  }
  if (diff / targetSec < -0.25)
    return { label: `偏短 -${(targetSec - estSec).toFixed(1)}s`, variant: 'warning' }
  return { label: '时长匹配', variant: 'default' }
}
