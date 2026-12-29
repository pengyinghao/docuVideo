import { cn } from '@/lib/utils'

export function Sparkline({
  data,
  color = '#0e9f8a',
  className,
}: {
  data: number[]
  color?: string
  className?: string
}) {
  const w = 68
  const h = 22
  const min = Math.min(...data)
  const max = Math.max(...data)
  const range = max - min || 1
  const points = data
    .map((v, i) => {
      const x = (i / (data.length - 1)) * (w - 4) + 2
      const y = h - 3 - ((v - min) / range) * (h - 6)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={cn('h-5 w-[68px] shrink-0', className)}>
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  )
}
