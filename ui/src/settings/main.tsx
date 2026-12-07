import { log } from "../lib/log";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../styles/settings.css";
import "../styles/onboarding.css";
import { api, errorMessage } from "../lib/api";
import { App, closeWhenSaved } from "./App";
import { setupZoom } from "./zoom";

closeWhenSaved();
setupZoom();
// No shortcut is being recorded on a page that has just loaded. If the page was reloaded while
// recording (macOS reloads it when its web process ends), this turns the shortcuts back on.
void api.recordShortcut(false).catch((err) => log.warn(`could not end shortcut recording: ${errorMessage(err)}`));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
