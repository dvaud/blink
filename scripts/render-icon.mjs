// Renders the app icon (design/icon.html) and builds every icon in src-tauri/icons from it: the app icons, the
// Windows and Linux tray icons (icons/tray/, the tile with an open or closed eye, drawn for each size the
// notification area uses), and the monochrome macOS menu bar icons (tray-template*.png, from
// design/menu-bar-icon.html).
//
//   node scripts/render-icon.mjs            # writes src-tauri/icons
//   node scripts/render-icon.mjs --preview  # writes the renders and a contact sheet to target/icon/ only
//
// macOS gets the icon on Apple's grid (an 824 tile with a drop shadow in a 1024 canvas, icon.icns); Windows and
// Linux get the tile drawn larger, without a shadow (the PNGs, icon.ico and the Store logos).
// Needs Playwright (`npm i -g playwright`, or PLAYWRIGHT=/path/to/playwright/index.mjs) and its Chromium.

import { execFileSync, execSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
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
};

// The tray icons: the tile filling the canvas, drawn at each size Windows asks for (16 px at 100 % to 48 px at
// 300 %; src-tauri/src/tray.rs picks one), never resampled.
const traySizes = [16, 20, 24, 32, 40, 48];
const trays = traySizes.flatMap((px) =>
  ["open", "closed"].map((glyph) => [`${glyph}-${px}.png`, `inset=0&shadow=0&px=${px}&glyph=${glyph}`, px]),
);
mkdirSync(join(work, "tray"));

// The menu bar icons: 20 x 22 points at 2x, which the menu bar draws pixel for pixel (see the source).
const menuBar = pathToFileURL(join(root, "design", "menu-bar-icon.html")).href;
const templates = { "tray-template.png": "open", "tray-template-paused.png": "closed" };

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
  for (const [name, params] of Object.entries(renders)) {
    await page.goto(`${source}?${params}`);
    await page.locator("#icon").screenshot({ path: join(work, `${name}.png`), omitBackground: true });
  }
  for (const [file, params] of trays) {
    await page.goto(`${source}?${params}`);
    await page.locator("#icon").screenshot({ path: join(work, "tray", file), omitBackground: true });
  }
  const retina = await browser.newPage({ viewport: { width: 20, height: 22 }, deviceScaleFactor: 2 });
  for (const [file, state] of Object.entries(templates)) {
    await retina.goto(`${menuBar}?state=${state}`);
    await retina.locator("#icon").screenshot({ path: join(work, file), omitBackground: true });
  }
  // A contact sheet: each render large and at the sizes it is seen at, on light and dark.
  const cells = Object.keys(renders)
    .map((name) => {
      const sizes = [256, 128, 64, 32, 16].map((s) => `<img src="${name}.png" width="${s}" height="${s}">`).join("");
      return `<div><b>${name}</b><p style="background:#ececf0">${sizes}</p><p style="background:#1e1e22">${sizes}</p></div>`;
    })
    .join("");
  // The tray icons at their sizes, on a light and a dark taskbar.
  const trayRow = (background) =>
    `<p style="background:${background}">${trays.map(([f, , px]) => `<img src="tray/${f}" width="${px}" height="${px}">`).join("")}</p>`;
  const trayCell = `<div><b>tray</b>${trayRow("#f3f3f3")}${trayRow("#1c1c1c")}</div>`;
  // The menu bar icons at their size, tinted for a light and a dark menu bar, and large.
  const bar = (background, filter) =>
    `<p style="background:${background}">${Object.keys(templates)
      .map((f) => `<img src="${f}" width="20" height="22" style="filter:${filter}">`)
      .join("")}</p>`;
  const large = Object.keys(templates)
    .map((f) => `<img src="${f}" width="160" style="image-rendering:pixelated;background:#fff">`)
    .join("");
  const menuBarCell = `<div><b>menu bar</b>${bar("#ececf0", "none")}${bar("#1e1e22", "invert(1)")}<p>${large}</p></div>`;
  writeFileSync(
    join(work, "sheet.html"),
    `<body style="margin:0;padding:16px;font:13px system-ui"><style>p{display:flex;gap:12px;align-items:center;padding:12px;margin:4px 0 16px}</style>${cells}${trayCell}${menuBarCell}</body>`,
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
mkdirSync(join(icons, "tray"), { recursive: true });
for (const [file] of trays) copyFileSync(join(work, "tray", file), join(icons, "tray", file));
console.log(`  tray/ (${trays.length} files)`);

// Replace only the files the app already has: the generator also writes Android and iOS sets we don't ship.
for (const file of readdirSync(icons)) {
  if (statSync(join(icons, file)).isDirectory()) continue;
  if (file in templates) {
    copyFileSync(join(work, file), join(icons, file));
    console.log(`  ${file}`);
    continue;
  }
  const from =
    file === "icon.icns" ? join(work, "mac", file) : join(work, "full", file);
  copyFileSync(from, join(icons, file));
  console.log(`  ${file}`);
}
