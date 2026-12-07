// Renders the app icon (design/icon.html) and builds every icon in src-tauri/icons from it, except the
// monochrome macOS menu bar icons (tray-template*.png), which are drawn separately.
//
//   node scripts/render-icon.mjs            # writes src-tauri/icons
//   node scripts/render-icon.mjs --preview  # writes the renders and a contact sheet to target/icon/ only
//
// macOS gets the icon on Apple's grid (an 824 tile with a drop shadow in a 1024 canvas, icon.icns); Windows and
// Linux get the tile drawn larger, without a shadow (the PNGs, icon.ico, the Store logos and the tray icon).
// Needs Playwright (`npm i -g playwright`, or PLAYWRIGHT=/path/to/playwright/index.mjs) and its Chromium.

import { execFileSync, execSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const preview = process.argv.includes("--preview");
const work = join(root, "target", "icon");
const icons = join(root, "src-tauri", "icons");

const playwrightPath =
  process.env.PLAYWRIGHT ?? join(execSync("npm root -g").toString().trim(), "playwright", "index.mjs");
const { chromium } = await import(playwrightPath);

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

const source = pathToFileURL(join(root, "design", "icon.html")).href;
const renders = {
  mac: "inset=100", // Apple's icon grid
  full: "inset=40&shadow=0", // Windows and Linux
  tray: "inset=8&shadow=0", // the Windows tray: as large as it can be at 16 px
};

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
  for (const [name, params] of Object.entries(renders)) {
    await page.goto(`${source}?${params}`);
    await page.locator("#icon").screenshot({ path: join(work, `${name}.png`), omitBackground: true });
  }
  // A contact sheet: each render large and at the sizes it is seen at, on light and dark.
  const cells = Object.keys(renders)
    .map((name) => {
      const sizes = [256, 128, 64, 32, 16].map((s) => `<img src="${name}.png" width="${s}" height="${s}">`).join("");
      return `<div><b>${name}</b><p style="background:#ececf0">${sizes}</p><p style="background:#1e1e22">${sizes}</p></div>`;
    })
    .join("");
  writeFileSync(
    join(work, "sheet.html"),
    `<body style="margin:0;padding:16px;font:13px system-ui"><style>p{display:flex;gap:12px;align-items:center;padding:12px;margin:4px 0 16px}</style>${cells}</body>`,
  );
  await page.setViewportSize({ width: 860, height: 600 });
  await page.goto(pathToFileURL(join(work, "sheet.html")).href, { waitUntil: "load" });
  await page.screenshot({ path: join(work, "sheet.png"), fullPage: true });
} finally {
  await browser.close();
}
console.log(`Renders and contact sheet in ${work}`);
if (preview) process.exit(0);

const tauriIcon = (input, out, ...args) =>
  execFileSync("npx", ["tauri", "icon", input, "-o", out, ...args], { cwd: root, stdio: "ignore" });
tauriIcon(join(work, "mac.png"), join(work, "mac"));
tauriIcon(join(work, "full.png"), join(work, "full"));
tauriIcon(join(work, "tray.png"), join(work, "tray"), "-p", "64");

// Replace only the files the app already has: the generator also writes Android and iOS sets we don't ship.
for (const file of readdirSync(icons)) {
  if (file.startsWith("tray-template")) continue;
  const from =
    file === "icon.icns" ? join(work, "mac", file) : file === "tray.png" ? join(work, "tray", "64x64.png") : join(work, "full", file);
  copyFileSync(from, join(icons, file));
  console.log(`  ${file}`);
}
