#!/usr/bin/env node
// Renders the settings window in headless Chromium with a stand-in for the Rust side, takes a
// screenshot of each state worth looking at, and runs an accessibility audit (axe-core) on each.
// It also checks that every control has an explicit tabindex: macOS's WebKit leaves buttons,
// switches and the like out of the Tab order otherwise (unless "Keyboard navigation" is on).
// For checking the settings window's look and accessibility without a Mac or Windows build.
//
//   npm run build && node scripts/settings-preview.mjs        # results in target/settings-preview/
//   node scripts/settings-preview.mjs 1/3                     # a part of the states, to run all parts side by side; the
//                                                             # welcome tour is all in the first (see `part`)
//
// The pages are served under the app's content security policy; anything it blocks is an error here.
//
// Chromium is not WebKit: what only macOS's WebKit does (Tab skipping buttons unless keyboard
// navigation is on, for instance) can't be seen here. Needs Playwright (`npm i -g playwright`,
// or PLAYWRIGHT=/path/to/playwright/index.mjs) and its Chromium.

import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { execSync } from "node:child_process";

const root = resolve(import.meta.dirname, "..");
const dist = join(root, "dist");
// Some states by name (`node scripts/settings-preview.mjs light-page-general`), a part of them, or all.
const part = /^(\d+)\/(\d+)$/.exec(process.argv[2] ?? "");
if (part && !(Number(part[1]) >= 1 && Number(part[1]) <= Number(part[2]))) {
  console.error(`There is no part ${process.argv[2]}: use 1/n to n/n.`);
  process.exit(2);
}
const out = join(root, "target", "settings-preview");
await mkdir(out, { recursive: true });
// The settings window uses the system font, which Linux renders as DejaVu Sans. For pictures that look
// like a Mac (the README's), UI_FONT=/path/to/font.woff2 stands in for it: Inter is the closest open
// look-alike of SF Pro (`npm pack @fontsource-variable/inter`, files/inter-latin-opsz-normal.woff2).
const uiFont = process.env.UI_FONT && (await readFile(process.env.UI_FONT)).toString("base64");

const require = createRequire(import.meta.url);
const axeSource = await readFile(require.resolve("axe-core/axe.min.js"), "utf8");
const playwrightPath =
  process.env.PLAYWRIGHT ?? join(execSync("npm root -g").toString().trim(), "playwright", "index.mjs");
const { chromium } = await import(playwrightPath);

