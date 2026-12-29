import * as React from 'react'
import { Slider as BaseSlider } from '@base-ui/react/slider'
import { cn } from '@/lib/utils'

export interface SliderProps extends React.ComponentPropsWithoutRef<typeof BaseSlider.Root> {}

const Slider = React.forwardRef<HTMLDivElement, SliderProps>(({ className, ...props }, ref) => (
  <BaseSlider.Root
    ref={ref}
    className={cn('relative flex w-full touch-none select-none items-center', className)}
    {...props}
  >
    <BaseSlider.Control className="flex w-full cursor-pointer items-center py-2">
      <BaseSlider.Track className="relative h-1.5 w-full grow overflow-visible rounded-full bg-[#d7ebe3]">
        <BaseSlider.Indicator className="h-full rounded-full bg-[#0e9f8a]" />
        <BaseSlider.Thumb className="block h-4 w-4 rounded-full border-2 border-[#0e9f8a] bg-white shadow-[0_2px_6px_rgba(14,159,138,0.28)] outline-none transition-[transform,box-shadow] duration-150 hover:scale-110 focus-visible:shadow-[0_0_0_2px_rgba(14,159,138,0.16)]" />
      </BaseSlider.Track>
    </BaseSlider.Control>
  </BaseSlider.Root>
))
Slider.displayName = 'Slider'

export { Slider }
