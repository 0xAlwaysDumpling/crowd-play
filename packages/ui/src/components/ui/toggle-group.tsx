import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";

// shadcn ToggleGroup on Base UI, styled as a segmented control: a sunken track with the
// pressed item raised on the panel surface. Sizes follow prototype.html `.seg`: 3px track
// padding, 28px items sized to their label, 13px text.
export function ToggleGroup({ className, ...props }: ToggleGroupPrimitive.Props) {
  return (
    <ToggleGroupPrimitive
      data-slot="toggle-group"
      className={cn("inline-flex items-center gap-0.5 rounded-[9px] bg-sunken p-[3px]", className)}
      {...props}
    />
  );
}

export function ToggleGroupItem({ className, ...props }: TogglePrimitive.Props) {
  return (
    <TogglePrimitive
      data-slot="toggle-group-item"
      className={cn(
        "inline-flex h-7 min-w-0 items-center justify-center gap-1.5 rounded-[7px] px-3 text-[13px] whitespace-nowrap text-muted-foreground outline-none transition-colors",
        "hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:size-4",
        "data-[pressed]:bg-panel data-[pressed]:font-medium data-[pressed]:text-foreground data-[pressed]:shadow-panel",
        // prototype.html `.dark .seg button[aria-pressed=true]`: lifted above the panel in dark.
        "dark:data-[pressed]:bg-[oklch(0.3_0.006_286)]",
        className,
      )}
      {...props}
    />
  );
}

/**
 * The value a single-choice segmented control should switch to, or null for no change.
 * Base UI reports an empty array when the pressed item is pressed again; a segmented
 * control has no "none" state, so that press is ignored.
 */
export function segmentedChange<T extends string>(current: T, next: readonly T[]): T | null {
  const picked = next.find(v => v !== current);
  return picked === undefined ? null : picked;
}

/** Single-choice segmented control (e.g. System / Light / Dark). Always keeps one item pressed. */
export function SegmentedControl<T extends string>({ value, onValueChange, items, className, ariaLabel, disabled }: {
  value: T;
  onValueChange: (value: T) => void;
  items: readonly { value: T; label: ReactNode; disabled?: boolean }[];
  className?: string;
  ariaLabel?: string;
  disabled?: boolean;
}) {
  return (
    <ToggleGroup
      aria-label={ariaLabel}
      value={[value]}
      disabled={disabled}
      onValueChange={next => {
        const picked = segmentedChange(value, next as T[]);
        if (picked !== null) onValueChange(picked);
      }}
      className={className}
    >
      {items.map(item => (
        <ToggleGroupItem key={item.value} value={item.value} disabled={item.disabled}>
          {item.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
