import * as React from 'react'
import { formatPreciseTimecode } from '@/lib/edl'
import type { TimelineClock } from '@/lib/timelinePlayback'

interface LiveTimecodeProps {
  clock: TimelineClock
  /** Minimum interval (ms) between DOM text updates during continuous playback (~12.5fps default). */
  throttleMs?: number
  className?: string
}

/**
 * Imperative timecode leaf component subscribed directly to `TimelineClock`.
 * Updates `textContent` on a ref without triggering React re-renders of parent components.
 * Boundary jumps / seeks (`force: true`) flush immediately with zero throttle delay.
 */
export const LiveTimecode = React.memo(function LiveTimecode({
  clock,
  throttleMs = 80,
  className,
}: LiveTimecodeProps) {
  const spanRef = React.useRef<HTMLSpanElement | null>(null)
  const lastPaintRef = React.useRef(0)
  const pendingTimerRef = React.useRef<number | null>(null)

  React.useEffect(() => {
    const paint = (sec: number) => {
      if (spanRef.current) {
        spanRef.current.textContent = formatPreciseTimecode(sec)
      }
      lastPaintRef.current = performance.now()
    }

    paint(clock.getTime())

    const unsubscribe = clock.subscribe((sec, force) => {
      if (force) {
        if (pendingTimerRef.current !== null) {
          window.clearTimeout(pendingTimerRef.current)
          pendingTimerRef.current = null
        }
        paint(sec)
        return
      }
      const now = performance.now()
      const elapsed = now - lastPaintRef.current
      if (elapsed >= throttleMs) {
        if (pendingTimerRef.current !== null) {
          window.clearTimeout(pendingTimerRef.current)
          pendingTimerRef.current = null
        }
        paint(sec)
      } else if (pendingTimerRef.current === null) {
        pendingTimerRef.current = window.setTimeout(() => {
          pendingTimerRef.current = null
          paint(clock.getTime())
        }, Math.max(0, throttleMs - elapsed))
      }
    })

    return () => {
      unsubscribe()
      if (pendingTimerRef.current !== null) {
        window.clearTimeout(pendingTimerRef.current)
        pendingTimerRef.current = null
      }
    }
  }, [clock, throttleMs])

  return (
    <span ref={spanRef} className={className}>
      {formatPreciseTimecode(clock.getTime())}
    </span>
  )
})
