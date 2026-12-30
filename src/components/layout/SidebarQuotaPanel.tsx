import { RefreshCw } from 'lucide-react'
import { Progress } from '@/components/ui'
import type { CliQuotaStatus, CliQuotasResponse, QuotaBucket } from '@/lib/tauriBindings'
import { cn } from '@/lib/utils'

interface SidebarQuotaPanelProps {
  showCodex: boolean
  showGemini: boolean
  quotas: CliQuotasResponse | null
  loading: boolean
  isTauri: boolean
  onRefresh: () => void
}

function formatResetShort(raw: string | null): string {
  if (!raw) return ''
  let date: Date
  if (/^\d{9,13}$/.test(raw.trim())) {
    const num = Number(raw.trim())
    date = new Date(raw.trim().length <= 10 ? num * 1000 : num)
  } else {
    date = new Date(raw)
  }
  if (Number.isNaN(date.getTime())) return ''
  const diffMs = date.getTime() - Date.now()
  if (diffMs <= 0) return '即将重置'
  const diffMin = Math.round(diffMs / 60000)
  if (diffMin < 60) return `${diffMin}m 后`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) {
    const hh = String(date.getHours()).padStart(2, '0')
    const mm = String(date.getMinutes()).padStart(2, '0')
    return `${hh}:${mm}`
  }
  const m = date.getMonth() + 1
  const d = date.getDate()
  return `${m}/${d}`
}

function formatResetFull(raw: string | null): string {
  if (!raw) return ''
  let date: Date
  if (/^\d{9,13}$/.test(raw.trim())) {
    const num = Number(raw.trim())
    date = new Date(raw.trim().length <= 10 ? num * 1000 : num)
  } else {
    date = new Date(raw)
  }
  if (Number.isNaN(date.getTime())) return raw
  return date.toLocaleString('zh-CN', { hour12: false })
}

function bucketBarClass(pct: number): string {
  if (pct <= 10) return 'bg-[#d04b4b]'
  if (pct <= 30) return 'bg-[#d48b17]'
  return 'bg-[#0e9f8a]'
}

function bucketTextClass(pct: number): string {
  if (pct <= 10) return 'text-[#b33838]'
  if (pct <= 30) return 'text-[#a36606]'
  return 'text-[#0b6b5c]'
}

function collectBuckets(status: CliQuotaStatus): QuotaBucket[] {
  const out: QuotaBucket[] = []
  for (const g of status.groups) {
    for (const b of g.buckets) {
      out.push(b)
      if (out.length >= 2) return out
    }
  }
  return out
}

function QuotaRow({
  label,
  status,
  loading,
}: {
  label: string
  status: CliQuotaStatus | null
  loading: boolean
}) {
  const buckets = status?.status === 'ok' ? collectBuckets(status) : []
  const tooltipLines: string[] = [label]
  if (status?.plan) tooltipLines.push(`订阅：${status.plan}`)
  if (status?.email) tooltipLines.push(`账号：${status.email}`)
  if (status?.message) tooltipLines.push(status.message)
  for (const b of buckets) {
    const fullReset = formatResetFull(b.resetTime)
    tooltipLines.push(
      `${b.window || b.name}：剩 ${Math.round(b.remainingPercent)}%${fullReset ? `（${fullReset} 重置）` : ''}`
    )
  }
  const title = tooltipLines.join('\n')

  return (
    <div className="space-y-1.5" title={title}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="text-[12px] font-semibold text-[#173342]">{label}</span>
          {status?.plan && (
            <span className="rounded bg-[#e3f4ee] px-1.5 py-0.5 text-[9.5px] font-semibold uppercase leading-none text-[#0b6b5c]">
              {status.plan}
            </span>
          )}
        </div>
        {!status && loading && (
          <span className="text-[10.5px] text-[var(--ink-subtle)]">查询中…</span>
        )}
        {status?.status === 'unauthenticated' && (
          <span className="rounded bg-[#fff4df] px-1.5 py-0.5 text-[10px] font-medium text-[#9a6307]">
            未登录
          </span>
        )}
        {status?.status === 'unavailable' && (
          <span className="rounded bg-[#f3f6f7] px-1.5 py-0.5 text-[10px] font-medium text-[#647b86]">
            不可用
          </span>
        )}
        {status?.status === 'ok' && buckets.length === 0 && (
          <span className="text-[10.5px] text-[var(--ink-subtle)]">无窗口数据</span>
        )}
      </div>

      {!status && loading && (
        <div className="h-1.5 w-full animate-pulse rounded-full bg-[#dcece5]" />
      )}

      {status?.status === 'ok' && buckets.length > 0 && (
        <div className="space-y-1.5">
          {buckets.map((b) => {
            const pct = Math.max(0, Math.min(100, Math.round(b.remainingPercent)))
            const reset = formatResetShort(b.resetTime)
            return (
              <div key={b.id} className="space-y-0.5">
                <div className="flex items-center justify-between gap-2 text-[10.5px] tabular-nums">
                  <span className="truncate text-[#5a7280]">
                    {b.window || b.name}
                    {reset ? <span className="ml-1 text-[#89a0aa]">· {reset}</span> : null}
                  </span>
                  <span className={cn('shrink-0 font-semibold', bucketTextClass(pct))}>
                    剩 {pct}%
                  </span>
                </div>
                <Progress
                  value={pct}
                  aria-label={`${label} ${b.window || b.name} 剩余 ${pct}%`}
                  trackClassName="h-1 bg-[#dcece5]"
                  indicatorClassName={bucketBarClass(pct)}
                />
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function SidebarQuotaPanel({
  showCodex,
  showGemini,
  quotas,
  loading,
  isTauri,
  onRefresh,
}: SidebarQuotaPanelProps) {
  if (!showCodex && !showGemini) return null

  return (
    <div className="relative z-10 p-3.5 xl:p-4">
      <div className="space-y-2.5 rounded-[16px] border border-[#dcece5] bg-[#f4faf7]/95 p-3 backdrop-blur-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-semibold text-[#46616e]">剩余额度</span>
            {!isTauri && (
              <span className="rounded bg-[#fff4df] px-1.5 py-0.5 text-[9.5px] font-semibold leading-none text-[#9a6307]">
                演示
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            aria-label="刷新 Codex 和 Gemini 剩余额度"
            title="立即刷新剩余额度"
            className="inline-flex h-[28px] w-[28px] cursor-pointer items-center justify-center rounded-[7px] text-[#5a7280] transition-colors hover:bg-[#e3f3ed] hover:text-[#0b6b5c] disabled:opacity-50"
          >
            <RefreshCw className={cn('h-3 w-3', loading && 'animate-spin')} />
          </button>
        </div>

        <div className="space-y-2.5 divide-y divide-[#e2eee8]">
          {showCodex && (
            <QuotaRow label="Codex" status={quotas?.codex ?? null} loading={loading} />
          )}
          {showGemini && (
            <div className={cn(showCodex && 'pt-2.5')}>
              <QuotaRow label="Gemini" status={quotas?.gemini ?? null} loading={loading} />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
