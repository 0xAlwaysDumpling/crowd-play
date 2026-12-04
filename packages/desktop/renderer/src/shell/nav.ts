import { HistoryIcon, LogIn, type LucideIcon, SlidersHorizontal, Smartphone } from "lucide-react";
import type { NavId, Route } from "./routes";

export interface NavItem {
  readonly id: NavId;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly route: Route;
}

/** The Sidebar's main navigation, in order (Req 3.1). */
export const MAIN_NAV: readonly NavItem[] = [
  { id: "room", label: "Room", icon: Smartphone, route: { nav: "room" } },
  { id: "history", label: "History", icon: HistoryIcon, route: { nav: "history" } },
  { id: "settings", label: "Settings", icon: SlidersHorizontal, route: { nav: "settings" } },
];

/** The Sidebar footer item (Req 3.3). */
export const JOIN_NAV: NavItem = { id: "join", label: "Join a room", icon: LogIn, route: { nav: "join" } };
