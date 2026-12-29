import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap transition-[background-color,color,border-color] duration-150',
  {
    variants: {
      variant: {
        default: 'bg-[#ddf3ec] text-[#0b6b5c]',
        solid: 'bg-[#0e9f8a] text-white',
        info: 'bg-[#e8f2ff] text-[#2670d8]',
        warning: 'bg-[#fef4db] text-[#b87b14]',
        danger: 'bg-[#fdecec] text-[#cc3d3d]',
        neutral: 'bg-[#eef4f1] text-[#5a7280]',
        dark: 'bg-[#173342]/80 text-white backdrop-blur-sm',
        outline: 'border border-[#cde2d8] bg-white text-[#46616e]',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
)

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />
}

export { Badge, badgeVariants }
