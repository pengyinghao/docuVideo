import * as React from 'react'
import { Tabs as BaseTabs } from '@base-ui/react/tabs'
import { cn } from '@/lib/utils'

const Tabs = BaseTabs.Root

const TabsList = React.forwardRef<
  HTMLDivElement,
  React.ComponentPropsWithoutRef<typeof BaseTabs.List>
>(({ className, ...props }, ref) => (
  <BaseTabs.List
    ref={ref}
    className={cn(
      'inline-flex max-w-full flex-wrap items-center gap-[4px] rounded-[10px] bg-[#edf6f2] p-[4px] text-[#5a7280]',
      className
    )}
    {...props}
  />
))
TabsList.displayName = 'TabsList'

const TabsTrigger = React.forwardRef<
  HTMLButtonElement,
  React.ComponentPropsWithoutRef<typeof BaseTabs.Tab>
>(({ className, ...props }, ref) => (
  <BaseTabs.Tab
    ref={ref}
    className={cn(
      'inline-flex h-[36px] cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[7px] px-3.5 text-[13px] font-semibold text-[#5a7280] outline-none transition-[background-color,color,box-shadow] duration-150 hover:text-[#173342] focus-visible:shadow-[0_0_0_2px_rgba(14,159,138,0.16)] aria-[selected=true]:bg-white aria-[selected=true]:text-[#0b6b5c] aria-[selected=true]:shadow-[0_1px_3px_rgba(23,51,66,0.08)] [&_svg]:size-[15px] [&_svg]:shrink-0',
      className
    )}
    {...props}
  />
))
TabsTrigger.displayName = 'TabsTrigger'

const TabsContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentPropsWithoutRef<typeof BaseTabs.Panel>
>(({ className, ...props }, ref) => (
  <BaseTabs.Panel
    ref={ref}
    className={cn('outline-none', className)}
    {...props}
  />
))
TabsContent.displayName = 'TabsContent'

export { Tabs, TabsList, TabsTrigger, TabsContent }
