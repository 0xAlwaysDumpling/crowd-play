// Host renderer root: the shell plus page routing. shell/routes.ts maps every app.js view
// state (home host flow, home live room, history, settings, join dialog, AI dialog) to a
// page; the Sidebar replaces app.js's header icons, status bar, Back buttons and logo-as-Home.
import type { ComponentType } from "react";
import { useAppState } from "@/lib/bridge";
import { useTheme } from "@/lib/useTheme";
import { HistoryPage } from "@/pages/HistoryPage";
import { JoinPage } from "@/pages/JoinPage";
import { RoomPage } from "@/pages/RoomPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { SetupPage } from "@/pages/SetupPage";
import type { PageProps } from "@/pages/types";
import { AppShell } from "@/shell/AppShell";
import { type PageId, pageFor } from "@/shell/routes";
import { StatusBlock } from "@/shell/StatusBlock";
import { useRoute } from "@/shell/useRoute";

const PAGES: Record<PageId, ComponentType<PageProps>> = {
  setup: SetupPage,
  room: RoomPage,
  history: HistoryPage,
  settings: SettingsPage,
  join: JoinPage,
};

export function App() {
  const { state, error, dismissError, call } = useAppState();
  const { dark, setTheme } = useTheme();
  const { route, navigate } = useRoute();
  const live = !!state?.room.active;
  const Page = PAGES[pageFor(route, live)];
  return (
    <AppShell
      current={route.nav}
      live={live}
      dark={dark}
      onNavigate={navigate}
      // Flips between light and dark from whatever is showing, like app.js's theme button.
      onToggleTheme={() => setTheme(dark ? "light" : "dark")}
      renderStatus={(compact) => <StatusBlock state={state} onNavigate={navigate} compact={compact} />}
      error={error}
      onDismissError={dismissError}
    >
      <Page state={state} call={call} route={route} navigate={navigate} />
    </AppShell>
  );
}
