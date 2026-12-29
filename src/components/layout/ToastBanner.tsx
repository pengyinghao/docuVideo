import { AlertCircle, CheckCircle2, Info } from 'lucide-react'
import { Button } from '@/components/ui'
import type { ToastNotice } from '@/types/app'

export function ToastBanner({ toast }: { toast: ToastNotice | null }) {
  if (!toast) return null

  const tone = toast.tone ?? 'success'
  const borderClass =
    tone === 'error'
      ? 'border-[#f1bcbc] shadow-[0_14px_36px_rgba(204,61,61,0.16)]'
      : tone === 'warning'
        ? 'border-[#f2d69f] shadow-[0_14px_36px_rgba(212,139,23,0.16)]'
        : 'border-[#bfe3d6] shadow-[0_14px_36px_rgba(14,159,138,0.16)]'
  const iconBgClass =
    tone === 'error'
      ? 'bg-[#fdecec] text-[#cc3d3d]'
      : tone === 'warning'
        ? 'bg-[#fef4db] text-[#d48b17]'
        : 'bg-[#ddf3ec] text-[#0e9f8a]'

  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      aria-live={tone === 'error' ? 'assertive' : 'polite'}
      className={`fixed bottom-6 right-7 z-50 flex max-w-lg items-center gap-2.5 rounded-2xl border bg-white/95 px-4 py-3 text-sm font-medium text-[#173342] backdrop-blur-md ${borderClass}`}
    >
      <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${iconBgClass}`}>
        {tone === 'error' || tone === 'warning' ? (
          <AlertCircle className="h-3.5 w-3.5" />
        ) : tone === 'info' ? (
          <Info className="h-3.5 w-3.5" />
        ) : (
          <CheckCircle2 className="h-3.5 w-3.5" />
        )}
      </span>
      <span className="leading-snug">{toast.message}</span>
      {toast.actionLabel && toast.onAction && (
        <Button
          size="sm"
          variant="secondary"
          className="ml-1 h-7 shrink-0 px-2.5 text-xs"
          onClick={toast.onAction}
        >
          {toast.actionLabel}
        </Button>
      )}
    </div>
  )
}
