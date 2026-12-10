"use client"

import * as React from "react"
import { Command as CommandPrimitive } from "cmdk"
import { CheckIcon, SearchIcon } from "lucide-react"

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { menuRow } from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"

function Command({ className, ...props }: React.ComponentProps<typeof CommandPrimitive>) {
  return <CommandPrimitive className={cn("flex size-full flex-col overflow-hidden", className)} {...props} />
}

/** A launcher in the upper third of the window: a search capsule over the list,
 *  no rules between them. */
function CommandDialog({
  title,
  description,
  children,
  className,
  ...props
}: Omit<React.ComponentProps<typeof Dialog>, "children"> & {
  title: string
  description: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <Dialog {...props}>
      <DialogContent showCloseButton={false} className={cn("top-[18%] max-w-[640px] translate-y-0 gap-0 p-2", className)}>
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">{description}</DialogDescription>
        <Command>{children}</Command>
      </DialogContent>
    </Dialog>
  )
}

function CommandInput({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Input>) {
  return (
    <div className="flex h-control shrink-0 items-center gap-2.5 rounded-full bg-fill px-4 focus-within:ring-2 focus-within:ring-ring focus-within:ring-inset">
      <SearchIcon className="size-4.5 shrink-0 text-faint" />
      <CommandPrimitive.Input
        className={cn("h-full w-full bg-transparent text-field outline-none placeholder:text-faint", className)}
        {...props}
      />
    </div>
  )
}

function CommandList({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.List>) {
  return (
    <CommandPrimitive.List
      className={cn("no-scrollbar max-h-[min(60vh,26rem)] scroll-py-2 overflow-y-auto pt-2 outline-none", className)}
      {...props}
    />
  )
}

function CommandEmpty({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return <CommandPrimitive.Empty className={cn("py-10 text-center text-meta text-muted-foreground", className)} {...props} />
}

function CommandGroup({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      className={cn("**:[[cmdk-group-heading]]:px-3 **:[[cmdk-group-heading]]:pt-3 **:[[cmdk-group-heading]]:pb-1 **:[[cmdk-group-heading]]:text-caption **:[[cmdk-group-heading]]:text-faint", className)}
      {...props}
    />
  )
}

function CommandSeparator({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Separator>) {
  return <CommandPrimitive.Separator className={cn("mx-3 my-1.5 h-px bg-border", className)} {...props} />
}

function CommandItem({ className, children, ...props }: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      className={cn(menuRow, "group/command-item data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-[selected=true]:bg-fill [&_svg]:text-muted-foreground", className)}
      {...props}
    >
      {children}
      <CheckIcon className="ml-auto hidden size-4 group-data-[checked=true]/command-item:block" />
    </CommandPrimitive.Item>
  )
}

/** A key cap, the same wherever a key is named. */
function CommandKbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      className={cn("inline-flex h-6.5 min-w-6.5 items-center justify-center rounded-chip border bg-fill px-1.5 font-sans text-caption font-medium text-muted-foreground", className)}
      {...props}
    />
  )
}

function CommandShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span className={cn("ml-auto flex items-center", className)}>
      <CommandKbd {...props} />
    </span>
  )
}

export { Command, CommandDialog, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem, CommandKbd, CommandShortcut, CommandSeparator }
