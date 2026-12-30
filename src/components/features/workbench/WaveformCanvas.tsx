import * as React from 'react'

interface WaveformCanvasProps {
  peaks: number[]
  color: string
  playedRatio?: number
  playedColor?: string
  muted?: boolean
  className?: string
}

export const WaveformCanvas = React.memo(function WaveformCanvas({
  peaks,
  color,
  playedRatio = 0,
  playedColor,
  muted = false,
  className = '',
}: WaveformCanvasProps) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)

  React.useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const width = Math.max(16, Math.floor(rect.width))
    const height = Math.max(16, Math.floor(rect.height))
    const dpr = window.devicePixelRatio || 1

    if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
      canvas.width = width * dpr
      canvas.height = height * dpr
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)

    const count = Math.max(1, peaks.length)
    const barStep = width / count
    const barWidth = Math.max(1.2, Math.min(3.5, barStep * 0.65))
    const centerY = height / 2

    if (peaks.length === 0) {
      ctx.fillStyle = muted ? '#cbd5d9' : color
      ctx.globalAlpha = 0.28
      ctx.fillRect(0, centerY - 1, width, 2)
      return
    }

    for (let i = 0; i < count; i++) {
      const val = Math.max(0.08, Math.min(1, peaks[i] ?? 0.1))
      const barH = Math.max(2, val * (height - 4))
      const x = i * barStep + (barStep - barWidth) / 2
      const y = centerY - barH / 2
      const ratio = (i + 0.5) / count
      const isPlayed = playedRatio > 0 && ratio <= playedRatio

      ctx.globalAlpha = muted ? 0.22 : isPlayed ? 0.95 : 0.72
      ctx.fillStyle = muted ? '#94a3ad' : isPlayed && playedColor ? playedColor : color
      ctx.beginPath()
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, y, barWidth, barH, Math.min(1.5, barWidth / 2))
      } else {
        ctx.rect(x, y, barWidth, barH)
      }
      ctx.fill()
    }
  }, [peaks, color, playedColor, playedRatio, muted])

  return <canvas ref={canvasRef} className={`block h-full w-full ${className}`} />
})
