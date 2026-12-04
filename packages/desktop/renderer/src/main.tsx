import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./index.css";

// theme.js has already set the "dark" class from the stored Appearance choice.
// On macOS the window uses the hidden-inset title bar, so the Sidebar leaves room for the
// traffic lights (index.css .platform-mac .shell-inset).
document.documentElement.classList.toggle("platform-mac", /Mac/i.test(navigator.platform || navigator.userAgent));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
