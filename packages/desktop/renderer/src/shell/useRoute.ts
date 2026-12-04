import { useCallback, useState } from "react";
import { type Route, readRoute, writeRoute } from "./routes";

/** The current route, restored from and saved to sessionStorage as app.js did with its view. */
export function useRoute() {
  const [route, setRoute] = useState<Route>(() => readRoute(sessionStorage));
  const navigate = useCallback((next: Route) => {
    writeRoute(sessionStorage, next);
    setRoute(next);
  }, []);
  return { route, navigate };
}
