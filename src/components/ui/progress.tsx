import * as React from 'react'
import { Progress as BaseProgress } from '@base-ui/react/progress'
import { cn } from '@/lib/utils'

export interface ProgressProps extends React.ComponentPropsWithoutRef<typeof BaseProgress.Root> {
  indicatorClassName?: string
  trackClassName?: string
}

const Progress = React.forwardRef<HTMLDivElement, ProgressProps>(
  ({ className, indicatorClassName, trackClassName, ...props }, ref) => (
    <BaseProgress.Root ref={ref} className={cn('w-full', className)} {...props}>
      <BaseProgress.Track
        className={cn('relative h-2 w-full overflow-hidden rounded-full bg-[#dceee6]', trackClassName)}
      >
        <BaseProgress.Indicator
          className={cn(
            'h-full rounded-full bg-[#0e9f8a] transition-[width] duration-300 ease-out',
            indicatorClassName
          )}
        />
      </BaseProgress.Track>
    </BaseProgress.Root>
  )
)
Progress.displayName = 'Progress'

export { Progress }
