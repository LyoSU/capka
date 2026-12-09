"use client"

import { Button as ButtonPrimitive } from "@base-ui/react/button"

import { buttonVariants, type ButtonVariants } from "@/components/ui/button-variants"
import { Hint } from "@/components/ui/tooltip"

/** One action. `solid` is the screen's single primary; `fill` everything
 *  secondary; `ghost` for quiet actions in rows and bars; `glass` only for a
 *  control floating over content; `danger` only to confirm a deletion. */
function Button({ className, variant, size, ...props }: ButtonPrimitive.Props & ButtonVariants) {
  return <ButtonPrimitive data-slot="button" className={buttonVariants({ variant, size, className })} {...props} />
}

/** An icon-only button. `label` is its accessible name and its hover hint. */
function IconButton({
  label,
  variant = "ghost",
  size = "icon",
  hint = true,
  ...props
}: Omit<ButtonPrimitive.Props, "aria-label"> &
  Omit<ButtonVariants, "size"> & { label: string; size?: "icon" | "icon-dense"; hint?: boolean }) {
  const button = <Button variant={variant} size={size} aria-label={label} {...props} />
  return hint ? <Hint label={label}>{button}</Hint> : button
}

export { Button, IconButton, buttonVariants }
