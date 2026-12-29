import * as React from 'react'
import { Switch as BaseSwitch } from '@base-ui/react/switch'
import { cn } from '@/lib/utils'

export interface SwitchProps extends React.ComponentPropsWithoutRef<typeof BaseSwitch.Root> {}

const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(({ className, ...props }, ref) => (
  <BaseSwitch.Root
    ref={ref}
    className={cn(
      'peer relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent bg-[#cde0d8] p-0.5 outline-none transition-[background-color,box-shadow] duration-200 focus-visible:shadow-[0_0_0_2px_rgba(14,159,138,0.14)] data-[checked]:bg-[#0e9f8a] disabled:cursor-not-allowed disabled:opacity-50',
      className
    )}
    {...props}
  >
    <BaseSwitch.Thumb
      className={cn(
        'pointer-events-none block h-5 w-5 rounded-full bg-white shadow-[0_2px_6px_rgba(23,51,66,0.18)] transition-transform duration-200 data-[checked]:translate-x-5'
      )}
    />
  </BaseSwitch.Root>
))
Switch.displayName = 'Switch'

export { Switch }
