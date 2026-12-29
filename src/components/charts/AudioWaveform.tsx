import * as React from 'react'
import { cn } from '@/lib/utils'

export function AudioWaveform({
  bars = 36,
  playing = false,
  color = '#0e9f8a',
  className,
}: {
  bars?: number
  playing?: boolean
  color?: string
  className?: string
}) {
  const heights = React.useMemo(
    () =>
      Array.from({ length: bars }, (_, i) => {
        const wave = Math.sin(i * 0.65) * 0.35 + Math.cos(i * 1.35) * 0.25 + 0.55
        return Math.max(18, Math.min(96, Math.round(wave * 100)))
      }),
    [bars]
  )

  return (
    <div className={cn('flex h-7 items-center gap-[2.5px]', className)}>
      {heights.map((h, i) => (
        <span
          key={i}
          className={cn(
            'w-[2.5px] rounded-full transition-[height,opacity] duration-200',
            playing && i % 2 === 0 ? 'animate-pulse' : ''
          )}
          style={{
            height: `${h}%`,
            backgroundColor: color,
            opacity: i < bars * 0.62 ? 0.92 : 0.38,
          }}
        />
      ))}
    </div>
  )
}