const policy = JSON.parse(await readFile(join(root, "src-tauri", "tauri.conf.json"), "utf8")).app.security.csp;
/** What the settings window may ask of Tauri, as `window|close`: the app refuses the rest, so the stand-in does too. */
const allowed = JSON.parse(await readFile(join(root, "src-tauri", "capabilities", "settings.json"), "utf8")).permissions.map((p) =>
  p.replace(/^core:(\w+):allow-/, "$1|").replaceAll("-", "_"),
);
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".mp3": "audio/mpeg" };
const server = createServer(async (req, res) => {
  const path = join(dist, decodeURIComponent(new URL(req.url, "http://x").pathname));
  try {
    const body = await readFile(path);
    res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream", "content-security-policy": policy });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${server.address().port}`;

const DAY = 86_400_000;
const settings = {
  version: 2,
  style: "full",
  blink: { enabled: true, intervalSecs: 300, durationSecs: 3 },
  shortBreak: { enabled: true, intervalSecs: 1200, durationSecs: 20 },
  longBreak: { enabled: true, intervalSecs: 3600, durationSecs: 300 },
  preBreakWarningSecs: 10,
  snoozeSecs: 300,
  minimiseOnSecondSnooze: true,
  strictMode: false,
  breakEndSound: true,
  powerSaving: false,
  breakEndChime: "kalimba",
  smartPause: { idleEnabled: true, idleThresholdSecs: 120, fullscreen: "minimal", calls: "minimal" },
  excludedApps: [],
  workHours: { enabled: false, days: ["mon", "tue", "wed", "thu", "fri"], startMinute: 540, endMinute: 1080 },
  launchAtLogin: false,
  shortcuts: {
    takeBreak: "CmdOrCtrl+Alt+Shift+B",
    togglePause: "CmdOrCtrl+Alt+Shift+P",
    skipBreak: "CmdOrCtrl+Alt+Shift+S",
    snoozeBreak: "CmdOrCtrl+Alt+Shift+N",
  },
  autoUpdate: true,
  menuBarIcon: true,
  menuBarTimer: true,
};

/** Made-up stats go back this many weeks before the last seven days. */
const EARLIER_WEEKS = 3;

/** Seven days, `weeksBack` weeks before the last seven. */
function history(busy, weeksBack = 0) {
  const today = new Date();
  return Array.from({ length: 7 }, (_, i) => {
    const date = new Date(today.getTime() - (6 - i + 7 * weeksBack) * DAY).toISOString().slice(0, 10);
    const h = busy ? [5.5, 7.2, 3.1, 0, 6.4, 8.1, 2.3][(i + weeksBack * 3) % 7] * (1 - 0.15 * weeksBack) : 0;
    return {
      date,
      stats: {
        blinkNudges: Math.round(h * 11),
        breaksCompleted: Math.round(h * 2.4),
        breaksWorkedThrough: Math.round(h * 0.6),
        breaksSkipped: Math.round(h * 0.4),
        breaksSnoozed: Math.round(h * 0.3),
        activeMs: h * 3_600_000,
      },
    };
  });
}

function overview(patch = {}) {
  return {
    status: {
      state: "working",
      heldBy: null,
      outlasted: null,
      pausedUntil: null,
      current: null,
      nextBreak: { kind: "short", inMs: 754_000 },
      nextBlinkInMs: 132_000,
      hoursBegin: null,
      minimisedBySnooze: false,
      ...patch.status,
    },
    signals: { idleMs: 2_000, fullscreen: false, fullscreenOpen: false, inCall: false, excludedApp: false, ...patch.signals },
    fullscreenElsewhere: patch.fullscreenElsewhere ?? false,
    excludedApp: patch.excludedApp ?? null,
    history: history(patch.busy ?? true),
    // The oldest day of the made-up weeks; nothing before the first run.
    firstDay: (patch.busy ?? true) ? history(true, EARLIER_WEEKS)[0].date : null,
    platform: patch.platform ?? "macos",
    version: "0.1.0",
    shortcutProblems: patch.shortcutProblems ?? [],
    update: patch.update ?? { state: "upToDate", checkedAt: Date.now() - 3_600_000 },
    welcome: patch.welcome ?? false,
  };
}

/** Opens a page from the sidebar, then does `act` there (if given). */
function on(pageId, act) {
  return async (page) => {
    await page.locator(`.sidebar [data-page="${pageId}"]`).click();
    await page.waitForTimeout(150);
    return act ? act(page) : [];
  };
}

/**
 * The sidebar: the arrow keys, Home and End step through the pages and take the keyboard along;
 * the page shown is the current one and names the main region.
 */
async function sidebarKeys(page) {
  const failures = [];
  const title = () => page.locator("#page-title").textContent();
  const current = () => page.locator(".sidebar [aria-current=page]").textContent();
  await page.locator('.sidebar [data-page="overview"]').focus();
  await page.keyboard.press("ArrowDown");
  if ((await title()) !== "Reminders" || (await current()) !== "Reminders") failures.push(`Arrow Down from Overview shows "${await title()}"`);
  if (!(await page.locator('.sidebar [data-page="reminders"]').evaluate((el) => el === document.activeElement))) failures.push("the keyboard didn't follow to Reminders");
  await page.keyboard.press("End");
  if ((await title()) !== "Advanced") failures.push(`End shows "${await title()}"`);
  await page.keyboard.press("ArrowDown");
  if ((await title()) !== "Advanced") failures.push("Arrow Down went past the last page");
  await page.keyboard.press("Home");
  if ((await title()) !== "Overview") failures.push(`Home shows "${await title()}"`);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  if ((await page.getByRole("main").getAttribute("aria-labelledby")) !== "page-title" || (await title()) !== "Work hours") failures.push("the main region isn't named by the page shown");
  return failures;
}

/** A note about held reminders leads to the setting that decides it, with the keyboard on its choice. */
async function followNote(page) {
  await page.locator(".status .note").getByRole("button", { name: "Open Smart pause" }).click();
  await page.waitForTimeout(150);
  const group = page.getByRole("group", { name: "Reminders in fullscreen apps" });
  if ((await group.count()) !== 1) return ["the note's link didn't open the page with “Reminders in fullscreen apps”"];
  const onChoice = await group.getByRole("button", { pressed: true }).evaluate((el) => el === document.activeElement);
  return onChoice ? [] : ["the note's link didn't take the keyboard to the setting"];
}

/**
 * A fullscreen app on a display the user is not working on: the status says what reminders do (they
 * are drawn differently on that display, or wait), and the detection names it.
 */
function elsewhere(says) {
  return async (page) => {
    const failures = [];
    const note = await page.locator(".status .note").textContent();
    if (!note?.includes(says)) failures.push(`the status card says ${JSON.stringify(note)}, not “${says}”`);
    failures.push(...(await followNote(page)));
    await page.locator('.sidebar [data-page="advanced"]').click();
    await page.waitForTimeout(150);
    const reading = await page.locator(".signals").textContent();
    if (!reading?.includes("other display")) failures.push(`the detection doesn't name the other display: ${JSON.stringify(reading)}`);
    return failures;
  };
}

/** The apps the made-up desktop has open (`open_apps`), as on a Mac. */
const OPEN_APPS = [
  { id: "com.apple.iWork.Keynote", name: "Keynote" },
  { id: "com.apple.Safari", name: "Safari" },
  { id: "org.videolan.vlc", name: "VLC" },
];
const KEYNOTE = OPEN_APPS[0];
/** Blink paused because Keynote, which is excluded, is open. */
const pausedByApp = { status: { state: "excluded", heldBy: "excludedApp", nextBreak: null, nextBlinkInMs: null }, signals: { excludedApp: true }, excludedApp: "Keynote" };

/**
 * Apps that pause Blink: none to begin with; one is added by choosing it from the open apps, is then
 * listed and no longer offered, and is taken off again with its Remove button.
 */
async function excludeApp(page) {
  const failures = [];
  const group = page.getByRole("region", { name: "Pause while these apps are open" });
  const picker = group.getByRole("combobox", { name: "Add an app" });
  const offered = () => picker.locator("option:not([disabled])").allTextContents();
  const saved = () => page.evaluate(() => window.__saved.excludedApps);
  if (await group.getByRole("button", { name: /^Remove/ }).count()) failures.push("an app is excluded before any was added");
  await page.waitForFunction(() => document.querySelectorAll(".group select option:not([disabled])").length > 0, { timeout: 3000 }).catch(() => {});
  if ((await offered()).join() !== "Keynote,Safari,VLC") failures.push(`the open apps offered are ${JSON.stringify(await offered())}`);
  await picker.selectOption({ label: "VLC" });
  await page.waitForTimeout(300);
  if (JSON.stringify(await saved()) !== JSON.stringify([{ id: "org.videolan.vlc", name: "VLC" }])) failures.push(`choosing VLC saved ${JSON.stringify(await saved())}`);
  if ((await offered()).includes("VLC")) failures.push("an excluded app is still offered");
  if ((await picker.inputValue()) !== "") failures.push("the picker did not go back to its prompt");
  await picker.selectOption({ label: "Keynote" });
  await page.waitForTimeout(300);
  if ((await saved()).map((a) => a.name).join() !== "VLC,Keynote") failures.push(`after two apps the list is ${JSON.stringify(await saved())}`);
  await group.getByRole("button", { name: "Remove VLC" }).click();
  await page.waitForTimeout(300);
  if ((await saved()).map((a) => a.name).join() !== "Keynote") failures.push(`removing VLC left ${JSON.stringify(await saved())}`);
  if (!(await offered()).includes("VLC")) failures.push("an app taken off the list is not offered again");
  if (!(await picker.evaluate((el) => el === document.activeElement))) failures.push("removing an app lost the keyboard's place");
  return failures;
}

/** The note under "Paused while Keynote is open" leads to the list the app is on. */
async function followExcludedNote(page) {
  const failures = [];
  const headline = await page.locator(".status .headline").textContent();
  if (headline !== "Paused while Keynote is open") failures.push(`the headline says ${JSON.stringify(headline)}`);
  const state = await page.locator(".brand .state").textContent();
  if (state !== "Paused by an app") failures.push(`the sidebar says ${JSON.stringify(state)}`);
  await page.locator(".status .note").getByRole("button", { name: "Open Smart pause" }).click();
  await page.waitForTimeout(150);
  if ((await page.getByRole("button", { name: "Remove Keynote" }).count()) !== 1) failures.push("the note's link didn't open the page with the excluded apps");
  return failures;
}

/** The sidebar marks the pages that need a look: an update that is ready, a shortcut another app has. */
function badge(pageId, text) {
  return async (page) => {
    const found = await page.locator(`.sidebar [data-page="${pageId}"] .badge`).textContent().catch(() => null);
    return found === text ? [] : [`the sidebar's ${pageId} badge says ${JSON.stringify(found)}, not "${text}"`];
  };
}

/**
 * Enters 0 as the eye break interval (rejected) and at once turns eye breaks off (same row): the
 * switch must apply without the rejected value. Then the mistake is made again, reported, put
 * aside with OK, made once more, and must be reported again.
 */
async function rejectThenSwitch(page) {
  const failures = [];
  const alert = () => page.locator("footer [role=alert]").textContent();
  const input = page.getByRole("spinbutton", { name: "Eye breaks: every how many minutes" });
  await input.fill("0");
  // Moving to the switch commits the number (rejected); Space then turns eye breaks off.
  await page.getByRole("switch", { name: "Eye breaks" }).focus();
  await page.keyboard.press("Space");
  await page.waitForTimeout(300);
  const saved = await page.evaluate(() => window.__saved);
  if (saved.shortBreak.enabled !== false || saved.shortBreak.intervalSecs !== 1200) {
    failures.push(`after a rejected interval, the switch saved ${JSON.stringify(saved.shortBreak)}`);
  }
  await page.getByRole("switch", { name: "Eye breaks" }).press("Space");
  for (const time of ["first", "second"]) {
    await input.fill("0");
    await input.press("Enter");
    await page.waitForTimeout(300);
    if (!(await alert())?.includes("Eye break")) failures.push(`the ${time} rejected interval was not reported`);
    if (time === "first") {
      await page.getByRole("button", { name: "OK" }).click();
      // The field keeps its reason once the notice is put away.
      const described = await input.evaluate((el) =>
        (el.getAttribute("aria-describedby") ?? "")
          .split(" ")
          .map((id) => document.getElementById(id)?.textContent ?? "")
          .join(" "),
      );
      if (!described.includes("Eye break interval")) failures.push(`after OK, the marked field is described only as "${described}"`);
    }
  }
  return failures;
}

/** Records a new shortcut: it must be saved only once recording has ended (see ShortcutInput). */
async function recordShortcut(page) {
  const failures = [];
  await page.getByRole("button", { name: /^Take a break shortcut/ }).click();
  await page.keyboard.press("Meta+Alt+Shift+K");
  await page.waitForTimeout(300);
  const calls = await page.evaluate(() => window.__invoked);
  // The page also ends recording when it loads: look only after recording started.
  const start = calls.findIndex((c) => c.cmd === "record_shortcut" && c.args.active === true);
  const end = calls.findIndex((c, i) => i > start && c.cmd === "record_shortcut" && c.args.active === false);
  const save = calls.findIndex((c, i) => i > start && c.cmd === "save_settings");
  if (start === -1 || save === -1 || end === -1 || end > save) failures.push(`recording must end before the save: ${calls.map((c) => c.cmd).join(", ")}`);
  const saved = await page.evaluate(() => window.__saved);
  if (saved.shortcuts.takeBreak !== "CmdOrCtrl+Alt+Shift+K") failures.push(`saved shortcut ${saved.shortcuts.takeBreak}`);
  return failures;
}

/** While new keys are recorded, the field says how to remove or keep the shortcut; it says so nowhere else. */
async function recordingPrompt(page) {
  const field = page.getByRole("button", { name: /^Skip break shortcut/ });
  if ((await page.locator("main").textContent())?.includes("Esc cancels")) return ["the recording keys are explained before anything is recorded"];
  await field.click();
  await page.waitForTimeout(150);
  const text = await field.textContent();
  return text?.includes("Delete removes it, Esc cancels") ? [] : [`while recording, the field says ${JSON.stringify(text)}`];
}

/**
 * A negative warning time must be rejected with the allowed range, not taken as 0 (which turns
 * the warning off). A number typed without Return must be saved before the window closes.
 */
async function negativeThenClose(page) {
  const failures = [];
  const warning = page.getByRole("spinbutton", { name: "Warning before a break, in seconds" });
  await warning.fill("-5");
  await warning.press("Enter");
  await page.waitForTimeout(300);
  if ((await page.evaluate(() => window.__saved.preBreakWarningSecs)) !== 10) failures.push("a negative warning time was saved");
  if (!(await page.locator("footer [role=alert]").textContent())?.includes("The warning before a break")) failures.push("a negative warning time was not reported");
  await warning.fill("15");
  await page.evaluate(() => window.__emit("tauri://close-requested"));
  await page.waitForTimeout(300);
  const calls = await page.evaluate(() => window.__invoked.map((c) => c.cmd));
  const destroyed = calls.indexOf("plugin:window|destroy");
  const saved = calls.lastIndexOf("save_settings");
  if (destroyed === -1) failures.push("the window was not closed");
  if ((await page.evaluate(() => window.__saved.preBreakWarningSecs)) !== 15 || saved > destroyed) failures.push("a number typed without Return was not saved before the window closed");
  return failures;
}

/** With "Increase contrast" and "Reduce motion" on: hints as dark as the text, no animation. */
async function contrastAndMotion(page) {
  const failures = [];
  const found = await page.evaluate(() => {
    const css = getComputedStyle(document.documentElement);
    const ob = document.querySelector(".ob-root");
    const obCss = ob ? getComputedStyle(ob) : null;
    return {
      soft: css.getPropertyValue("--ink-soft").trim(),
      ink: css.getPropertyValue("--ink").trim(),
      obSoft: obCss ? obCss.getPropertyValue("--ink-soft").trim() : null,
      obInk: obCss ? obCss.getPropertyValue("--ink").trim() : null,
      motion: getComputedStyle(document.querySelector(".toggle .switch")).transitionDuration,
    };
  });
  if (found.soft !== found.ink) failures.push(`increased contrast: hint colour ${found.soft}, text ${found.ink}`);
  if (found.obSoft !== null && found.obSoft !== found.obInk) failures.push(`increased contrast (onboarding): hint colour ${found.obSoft}, text ${found.obInk}`);
  if (found.motion.split(",").some((d) => parseFloat(d) > 0.001)) failures.push(`reduced motion: switch transition ${found.motion}`);
  return failures;
}

/** A break in strict mode can't be ended or paused: nothing of the kind is offered, and the card says why. */
async function strictBreak(page) {
  const failures = [];
  const status = page.getByRole("region", { name: "Status" });
  if (await status.getByRole("button").count()) failures.push("a strict break has buttons");
  if (await status.getByRole("combobox").count()) failures.push("Pause is offered during a strict break");
  if (!(await status.textContent())?.includes("Strict mode")) failures.push("the status card doesn't say why a strict break can't be ended");
  return failures;
}

/** What the page asked the app to do, in order: only the commands named. */
const asked = (page, ...commands) => page.evaluate((names) => window.__invoked.filter((c) => names.includes(c.cmd)).map((c) => `${c.cmd}${c.args && Object.keys(c.args).length ? ` ${Object.values(c.args).join()}` : ""}`), commands);

/** The lengths of a pause are the tray menu's; choosing one pauses at once and the menu goes back to "Pause". */
async function pauseMenu(page) {
  const failures = [];
  const menu = page.getByRole("combobox", { name: "Pause" });
  for (const label of ["For 30 minutes", "For 1 hour", "Until tomorrow", "Until I resume"]) {
    await menu.selectOption({ label });
    await page.waitForTimeout(100);
    if ((await menu.inputValue()) !== "") failures.push(`after “${label}”, the menu doesn't say Pause`);
  }
  const calls = (await asked(page, "pause", "pause_until_tomorrow")).join(" | ");
  if (calls !== "pause 30 | pause 60 | pause_until_tomorrow | pause ") failures.push(`the pauses asked for: ${calls}`);
  return failures;
}

/** While a break is on (or its warning shows) the card offers what the tray does: snooze and skip. */
function endBreak(phase) {
  return async (page) => {
    const failures = [];
    const status = page.getByRole("region", { name: "Status" });
    const names = (await status.getByRole("button").allTextContents()).join();
    const expected = phase === "warning" ? "Start now,Snooze,Skip" : "Snooze,Skip";
    if (names !== expected) failures.push(`during a ${phase} the card offers ${names}, not ${expected}`);
    if (phase === "warning") await status.getByRole("button", { name: "Start now" }).click();
    await status.getByRole("button", { name: "Snooze" }).click();
    await status.getByRole("button", { name: "Skip" }).click();
    await page.waitForTimeout(150);
    const calls = (await asked(page, "take_break", "snooze_break", "skip_break")).join();
    if (calls !== `${phase === "warning" ? "take_break long," : ""}snooze_break,skip_break`) failures.push(`during a ${phase} the buttons asked for ${calls}`);
    return failures;
  };
}

/**
 * The arrows of a number field: a press steps once and applies, holding it goes on, the arrow keys
 * step alike, and going down stops before a number the app refuses. A reminder that is off can't
 * be set.
 */
async function numberArrows(page) {
  const failures = [];
  const every = page.getByRole("spinbutton", { name: "Long breaks: every how many minutes" });
  const up = page.locator(".reminder", { hasText: "Long breaks" }).locator(".steps").first().locator("i").first();
  const saved = () => page.evaluate(() => window.__saved.longBreak.intervalSecs / 60);
  await up.click();
  await page.waitForTimeout(100);
  if ((await saved()) !== 65) failures.push(`one press on the arrow up saved ${await saved()} min, not 65`);
  if (!(await every.evaluate((el) => el === document.activeElement))) failures.push("the arrow didn't take the keyboard to its number");
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(100);
  if ((await saved()) !== 60) failures.push(`Arrow Down saved ${await saved()} min, not 60`);
  await up.hover();
  await page.mouse.down();
  await page.waitForTimeout(800);
  await page.mouse.up();
  await page.waitForTimeout(100);
  const held = await saved();
  if (held < 70 || held % 5 !== 0) failures.push(`holding the arrow reached ${held} min`);
  await page.waitForTimeout(250);
  if ((await saved()) !== held) failures.push("the number went on after the arrow was let go");
  await every.fill("7");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(100);
  if ((await saved()) !== 5) failures.push(`stepping down from 7 ended at ${await saved()} min, not 5`);
  await page.getByRole("switch", { name: "Long breaks" }).press("Space");
  await page.waitForTimeout(100);
  if (!(await every.isDisabled())) failures.push("the interval of a reminder that is off can be changed");
  return failures;
}

/** With "Always minimised" on, what only full breaks have is switched off, and one line says why and leads there. */
async function minimisedBreaks(page) {
  const failures = [];
  const breaks = page.getByRole("region", { name: "Breaks" });
  if (!(await breaks.getByRole("spinbutton", { name: /^Warning before a break/ }).isDisabled())) failures.push("the warning can be set though minimised breaks have none");
  if (await breaks.getByRole("spinbutton", { name: /^Snooze for/ }).isDisabled()) failures.push("the snooze time can't be set");
  if (!(await breaks.getByRole("button", { name: "Kalimba" }).isDisabled())) failures.push("the chime can be chosen though minimised breaks have none");
  await breaks.getByRole("button", { name: "Always minimised" }).click();
  await page.waitForTimeout(150);
  if (!(await page.getByRole("switch", { name: "Always minimised" }).evaluate((el) => el === document.activeElement))) failures.push("the link didn't lead to “Always minimised”");
  await page.locator('.sidebar [data-page="reminders"]').click();
  await page.waitForTimeout(150);
  return failures;
}

/** Zooming in scales the page and its window together, and shows the level. */
async function zoomIn(page) {
  const failures = [];
  await page.keyboard.press("Control+Equal");
  await page.waitForTimeout(300);
  const calls = await page.evaluate(() => window.__invoked);
  const zoom = calls.find((c) => c.cmd === "plugin:webview|set_webview_zoom");
  const size = calls.find((c) => c.cmd === "plugin:window|set_size");
  if (zoom?.args.value !== 1.1) failures.push(`page zoom ${JSON.stringify(zoom?.args)}`);
  const json = JSON.stringify(size?.args.value);
  if (!json?.includes("968") || !json.includes("726")) failures.push(`window size ${json}`);
  if ((await page.locator(".zoom-badge").textContent()) !== "110%") failures.push("no zoom badge");
  return failures;
}

/**
 * Steps back to the oldest week on record and forward again: the title names each week, the
 * step back stops at the oldest one (and keeps focus), the step forward ends at the last 7 days.
 */
async function earlierWeeks(page) {
  const failures = [];
  const title = () => page.locator("#week-title").textContent();
  const back = page.getByRole("button", { name: "Earlier week" });
  const later = page.getByRole("button", { name: "Later week" });
  if ((await later.getAttribute("aria-disabled")) !== "true") failures.push("a later week is offered from the last 7 days");
  // A week that fails to load leaves the last 7 days on screen, and the next step asks for it again.
  await page.evaluate(() => (window.__failHistory = true));
  await back.click();
  await page.waitForTimeout(150);
  await page.evaluate(() => (window.__failHistory = false));
  if ((await title()) !== "Last 7 days") failures.push(`after a week failed to load, the title is "${await title()}"`);
  for (let i = 0; i < EARLIER_WEEKS + 1; i++) {
    await back.focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(150);
  }
  const oldest = await title();
  if (!/^[A-Z][a-z]+ \d+(, \d{4})? – /.test(oldest ?? "")) failures.push(`the oldest week is titled "${oldest}"`);
  const calls = await page.evaluate(() => window.__invoked.filter((c) => c.cmd === "get_history").map((c) => c.args.weeksBack));
  if (calls.join() !== "1,1,2,3") failures.push(`weeks asked for: ${calls.join()} (the step back must stop at the oldest)`);
  if ((await back.getAttribute("aria-disabled")) !== "true") failures.push("an earlier week is offered past the oldest day on record");
  if (!(await back.evaluate((el) => el === document.activeElement))) failures.push("focus left the step back at the oldest week");
  const firstBar = await page.locator(".day").first().getAttribute("aria-label");
  if (!firstBar?.includes("worked through")) failures.push(`a day's description leaves out worked-through breaks: ${firstBar}`);
  await later.click();
  await page.waitForTimeout(150);
  if ((await title()) === oldest) failures.push("the step forward didn't change the week");
  // On to the last 7 days, and no further.
  for (let i = 0; i < EARLIER_WEEKS; i++) {
    await later.focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(150);
  }
  if ((await title()) !== "Last 7 days") failures.push(`stepping forward ended at "${await title()}"`);
  if ((await later.getAttribute("aria-disabled")) !== "true") failures.push("a later week is offered after the last 7 days");
  if (!(await later.evaluate((el) => el === document.activeElement))) failures.push("focus left the step forward at the last 7 days");
  // One week back for the screenshot.
  await back.click();
  await page.waitForTimeout(150);
  return failures;
}

/** Outside the work hours: the status card says when reminders are back, and why they don't come. */
async function hoursOn(page) {
  const failures = [];
  const headline = await page.locator(".status .headline").textContent();
  if (!/^Back Mon \d/.test(headline ?? "")) failures.push(`the headline outside the hours is "${headline}"`);
  if (!(await page.locator(".status .note").textContent())?.includes("work hours")) failures.push("the status card doesn't say why reminders don't come");
  if ((await page.locator(".brand .state").textContent()) !== "Outside your hours") failures.push("the sidebar doesn't say outside the hours");
  return failures;
}

/**
 * Turns the work hours on and takes away every day: the last one is refused, stays pressed and
 * the reason is shown. Then hours that end when they start are refused and put back, with the
 * fields marked (and only them: the days don't take the reason of the times).
 */
async function refuseHours(page) {
  const failures = [];
  const alert = () => page.locator("footer [role=alert]").textContent();
  await page.getByRole("switch", { name: "Remind me only during my work hours" }).focus();
  await page.keyboard.press("Space");
  await page.waitForTimeout(200);
  for (const name of ["Tuesday", "Wednesday", "Thursday", "Friday", "Monday"]) {
    await page.getByRole("button", { name, exact: true }).click();
    await page.waitForTimeout(150);
  }
  const saved = await page.evaluate(() => window.__saved.workHours);
  if (!saved.enabled) failures.push("the switch didn't turn the work hours on");
  if (saved.days.join() !== "mon") failures.push(`after taking away every day, the days saved are ${saved.days.join()}`);
  if ((await page.getByRole("button", { name: "Monday", exact: true }).getAttribute("aria-pressed")) !== "true") failures.push("the refused day was not put back");
  if (!(await alert())?.includes("Work days must include at least one day")) failures.push(`refusing the last day said "${await alert()}"`);
  const daysReason = await page.getByRole("group", { name: "Days" }).evaluate((el) => document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent);
  if (!daysReason?.includes("at least one day")) failures.push(`the days row doesn't say why: "${daysReason}"`);
  const to = page.getByLabel("Work hours to");
  await to.fill("09:00");
  await to.press("Enter");
  await page.waitForTimeout(300);
  if ((await page.evaluate(() => window.__saved.workHours.endMinute)) !== 1080) failures.push("hours that end when they start were saved");
  if ((await to.inputValue()) !== "18:00") failures.push(`the refused end time shows ${await to.inputValue()}`);
  if ((await to.getAttribute("aria-invalid")) !== "true") failures.push("the refused end time isn't marked");
  if (!(await alert())?.includes("Work hours must end at another time")) failures.push(`refusing the times said "${await alert()}"`);
  if (await page.getByRole("group", { name: "Days" }).getAttribute("aria-describedby")) failures.push("the days show the times' reason");
  // A time that can be used applies when entered.
  const from = page.getByLabel("Work hours from");
  await from.fill("22:00");
  await from.press("Tab");
  await to.fill("06:00");
  await to.press("Enter");
  await page.waitForTimeout(300);
  const night = await page.evaluate(() => window.__saved.workHours);
  if (night.startMinute !== 1320 || night.endMinute !== 360) failures.push(`night hours saved as ${night.startMinute}–${night.endMinute}`);
  // Back to the refusal, for the screenshot.
  await to.fill("22:00");
  await to.press("Enter");
  await page.waitForTimeout(300);
  return failures;
}

/**
 * Turns the menu bar icon off: the choice is saved, the time next to it can't be switched, and
 * "Quit Blink" appears (the icon's menu was the only place to quit) and quits.
 */
async function hideIcon(page) {
  const failures = [];
  if (await page.getByRole("button", { name: "Quit Blink" }).count()) failures.push("Quit Blink is offered while the icon is shown");
  await page.getByRole("switch", { name: /^Show Blink in the/ }).focus();
  await page.keyboard.press("Space");
  await page.waitForTimeout(300);
  if ((await page.evaluate(() => window.__saved.menuBarIcon)) !== false) failures.push("turning the icon off was not saved");
  const timer = page.getByRole("switch", { name: /^Show the time to the next break/ });
  if ((await timer.count()) && !(await timer.isDisabled())) failures.push("the time in the menu bar can be switched without the icon");
  const quit = page.getByRole("button", { name: "Quit Blink" });
  if (!(await quit.count())) return [...failures, "no Quit Blink without the icon"];
  await quit.click();
  await page.waitForTimeout(300);
  if (!(await page.evaluate(() => window.__invoked.some((c) => c.cmd === "quit")))) failures.push("Quit Blink did not quit");
  return failures;
}

/** Waits for the tour's opening, an act transition or an eyelid curtain to finish settling. */
async function settleOnboarding(page) {
  await page.waitForFunction(
    () =>
      !document.querySelector(".ob-transitioning, .ob-root.is-opening, .ob-root.is-revealing") &&
      !document.querySelector(".ob-curtain.active"),
    { timeout: 4000 },
  );
  await page.waitForTimeout(80);
}

/**
 * The chrome: the round ✕ top right on every act and nothing else in the top bar (the user had
 * the "Skip" next to it removed, which did the same, and then the logo and "Blink" top left).
 */
async function checkChrome(page, label) {
  const failures = [];
  const found = await page.evaluate(() => ({
    close: document.querySelectorAll(".ob-top .ob-close-btn").length,
    rest: document.querySelector(".ob-top").textContent.trim() !== "" || document.querySelectorAll(".ob-top button, .ob-top img, .ob-top svg").length !== 2,
  }));
  if (found.close !== 1) failures.push(`${label}: no round ✕ (Close welcome) top right`);
  if (found.rest) failures.push(`${label}: the top bar holds more than the ✕`);
  return failures;
}

/** The tour fills the window edge to edge, its light under all of it. */
async function checkFillsWindow(page, label) {
  const found = await page.evaluate(() => {
    const root = document.querySelector(".ob-root");
    const r = root.getBoundingClientRect();
    const host = document.querySelector(".ob-aurora-host").getBoundingClientRect();
    return {
      rect: [r.left, r.top, r.width, r.height].map(Math.round),
      host: [host.left, host.top, host.width, host.height].map(Math.round),
      w: document.documentElement.clientWidth,
      h: window.innerHeight,
      card: root.classList.contains("card"),
    };
  });
  const failures = [];
  const [x, y, w, h] = found.rect;
  if (x !== 0 || y !== 0 || w !== found.w || h < found.h) failures.push(`${label}: the tour is ${JSON.stringify(found.rect)}, not the whole ${found.w} × ${found.h} window`);
  if (JSON.stringify(found.host) !== JSON.stringify(found.rect)) failures.push(`${label}: the tour's light covers ${JSON.stringify(found.host)}, not the tour`);
  if (!found.card) failures.push(`${label}: the tour lost its .card.ob-root look`);
  return failures;
}

/** On the narrowest window, the ✕ stands clear of the heading under it. */
async function checkCloseClear(page, label) {
  const found = await page.evaluate(() => {
    const skip = document.querySelector(".ob-top .ob-close-btn");
    const heading = document.querySelector(".ob-content .ob-stage-layer:not(.is-exiting) .ob-heading");
    if (!skip || !heading) return null;
    const range = document.createRange();
    range.selectNodeContents(heading);
    const a = skip.getBoundingClientRect();
    const b = range.getBoundingClientRect();
    return { skipBottom: Math.round(a.bottom), headingTop: Math.round(b.top), overlap: a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom };
  });
  if (!found) return [`${label}: no ✕ or heading to compare`];
  if (found.overlap) return [`${label}: the ✕ (bottom ${found.skipBottom}) runs into the heading (top ${found.headingTop})`];
  return [];
}

/** How long each act transition lasts (Onboarding.tsx, TRANSITION_MS). */
const TRANSITION_MS = { "blink-light": 1450, "light-rhythm": 1500, "rhythm-ready": 1500, "rhythm-light": 1100, "ready-rhythm": 1100, "light-blink": 1000, jump: 650 };

/**
 * Changes the act with `go` and watches every frame until it has settled: the two acts overlap in
 * one chamber for the transition's length (`tx-<kind>` on the root), the one leaving is inert and
 * hidden from assistive tech, only one heading is ever announced, and under reduced motion the act
 * simply swaps.
 */
async function watchActChange(page, go, kind, label) {
  await page.evaluate((ms) => {
    const frames = (window.__frames = []);
    const sample = () => {
      const root = document.querySelector(".ob-root");
      const exiting = document.querySelector(".ob-stage-layer.is-exiting");
      const announced = [...document.querySelectorAll(".ob-content h1")].filter((h) => !h.closest('[aria-hidden="true"]'));
      frames.push({
        at: performance.now(),
        layers: document.querySelectorAll(".ob-content .ob-stage-layer").length,
        entering: Boolean(document.querySelector(".ob-stage-layer.is-entering")),
        exitingHidden: exiting ? exiting.getAttribute("aria-hidden") === "true" && exiting.inert === true : null,
        announced: announced.length,
        tx: [...(root?.classList ?? [])].find((c) => c.startsWith("tx-")) ?? null,
        transitioning: Boolean(root?.classList.contains("ob-transitioning")),
      });
      if (frames.length < 600) window.__frameLoop = requestAnimationFrame(sample);
    };
    window.__frameLoop = requestAnimationFrame(sample);
    // How long the root carries its transition class, timed by the DOM itself (frames are slow
    // in software rendering, so they can't time it).
    // A probe timer of the transition's length, started with it, says how late a timer fires
    // while the software renderer keeps the page busy.
    window.__txSpans = [];
    window.__txProbe = null;
    const root = document.querySelector(".ob-root");
    let since = null;
    window.__txObserver?.disconnect();
    window.__txObserver = new MutationObserver(() => {
      const on = root.classList.contains("ob-transitioning");
      if (on && since === null) {
        since = performance.now();
        const start = since;
        setTimeout(() => (window.__txProbe = performance.now() - start), ms);
      }
      if (!on && since !== null) {
        window.__txSpans.push(performance.now() - since);
        since = null;
      }
    });
    window.__txObserver.observe(root, { attributes: true, attributeFilter: ["class"] });
  }, TRANSITION_MS[kind]);
  await go();
  await settleOnboarding(page);
  await page.waitForFunction(() => window.__txProbe !== null || matchMedia("(prefers-reduced-motion: reduce)").matches, null, { timeout: 3000 }).catch(() => {});
  const [frames, spans, probe] = await page.evaluate(() => {
    cancelAnimationFrame(window.__frameLoop);
    window.__txObserver.disconnect();
    return [window.__frames, window.__txSpans, window.__txProbe];
  });
  const failures = [];
  if (frames.some((f) => f.announced !== 1)) failures.push(`${label}: ${Math.max(...frames.map((f) => f.announced))} headings were announced at once`);
  if (frames.some((f) => f.exitingHidden === false)) failures.push(`${label}: the act leaving was not inert and aria-hidden`);
  if (await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)) {
    if (frames.some((f) => f.transitioning || f.layers > 1)) failures.push(`${label}: the acts overlapped under reduced motion`);
    return failures;
  }
  const during = frames.filter((f) => f.transitioning);
  if (!during.length) return [...failures, `${label}: no act transition was seen`];
  if (during.some((f) => f.tx !== `tx-${kind}`)) failures.push(`${label}: the transition was ${[...new Set(during.map((f) => f.tx))].join(", ")}, not tx-${kind}`);
  if (!during.some((f) => f.layers === 2 && f.entering)) failures.push(`${label}: the two acts never overlapped`);
  // One transition, never shorter than TRANSITION_MS says. How much longer can't be judged here:
  // the preview's canvases are drawn in software on the page's own thread, which delays the
  // timer (the probe) and then the render that ends the transition by up to about 400 ms. Only a
  // transition that doesn't end with its timer (twice as long and more) fails.
  if (spans.length !== 1 || spans[0] < TRANSITION_MS[kind] - 20 || probe === null || spans[0] > Math.max(probe, TRANSITION_MS[kind]) + TRANSITION_MS[kind]) {
    failures.push(`${label}: the transition lasted ${spans.map((ms) => Math.round(ms)).join(" + ")} ms, not ${TRANSITION_MS[kind]} (a timer of that length took ${Math.round(probe ?? -1)} ms)`);
  }
  return [...new Set(failures)];
}

/** Asserts that an onboarding page fits the default window with zero vertical scrolling. */
async function checkNoOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  return overflow > 0 ? [`${label} is ${overflow}px taller than the window`] : [];
}

/** Checks Act I: intro desktop tour effect fired, WebGL2 aurora live, pure typography, zero scroll. */
async function checkOnboardingHero(page) {
  const failures = [];
  await settleOnboarding(page);
  if (!(await page.evaluate(() => window.__invoked.some((c) => c.cmd === "play_tour_effect" && c.args?.effect === "intro")))) {
    failures.push("opening the tour did not invoke play_tour_effect (intro)");
  }
  if (await page.locator(".ob-root.no-webgl").count()) {
    failures.push("Onboarding aurora fell back to CSS instead of WebGL2");
  }
  const text = ((await page.locator(".ob-act1").textContent()) ?? "").replace(/\s+/g, " ").trim();
  if (text !== "Rest your eyeswithout losing flow.See how it worksSkip tour") failures.push(`Act I reads ${JSON.stringify(text)}`);
  if (await page.locator(".ob-act1 img, .ob-act1 svg:not(.ob-btn-primary svg), .ob-act1 p").count()) failures.push("Act I is not pure typography");
  failures.push(...(await checkNoOverflow(page, "Act I")));
  failures.push(...(await checkChrome(page, "Act I", "blink")));
  failures.push(...(await checkFillsWindow(page, "Act I")));
  return failures;
}

/**
 * The opening on the first run: the window shows the tour's night alone (no act, no light yet)
 * until the desktop's lids say they are closed; then the whole first act at once, and Act I's
 * awakening starts right then, its veil falling without a lead-in as the lids part.
 */
async function checkOpeningUnderLid(page) {
  const failures = [];
  await page.waitForTimeout(700);
  const before = await page.evaluate(() => ({
    root: Boolean(document.querySelector(".ob-root")),
    page: Boolean(document.querySelector(".ob-act1, .ob-content, .ob-top")),
    light: getComputedStyle(document.querySelector(".ob-aurora-host")).opacity,
    awake: document.querySelector(".ob-aurora-host canvas")?.dataset.veilDelayMs ?? null,
    night: getComputedStyle(document.querySelector(".ob-root")).backgroundColor,
    intro: window.__invoked.filter((c) => c.cmd === "play_tour_effect" && c.args?.effect === "intro").length,
  }));
  if (!before.root) failures.push("the first run shows no tour before the lids close");
  if (before.page) failures.push("the tour's first act is in the window before the lids closed");
  // Composited already (so it is there at once when the lids open), but drawing nothing.
  if (Number(before.light) > 0.02) failures.push(`the tour's light shows (opacity ${before.light}) before the lids closed`);
  if (before.awake !== null) failures.push("Act I's awakening started before the tour was visible");
  if (before.night !== "rgb(6, 9, 22)") failures.push(`the window shows ${before.night}, not the tour's night, before the lids closed`);
  if (before.intro !== 1) failures.push(`the tour asked for the intro ${before.intro} times`);
  await page.evaluate(() => window.__closeLid());
  await page.waitForTimeout(60);
  const after = await page.evaluate(() => ({
    page: Boolean(document.querySelector(".ob-act1 h1")) && Boolean([...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Skip tour")),
    fading: Boolean(document.querySelector(".ob-root.is-revealing")),
    light: getComputedStyle(document.querySelector(".ob-aurora-host")).opacity,
    awake: document.querySelector(".ob-aurora-host canvas")?.dataset.veilDelayMs ?? null,
  }));
  if (!after.page) failures.push("the first act did not appear when the lids closed");
  if (after.fading) failures.push("the first act faded in under the closed lids instead of being there at once");
  if (after.light !== "1") failures.push(`the tour's light is not there (opacity ${after.light}) when the lids open`);
  if (after.awake !== "0") failures.push(`the awakening did not start at the reveal with no lead-in (veil delay ${after.awake})`);
  return failures;
}

/** Without any word from the desktop effect, the tour fades in on its own, and soon, its veil after the usual lead-in. */
async function checkOpeningFallback(page) {
  const failures = [];
  await page.waitForTimeout(1200);
  if (await page.locator(".ob-act1").count()) failures.push("the first act appeared before the lids could have closed, with no cue");
  if (await page.locator(".ob-aurora-host canvas[data-veil-delay-ms]").count()) failures.push("Act I's awakening started before the tour was visible");
  await page.waitForSelector(".ob-act1", { timeout: 3000 }).catch(() => failures.push("the first act never appeared without a cue from the desktop effect"));
  const awake = await page.evaluate(() => document.querySelector(".ob-aurora-host canvas")?.dataset.veilDelayMs ?? null);
  if (awake !== "320") failures.push(`a tour that fades in did not start its awakening with the usual lead-in (veil delay ${awake})`);
  await settleOnboarding(page);
  return failures;
}

/** Walks from Act I to a target act through the choreographed transitions (and optionally runs extra checks). */
function onboardingStep(target, extra, { checkFit = true } = {}) {
  return async (page) => {
    const failures = [];
    await settleOnboarding(page);
    // Every reminder the preview plays, in order (Act II's checks read it).
    await page.evaluate(() => {
      window.__played = [];
      new MutationObserver(() => {
        const kind = document.querySelector(".ob-stage-layer:not(.is-exiting) .ob-screen")?.dataset.kind;
        if (kind && window.__played.at(-1) !== kind) window.__played.push(kind);
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-kind"] });
    });
    const narrow = (await page.evaluate(() => window.innerWidth)) <= 520;
    const onAct = async (step) => {
      failures.push(...(await checkChrome(page, `the ${step} act`, step)));
      failures.push(...(await checkFillsWindow(page, `the ${step} act`)));
      if (narrow && step !== "ready") failures.push(...(await checkCloseClear(page, `the narrow ${step} act`)));
    };
    if (target !== "blink") {
      failures.push(...(await watchActChange(page, () => page.getByRole("button", { name: /See how it works/ }).click(), "blink-light", "Act I -> II")));
      await page.waitForSelector(".ob-act2", { timeout: 3000 });
      await onAct("light");
    }
    if (target === "rhythm" || target === "ready") {
      failures.push(...(await watchActChange(page, () => page.getByRole("button", { name: /Set your schedule/ }).click(), "light-rhythm", "Act II -> III")));
      await page.waitForSelector(".ob-act3", { timeout: 3000 });
      await onAct("rhythm");
    }
    if (target === "ready") {
      failures.push(...(await watchActChange(page, () => page.getByRole("button", { name: /^Continue$/ }).click(), "rhythm-ready", "Act III -> IV")));
      await page.waitForSelector(".ob-act4", { timeout: 3000 });
      await onAct("ready");
      // And back: the reverse transition, then forward again.
      failures.push(...(await watchActChange(page, () => page.getByRole("button", { name: "Back" }).click(), "ready-rhythm", "Act IV -> III")));
      failures.push(...(await watchActChange(page, () => page.getByRole("button", { name: /^Continue$/ }).click(), "rhythm-ready", "Act III -> IV again")));
      const focused = await page.evaluate(() => document.activeElement?.matches(".ob-act4 .ob-heading") ?? false);
      if (!focused) failures.push("the keyboard is not on the new act's heading after a transition");
    }
    if (checkFit) failures.push(...(await checkNoOverflow(page, `onboarding ${target}`)));
    if (extra) failures.push(...(await extra(page)));
    return failures;
  };
}

/** The step dots jump between acts with the short `jump` transition, and Act II -> I plays its own. */
async function checkJumps(page) {
  const failures = [];
  await settleOnboarding(page);
  failures.push(...(await watchActChange(page, () => page.getByRole("button", { name: /See how it works/ }).click(), "blink-light", "Act I -> II")));
  failures.push(...(await watchActChange(page, () => page.getByRole("tab", { name: /Step 4 of 4/ }).click(), "jump", "dot to Act IV")));
  failures.push(...(await watchActChange(page, () => page.getByRole("tab", { name: /Step 2 of 4/ }).click(), "jump", "dot to Act II")));
  failures.push(...(await watchActChange(page, () => page.keyboard.press("ArrowLeft"), "light-blink", "Act II -> I")));
  return failures;
}

/**
 * Act II: the reminders play by themselves on a screen in the tilting deck (bezel, floor glow,
 * sheen), with two quiet single-line controls under it. The style is the real setting.
 */
async function checkOnboardingDemo(page) {
  const failures = [];
  for (const gone of [".ob-head-row", ".ob-caption", ".ob-live-btn"]) {
    if (await page.locator(gone).count()) failures.push(`Act II must not render ${gone}`);
  }
  if (await page.getByRole("button", { name: /Try a nudge/ }).count()) failures.push("Act II still has a Try a nudge button");
  for (const part of [".ob-stage-wrap", ".ob-stage-deck", ".ob-stage-floor", ".ob-stage-tilt .ob-stage-frame .ob-screen", ".ob-stage-tilt .ob-stage-sheen"]) {
    if ((await page.locator(`.ob-act2 ${part}`).count()) !== 1) failures.push(`Act II has no ${part}`);
  }
  // The heading stands left, over the monitor.
  const head = await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(".ob-act2 .ob-heading"));
    return { text: Math.round(range.getBoundingClientRect().left), screen: Math.round(document.querySelector(".ob-act2 .ob-stage-frame").getBoundingClientRect().left) };
  });
  if (Math.abs(head.text - head.screen) > 2) failures.push(`Act II's heading starts at ${head.text}px, not over the monitor's left edge (${head.screen}px)`);
  // Exactly two segmented controls, each one line.
  const segs = await page.evaluate(() =>
    [...document.querySelectorAll(".ob-act2 .ob-stage-controls .ob-mini-seg")].map((g) => ({
      label: g.getAttribute("aria-label"),
      buttons: [...g.querySelectorAll("button")].map((b) => b.textContent.trim()),
      tall: [...g.querySelectorAll("button")].some((b) => b.getBoundingClientRect().height > 30),
    })),
  );
  const shape = JSON.stringify(segs.map((s) => s.buttons));
  if (shape !== JSON.stringify([["Blink nudge", "Eye break", "Long break"], ["Full", "Minimised"]])) failures.push(`Act II's controls are ${shape}`);
  if (segs.some((s) => s.tall)) failures.push("a control under the screen takes more than one line");

  // The deck stays flat when the pointer moves over it (no interactive 3D cursor tilt).
  const deck = await page.locator(".ob-stage-deck").boundingBox();
  await page.mouse.move(deck.x + deck.width * 0.9, deck.y + deck.height * 0.15);
  await page.waitForTimeout(80);
  const tiltTransform = await page.evaluate(() => getComputedStyle(document.querySelector(".ob-stage-tilt")).transform);
  if (tiltTransform !== "none") failures.push(`the deck tilted under the pointer (${tiltTransform})`);
  await page.mouse.move(2, 2);

  // It plays the reminders one after another by itself: the nudge, then the eye break.
  const tabs = page.getByRole("group", { name: "Reminder to watch" });
  const playing = async () => (await tabs.getByRole("button", { pressed: true }).allTextContents()).join(",");
  await page.waitForFunction(() => window.__played.length >= 2, null, { timeout: 8000 }).catch(() => {});
  const played = await page.evaluate(() => window.__played.slice(0, 2).join(","));
  if (played !== "nudge,short") failures.push(`the preview played ${played}, not the nudge and then the eye break by itself`);
  const label = { nudge: "Blink nudge", short: "Eye break", long: "Long break" };
  // Both read at once: the preview moves on by itself.
  const [now, pressed] = await tabs.evaluate((group) => [
    document.querySelector(".ob-act2 .ob-screen").dataset.kind,
    [...group.querySelectorAll('[aria-pressed="true"]')].map((b) => b.textContent.trim()).join(","),
  ]);
  if (pressed !== label[now]) failures.push(`the tab pressed (${pressed}) is not the reminder playing (${now})`);

  // The style switch is the real setting.
  const style = page.getByRole("group", { name: "Reminder style" });
  await style.getByRole("button", { name: "Minimised" }).click();
  await page.waitForTimeout(300);
  if ((await page.evaluate(() => window.__saved.style)) !== "minimal") failures.push("Minimised did not save style: minimal");
  if (!(await page.locator('.ob-screen[data-style="minimal"]').count())) failures.push("the preview did not follow the style set");
  await style.getByRole("button", { name: "Full" }).click();
  await page.waitForTimeout(300);
  if ((await page.evaluate(() => window.__saved.style)) !== "full") failures.push("Full did not save style: full");

  // The long break turns the floor glow (and the light) violet/pink.
  await tabs.getByRole("button", { name: "Long break" }).click();
  await page.waitForTimeout(450);
  const long = await page.evaluate(() => ({
    root: document.querySelector(".ob-root").classList.contains("demo-long"),
    floor: getComputedStyle(document.querySelector(".ob-stage-floor")).backgroundImage,
  }));
  if (!long.root) failures.push("the root does not follow the long break (.demo-long)");
  if (!long.floor.includes("244, 114, 208")) failures.push("the floor glow did not turn violet/pink for the long break");

  // The eye break counts down from the settings' 20 seconds. Read it in the middle of a second.
  await tabs.getByRole("button", { name: "Eye break" }).click();
  const count = page.locator(".ob-screen .obs-count");
  await page
    .waitForFunction(() => Number(document.querySelector(".ob-screen .obs-column")?.style.opacity) > 0.9, null, { timeout: 8000 })
    .catch(() => failures.push("the preview's eye break screen never came up"));
  const first = (await count.textContent()) ?? "";
  await page.waitForFunction((t) => document.querySelector(".ob-screen .obs-count").textContent !== t, first, { timeout: 2500 }).catch(() => {});
  await page.waitForTimeout(450);
  const shown = (await count.textContent()) ?? "";
  if (!/^0:1[2-9]$/.test(shown)) failures.push(`the preview's eye break is not counting down from the settings' 20 seconds (got ${JSON.stringify(shown)})`);
  if (await page.locator(".ob-screen.no-webgl").count()) failures.push("the preview fell back to CSS after another reminder was picked");
  failures.push(...(await checkNoOverflow(page, "the act with the preview")));
  return failures;
}

/** Where the parts of Act III stand and how tall they are, to see that nothing moved. */
const rhythmLayout = (page) =>
  page.evaluate(() =>
    [".ob-act3 .ob-heading", ".ob-steppers", ".ob-rhythm-grid", ".ob-sheet", ".ob-footer"]
      .map((sel) => {
        const r = document.querySelector(sel).getBoundingClientRect();
        return `${sel} ${Math.round(r.top)}+${Math.round(r.height)}`;
      })
      .join(" | "),
  );

/** Act III: the steppers, the presets and the behaviour sheet all save, and no click moves the page. */
async function checkOnboardingRhythm(page) {
  const failures = [];
  if (await page.locator(".ob-timeline, .ob-pace").count()) failures.push("Act III must not render .ob-timeline or .ob-pace");
  const head = await page.evaluate(() => getComputedStyle(document.querySelector(".ob-act3 .ob-act-head")).textAlign);
  if (head === "center") failures.push("Act III's heading is centred, not left-aligned");
  if ((await page.locator(".ob-step-tile").count()) !== 3 || (await page.locator(".ob-rhythm-option").count()) !== 3) failures.push("Act III does not show 3 stepper tiles and 3 preset cards");
  const titles = (await page.locator(".ob-rhythm-option strong").allTextContents()).join(",");
  if (titles !== "20-20-20,Relaxed,Custom") failures.push(`the presets are ${titles}`);
  const picked = async () => (await page.locator(".ob-rhythm-option.active strong").allTextContents()).join(",");
  const tile = ((await page.locator(".ob-step-tile").nth(1).locator(".ob-step-val").textContent()) ?? "").trim();
  if (tile !== "20 minutes") failures.push(`the eye break's tile reads ${JSON.stringify(tile)}, not 20 minutes`);
  const rest = await rhythmLayout(page);
  const moved = async (what) => {
    const now = await rhythmLayout(page);
    if (now !== rest) failures.push(`the page moved when ${what}: ${rest} -> ${now}`);
  };

  await page.getByRole("button", { name: "Increase eye break interval" }).click();
  await page.waitForTimeout(250);
  if ((await page.evaluate(() => window.__saved.shortBreak.intervalSecs)) !== 1500) failures.push("Increase eye break interval stepper did not save 25 min (1500 s)");
  if ((await picked()) !== "Custom") failures.push(`intervals of one's own select ${JSON.stringify(await picked())}, not Custom`);
  await moved("an interval was stepped");

  await page.getByRole("button", { name: /Relaxed/ }).click();
  await page.waitForTimeout(250);
  if ((await page.evaluate(() => window.__saved.shortBreak.intervalSecs)) !== 1800) failures.push("Relaxed preset did not save 30 min eye break interval");
  if ((await picked()) !== "Relaxed") failures.push(`after Relaxed was picked, ${JSON.stringify(await picked())} is selected`);
  await moved("Relaxed was picked");

  // Custom is picked by hand too: it is selected and changes no setting.
  const before = await page.evaluate(() => JSON.stringify(window.__saved));
  await page.getByRole("button", { name: /Custom/ }).click();
  await page.waitForTimeout(250);
  if ((await picked()) !== "Custom") failures.push(`after Custom was picked, ${JSON.stringify(await picked())} is selected`);
  if ((await page.evaluate(() => JSON.stringify(window.__saved))) !== before) failures.push("picking Custom changed the settings");
  await moved("Custom was picked");
  await page.getByRole("button", { name: /20-20-20/ }).click();
  await page.waitForTimeout(250);
  const classic = await page.evaluate(() => window.__saved);
  if (classic.blink.intervalSecs !== 300 || classic.shortBreak.intervalSecs !== 1200 || classic.longBreak.intervalSecs !== 3600) failures.push("20-20-20 did not save 5 / 20 / 60 min");
  if ((await picked()) !== "20-20-20") failures.push(`after 20-20-20 was picked, ${JSON.stringify(await picked())} is selected`);
  await moved("20-20-20 was picked");

  // The sheet's rows are a label and a control: no sub-line under the heading or under a label.
  if (await page.locator(".ob-act3 .ob-act-head p, .ob-sheet small").count()) failures.push("Act III has a line of explanation under its heading or in its sheet");
  for (const [name, key] of [["Reminders in fullscreen apps", "fullscreen"], ["Reminders during calls", "calls"]]) {
    const group = page.getByRole("group", { name });
    if ((await group.count()) !== 1) failures.push(`missing ${name} group`);
    for (const [choice, value] of [["Off", "never"], ["Full", "always"], ["Minimised", "minimal"]]) {
      await group.getByRole("button", { name: choice, exact: true }).click();
      await page.waitForTimeout(250);
      const saved = await page.evaluate((k) => window.__saved.smartPause[k], key);
      if (saved !== value) failures.push(`choosing ${choice} for “${name}” saved ${JSON.stringify(saved)}, not ${value}`);
      await moved(`${choice} was picked for “${name}”`);
    }
  }

  const login = page.getByRole("switch", { name: "Launch Blink at login" });
  await login.focus();
  await page.keyboard.press("Space");
  await page.waitForTimeout(250);
  if ((await page.evaluate(() => window.__saved.launchAtLogin)) !== true) failures.push("Launch Blink at login in onboarding was not saved");
  const colour = await login.evaluate((el) => getComputedStyle(el.nextElementSibling).backgroundColor);
  if (colour !== "rgb(45, 229, 181)") failures.push(`the login switch is ${colour} when on, not the tour's mint`);
  await moved("login was switched");
  // Back off, so the screenshot shows the settings as they were, without a focus ring.
  await page.keyboard.press("Space");
  await login.blur();
  await page.waitForTimeout(250);
  return failures;
}

/** A reminder that is off reads "Off" on its stepper tile. */
async function checkStepperOff(page) {
  const value = ((await page.locator(".ob-step-tile").first().locator(".ob-step-val").textContent()) ?? "").trim();
  return value === "Off" ? [] : [`the turned-off blink nudge's stepper reads ${JSON.stringify(value)}, not Off`];
}

/**
 * Act II's style and Act III's presets are separate: Minimised on Act II leaves the preset
 * selected on Act III, and picking a preset there leaves Act II on Minimised.
 */
async function checkStyleInStep(page) {
  const failures = [];
  await settleOnboarding(page);
  await page.getByRole("button", { name: /See how it works/ }).click();
  await settleOnboarding(page);
  await page.getByRole("group", { name: "Reminder style" }).getByRole("button", { name: "Minimised" }).click();
  await page.waitForTimeout(250);
  await page.getByRole("button", { name: /Set your schedule/ }).click();
  await settleOnboarding(page);
  const active = async () => (await page.locator(".ob-rhythm-option.active strong").allTextContents()).join(",");
  if ((await active()) !== "20-20-20") failures.push(`after Minimised on Act II, Act III selects ${JSON.stringify(await active())}, not 20-20-20`);
  await page.getByRole("button", { name: /Relaxed/ }).click();
  await page.waitForTimeout(250);
  if ((await page.evaluate(() => window.__saved.style)) !== "minimal") failures.push("picking a preset changed the reminder style");
  await page.getByRole("button", { name: "Back" }).click();
  await settleOnboarding(page);
  const pressed = (await page.getByRole("group", { name: "Reminder style" }).getByRole("button", { pressed: true }).allTextContents()).join(",");
  if (pressed !== "Minimised") failures.push(`after a preset on Act III, Act II shows ${JSON.stringify(pressed)}, not Minimised`);
  return failures;
}

/** Acts II and III stand left-aligned between the centred bookends (Act I and Act IV); the step dots stay dead centre. */
async function checkActLayout(page) {
  const failures = [];
  const measure = () =>
    page.evaluate(() => {
      const heading = document.querySelector(".ob-content .ob-stage-layer:not(.is-exiting) h1");
      const range = document.createRange();
      range.selectNodeContents(heading);
      const text = range.getBoundingClientRect();
      const act = heading.closest(".ob-act, .ob-act1").getBoundingClientRect();
      const dots = document.querySelector(".ob-steps")?.getBoundingClientRect();
      return {
        centre: Math.round(text.left + text.width / 2 - window.innerWidth / 2),
        left: Math.round(text.left - act.left),
        dots: dots ? Math.round(dots.left + dots.width / 2 - window.innerWidth / 2) : null,
      };
    });
  await settleOnboarding(page);
  const hero = await measure();
  if (Math.abs(hero.centre) > 2) failures.push(`Act I's headline is ${hero.centre}px off centre`);
  await page.getByRole("button", { name: /See how it works/ }).click();
  await settleOnboarding(page);
  for (const [step, button] of [["light", /Set your schedule/], ["rhythm", /^Continue$/], ["ready", null]]) {
    const at = await measure();
    if (step === "ready") {
      if (Math.abs(at.centre) > 2) failures.push(`Act IV's title is ${at.centre}px off centre`);
    } else if (Math.abs(at.left - 26) > 2) failures.push(`the ${step} act's heading is not left-aligned (starts ${at.left}px into the act)`);
    if (at.dots === null || Math.abs(at.dots) > 1) failures.push(`the step dots are ${at.dots}px off centre on the ${step} act`);
    if (button) {
      await page.getByRole("button", { name: button }).click();
      await settleOnboarding(page);
    }
  }
  return failures;
}

/** Act IV: the centred title and the 3-row sheet, nothing else; no login switch (it is on Act III). */
function checkOnboardingReady({ icon = "menu bar" } = {}) {
  return async (page) => {
    const failures = [];
    if ((await page.locator(".ob-act4 .ob-heading").textContent()) !== "Blink is ready.") failures.push("Act IV's title is not Blink is ready.");
    if (await page.locator(".ob-act4 .ob-copy, .ob-act4 p").count()) failures.push("Act IV has a sub-line under its title");
    if ((await page.locator(".ob-act4 .ob-ref-row").count()) !== 3) failures.push("Act IV's sheet does not have 3 rows");
    const rows = (await page.locator(".ob-act4 .ob-ref-row strong").allTextContents()).slice(1).join(",");
    if (rows !== "Take a break now,Skip a break") failures.push(`Act IV's shortcut rows read ${JSON.stringify(rows)}`);
    // Only the icon-off row explains itself: it is the one way back to Settings.
    const subs = await page.locator(".ob-act4 .ob-ref-row small").count();
    if (subs !== (icon === "off" ? 1 : 0)) failures.push(`Act IV's rows have ${subs} line(s) of explanation`);
    if (await page.getByRole("switch").count()) failures.push("Act IV has a switch (the login one belongs to Act III)");
    const first = page.locator(".ob-act4 .ob-ref-row").first();
    const firstText = ((await first.locator("strong").textContent()) ?? "").trim();
    const capped = await first.locator(".ob-key svg").count();
    if (icon === "off") {
      if (firstText !== "Blink runs in the background") failures.push(`with the icon off, Act IV's first row reads ${JSON.stringify(firstText)}`);
      if (await first.locator(".ob-key").count()) failures.push("with the icon off, Act IV's first row still shows a key cap");
    } else {
      const expected = icon === "tray" ? "Click the icon in the notification area" : "Click the menu bar icon";
      if (firstText !== expected) failures.push(`Act IV's first row reads ${JSON.stringify(firstText)}, not ${expected}`);
      if (capped !== 1) failures.push("the icon is not drawn inside a key cap on Act IV's first row");
    }
    if ((await page.locator(".ob-act4 kbd.ob-key").count()) < 2) failures.push("Act IV lost its shortcut key caps");
    if ((await page.getByRole("button", { name: "Start Blink" }).count()) !== 1 || (await page.getByRole("button", { name: "Open Settings" }).count()) !== 1) {
      failures.push("the first run's last act does not offer Start Blink and Open Settings");
    }
    return failures;
  };
}

/** Replayed from Settings, the tour opens under the lids and its last act has one way out: Done. */
async function checkReplayedTour(page) {
  const failures = [];
  await page.locator('.sidebar [data-page="general"]').click();
  await page.waitForTimeout(150);
  const calls = (cmd) => page.evaluate((cmd) => window.__invoked.filter((c) => c.cmd === cmd).map((c) => c.args), cmd);
  await page.getByRole("button", { name: "Open tour" }).click();
  await page.waitForTimeout(400);
  // While the lids close, Settings stays as it is, unusable; the reminders are held already.
  const closing = await page.evaluate(() => ({
    settings: Boolean(document.querySelector(".pane main > *")),
    inert: document.querySelector(".app")?.inert === true,
    page: Boolean(document.querySelector(".ob-act1, .ob-content")),
    hidden: getComputedStyle(document.querySelector(".ob-root")).opacity,
    awake: document.querySelector(".ob-aurora-host canvas")?.dataset.veilDelayMs ?? null,
  }));
  if (!closing.settings) failures.push("Settings went away before the lids closed");
  if (!closing.inert) failures.push("Settings can still be used while the lids close");
  if (closing.page) failures.push("the replayed tour's first act is in the window before the lids closed");
  if (Number(closing.hidden) > 0.02) failures.push(`the replayed tour shows over Settings (opacity ${closing.hidden}) before the lids closed`);
  if (closing.awake !== null) failures.push("the replayed tour's awakening started before it was visible");
  if (!(await calls("set_tour_open")).some((a) => a.open === true)) failures.push("the reminders are not held from the click on Open tour");
  await page.getByRole("button", { name: "Open tour" }).click({ timeout: 300 }).then(
    () => failures.push("Open tour could be clicked a second time while the lids closed"),
    () => {},
  );
  if ((await calls("play_tour_effect")).filter((a) => a.effect === "intro").length !== 1) failures.push("the replay did not ask for the intro exactly once");
  await page.evaluate(() => window.__closeLid());
  await page.waitForTimeout(60);
  const open = await page.evaluate(() => ({
    settings: Boolean(document.querySelector(".pane")),
    page: Boolean(document.querySelector(".ob-act1 h1")),
    focused: document.activeElement?.matches(".ob-act1 h1") ?? false,
    awake: document.querySelector(".ob-aurora-host canvas")?.dataset.veilDelayMs ?? null,
  }));
  if (open.settings || !open.page) failures.push("the replayed tour did not take the window over when the lids closed");
  if (!open.focused) failures.push("the keyboard is not on the replayed tour's heading");
  if (open.awake !== "0") failures.push(`the replayed tour's awakening did not start at the reveal (veil delay ${open.awake})`);
  if (!(await calls("plugin:window|set_title")).some((a) => a.value === "Blink")) failures.push("the window is not titled Blink while the tour shows");
  failures.push(...(await onboardingStep("ready")(page)));
  const buttons = await page.locator(".ob-footer-right button").allTextContents();
  if (buttons.map((b) => b.trim()).join(",") !== "Done") failures.push(`the replayed tour ends with ${JSON.stringify(buttons)}, not one Done button`);
  failures.push(...(await watchCurtain(page, () => page.getByRole("button", { name: "Done" }).click())));
  const titles = (await calls("plugin:window|set_title")).map((a) => a.value);
  if (titles.at(-1) !== "Blink Settings") failures.push(`the window's title is ${JSON.stringify(titles.at(-1))} after the tour, not Blink Settings`);
  return failures;
}

/**
 * Leaves the tour for Settings through the curtain, watching every frame: while a curtain is up,
 * nothing of the page (its scrollbar included) is drawn above it.
 */
async function watchCurtain(page, go) {
  await page.evaluate(() => {
    const frames = (window.__curtainFrames = []);
    const sample = () => {
      const curtains = [...document.querySelectorAll(".ob-curtain.active")];
      if (curtains.length) {
        // Hit-testing skips what takes no clicks: let the curtain take them for a moment.
        for (const c of curtains) c.style.pointerEvents = "auto";
        const w = window.innerWidth;
        const h = window.innerHeight;
        const points = [[2, 2], [w - 2, 2], [w - 2, h / 2], [w - 2, h - 2], [2, h - 2], [w / 2, h / 2]];
        const covered = points.every(([x, y]) => document.elementFromPoint(x, y)?.closest(".ob-curtain.active"));
        for (const c of curtains) c.style.pointerEvents = "";
        const html = getComputedStyle(document.documentElement);
        frames.push({ covered, overflow: html.overflowY, scrollbar: html.scrollbarWidth, gutter: window.innerWidth - document.documentElement.clientWidth });
      }
      window.__curtainLoop = requestAnimationFrame(sample);
    };
    window.__curtainLoop = requestAnimationFrame(sample);
  });
  await go();
  await page.waitForFunction(() => document.querySelector(".pane") && !document.querySelector(".ob-curtain.active"), { timeout: 4000 });
  const frames = await page.evaluate(() => {
    cancelAnimationFrame(window.__curtainLoop);
    return window.__curtainFrames;
  });
  const failures = [];
  // Headless Chromium draws the lids in software, a few frames a second.
  if (frames.length < 3) failures.push(`the curtain was seen in only ${frames.length} frames`);
  if (frames.some((f) => !f.covered)) failures.push("something of the page was above the curtain while it was up");
  if (frames.some((f) => f.overflow !== "hidden" || f.scrollbar !== "none" || f.gutter > 0)) failures.push("the page's scrollbar could show over the curtain");
  return failures;
}

/** Act I's awakening at about 1, 4 and 12 seconds after it appears: the veil, the pool melting, the S-curve. */
async function capturePage1(page) {
  await settleOnboarding(page);
  const t0 = Date.now();
  for (const at of [1, 4, 12]) {
    await page.waitForTimeout(Math.max(0, t0 + at * 1000 - Date.now()));
    await page.screenshot({ path: join(out, `first-run-page1-${at}s.png`) });
  }
  return [];
}

/** Verifies Act IV offers Start Blink (and Open Settings) on first run, and tests the combined outro. */
async function checkOnboardingOutro(page) {
  const failures = [];
  await page.getByRole("button", { name: /Start Blink/ }).click();
  await page.waitForFunction(() => window.__invoked.some((c) => c.cmd === "plugin:window|close"), { timeout: 3500 }).catch(() => {});
  const calls = await page.evaluate(() => window.__invoked);
  if (!calls.some((c) => c.cmd === "play_tour_effect" && c.args?.effect === "outro")) {
    failures.push("Start Blink did not invoke play_tour_effect (outro)");
  }
  if (!calls.some((c) => c.cmd === "plugin:window|close")) failures.push("Start Blink did not close the onboarding window");
  return failures;
}

/** If the window can't be closed after the tour, Settings takes its place: the tour has faded out by then. */
async function checkOutroRefused(page) {
  await page.evaluate(() => (window.__failClose = true));
  await page.getByRole("button", { name: /Start Blink/ }).click();
  await page.waitForFunction(() => !document.querySelector(".ob-root") && document.querySelector(".sidebar"), null, { timeout: 5000 }).catch(() => {});
  return (await page.locator(".ob-root").count()) ? ["a window that couldn't be closed after the tour was left on the faded tour"] : [];
}

/** Picks another chime, then none, then one again: "Off" keeps the sound chosen before, and a sound turns the chime on. */
async function chooseChime(page) {
  const failures = [];
  const group = page.getByRole("group", { name: "Chime when a break ends" });
  for (const [name, on, sound] of [["Felt piano", true, "feltPiano"], ["Off", false, "feltPiano"], ["Marimba", true, "marimba"]]) {
    const button = group.getByRole("button", { name });
    await button.click();
    await page.waitForTimeout(250);
    const saved = await page.evaluate(() => [window.__saved.breakEndSound, window.__saved.breakEndChime]);
    if (saved[0] !== on || saved[1] !== sound) failures.push(`choosing ${name} saved ${saved.join()}`);
    if ((await button.getAttribute("aria-pressed")) !== "true") failures.push(`${name} is not marked pressed after a click`);
  }
  return failures;
}

/** While the tour shows, the scheduler holds the reminders (`Hold::Tour`). */
const touring = { state: "busy", heldBy: "tour", nextBreak: { kind: "short", inMs: 1_200_000 }, nextBlinkInMs: 300_000 };
const offHours = { state: "offHours", heldBy: "offHours", nextBreak: null, nextBlinkInMs: null, hoursBegin: { day: "mon", minute: 540, inDays: 3 } };
const hoursSettings = { ...settings, workHours: { ...settings.workHours, enabled: true } };
const nightSettings = { ...settings, workHours: { enabled: true, days: ["sun", "mon", "tue", "wed", "thu"], startMinute: 1320, endMinute: 360 } };

/** The pages after the overview, as the sidebar lists them. */
const PAGES = ["reminders", "hours", "smartPause", "shortcuts", "general", "advanced"];
const NARROW = { width: 420, height: 900 };

/** The states to look at: [name, overview, settings, viewport, what to do once loaded (returns failed checks), appearance, other media features]. */
const states = [
  ["default", overview(), settings],
  ["light-default", overview(), settings, undefined, undefined, "light"],
  ...PAGES.map((id) => [`page-${id}`, overview(), settings, undefined, on(id)]),
  ...PAGES.map((id) => [`light-page-${id}`, overview(), settings, undefined, on(id), "light"]),
  ["snoozed-twice", overview({ status: { minimisedBySnooze: true, nextBreak: { kind: "short", inMs: 240_000 } } }), settings],
  ["sidebar-keys", overview(), settings, undefined, sidebarKeys],
  ["chime-picked", overview(), settings, undefined, on("reminders", chooseChime)],
  ["number-arrows", overview(), settings, undefined, on("reminders", numberArrows)],
  ["pause-menu", overview(), settings, undefined, pauseMenu],
  ["reminders-minimised", overview(), { ...settings, style: "minimal" }, undefined, on("reminders", minimisedBreaks)],
  ["smart-pause-minimised", overview(), { ...settings, style: "minimal", smartPause: { ...settings.smartPause, fullscreen: "always" } }, undefined, on("smartPause")],
  ["first-run", overview({ busy: false, welcome: true }), settings, undefined, checkOnboardingHero],
  ["first-run-opening", overview({ busy: false, welcome: true }), settings, undefined, checkOpeningUnderLid, "dark", { cues: "hold" }],
  ["first-run-no-cue", overview({ busy: false, welcome: true }), settings, undefined, checkOpeningFallback, "dark", { cues: "none" }],
  ["first-run-page1-light", overview({ busy: false, welcome: true }), settings, undefined, capturePage1],
  ["onboarding-light", overview({ busy: false, welcome: true }), settings, undefined, onboardingStep("light", checkOnboardingDemo)],
  ["onboarding-rhythm", overview({ busy: false, welcome: true }), settings, undefined, onboardingStep("rhythm", checkOnboardingRhythm)],
  ["onboarding-rhythm-off", overview({ busy: false, welcome: true }), { ...settings, blink: { ...settings.blink, enabled: false } }, undefined, onboardingStep("rhythm", checkStepperOff)],
  ["onboarding-style-sync", overview({ busy: false, welcome: true }), settings, undefined, checkStyleInStep],
  ["onboarding-ready", overview({ busy: false, welcome: true, status: touring }), settings, undefined, onboardingStep("ready", checkOnboardingReady())],
  ["onboarding-ready-windows", overview({ busy: false, welcome: true, platform: "windows", status: touring }), settings, undefined, onboardingStep("ready", checkOnboardingReady({ icon: "tray" }))],
  ["onboarding-ready-no-icon", overview({ busy: false, welcome: true, status: touring }), { ...settings, menuBarIcon: false }, undefined, onboardingStep("ready", checkOnboardingReady({ icon: "off" }))],
  ["onboarding-layout", overview({ busy: false, welcome: true, status: touring }), settings, undefined, checkActLayout],
  ["onboarding-jumps", overview({ busy: false, welcome: true, status: touring }), settings, undefined, checkJumps],
  ["onboarding-replay", overview({ status: touring }), settings, undefined, checkReplayedTour, "dark", { cues: "hold" }],
  ["onboarding-outro", overview({ busy: false, welcome: true }), settings, undefined, onboardingStep("ready", checkOnboardingOutro)],
  ["onboarding-outro-refused", overview({ busy: false, welcome: true }), settings, undefined, onboardingStep("ready", checkOutroRefused)],
  ["onboarding-narrow", overview({ busy: false, welcome: true }), settings, NARROW, onboardingStep("light")],
  ["onboarding-narrow-rhythm", overview({ busy: false, welcome: true }), settings, NARROW, onboardingStep("rhythm", checkOnboardingRhythm)],
  ["onboarding-narrow-ready", overview({ busy: false, welcome: true, status: touring }), settings, NARROW, onboardingStep("ready")],
  // A call: reminders wait for its first minute, then they are minimised.
  ["in-call-first-minute", overview({ status: { state: "busy", heldBy: "call", nextBreak: null }, signals: { inCall: true } }), settings],
  ["in-call", overview({ signals: { inCall: true } }), settings],
  ["held-fullscreen", overview({ status: { state: "busy", heldBy: "fullscreen", nextBreak: null }, signals: { fullscreen: true, fullscreenOpen: true } }), { ...settings, smartPause: { ...settings.smartPause, fullscreen: "never" } }],
  ["held-fullscreen-link", overview({ status: { state: "busy", heldBy: "fullscreen", nextBreak: null }, signals: { fullscreen: true, fullscreenOpen: true } }), { ...settings, smartPause: { ...settings.smartPause, fullscreen: "never" } }, undefined, followNote],
  ["fullscreen-elsewhere", overview({ signals: { fullscreenOpen: true }, fullscreenElsewhere: true }), settings, undefined, elsewhere("reminders are minimised there")],
  ["fullscreen-elsewhere-never", overview({ status: { state: "busy", heldBy: "fullscreen", nextBreak: null }, signals: { fullscreenOpen: true }, fullscreenElsewhere: true }), { ...settings, smartPause: { ...settings.smartPause, fullscreen: "never" } }, undefined, elsewhere("or on another display")],
  ["fullscreen-elsewhere-narrow", overview({ signals: { fullscreenOpen: true }, fullscreenElsewhere: true }), settings, NARROW, elsewhere("reminders are minimised there")],
  // Excluded apps: none by default (the pages above), then one added, and Blink paused by one.
  ["excluded-apps-add", overview(), settings, undefined, on("smartPause", excludeApp)],
  ["excluded-apps", overview(pausedByApp), { ...settings, excludedApps: [KEYNOTE, { id: "us.zoom.xos", name: "zoom.us" }] }, undefined, on("smartPause")],
  ["excluded-paused", overview(pausedByApp), { ...settings, excludedApps: [KEYNOTE] }, undefined, followExcludedNote],
  ["excluded-detection", overview(pausedByApp), { ...settings, excludedApps: [KEYNOTE] }, undefined, on("advanced")],
  ["light-excluded-apps", overview(pausedByApp), { ...settings, excludedApps: [KEYNOTE, { id: "us.zoom.xos", name: "zoom.us" }] }, undefined, on("smartPause"), "light"],
  ["light-excluded-paused", overview(pausedByApp), { ...settings, excludedApps: [KEYNOTE] }, undefined, undefined, "light"],
  ["excluded-apps-narrow", overview(pausedByApp), { ...settings, excludedApps: [KEYNOTE, { id: "POWERPNT.EXE", name: "Microsoft PowerPoint" }] }, NARROW, on("smartPause")],
  ["paused", overview({ status: { state: "paused", pausedUntil: Date.now() + 1_740_000, nextBreak: null, nextBlinkInMs: null } }), settings],
  ["strict-break", overview({ status: { state: "onBreak", nextBreak: null, current: { phase: "break", kind: "short", startedAt: Date.now() - 5_000, endsAt: Date.now() + 15_000, strict: true, minimal: false } } }), { ...settings, strictMode: true }, undefined, strictBreak],
  ["on-break", overview({ status: { state: "onBreak", nextBreak: null, current: { phase: "break", kind: "short", startedAt: Date.now() - 5_000, endsAt: Date.now() + 15_000, strict: false, minimal: true } } }), settings, undefined, endBreak("break")],
  ["warning", overview({ status: { state: "warning", nextBreak: null, current: { phase: "warning", kind: "long", startedAt: Date.now() - 1_000, endsAt: Date.now() + 9_000, strict: true, minimal: false } } }), { ...settings, strictMode: true }, undefined, endBreak("warning")],
  ["update-ready", overview({ update: { state: "ready", version: "0.2.0", notes: null } }), settings, undefined, on("general", badge("general", "Update"))],
  ["shortcut-taken", overview({ shortcutProblems: [{ field: "shortcuts.togglePause", message: "is already used by another app" }] }), settings, undefined, on("shortcuts", badge("shortcuts", "1"))],
  ["advanced-in-use", overview(), { ...settings, strictMode: true, style: "minimal" }, undefined, on("advanced", badge("advanced", "On"))],
  ["minimal-overview", overview(), { ...settings, style: "minimal" }],
  ["narrow", overview(), settings, NARROW],
  ...PAGES.map((id) => [`narrow-page-${id}`, overview({ update: { state: "ready", version: "0.2.0", notes: null } }), { ...settings, strictMode: true }, NARROW, on(id)]),
  ["earlier-week", overview(), settings, undefined, earlierWeeks],
  ["windows-shortcuts", overview({ platform: "windows" }), settings, undefined, on("shortcuts")],
  ["windows-general", overview({ platform: "windows" }), settings, undefined, on("general")],
  ["invalid-save", overview(), settings, undefined, on("reminders", rejectThenSwitch)],
  ["shortcut-recording", overview(), settings, undefined, on("shortcuts", recordingPrompt)],
  ["shortcut-recorded", overview(), settings, undefined, on("shortcuts", recordShortcut)],
  ["zoomed", overview(), settings, undefined, zoomIn],
  ["closed-while-typing", overview(), settings, undefined, on("reminders", negativeThenClose)],
  ["light", overview(), settings, undefined, undefined, "light"],
  ["light-paused", overview({ status: { state: "paused", pausedUntil: null, nextBreak: null, nextBlinkInMs: null } }), settings, undefined, undefined, "light"],
  ["light-held", overview({ status: { state: "busy", heldBy: "call", nextBreak: null }, signals: { inCall: true } }), settings, undefined, undefined, "light"],
  ["light-on-break", overview({ status: { state: "onBreak", nextBreak: null, nextBlinkInMs: null, current: { phase: "break", kind: "long", startedAt: Date.now() - 5_000, endsAt: Date.now() + 295_000, strict: false, minimal: false } } }), settings, undefined, undefined, "light"],
  ["light-reminders-off", overview(), { ...settings, blink: { ...settings.blink, enabled: false }, smartPause: { ...settings.smartPause, idleEnabled: false } }, undefined, on("reminders"), "light"],
  ["light-advanced", overview({ update: { state: "ready", version: "0.2.0", notes: null }, signals: { inCall: true } }), { ...settings, strictMode: true }, undefined, on("advanced"), "light"],
  ["light-update-ready", overview({ update: { state: "ready", version: "0.2.0", notes: null } }), settings, undefined, on("general"), "light"],
  ["light-shortcut-taken", overview({ shortcutProblems: [{ field: "shortcuts.togglePause", message: "is already used by another app" }] }), settings, undefined, on("shortcuts"), "light"],
  ["light-first-run", overview({ busy: false, welcome: true }), settings, undefined, checkOnboardingHero, "light"],
  ["light-onboarding-light", overview({ busy: false, welcome: true }), settings, undefined, onboardingStep("light", checkOnboardingDemo), "light"],
  ["light-onboarding-rhythm", overview({ busy: false, welcome: true }), settings, undefined, onboardingStep("rhythm"), "light"],
  ["light-onboarding-ready", overview({ busy: false, welcome: true }), settings, undefined, onboardingStep("ready"), "light"],
  ["light-invalid-save", overview(), settings, undefined, on("reminders", rejectThenSwitch), "light"],
  ["light-earlier-week", overview(), settings, undefined, earlierWeeks, "light"],
  // Work hours: off is the default (above); on and outside them, across midnight, refused.
  ["hours-on", overview({ status: offHours }), hoursSettings, undefined, hoursOn],
  ["hours-night-narrow", overview({ status: { ...offHours, hoursBegin: { day: "sun", minute: 1320, inDays: 0 } } }), nightSettings, NARROW, on("hours")],
  ["hours-invalid", overview(), settings, undefined, on("hours", refuseHours)],
  ["light-hours-on", overview({ status: offHours }), hoursSettings, undefined, hoursOn, "light"],
  ["light-hours-invalid", overview(), settings, undefined, on("hours", refuseHours), "light"],
  // Without the menu bar or tray icon.
  ["icon-hidden", overview(), settings, undefined, on("general", hideIcon)],
  ["light-icon-hidden-windows", overview({ platform: "windows" }), settings, undefined, on("general", hideIcon), "light"],
  // macOS "Increase contrast" and "Reduce motion", in both appearances.
  ["more-contrast", overview(), settings, undefined, on("general", contrastAndMotion), "dark", { contrast: "more", reducedMotion: "reduce" }],
  ["more-contrast-overview", overview(), settings, undefined, undefined, "dark", { contrast: "more", reducedMotion: "reduce" }],
  ["light-more-contrast", overview({ busy: false, welcome: false }), settings, undefined, on("general", contrastAndMotion), "light", { contrast: "more", reducedMotion: "reduce" }],
  ["light-onboarding-more-contrast", overview({ busy: false, welcome: true }), settings, undefined, onboardingStep("rhythm", contrastAndMotion), "light", { contrast: "more", reducedMotion: "reduce" }],
];

const report = [];
// The tour draws with WebGL, in software here: two of its pages at once slow each other down until the
// checks run out of time. So the first part has all of them, and the others share the rest.
const inPart = (nth, of) => {
  const [tour, rest] = [true, false].map((want) => states.map(([name]) => name).filter((name) => /onboarding|first-run|tour/.test(name) === want));
  return nth === 1 ? [...tour, ...(of === 1 ? rest : [])] : rest.filter((_, i) => i % (of - 1) === nth - 2);
};
const only = part ? inPart(Number(part[1]), Number(part[2])) : process.argv.slice(2);
const unknown = only.filter((name) => !states.some(([known]) => known === name));
if (unknown.length > 0) {
  console.error(`There is no state ${unknown.join(", ")}.`);
  process.exit(2);
}
const browser = await chromium.launch();
// The window's size as it opens (`surfaces::open_settings`).
for (const [name, ov, st, viewport = { width: 880, height: 660 }, act, scheme = "dark", { cues = "lid", ...media } = {}] of states.filter(([name]) => only.length === 0 || only.includes(name))) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 2, colorScheme: scheme, ...media });
  const errors = [];
  page.on("pageerror", (e) => errors.push(process.env.STACK ? e.stack : e.message));
  await page.addInitScript(() => {
    window.__blocked = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__blocked.push(`${e.violatedDirective}: ${e.blockedURI || "inline"} (${e.sourceFile}:${e.lineNumber})`));
  });
  await page.addInitScript(
    ({ ov, st, weeks, cues, openApps, allowed }) => {
      let saved = structuredClone(st);
      let recording = false;
      window.__saved = saved;
      const callbacks = new Map();
      const listeners = [];
      // Sends an event from the app to the page, as Tauri does.
      window.__emit = (event, payload = null) => {
        for (const l of listeners.filter((l) => l.event === event)) callbacks.get(l.handler)({ event, id: l.id, payload });
      };
      let next = 1;
      window.__invoked = [];
      window.__refused = [];
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "settings" }, currentWebview: { label: "settings" } },
        transformCallback(cb) {
          const id = next++;
          callbacks.set(id, cb);
          return id;
        },
        async invoke(cmd, args) {
          window.__invoked.push({ cmd, args });
          // Beyond `core:default`, which covers events, logging and asking a window how it is.
          const own = /^plugin:((?:window|webview)\|(?!is_|inner_|outer_|scale_factor|title$|theme|current_monitor|primary_monitor|available_monitors).+)/.exec(cmd);
          if (own && !allowed.includes(own[1])) {
            window.__refused.push(own[1]);
            throw `${own[1]} not allowed`;
          }
          switch (cmd) {
            case "get_settings":
              return structuredClone(saved);
            case "get_overview":
              return structuredClone(ov);
            case "open_apps":
              return structuredClone(openApps);
            case "get_history":
              if (window.__failHistory) throw { code: "system", message: "no stats", fields: [] };
              return structuredClone(weeks[args.weeksBack] ?? weeks[0].map((d) => ({ ...d, stats: { ...d.stats, activeMs: 0 } })));
            case "save_settings": {
              const s = args.settings;
              const fields = [];
              for (const key of ["blink", "shortBreak", "longBreak"]) {
                if (s[key].intervalSecs < 30) fields.push({ field: `${key}.intervalSecs`, message: "must be between 30 s and 24 h" });
              }
              if (s.preBreakWarningSecs > 120) fields.push({ field: "preBreakWarningSecs", message: "must be between 0 s and 2 min" });
              if (s.workHours.startMinute === s.workHours.endMinute) fields.push({ field: "workHours", message: "must end at another time than they start" });
              if (s.workHours.days.length === 0) fields.push({ field: "workHours.days", message: "must include at least one day" });
              if (fields.length) throw { code: "invalidSettings", message: "Some settings are out of range.", fields };
              // The app tries no shortcut while one is being recorded.
              if (recording) throw { code: "system", message: "saved while a shortcut was being recorded", fields: [] };
              saved = window.__saved = structuredClone(s);
              return structuredClone(saved);
            }
            // The window, for zoom: 880 × 660 on a 1512 × 920 work area below the menu bar.
            case "plugin:window|scale_factor":
              return 1;
            case "plugin:window|inner_size":
              return { width: 880, height: 660 };
            case "plugin:window|outer_size":
              return { width: 880, height: 688 };
            case "plugin:window|outer_position":
              return { x: 100, y: 100 };
            case "plugin:window|current_monitor":
              return { name: "Built-in", scaleFactor: 1, size: { width: 1512, height: 982 }, position: { x: 0, y: 0 }, workArea: { position: { x: 0, y: 37 }, size: { width: 1512, height: 945 } } };
            case "plugin:window|close":
              if (window.__failClose) throw "refused";
              return null;
            case "record_shortcut":
              recording = args.active;
              return null;
            // The light overlay's cues for the intro (nudge.ts): `lid` plays them at the real
            // pace, `hold` keeps the lids closing until a check calls `__closeLid`, `none` never answers.
            case "play_tour_effect":
              if (args.effect === "intro" && cues !== "none") {
                const cue = (c) => window.__emit("blink://tour-cue", c);
                window.__closeLid = () => cue("closed");
                setTimeout(() => {
                  cue("started");
                  if (cues === "lid") setTimeout(() => cue("closed"), 1400);
                }, 80);
              }
              return null;
            case "plugin:event|listen": {
              const id = next++;
              listeners.push({ event: args.event, handler: args.handler, id });
              return id;
            }
            default:
              return null;
          }
        },
      };
    },
    { ov, st, cues, allowed, openApps: OPEN_APPS, weeks: Array.from({ length: EARLIER_WEEKS + 1 }, (_, w) => history(true, w)) },
  );
  await page.goto(`${base}/settings.html`);
  if (uiFont) {
    // From script: the policy would block a style element and a font's `data:` address.
    await page.evaluate(async (font) => {
      const bytes = Uint8Array.from(atob(font), (c) => c.charCodeAt(0));
      document.fonts.add(await new FontFace("Preview UI", bytes, { weight: "100 900" }).load());
      document.documentElement.style.setProperty("font-family", '"Preview UI", sans-serif', "important");
    }, uiFont);
  }
  await page.waitForSelector(".pane main > *, .ob-root");
  await page.waitForTimeout(300);
  if (act) errors.push(...(await act(page)).map((f) => `check failed: ${f}`));
  // The whole page in one view: the save bar, fixed below the bottom edge, stays out of it.
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: viewport.width, height });
  await page.screenshot({ path: join(out, `${name}.png`) });
  // Before the audit, which brings a script and styles of its own.
  errors.push(...(await page.evaluate(() => window.__blocked)).map((b) => `blocked by the content security policy: ${b}`));
  errors.push(...(await page.evaluate(() => window.__refused)).map((r) => `not permitted in src-tauri/capabilities/settings.json: ${r}`));
  // Not as a script element: the policy would block it.
  await page.evaluate(axeSource);
  const axe = await page.evaluate(async () => {
    const result = await window.axe.run(document, { resultTypes: ["violations"] });
    const list = (items) => items.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 6) }));
    return { violations: list(result.violations) };
  });
  // axe can't judge text over the sky's lights (`.sky`). Judge it again over solid backgrounds, with
  // everything at rest: the plain page colour, then the page colour under each of the three lights
  // at its strongest, which is more light than any text ever gets (their centres are at the edges).
  const contrast = await page.evaluate(async () => {
    const rgb = (cssColor) => {
      const probe = document.createElement("i");
      probe.style.color = cssColor;
      document.body.append(probe);
      const parts = getComputedStyle(probe).color.match(/[\d.]+/g).map(Number);
      probe.remove();
      return [parts[0], parts[1], parts[2], parts[3] ?? 1];
    };
    const style = (selector, property, value) => {
      for (const el of document.querySelectorAll(selector)) el.style.setProperty(property, value);
    };
    // Colours must not be read half-way through a transition.
    style("*", "transition", "none");
    style(".sky", "display", "none");
    // The bar for refused changes, in the flow below the page, where nothing overlaps it.
    style("footer", "position", "static");
    // The chart's hairlines are drawn as gradients; the day names sit on the panel.
    style(".plot", "background", "none");
    const [r, g, b] = rgb("var(--bg)");
    const under = (light) => {
      const [lr, lg, lb, la] = rgb(`var(${light})`);
      const mix = (x, y) => Math.round(y * la + x * (1 - la));
      return `rgb(${mix(r, lr)}, ${mix(g, lg)}, ${mix(b, lb)})`;
    };
    // The onboarding has its own background and no sky.
    const grounds = document.querySelector(".sky") ? [`rgb(${r}, ${g}, ${b})`, under("--sky-1"), under("--sky-2"), under("--sky-3")] : [null];
    const failures = [];
    const unsure = new Set();
    for (const solid of grounds) {
      if (solid) document.body.style.background = solid;
      const result = await window.axe.run(document, { runOnly: ["color-contrast"], resultTypes: ["violations", "incomplete"] });
      for (const n of result.violations.flatMap((v) => v.nodes)) failures.push(`${n.target.join(" ")}${solid ? ` over ${solid}` : ""}: ${n.any[0]?.message}`);
      // Left: what axe still can't judge, and why.
      for (const n of result.incomplete.flatMap((v) => v.nodes)) unsure.add(`${n.target.join(" ")} (${n.any[0]?.message ?? "?"})`);
    }
    document.body.style.background = "";
    return { failures, unsure: [...unsure] };
  });
  const untabbable = await page.evaluate(() =>
    [...document.querySelectorAll("button, input, summary, select, textarea, a[href], [role=button], [role=switch]")]
      .filter((el) => el.type !== "number" && el.type !== "text" && !el.hasAttribute("tabindex"))
      .map((el) => el.outerHTML.slice(0, 80)),
  );
  report.push({ name, errors, axe: axe.violations, contrast: contrast.failures, contrastUnsure: contrast.unsure, untabbable });
  console.log(`${name}: ${axe.violations.length} axe violation(s), ${contrast.failures.length} contrast problem(s), ${untabbable.length} control(s) without tabindex${errors.length ? `, ${errors.length} page error(s)` : ""}`);
  for (const v of axe.violations) console.log(`  - [${v.impact}] ${v.id}: ${v.help}  (${v.nodes.join(", ")})`);
  for (const c of contrast.failures.slice(0, 8)) console.log(`  - contrast: ${c}`);
  if (contrast.unsure.length) console.log(`  ? contrast not measured: ${contrast.unsure.join(", ")}`);
  for (const el of untabbable) console.log(`  - no tabindex: ${el}`);
  for (const e of errors) console.log(`  ! ${e}`);
  await page.close();
}
await browser.close();
server.close();
await writeFile(join(out, part ? `report-${part[1]}-of-${part[2]}.json` : "report.json"), JSON.stringify(report, null, 2));
console.log(`${report.length} states. Screenshots and report in ${out}`);
process.exitCode = report.some((r) => r.axe.length || r.contrast.length || r.errors.length || r.untabbable.length) ? 1 : 0;
