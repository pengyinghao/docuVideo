import * as React from 'react'
import { Film } from 'lucide-react'
import { resolveMediaSrc } from '@/lib/media'
import { cn } from '@/lib/utils'

interface MediaThumbProps {
  src?: string | null
  alt?: string
  className?: string
  placeholderClassName?: string
  iconClassName?: string
  fallbackLabel?: string
  icon?: React.ReactNode
  loading?: 'lazy' | 'eager'
  decoding?: 'async' | 'sync' | 'auto'
  draggable?: boolean
  onClick?: React.MouseEventHandler<HTMLElement>
}

/**
 * Renders a media thumbnail using `resolveMediaSrc` for Tauri local/bundled paths.
 * Falls back to a neutral CSS/icon placeholder when `src` is empty or fails to load,
 * never substituting stock/demo imagery.
 */
export function MediaThumb({
  src,
  alt = '',
  className,
  placeholderClassName,
  iconClassName,
  fallbackLabel,
  icon,
  loading = 'lazy',
  decoding = 'async',
  draggable,
  onClick,
}: MediaThumbProps) {
  const resolved = src ? resolveMediaSrc(src) : ''
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null)
  const showFallback = !resolved || failedSrc === resolved

  if (showFallback) {
    return (
      <div
        role={alt ? 'img' : undefined}
        aria-label={alt || undefined}
        aria-hidden={alt ? undefined : true}
        onClick={onClick}
        className={cn(
          'flex shrink-0 flex-col items-center justify-center gap-1 bg-gradient-to-br from-[#e7f2ed] to-[#d9e8e3] text-[#7a929e]',
          className,
          placeholderClassName
        )}
      >
        {icon ?? <Film className={cn('h-4 w-4 opacity-75', iconClassName)} />}
        {fallbackLabel && (
          <span className="max-w-full truncate px-1.5 text-[10px] font-medium opacity-85">
            {fallbackLabel}
          </span>
        )}
      </div>
    )
  }

  return (
    <img
      src={resolved}
      alt={alt}
      loading={loading}
      decoding={decoding}
      draggable={draggable}
      onClick={onClick}
      onError={() => setFailedSrc(resolved)}
      className={cn('shrink-0 object-cover', className)}
    />
  )
}
