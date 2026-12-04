import { describe, expect, it } from "vitest";
import { cn } from "./utils";

// These assertions pin the behaviour the ui components rely on. Joining the class
// strings with a space, the way the viewer used to, would fail every conflict case below.
describe("cn", () => {
  it("lets a later conflicting Tailwind utility win", () => {
    expect(cn("px-2", "px-4")).toBe("px-4");
    expect(cn("h-9", "h-11")).toBe("h-11");
  });

  it("drops falsy and conditional inputs", () => {
    expect(cn("a", false && "b", undefined, null, "")).toBe("a");
  });

  it("flattens clsx array and object forms", () => {
    expect(cn(["a", "b"], { c: true, d: false })).toBe("a b c");
  });

  it("keeps non-conflicting utilities in order", () => {
    expect(cn("inline-flex h-9 shrink-0 items-center", "whitespace-nowrap px-4")).toBe("inline-flex h-9 shrink-0 items-center whitespace-nowrap px-4");
  });

  it("overrides only the conflicting part of a component base class", () => {
    expect(cn("bg-primary text-primary-foreground", "bg-accent")).toBe("text-primary-foreground bg-accent");
  });
});
