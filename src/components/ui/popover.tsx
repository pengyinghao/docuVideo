import * as React from 'react'
import { Popover as BasePopover } from '@base-ui/react/popover'
import { cn } from '@/lib/utils'

const Popover = BasePopover.Root
const PopoverTrigger = BasePopover.Trigger
const PopoverClose = BasePopover.Close

interface PopoverContentProps extends React.ComponentPropsWithoutRef<typeof BasePopover.Popup> {
  align?: 'start' | 'center' | 'end'
  side?: 'top' | 'bottom' | 'left' | 'right'
  sideOffset?: number
}

const PopoverContent = React.forwardRef<HTMLDivElement, PopoverContentProps>(
  ({ className, align = 'end', side = 'bottom', sideOffset = 6, ...props }, ref) => (
    <BasePopover.Portal>
      <BasePopover.Positioner align={align} side={side} sideOffset={sideOffset} className="z-[60]">
        <BasePopover.Popup
          ref={ref}
          className={cn(
            'w-80 origin-[var(--transform-origin)] rounded-[8px] border border-[#ddebe4] bg-white p-3.5 text-[#173342] shadow-[0_6px_16px_0_rgba(23,51,66,0.08),0_3px_6px_-4px_rgba(23,51,66,0.12),0_9px_28px_8px_rgba(23,51,66,0.05)] outline-none transition-[opacity,transform] duration-150 data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0',
            className
          )}
          {...props}
        />
      </BasePopover.Positioner>
    </BasePopover.Portal>
  )
)
PopoverContent.displayName = 'PopoverContent'

export { Popover, PopoverTrigger, PopoverClose, PopoverContent }
