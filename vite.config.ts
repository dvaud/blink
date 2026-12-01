import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const ui = fileURLToPath(new URL("./ui", import.meta.url));
const page = (name: string) => `${ui}/${name}.html`;

// One HTML entry per Tauri window, so each window loads only what it needs. The overlay windows
// (nudge, break, toast) are framework-free TypeScript; only the settings window uses React.
export default defineConfig({
  root: ui,
  // Keep Vite's and Vitest's caches with the other dependencies, not inside ui/.
  cacheDir: fileURLToPath(new URL("./node_modules/.vite", import.meta.url)),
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
  // Unit tests for the framework-free modules (effects, helpers). Run with `npm test`.
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
