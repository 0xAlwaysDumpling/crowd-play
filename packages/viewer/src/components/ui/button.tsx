import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { forwardRef } from "react";

import { cn } from "../../lib/utils";

const buttonVariants = cva(
  // [&_svg]:size-4 sizes bare lucide icons at the call sites, which pass no size prop.
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        outline: "border border-input bg-background text-foreground hover:bg-accent",
        secondary: "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost: "text-foreground hover:bg-accent",
        destructive: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
      },
      size: {
        default: "h-9 px-4",
        lg: "h-11 px-8",
        sm: "h-8 px-3 text-xs",
        icon: "size-9 p-0",
        "icon-sm": "size-8 p-0",
        // 44px tap targets for the friends' page (Requirement 17.10).
        touch: "h-11 rounded-xl px-4 text-[15px]",
        "touch-icon": "size-11 rounded-xl p-0 [&_svg]:size-[18px]",
        "touch-sm": "h-11 rounded-xl px-3 text-sm",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

// forwardRef: base-ui composition (e.g. Select.Trigger render={<Button/>})
// passes a ref for anchoring/positioning; without it React drops the ref.
export const Button = forwardRef<HTMLButtonElement, ButtonPrimitive.Props & VariantProps<typeof buttonVariants>>(function Button(
  { className, variant, size, ...props },
  ref,
) {
  return (
    <ButtonPrimitive
      ref={ref}
      // A native <button> defaults to type="submit"; keep "button" as the default
      // before the spread so a caller can still opt into type="submit".
      type="button"
      data-slot="button"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
});

export { buttonVariants };
