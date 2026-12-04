// Page routing for the Host shell. The Sidebar replaces app.js's header icons, bottom
// status bar, Back buttons and logo-as-Home control, so every view state app.js had needs
// a page here (Req 1.7, 3.9):
//
//   app.js view state                       Route                              Page
//   "home", room not live (host flow)  ->   { nav: "room" }                ->  SetupPage
//     stepper step / Step 1 screen     ->   { nav: "room", step }          ->  SetupPage at that step
//   "home", room live (live room)      ->   { nav: "room" }                ->  RoomPage
//   "history"                          ->   { nav: "history" }             ->  HistoryPage
//   "settings"                         ->   { nav: "settings" }            ->  SettingsPage
//   join dialog (header Join room)     ->   { nav: "join" }                ->  JoinPage
//   AI dialog (app.js plug icon)       ->   { nav: "settings", section: "ai" } -> SettingsPage, AI section
//
// The Room item follows the room: it shows Setup until the room is live and the Room
// screen while it is, as app.js swapped #host-flow and #live-room inside "home".

/** The Sidebar items. "join" is the footer item. */
export type NavId = "room" | "history" | "settings" | "join";
/** The pages the shell can show. */
export type PageId = "setup" | "room" | "history" | "settings" | "join";
/** The Setup_Flow steps (app.js STEPS). */
export type SetupStep = "phone" | "sharing" | "start";
/** The Settings_Page sections (Req 11.1). */
export type SettingsSection = "ai" | "appearance" | "about";

export type Route =
  | { readonly nav: "room"; readonly step?: SetupStep }
  | { readonly nav: "history" }
  | { readonly nav: "settings"; readonly section?: SettingsSection }
  | { readonly nav: "join" };

export const HOME: Route = Object.freeze({ nav: "room" });

/** The page a route shows. Only the Room item depends on whether the room is live. */
export function pageFor(route: Route, live: boolean): PageId {
  if (route.nav === "room") return live ? "room" : "setup";
  return route.nav;
}

export const PAGE_TITLES: Readonly<Record<PageId, string>> = Object.freeze({
  setup: "Host a room",
  room: "Room",
  history: "History",
  settings: "Settings",
  join: "Join a room",
});

/** The sessionStorage key app.js kept its view under. */
export const VIEW_KEY = "ph-view";

/**
 * The route for a stored or legacy view name. app.js stored "home", "settings" or
 * "history"; the shell stores the NavId. Anything else is Home.
 */
export function routeForView(view: string | null | undefined): Route {
  switch (view) {
    case "settings":
    case "history":
    case "join":
      return { nav: view };
    case "ai":
      return { nav: "settings", section: "ai" };
    default:
      return HOME;
  }
}

export interface ViewStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The route to open on start: the last page shown in this window session, like app.js. */
export function readRoute(storage: ViewStorage): Route {
  return routeForView(storage.getItem(VIEW_KEY));
}

export function writeRoute(storage: ViewStorage, route: Route): void {
  storage.setItem(VIEW_KEY, route.nav);
}
