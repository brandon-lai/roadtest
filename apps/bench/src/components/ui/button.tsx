import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

const buttonVariants = cva(
  "group/button relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md border font-extrabold whitespace-nowrap select-none transition-[color,background-color,border-color,box-shadow,transform] duration-[var(--dur-hover)] ease-[var(--ease-out)] motion-safe:not-disabled:active:scale-[0.97] motion-safe:not-disabled:active:duration-[var(--dur-press)] disabled:cursor-not-allowed disabled:opacity-55 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    // Border colour lives only in the variants, so a class string used without merging (a Link styled as a button) can't fight itself.
    variants: {
      variant: {
        // A small guide sign: green panel, white border inset from the edge.
        default:
          "border-transparent bg-sign text-sign-ink shadow-[inset_0_0_0_2px_var(--sign),inset_0_0_0_3px_var(--sign-ink)] hover:bg-sign-hover hover:shadow-[inset_0_0_0_2px_var(--sign-hover),inset_0_0_0_3px_var(--sign-ink)]",
        outline: "border-rule-strong bg-raised text-ink hover:bg-well aria-expanded:bg-well",
        secondary: "border-rule-strong bg-raised text-ink hover:bg-well aria-expanded:bg-well",
        ghost: "border-transparent text-ink hover:bg-well aria-expanded:bg-well",
        destructive: "border-pen/40 bg-raised text-pen hover:bg-pen-well",
        link: "h-auto border-transparent px-0 text-sign underline decoration-1 underline-offset-[0.2em] hover:decoration-2",
        interior:
          "border-interior-line bg-interior-raised text-interior-ink hover:bg-interior-line aria-pressed:border-amber aria-pressed:text-amber",
      },
      size: {
        default: "h-11 px-[18px] text-[0.9375rem]",
        sm: "h-9 px-3 text-sm after:absolute after:-inset-1",
        lg: "h-12 px-6 text-base",
        icon: "size-11",
        "icon-sm": "size-9 after:absolute after:-inset-1",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
