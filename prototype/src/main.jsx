import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.jsx";
import { FloatingBallWindow } from "./features/floating-ball/FloatingBallWindow.jsx";
import { applyThemePreference, readThemePreference, subscribeThemePreference } from "./lib/themePreference.js";
import "./styles.css";

applyThemePreference(readThemePreference());
subscribeThemePreference();

const isFloatingBallWindow = new URLSearchParams(window.location.search).get("window") === "floating-ball"
  || window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label === "floating-ball";

if (isFloatingBallWindow) {
  document.documentElement.dataset.window = "floating-ball";
  window.addEventListener("contextmenu", (event) => {
    event.preventDefault();
  }, { capture: true });
}

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    {isFloatingBallWindow ? <FloatingBallWindow /> : <App />}
  </React.StrictMode>,
);
