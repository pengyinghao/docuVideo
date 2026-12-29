import * as React from 'react'
import { cn } from '@/lib/utils'

export function PageBanner({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-5 rounded-[22px] border border-[#d6ebe2] bg-gradient-to-r from-[#e2f5ee] via-[#ebf8f3] to-[#e4f5ef] p-5 shadow-[0_6px_22px_rgba(14,159,138,0.06)]',
        className
      )}
    >
      {children}
    </div>
  )
}
