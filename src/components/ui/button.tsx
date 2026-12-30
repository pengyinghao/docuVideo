import * as React from 'react'
import { Button as BaseButton } from '@base-ui/react/button'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[8px] text-sm font-medium cursor-pointer select-none outline-none transition-[background-color,border-color,color,box-shadow,transform] duration-150 focus-visible:shadow-[0_0_0_2px_rgba(14,159,138,0.14)] disabled:pointer-events-none disabled:opacity-50 active:scale-[0.985] [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default:
          'bg-[#0e9f8a] text-white shadow-[0_2px_8px_rgba(14,159,138,0.22)] hover:bg-[#0b8573]',
        secondary:
          'bg-[#ddf3ec] text-[#0b6b5c] hover:bg-[#cdebe1]',
        outline:
          'border border-[#d7e6df] bg-white text-[#173342] hover:border-[#26b8a0] hover:text-[#0b6b5c]',
        ghost:
          'text-[#46616e] hover:bg-[#e8f6f1] hover:text-[#0b6b5c]',
        destructive:
          'bg-[#feecec] text-[#c93b3b] border border-[#f8d0d0] hover:bg-[#fcdada]',
        destructiveSolid:
          'bg-[#dc4c4c] text-white hover:bg-[#c53a3a]',
        pill:
          'rounded-full bg-[#0e9f8a] text-white shadow-[0_2px_10px_rgba(14,159,138,0.22)] hover:bg-[#0b8573]',
        pillOutline:
          'rounded-full border border-[#cde2d8] bg-white text-[#0b6b5c] hover:border-[#26b8a0] hover:bg-[#f2faf7]',
      },
      size: {
        xs: 'h-[36px] rounded-[8px] px-3.5 text-[13px] [&_svg]:size-4',
        sm: 'h-[40px] rounded-[9px] px-4 text-[14px] [&_svg]:size-4',
        default: 'h-[44px] rounded-[10px] px-5 text-[15px] font-medium [&_svg]:size-[18px]',
        lg: 'h-[48px] rounded-[11px] px-6 text-[16px] font-semibold [&_svg]:size-5',
        icon: 'h-[38px] w-[38px] rounded-[10px] p-0 [&_svg]:size-[18px]',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
)

export interface ButtonProps
  extends React.ComponentPropsWithoutRef<typeof BaseButton>,
    VariantProps<typeof buttonVariants> {}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => {
    return (
      <BaseButton
        ref={ref}
        className={cn(buttonVariants({ variant, size, className }))}
        {...props}
      />
    )
  }
)
Button.displayName = 'Button'

export { Button, buttonVariants }
