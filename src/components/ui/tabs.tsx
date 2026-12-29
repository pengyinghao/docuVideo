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
      'inline-flex items-center gap-1 rounded-[8px] bg-[#eef7f3] p-0.5 text-[#5a7280]',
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
      'inline-flex h-7 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[6px] px-3 text-sm font-medium text-[#5a7280] outline-none transition-[background-color,color,box-shadow] duration-150 hover:text-[#173342] focus-visible:shadow-[0_0_0_2px_rgba(14,159,138,0.12)] aria-[selected=true]:bg-white aria-[selected=true]:text-[#0b6b5c] aria-[selected=true]:shadow-[0_1px_4px_rgba(23,51,66,0.08)]',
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
