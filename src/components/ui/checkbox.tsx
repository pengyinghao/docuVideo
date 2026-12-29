import * as React from 'react'
import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface CheckboxProps extends React.ComponentPropsWithoutRef<typeof BaseCheckbox.Root> {}

const Checkbox = React.forwardRef<HTMLButtonElement, CheckboxProps>(
  ({ className, ...props }, ref) => (
    <BaseCheckbox.Root
      ref={ref}
      className={cn(
        'peer inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-[#bfd8cd] bg-white outline-none transition-[background-color,border-color,box-shadow] duration-150 hover:border-[#0e9f8a] focus-visible:border-[#0e9f8a] focus-visible:shadow-[0_0_0_2px_rgba(14,159,138,0.12)] data-[checked]:border-[#0e9f8a] data-[checked]:bg-[#0e9f8a] data-[checked]:text-white disabled:cursor-not-allowed disabled:opacity-50',
        className
      )}
      {...props}
    >
      <BaseCheckbox.Indicator className="flex items-center justify-center text-current">
        <Check className="h-3 w-3 stroke-[2.8]" />
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  )
)
Checkbox.displayName = 'Checkbox'

export { Checkbox }
