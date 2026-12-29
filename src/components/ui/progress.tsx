import * as React from 'react'
import { Progress as BaseProgress } from '@base-ui/react/progress'
import { cn } from '@/lib/utils'

export interface ProgressProps extends React.ComponentPropsWithoutRef<typeof BaseProgress.Root> {
  indicatorClassName?: string
  trackClassName?: string
}

const Progress = React.forwardRef<HTMLDivElement, ProgressProps>(
  ({ className, indicatorClassName, trackClassName, 'aria-label': ariaLabel, ...props }, ref) => (
    <BaseProgress.Root
      ref={ref}
      aria-label={ariaLabel ?? (typeof props.value === 'number' ? `进度 ${Math.round(props.value)}%` : '任务进度')}
      className={cn('w-full', className)}
      {...props}
    >
      <BaseProgress.Track
        className={cn('relative h-2 w-full overflow-hidden rounded-full bg-[#dceee6]', trackClassName)}
      >
        <BaseProgress.Indicator
          className={cn(
            'h-full rounded-full bg-[var(--primary)] transition-[width] duration-300 ease-out',
            indicatorClassName
          )}
        />
      </BaseProgress.Track>
    </BaseProgress.Root>
  )
)
Progress.displayName = 'Progress'

export { Progress }
