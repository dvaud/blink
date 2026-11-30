import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const ui = fileURLToPath(new URL("./ui", import.meta.url));
const page = (name: string) => `${ui}/${name}.html`;

// One HTML entry per Tauri window, so each window loads only what it needs. The overlay windows
// (nudge, break, toast) are framework-free TypeScript; only the settings window uses React.
export default defineConfig({
  root: ui,
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: {
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        settings: page("settings"),
        nudge: page("nudge"),
        break: page("break"),
        toast: page("toast"),
      },
    },
  },
});
