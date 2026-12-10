"use client"

import { NumberField as NumberFieldPrimitive } from "@base-ui/react/number-field"
import { MinusIcon, PlusIcon } from "lucide-react"
import { useTranslations } from "next-intl"

import { buttonVariants } from "@/components/ui/button-variants"
import { field } from "@/components/ui/input"
import { cn } from "@/lib/utils"

/** A number with − / + steppers. Replaces `type=number`, whose spinner is tiny
 *  and whose formatting ignores the locale. */
function NumberField({
  className,
  "aria-label": ariaLabel,
  id,
  placeholder,
  ...props
}: NumberFieldPrimitive.Root.Props & { "aria-label"?: string; placeholder?: string }) {
  const tc = useTranslations("common")
  const step = buttonVariants({ variant: "ghost", size: "icon-dense" })
  return (
    <NumberFieldPrimitive.Root data-slot="number-field" className={cn("w-40", className)} {...props}>
      <NumberFieldPrimitive.Group className={cn(field, "flex h-control items-center gap-1 px-1 focus-within:ring-2 focus-within:ring-ring")}>
        <NumberFieldPrimitive.Decrement aria-label={tc("decrease")} className={step}>
          <MinusIcon />
        </NumberFieldPrimitive.Decrement>
        <NumberFieldPrimitive.Input
          id={id}
          aria-label={ariaLabel}
          placeholder={placeholder}
          className="h-full min-w-0 flex-1 bg-transparent text-center text-field tabular-nums outline-none placeholder:text-faint"
        />
        <NumberFieldPrimitive.Increment aria-label={tc("increase")} className={step}>
          <PlusIcon />
        </NumberFieldPrimitive.Increment>
      </NumberFieldPrimitive.Group>
    </NumberFieldPrimitive.Root>
  )
}

export { NumberField }
