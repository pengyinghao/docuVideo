import * as React from 'react'
import { Select as BaseSelect } from '@base-ui/react/select'
import { Check, ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { ControlSize } from './input'

const Select = BaseSelect.Root

const TRIGGER_SIZE_STYLES: Record<ControlSize, string> = {
    small: 'h-[32px] rounded-[8px] px-2.5 text-[13px]',
    middle: 'h-[36px] rounded-[8px] px-3 text-[13.5px]',
    large: 'h-[40px] rounded-[9px] px-3.5 text-[14px]',
}

interface SelectTriggerProps extends React.ComponentPropsWithoutRef<typeof BaseSelect.Trigger> {
    placeholder?: string
    size?: ControlSize
}

const SelectTrigger = React.forwardRef<HTMLButtonElement, SelectTriggerProps>(
    ({ className, children, placeholder, size = 'middle', ...props }, ref) => (
        <BaseSelect.Trigger
            ref={ref}
            className={cn(
                'inline-flex min-w-[112px] cursor-pointer items-center justify-between gap-2 border border-[#d7e6df] bg-white font-normal text-[#173342] outline-none transition-[border-color,background-color,box-shadow] duration-200 hover:border-[#26b8a0] focus-visible:border-[#0e9f8a] focus-visible:shadow-[0_0_0_2px_rgba(14,159,138,0.12)] data-[popup-open]:border-[#0e9f8a] data-[popup-open]:shadow-[0_0_0_2px_rgba(14,159,138,0.12)] disabled:cursor-not-allowed disabled:border-[#ddebe4] disabled:bg-[#f2f8f5] disabled:text-[#8aa3ad]',
                TRIGGER_SIZE_STYLES[size],
                className
            )}
            {...props}
        >
            <span className="truncate">
                {children ?? <BaseSelect.Value placeholder={placeholder} />}
            </span>
            <BaseSelect.Icon className="shrink-0 text-[#7a929e] transition-transform duration-150 [[data-popup-open]_&]:rotate-180">
                <ChevronDown className="h-4 w-4" />
            </BaseSelect.Icon>
        </BaseSelect.Trigger>
    )
)
SelectTrigger.displayName = 'SelectTrigger'

const SelectValue = BaseSelect.Value

interface SelectContentProps extends React.ComponentPropsWithoutRef<typeof BaseSelect.Popup> {
    align?: 'start' | 'center' | 'end'
    side?: 'top' | 'bottom' | 'left' | 'right'
    sideOffset?: number
}

const SelectContent = React.forwardRef<HTMLDivElement, SelectContentProps>(
    ({ className, children, align = 'start', side = 'bottom', sideOffset = 6, ...props }, ref) => (
        <BaseSelect.Portal>
            <BaseSelect.Positioner
                alignItemWithTrigger={false}
                align={align}
                side={side}
                sideOffset={sideOffset}
                className="z-[60]"
            >
                <BaseSelect.Popup
                    ref={ref}
                    className={cn(
                        'min-w-[var(--anchor-width)] origin-[var(--transform-origin)] overflow-hidden rounded-[8px] border border-[#ddebe4] bg-white p-1 text-[#173342] shadow-[0_6px_16px_0_rgba(23,51,66,0.08),0_3px_6px_-4px_rgba(23,51,66,0.12),0_9px_28px_8px_rgba(23,51,66,0.05)] outline-none transition-[opacity,transform] duration-150 data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0',
                        className
                    )}
                    {...props}
                >
                    <BaseSelect.List className="max-h-64 overflow-y-auto">{children}</BaseSelect.List>
                </BaseSelect.Popup>
            </BaseSelect.Positioner>
        </BaseSelect.Portal>
    )
)
SelectContent.displayName = 'SelectContent'

const SelectItem = React.forwardRef<
    HTMLDivElement,
    React.ComponentPropsWithoutRef<typeof BaseSelect.Item>
>(({ className, children, ...props }, ref) => (
    <BaseSelect.Item
        ref={ref}
        className={cn(
            'relative flex cursor-pointer select-none items-center justify-between gap-2 rounded-[6px] min-h-[32px] px-3 py-1.5 text-[13px] leading-[20px] text-[#173342] outline-none transition-colors duration-150 data-[highlighted]:bg-[#e8f6f1] data-[highlighted]:text-[#0b6b5c] data-[selected]:bg-[#edf9f4] data-[selected]:font-medium data-[selected]:text-[#0b6b5c]',
            className
        )}
        {...props}
    >
        <BaseSelect.ItemText>{children}</BaseSelect.ItemText>
        <BaseSelect.ItemIndicator className="text-[#0e9f8a]">
            <Check className="h-3.5 w-3.5" />
        </BaseSelect.ItemIndicator>
    </BaseSelect.Item>
))
SelectItem.displayName = 'SelectItem'

export { Select, SelectTrigger, SelectValue, SelectContent, SelectItem }
