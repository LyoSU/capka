"use client"

import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"

import { cn } from "@/lib/utils"

/** Pick one of 2–4 options: full-width rows, the chosen one solid ink. An
 *  optional dot colours an option (a branch, a state); `hint` adds a line. */
function Choice<K extends string>({
  value,
  onChange,
  options,
  label,
  disabled,
  className,
}: {
  value: K | null
  onChange: (key: K) => void
  options: { key: K; label: string; hint?: string; dot?: string }[]
  /** Accessible name: the question the options answer. */
  label: string
  disabled?: boolean
  className?: string
}) {
  return (
    <RadioGroup
      aria-label={label}
      value={value}
      onValueChange={(v) => onChange(v as K)}
      disabled={disabled}
      className={cn("flex flex-col gap-1.5", className)}
    >
      {options.map((o) => (
        <Radio.Root
          key={o.key}
          value={o.key}
          nativeButton
          render={<button type="button" />}
          className="press group flex min-h-control w-full cursor-pointer items-center gap-3 rounded-tile bg-fill px-4 py-2.5 text-left text-ui font-medium transition-colors not-data-checked:hover:bg-fill-strong not-data-checked:active:bg-fill-strong data-checked:bg-primary data-checked:text-primary-foreground data-disabled:pointer-events-none data-disabled:opacity-50"
        >
          {o.dot && <span aria-hidden className="size-2.5 shrink-0 rounded-full group-data-checked:bg-current!" style={{ background: o.dot }} />}
          <span className="min-w-0 flex-1">
            <span className="block">{o.label}</span>
            {o.hint && <span className="block text-meta font-normal opacity-75">{o.hint}</span>}
          </span>
        </Radio.Root>
      ))}
    </RadioGroup>
  )
}

export { Choice }
