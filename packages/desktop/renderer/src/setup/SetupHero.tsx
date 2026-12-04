// The heading at the top of each step's task column (prototype.html `.hero`).
import type { ReactNode } from "react";

export function SetupHero({ title, children }: { readonly title: string; readonly children?: ReactNode }) {
  return (
    <div className="setup-hero">
      <h2>{title}</h2>
      {children ? <p className="m-0 text-muted-foreground">{children}</p> : null}
    </div>
  );
}
