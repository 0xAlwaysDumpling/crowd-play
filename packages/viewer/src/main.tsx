import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { followSystemTheme } from "@phone-harness/ui/lib/system-theme";
import { App } from "./App";
import "./index.css";

// The shared tokens switch on a "dark" class; the friend page has no theme toggle,
// so it follows the OS preference.
followSystemTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
