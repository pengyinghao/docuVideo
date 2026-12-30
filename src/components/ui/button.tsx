import * as React from 'react'
import { Button as BaseButton } from '@base-ui/react/button'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] text-[13px] font-medium cursor-pointer select-none outline-none transition-[background-color,border-color,color,box-shadow,transform] duration-150 focus-visible:shadow-[0_0_0_2px_rgba(14,159,138,0.16)] disabled:pointer-events-none disabled:opacity-50 active:scale-[0.98] [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default:
          'bg-[#0e9f8a] text-white shadow-[0_1px_3px_rgba(14,159,138,0.22)] hover:bg-[#0b8573]',
        secondary:
          'bg-[#e2f5ee] text-[#0b6b5c] hover:bg-[#cfece2]',
        outline:
          'border border-[#d5e5de] bg-white text-[#173342] hover:border-[#26b8a0] hover:text-[#0b6b5c]',
        ghost:
          'text-[#46616e] hover:bg-[#eaf6f1] hover:text-[#0b6b5c]',
        destructive:
          'bg-[#feecec] text-[#c93b3b] border border-[#f5cccc] hover:bg-[#fcdada]',
        destructiveSolid:
          'bg-[#dc4c4c] text-white hover:bg-[#c53a3a]',
        pill:
          'rounded-full bg-[#0e9f8a] text-white shadow-[0_1px_4px_rgba(14,159,138,0.22)] hover:bg-[#0b8573]',
        pillOutline:
          'rounded-full border border-[#cde2d8] bg-white text-[#0b6b5c] hover:border-[#26b8a0] hover:bg-[#f2faf7]',
      },
      size: {
        xs: 'h-[28px] rounded-[7px] px-2.5 text-[12px] [&_svg]:size-[14px]',
        sm: 'h-[32px] rounded-[8px] px-3 text-[13px] [&_svg]:size-[15px]',
        default: 'h-[36px] rounded-[8px] px-4 text-[14px] gap-2 [&_svg]:size-[16px]',
        lg: 'h-[40px] rounded-[10px] px-5 text-[15px] font-semibold gap-2 [&_svg]:size-[16px]',
        icon: 'h-[32px] w-[32px] rounded-[8px] p-0 [&_svg]:size-[16px]',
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
