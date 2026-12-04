import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils";

// shadcn Badge. `live` and `done` are the only variants that use the brand green, through
// the live/done utilities in theme.css.
const badgeVariants = cva(
  "inline-flex h-[22px] w-fit shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap [&_svg]:size-3",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground",
        secondary: "bg-sunken text-muted-foreground",
        outline: "border border-border text-foreground",
        success: "bg-success/13 text-success",
        attention: "bg-attention/14 text-attention",
        error: "bg-error/12 text-error",
        live: "bg-live-soft text-foreground before:size-1.5 before:rounded-full before:bg-live before:content-['']",
        done: "bg-done-soft text-foreground",
      },
    },
    defaultVariants: { variant: "secondary" },
  },
);

export function Badge({ className, variant, ...props }: ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { badgeVariants };
