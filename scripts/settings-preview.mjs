#!/usr/bin/env node
// Renders the settings window in headless Chromium with a stand-in for the Rust side, takes a
// screenshot of each state worth looking at, and runs an accessibility audit (axe-core) on each.
// It also checks that every control has an explicit tabindex: macOS's WebKit leaves buttons,
// switches and the like out of the Tab order otherwise (unless "Keyboard navigation" is on).
// For checking the settings window's look and accessibility without a Mac or Windows build.
//
//   npm run build && node scripts/settings-preview.mjs        # results in target/settings-preview/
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
const out = join(root, "target", "settings-preview");
await mkdir(out, { recursive: true });

const require = createRequire(import.meta.url);
const axeSource = await readFile(require.resolve("axe-core/axe.min.js"), "utf8");
const playwrightPath =
  process.env.PLAYWRIGHT ?? join(execSync("npm root -g").toString().trim(), "playwright", "index.mjs");
const { chromium } = await import(playwrightPath);

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".mp3": "audio/mpeg" };
const server = createServer(async (req, res) => {
  const path = join(dist, decodeURIComponent(new URL(req.url, "http://x").pathname));
  try {
    const body = await readFile(path);
    res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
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
  strictMode: false,
  breakEndSound: true,
  breakEndChime: "kalimba",
  smartPause: { idleEnabled: true, idleThresholdSecs: 120, fullscreen: "minimal", callsEnabled: true },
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
      ...patch.status,
    },
    signals: { idleMs: 2_000, fullscreen: false, inCall: false, ...patch.signals },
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
  if ((await page.getByRole("main").getAttribute("aria-labelledby")) !== "page-title" || (await title()) !== "Breaks") failures.push("the main region isn't named by the page shown");
  return failures;
}

/** A note about held reminders links to the page where that is decided. */
async function followNote(page) {
  await page.locator(".status .note").getByRole("button", { name: "Open Reminders" }).click();
  await page.waitForTimeout(150);
  const group = page.getByRole("group", { name: "Remind on fullscreen" });
  return (await group.count()) === 1 ? [] : ["the note's link didn't open the page with “Remind on fullscreen”"];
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

/** A strict break can't be paused: the button says so instead of failing when pressed. */
async function strictBreak(page) {
  const pause = page.getByRole("button", { name: "Pause 30 min" });
  if (!(await pause.isDisabled())) return ["Pause 30 min is offered during a strict break"];
  const description = await pause.evaluate((el) => document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent ?? "");
  return description.includes("Strict mode") ? [] : ["the disabled Pause button doesn't say why"];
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
 * Turns the menu bar icon off: the choice is saved, the time next to it says it is not used, and
 * "Quit Blink" appears (the icon's menu was the only place to quit) and quits.
 */
async function hideIcon(page) {
  const failures = [];
  if (await page.getByRole("button", { name: "Quit Blink" }).count()) failures.push("Quit Blink is offered while the icon is shown");
  await page.getByRole("switch", { name: /^Show Blink in the/ }).focus();
  await page.keyboard.press("Space");
  await page.waitForTimeout(300);
  if ((await page.evaluate(() => window.__saved.menuBarIcon)) !== false) failures.push("turning the icon off was not saved");
  const quit = page.getByRole("button", { name: "Quit Blink" });
  if (!(await quit.count())) return [...failures, "no Quit Blink without the icon"];
  await quit.click();
  await page.waitForTimeout(300);
  if (!(await page.evaluate(() => window.__invoked.some((c) => c.cmd === "quit")))) failures.push("Quit Blink did not quit");
  return failures;
}

/** Waits for the tour's opening, a page change or an eyelid curtain to finish settling. */
async function settleOnboarding(page) {
  await page.waitForFunction(
    () =>
      !document.querySelector(".ob-transitioning, .ob-root.is-opening, .ob-root.is-revealing") &&
      !document.querySelector(".ob-curtain.active"),
    { timeout: 4000 },
  );
  await page.waitForTimeout(80);
}

/** The chrome the tour no longer has: the logo and name under the title bar, and a ✕ next to Skip. */
async function checkNoCrumb(page, label) {
  const failures = [];
  if (await page.locator(".ob-brand-crumb, .ob-mini-logo, .ob-close-btn").count()) failures.push(`${label}: the tour still shows its logo crumb or ✕ button`);
  if (await page.getByRole("button", { name: "Close welcome" }).count()) failures.push(`${label}: the tour still has a Close welcome button`);
  return failures;
}

/** The tour fills the window edge to edge: no inset card, no rounded corners, no border or glow. */
async function checkFillsWindow(page, label) {
  const found = await page.evaluate(() => {
    const root = document.querySelector(".ob-root");
    const r = root.getBoundingClientRect();
    const css = getComputedStyle(root);
    const host = document.querySelector(".ob-aurora-host").getBoundingClientRect();
    return {
      rect: [r.left, r.top, r.width, r.height].map(Math.round),
      host: [host.left, host.top, host.width, host.height].map(Math.round),
      w: document.documentElement.clientWidth,
      h: window.innerHeight,
      radius: css.borderTopLeftRadius,
      border: css.borderTopWidth,
      shadow: css.boxShadow,
      card: root.classList.contains("card"),
    };
  });
  const failures = [];
  const [x, y, w, h] = found.rect;
  if (x !== 0 || y !== 0 || w !== found.w || h < found.h) failures.push(`${label}: the tour is ${JSON.stringify(found.rect)}, not the whole ${found.w} × ${found.h} window`);
  if (JSON.stringify(found.host) !== JSON.stringify(found.rect)) failures.push(`${label}: the tour's light covers ${JSON.stringify(found.host)}, not the tour`);
  if (found.radius !== "0px" || found.border !== "0px" || found.shadow !== "none" || found.card) failures.push(`${label}: the tour is drawn as a card (radius ${found.radius}, border ${found.border}, shadow ${found.shadow})`);
  return failures;
}

/** On the narrowest window, "Skip" stands clear of the centred heading under it. */
async function checkSkipClear(page, label) {
  const found = await page.evaluate(() => {
    const skip = [...document.querySelectorAll(".ob-top button")].find((b) => b.textContent.trim() === "Skip");
    const heading = document.querySelector(".ob-content .ob-heading");
    if (!skip || !heading) return null;
    const range = document.createRange();
    range.selectNodeContents(heading);
    const a = skip.getBoundingClientRect();
    const b = range.getBoundingClientRect();
    return { skipBottom: Math.round(a.bottom), headingTop: Math.round(b.top), overlap: a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom };
  });
  if (!found) return [`${label}: no Skip button or heading to compare`];
  if (found.overlap || found.headingTop - found.skipBottom < 4) return [`${label}: Skip (bottom ${found.skipBottom}) runs into the heading (top ${found.headingTop})`];
  return [];
}

/**
 * Changes the page with `go` and watches every frame until it has settled: never two headings,
 * the heading, the footer's button and the top bar change in the same frame, and only while the
 * page is out of sight.
 */
async function watchPageChange(page, go, label) {
  await page.evaluate(() => {
    const frames = (window.__frames = []);
    const opacity = (el) => {
      let o = 1;
      for (let e = el; e && e !== document.documentElement; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
      return o;
    };
    const sample = () => {
      const headings = [...document.querySelectorAll(".ob-content h1")];
      const content = document.querySelector(".ob-content");
      frames.push({
        headings: headings.length,
        visible: headings.filter((h) => opacity(h) > 0.05).length,
        text: headings.map((h) => h.textContent.trim()).join("|"),
        label: (document.querySelector(".ob-footer-right")?.textContent ?? "").trim(),
        skip: Boolean([...document.querySelectorAll(".ob-top button")].length),
        content: content ? opacity(content) : 0,
        busy: Boolean(document.querySelector(".ob-transitioning")),
      });
      if (frames.length < 400) window.__frameLoop = requestAnimationFrame(sample);
    };
    window.__frameLoop = requestAnimationFrame(sample);
  });
  await go();
  await settleOnboarding(page);
  const frames = await page.evaluate(() => {
    cancelAnimationFrame(window.__frameLoop);
    return window.__frames;
  });
  const failures = [];
  if (frames.some((f) => f.headings > 1 || f.visible > 1)) failures.push(`${label}: two pages' headings were in the window at once`);
  // Under reduced motion the page simply changes.
  if (await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)) {
    if (frames.some((f) => f.busy || f.content < 0.99)) failures.push(`${label}: the page faded or moved under reduced motion`);
    return failures;
  }
  for (let i = 1; i < frames.length; i++) {
    const [a, b] = [frames[i - 1], frames[i]];
    if (a.text === b.text) {
      if (a.label !== b.label || a.skip !== b.skip) failures.push(`${label}: the footer or top bar changed before the page did`);
      continue;
    }
    if (b.content > 0.15) failures.push(`${label}: the next page arrived already visible (opacity ${b.content.toFixed(2)})`);
  }
  const changes = frames.filter((f, i) => i > 0 && f.text !== frames[i - 1].text).length;
  if (changes !== 1) failures.push(`${label}: the heading changed ${changes} times`);
  const busyMs = frames.filter((f) => f.busy).length * (1000 / 60);
  if (busyMs > 700) failures.push(`${label}: the page change took about ${Math.round(busyMs)} ms`);
  return [...new Set(failures)];
}

/** Asserts that an onboarding page fits the default window with zero vertical scrolling. */
async function checkNoOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  return overflow > 0 ? [`${label} is ${overflow}px taller than the window`] : [];
}

/** Checks Act I: intro desktop tour effect fired, WebGL2 aurora live, icon-free & subtitle-free, zero scroll. */
async function checkOnboardingHero(page) {
  const failures = [];
  await settleOnboarding(page);
  if (!(await page.evaluate(() => window.__invoked.some((c) => c.cmd === "play_tour_effect" && c.args?.effect === "intro")))) {
    failures.push("opening the tour did not invoke play_tour_effect (intro)");
  }
  if (await page.locator(".ob-root.no-webgl").count()) {
    failures.push("Onboarding aurora fell back to CSS instead of WebGL2");
  }
  if ((await page.getByRole("button", { name: "Skip tour" }).count()) !== 1) {
    failures.push("Act I is missing the Skip tour button");
  }
  if (await page.locator(".ob-hero-eye-btn").count()) {
    failures.push("Act I must not render .ob-hero-eye-btn");
  }
  if (await page.locator(".ob-lead").count()) {
    failures.push("Act I must not render .ob-lead");
  }
  failures.push(...(await checkNoOverflow(page, "Act I")));
  failures.push(...(await checkNoCrumb(page, "Act I")));
  failures.push(...(await checkFillsWindow(page, "Act I")));
  return failures;
}

/**
 * The opening on the first run: the window shows the tour's night alone until the desktop's lids
 * say they are closed, and the whole first page at once when they do.
 */
async function checkOpeningUnderLid(page) {
  const failures = [];
  await page.waitForTimeout(700);
  const before = await page.evaluate(() => ({
    root: Boolean(document.querySelector(".ob-root")),
    page: Boolean(document.querySelector(".ob-act1, .ob-content, .ob-top")),
    light: getComputedStyle(document.querySelector(".ob-aurora-host")).opacity,
    intro: window.__invoked.filter((c) => c.cmd === "play_tour_effect" && c.args?.effect === "intro").length,
  }));
  if (!before.root) failures.push("the first run shows no tour before the lids close");
  if (before.page) failures.push("the tour's first page is in the window before the lids closed");
  // Drawn and composited already (so it is there at once when the lids open), but not to be seen.
  if (Number(before.light) > 0.02) failures.push(`the tour's light shows (opacity ${before.light}) before the lids closed`);
  if (before.intro !== 1) failures.push(`the tour asked for the intro ${before.intro} times`);
  await page.evaluate(() => window.__closeLid());
  await page.waitForTimeout(60);
  const after = await page.evaluate(() => ({
    page: Boolean(document.querySelector(".ob-act1 h1")) && Boolean([...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Skip tour")),
    fading: Boolean(document.querySelector(".ob-root.is-revealing")),
    light: getComputedStyle(document.querySelector(".ob-aurora-host")).opacity,
  }));
  if (!after.page) failures.push("the first page did not appear when the lids closed");
  if (after.fading) failures.push("the first page faded in under the closed lids instead of being there at once");
  if (after.light !== "1") failures.push(`the tour's light is not there (opacity ${after.light}) when the lids open`);
  return failures;
}

/** Without any word from the desktop effect, the tour fades in on its own, and soon. */
async function checkOpeningFallback(page) {
  const failures = [];
  await page.waitForTimeout(1200);
  if (await page.locator(".ob-act1").count()) failures.push("the first page appeared before the lids could have closed, with no cue");
  await page.waitForSelector(".ob-act1", { timeout: 3000 }).catch(() => failures.push("the first page never appeared without a cue from the desktop effect"));
  await settleOnboarding(page);
  return failures;
}

/** Walks from Act I to a target onboarding step (and optionally runs extra checks). */
function onboardingStep(target, extra, { checkFit = true } = {}) {
  return async (page) => {
    const failures = [];
    await settleOnboarding(page);
    const narrow = (await page.evaluate(() => window.innerWidth)) <= 520;
    const onPage = async (name) => {
      failures.push(...(await checkNoCrumb(page, `the ${name} page`)));
      failures.push(...(await checkFillsWindow(page, `the ${name} page`)));
      if (narrow && name !== "ready") failures.push(...(await checkSkipClear(page, `the narrow ${name} page`)));
    };
    if (target !== "blink") {
      failures.push(...(await watchPageChange(page, () => page.getByRole("button", { name: /See how it works/ }).click(), "page 1 -> 2")));
      await page.waitForSelector(".ob-act2", { timeout: 3000 });
      await onPage("light");
    }
    if (target === "rhythm" || target === "ready") {
      failures.push(...(await watchPageChange(page, () => page.getByRole("button", { name: /^Continue$/ }).click(), "page 2 -> 3")));
      await page.waitForSelector(".ob-act3", { timeout: 3000 });
      await onPage("rhythm");
    }
    if (target === "ready") {
      failures.push(...(await watchPageChange(page, () => page.getByRole("button", { name: /^Continue$/ }).click(), "page 3 -> 4")));
      await page.waitForSelector(".ob-act4", { timeout: 3000 });
      await onPage("ready");
      // And back: the same transition the other way.
      failures.push(...(await watchPageChange(page, () => page.getByRole("button", { name: "Back" }).click(), "page 4 -> 3")));
      failures.push(...(await watchPageChange(page, () => page.getByRole("button", { name: /^Continue$/ }).click(), "page 3 -> 4 again")));
      const focused = await page.evaluate(() => document.activeElement?.matches(".ob-act4 .ob-heading") ?? false);
      if (!focused) failures.push("the keyboard is not on the new page's heading after a page change");
    }
    if (checkFit) failures.push(...(await checkNoOverflow(page, `onboarding ${target}`)));
    if (extra) failures.push(...(await extra(page)));
    return failures;
  };
}

async function checkOnboardingDemo(page) {
  const failures = [];
  if (await page.locator(".ob-head-row, .ob-caption").count()) {
    failures.push("Act II must not render .ob-head-row or .ob-caption");
  }
  // The screen is the page: at least 70% of the window's width.
  const share = await page.evaluate(() => document.querySelector(".ob-screen").getBoundingClientRect().width / window.innerWidth);
  if (share < 0.7) failures.push(`the preview spans ${Math.round(share * 100)}% of the window's width`);
  if (await page.locator(".ob-stage-tilt, .ob-stage-sheen, .ob-stage-floor").count()) failures.push("the preview still tilts");
  // It plays the reminders one after another by itself: the nudge, then the eye break.
  if ((await page.getByRole("button", { name: /^Blink nudge/, pressed: true }).count()) !== 1) failures.push("the preview does not start with the nudge");
  if (!(await page.getByRole("button", { name: /^Blink nudge every 5 min$/ }).count())) failures.push("the nudge's tab does not say how often it comes");
  await page.waitForTimeout(4500);
  if ((await page.getByRole("button", { name: /^Eye break/, pressed: true }).count()) !== 1) failures.push("the preview did not go on to the eye break by itself");

  // The style switch is the real setting.
  const style = page.getByRole("group", { name: "Reminder style" });
  await style.getByRole("button", { name: "Minimised" }).click();
  await page.waitForTimeout(300);
  if ((await page.evaluate(() => window.__saved.style)) !== "minimal") failures.push("Minimised did not save style: minimal");
  if (!(await page.locator('.ob-screen[data-style="minimal"]').count())) failures.push("the preview did not follow the style set");
  await style.getByRole("button", { name: "Full" }).click();
  await page.waitForTimeout(300);
  if ((await page.evaluate(() => window.__saved.style)) !== "full") failures.push("Full did not save style: full");

  // A real nudge, from the button.
  const tests = () => page.evaluate(() => window.__invoked.filter((c) => c.cmd === "test_blink").length);
  const before = await tests();
  await page.getByRole("button", { name: "Try a nudge on this screen" }).click();
  await page.waitForTimeout(150);
  if ((await tests()) <= before) failures.push("Try a nudge on this screen did not invoke test_blink");
  if (!(await page.getByRole("button", { name: "Sent to your screen" }).count())) failures.push("Try a nudge on this screen does not say it was sent");
  if ((await page.getByRole("button", { name: /^Blink nudge/, pressed: true }).count()) !== 1) failures.push("trying a nudge did not play the nudge on the preview");

  await page.getByRole("button", { name: /^Eye break/ }).click();
  // The preview plays its one-second warning first; the screenshot is of the break screen.
  await page.waitForTimeout(3500);
  const count = (await page.locator(".ob-screen .obs-count").textContent()) ?? "";
  if (!/^0:1[6-9]$/.test(count)) {
    failures.push(`the preview's eye break is not counting down from the settings' 20 seconds (got ${JSON.stringify(count)})`);
  }
  if (await page.locator(".ob-screen.no-webgl").count()) failures.push("the preview fell back to CSS after another reminder was picked");
  failures.push(...(await checkNoOverflow(page, "the page with the preview")));
  return failures;
}

/** The top of the page's heading, in pixels from the top of the window. */
const headingTop = (page) => page.evaluate(() => Math.round(document.querySelector(".ob-content .ob-heading").getBoundingClientRect().top));

/** Where the page's heading and the steppers stand, to see that nothing moved. */
const rhythmLayout = (page) =>
  page.evaluate(() => {
    const top = (sel) => Math.round(document.querySelector(sel).getBoundingClientRect().top);
    return { heading: top(".ob-act3 .ob-heading"), steppers: top(".ob-steppers") };
  });

/** Act III: one decision, the pace. It applies intervals only, Custom follows the steppers, and nothing moves. */
async function checkOnboardingRhythm(page) {
  const failures = [];
  for (const gone of [".ob-timeline", ".ob-rhythm-grid", ".ob-sheet"]) {
    if (await page.locator(gone).count()) failures.push(`Act III must not render ${gone}`);
  }
  for (const name of ["Remind over fullscreen apps", "Hold reminders during calls", "Launch Blink at login"]) {
    if (await page.getByText(name).count()) failures.push(`Act III must not show "${name}"`);
  }
  if (/—/.test((await page.locator(".ob-act3").textContent()) ?? "")) failures.push("Act III uses an em dash");
  const pace = page.getByRole("group", { name: "Pace" });
  const pressed = async () => (await pace.getByRole("button", { pressed: true }).allTextContents()).join(",");
  if ((await pressed()) !== "20-20-20") failures.push(`the default settings show pace ${await pressed()}, not 20-20-20`);
  const start = await rhythmLayout(page);

  // Custom is what the steppers make, not a choice: pressing it changes nothing.
  await pace.getByRole("button", { name: "Custom" }).click({ force: true });
  await page.waitForTimeout(200);
  if ((await pressed()) !== "20-20-20") failures.push("pressing Custom changed the pace");

  await page.getByRole("button", { name: "Longer eye break interval" }).click();
  await page.waitForTimeout(250);
  if ((await page.evaluate(() => window.__saved.shortBreak.intervalSecs)) !== 1500) failures.push("Longer eye break interval did not save 25 min (1500 s)");
  if ((await pressed()) !== "Custom") failures.push(`after a stepper the pace shows ${await pressed()}, not Custom`);
  const custom = await rhythmLayout(page);

  // The pace keeps the style chosen on page 2.
  await page.evaluate(() => (window.__saved.style = "minimal"));
  await pace.getByRole("button", { name: "Spaced out" }).click();
  await page.waitForTimeout(250);
  const saved = await page.evaluate(() => window.__saved);
  if (saved.shortBreak.intervalSecs !== 1800 || saved.blink.intervalSecs !== 480 || saved.longBreak.intervalSecs !== 5400) failures.push("Spaced out did not save 8 / 30 / 90 min");
  if ((await pressed()) !== "Spaced out") failures.push(`after Spaced out the pace shows ${await pressed()}`);
  const spaced = await rhythmLayout(page);

  await pace.getByRole("button", { name: "20-20-20" }).click();
  await page.waitForTimeout(250);
  if ((await page.evaluate(() => window.__saved.blink.intervalSecs)) !== 300) failures.push("20-20-20 did not save a 5 min blink nudge");
  for (const [what, at] of [["Custom", custom], ["Spaced out", spaced], ["20-20-20", await rhythmLayout(page)]]) {
    if (at.heading !== start.heading || at.steppers !== start.steppers) {
      failures.push(`the page moved when the pace became ${what}: heading ${start.heading} -> ${at.heading}, steppers ${start.steppers} -> ${at.steppers}`);
    }
  }
  return failures;
}

/** Every page after the first puts its heading at the same height, centred in the window. */
async function checkHeadingAnchor(page) {
  const failures = [];
  const seen = {};
  // How far the heading's text is from the window's centre.
  const centre = () =>
    page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(".ob-content .ob-heading"));
      const text = range.getBoundingClientRect();
      return Math.round(text.left + text.width / 2 - window.innerWidth / 2);
    });
  await settleOnboarding(page);
  await page.getByRole("button", { name: /See how it works/ }).click();
  await page.waitForSelector(".ob-act2", { timeout: 3000 });
  await settleOnboarding(page);
  for (const [step, sel] of [["light", ".ob-act3"], ["rhythm", ".ob-act4"], ["ready", null]]) {
    seen[step] = await headingTop(page);
    const off = await centre();
    if (Math.abs(off) > 2) failures.push(`the ${step} page's heading is ${off}px off the window's centre`);
    if (sel) {
      await page.getByRole("button", { name: /^Continue$/ }).click();
      await page.waitForSelector(sel, { timeout: 3000 });
      await settleOnboarding(page);
    }
  }
  if (new Set(Object.values(seen)).size !== 1) failures.push(`the headings stand at different heights: ${JSON.stringify(seen)}`);
  return failures;
}

/** Act IV: says truthfully when the first reminder comes, where Blink lives, and starts at login. */
function checkOnboardingReady(expected, place = "menu bar") {
  return async (page) => {
    const failures = [];
    const line = ((await page.locator(".ob-act4 .ob-copy").textContent()) ?? "").trim();
    if (typeof expected === "string" ? line !== expected : !expected.test(line)) failures.push(`Act IV says ${JSON.stringify(line)}, not ${JSON.stringify(expected)}`);
    const lives = `Blink lives in your ${place}`;
    if (!(await page.getByText(lives).count())) failures.push(`Act IV does not say "${lives}"`);
    if (await page.locator(".ob-key .ob-tray-icon, .ob-key svg").count()) failures.push("the tray icon is drawn as a key cap");
    if ((await page.locator(".ob-act4 kbd.ob-key").count()) < 2) failures.push("Act IV lost its shortcut key caps");
    const login = page.getByRole("switch", { name: "Launch Blink at login" });
    await login.focus();
    await page.keyboard.press("Space");
    await page.waitForTimeout(250);
    if ((await page.evaluate(() => window.__saved.launchAtLogin)) !== true) failures.push("Launch Blink at login on the last page was not saved");
    const colour = await login.evaluate((el) => getComputedStyle(el.nextElementSibling).backgroundColor);
    if (colour !== "rgb(124, 92, 246)") failures.push(`the login switch is ${colour} when on, not the settings window's violet`);
    // Back off, so the screenshot shows the setting as it was, without a focus ring.
    await login.focus();
    await page.keyboard.press("Space");
    await login.blur();
    await page.waitForTimeout(250);
    if ((await page.getByRole("button", { name: "Start Blink" }).count()) !== 1 || (await page.getByRole("button", { name: "Open Settings" }).count()) !== 1) {
      failures.push("the first run's last page does not offer Start Blink and Open Settings");
    }
    return failures;
  };
}

/** Replayed from Settings, the last page has one way out: Done. */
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
  }));
  if (!closing.settings) failures.push("Settings went away before the lids closed");
  if (!closing.inert) failures.push("Settings can still be used while the lids close");
  if (closing.page) failures.push("the replayed tour's first page is in the window before the lids closed");
  if (Number(closing.hidden) > 0.02) failures.push(`the replayed tour shows over Settings (opacity ${closing.hidden}) before the lids closed`);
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
  }));
  if (open.settings || !open.page) failures.push("the replayed tour did not take the window over when the lids closed");
  if (!open.focused) failures.push("the keyboard is not on the replayed tour's heading");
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

/** Page 1 at about 1, 6 and 15 seconds after it appears: its light stays as it was. */
async function capturePage1(page) {
  const failures = [];
  await settleOnboarding(page);
  const t0 = Date.now();
  for (const at of [1, 6, 15]) {
    await page.waitForTimeout(Math.max(0, t0 + at * 1000 - Date.now()));
    await page.screenshot({ path: join(out, `first-run-page1-${at}s.png`) });
  }
  return failures;
}

/** Verifies Act IV offers Start Blink (and Open Settings) on first run, and tests the combined outro. */
async function checkOnboardingOutro(page) {
  const failures = [];
  await page.getByRole("button", { name: /Start Blink/ }).click();
  await page.waitForFunction(() => window.__invoked.some((c) => c.cmd === "plugin:window|close"), { timeout: 1500 }).catch(() => {});
  const calls = await page.evaluate(() => window.__invoked);
  if (!calls.some((c) => c.cmd === "play_tour_effect" && c.args?.effect === "outro")) {
    failures.push("Start Blink did not invoke play_tour_effect (outro)");
  }
  if (!calls.some((c) => c.cmd === "plugin:window|close")) failures.push("Start Blink did not close the onboarding window");
  return failures;
}

/** Picks another chime sound: the choice is saved and the selected button stays pressed. */
async function chooseChime(page) {
  const failures = [];
  const group = page.getByRole("group", { name: "Chime sound" });
  const felt = group.getByRole("button", { name: "Felt piano" });
  await felt.click();
  await page.waitForTimeout(250);
  if ((await page.evaluate(() => window.__saved.breakEndChime)) !== "feltPiano") {
    failures.push(`choosing Felt piano saved ${await page.evaluate(() => window.__saved.breakEndChime)}`);
  }
  if ((await felt.getAttribute("aria-pressed")) !== "true") {
    failures.push("Felt piano button is not marked pressed after click");
  }
  return failures;
}

/** While the tour shows, the scheduler holds the reminders (`Hold::Tour`). */
const touring = { state: "busy", heldBy: "tour", nextBreak: { kind: "short", inMs: 1_200_000 }, nextBlinkInMs: 300_000 };
const offHours = { state: "offHours", heldBy: "offHours", nextBreak: null, nextBlinkInMs: null, hoursBegin: { day: "mon", minute: 540, inDays: 3 } };
const hoursSettings = { ...settings, workHours: { ...settings.workHours, enabled: true } };
const nightSettings = { ...settings, workHours: { enabled: true, days: ["sun", "mon", "tue", "wed", "thu"], startMinute: 1320, endMinute: 360 } };

/** The pages after the overview, as the sidebar lists them. */
const PAGES = ["reminders", "breaks", "hours", "smartPause", "shortcuts", "general", "advanced"];
const NARROW = { width: 420, height: 900 };

/** The states to look at: [name, overview, settings, viewport, what to do once loaded (returns failed checks), appearance, other media features]. */
const states = [
  ["default", overview(), settings],
  ...PAGES.map((id) => [`page-${id}`, overview(), settings, undefined, on(id)]),
  ...PAGES.map((id) => [`light-page-${id}`, overview(), settings, undefined, on(id), "light"]),
  ["sidebar-keys", overview(), settings, undefined, sidebarKeys],
  ["chime-picked", overview(), settings, undefined, on("breaks", chooseChime)],
  ["first-run", overview({ busy: false, welcome: true }), settings, undefined, checkOnboardingHero],
  ["first-run-opening", overview({ busy: false, welcome: true }), settings, undefined, checkOpeningUnderLid, "dark", { cues: "hold" }],
  ["first-run-no-cue", overview({ busy: false, welcome: true }), settings, undefined, checkOpeningFallback, "dark", { cues: "none" }],
  ["first-run-page1-light", overview({ busy: false, welcome: true }), settings, undefined, capturePage1],
  ["onboarding-light", overview({ busy: false, welcome: true }), settings, undefined, onboardingStep("light", checkOnboardingDemo)],
  ["onboarding-rhythm", overview({ busy: false, welcome: true }), settings, undefined, onboardingStep("rhythm", checkOnboardingRhythm)],
  ["onboarding-ready", overview({ busy: false, welcome: true, status: touring }), settings, undefined, onboardingStep("ready", checkOnboardingReady("Your first blink nudge comes in 5 minutes."))],
  ["onboarding-ready-windows", overview({ busy: false, welcome: true, platform: "windows", status: touring }), settings, undefined, onboardingStep("ready", checkOnboardingReady("Your first blink nudge comes in 5 minutes.", "notification area"))],
  ["onboarding-ready-off-hours", overview({ busy: false, welcome: true, status: { ...offHours, hoursBegin: { day: "tue", minute: 540, inDays: 1 } } }), hoursSettings, undefined, onboardingStep("ready", checkOnboardingReady(/^You are outside your work hours, so reminders start tomorrow at 9:00\sAM\.$/))],
  ["onboarding-ready-no-blink", overview({ busy: false, welcome: true, status: touring }), { ...settings, blink: { ...settings.blink, enabled: false } }, undefined, onboardingStep("ready", checkOnboardingReady("Your first eye break comes in 20 minutes."))],
  ["onboarding-headings", overview({ busy: false, welcome: true, status: touring }), settings, undefined, checkHeadingAnchor],
  ["onboarding-replay", overview({ status: touring }), settings, undefined, checkReplayedTour, "dark", { cues: "hold" }],
  ["onboarding-outro", overview({ busy: false, welcome: true }), settings, undefined, onboardingStep("ready", checkOnboardingOutro)],
  ["onboarding-narrow", overview({ busy: false, welcome: true }), settings, NARROW, onboardingStep("light", undefined, { checkFit: false })],
  ["onboarding-narrow-rhythm", overview({ busy: false, welcome: true }), settings, NARROW, onboardingStep("rhythm", checkOnboardingRhythm, { checkFit: false })],
  ["onboarding-narrow-ready", overview({ busy: false, welcome: true, status: touring }), settings, NARROW, onboardingStep("ready", undefined, { checkFit: false })],
  ["held-fullscreen", overview({ status: { state: "busy", heldBy: "fullscreen", nextBreak: null }, signals: { fullscreen: true } }), { ...settings, smartPause: { ...settings.smartPause, fullscreen: "never" } }],
  ["held-fullscreen-link", overview({ status: { state: "busy", heldBy: "fullscreen", nextBreak: null }, signals: { fullscreen: true } }), { ...settings, smartPause: { ...settings.smartPause, fullscreen: "never" } }, undefined, followNote],
  ["paused", overview({ status: { state: "paused", pausedUntil: Date.now() + 1_740_000, nextBreak: null, nextBlinkInMs: null } }), settings],
  ["strict-break", overview({ status: { state: "onBreak", nextBreak: null, current: { phase: "break", kind: "short", startedAt: Date.now() - 5_000, endsAt: Date.now() + 15_000, strict: true, minimal: false } } }), { ...settings, strictMode: true }, undefined, strictBreak],
  ["on-break", overview({ status: { state: "onBreak", nextBreak: null, current: { phase: "break", kind: "short", startedAt: Date.now() - 5_000, endsAt: Date.now() + 15_000, strict: false, minimal: false } } }), settings],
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
  ["shortcut-recorded", overview(), settings, undefined, on("shortcuts", recordShortcut)],
  ["zoomed", overview(), settings, undefined, zoomIn],
  ["closed-while-typing", overview(), settings, undefined, on("breaks", negativeThenClose)],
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
  ["light-onboarding-more-contrast", overview({ busy: false, welcome: true }), settings, undefined, onboardingStep("ready", contrastAndMotion), "light", { contrast: "more", reducedMotion: "reduce" }],
];

const browser = await chromium.launch();
const report = [];
// One state by name (`node scripts/settings-preview.mjs light-page-general`), or all of them.
const only = process.argv.slice(2);
// The window's size as it opens (`surfaces::open_settings`).
for (const [name, ov, st, viewport = { width: 880, height: 660 }, act, scheme = "dark", { cues = "lid", ...media } = {}] of states.filter(([name]) => only.length === 0 || only.includes(name))) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 2, colorScheme: scheme, ...media });
  const errors = [];
  page.on("pageerror", (e) => errors.push(process.env.STACK ? e.stack : e.message));
  await page.addInitScript(
    ({ ov, st, weeks, cues }) => {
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
          switch (cmd) {
            case "get_settings":
              return structuredClone(saved);
            case "get_overview":
              return structuredClone(ov);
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
                  if (cues === "lid") setTimeout(() => cue("closed"), 1100);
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
    { ov, st, cues, weeks: Array.from({ length: EARLIER_WEEKS + 1 }, (_, w) => history(true, w)) },
  );
  await page.goto(`${base}/settings.html`);
  await page.waitForSelector(".pane main > *, .ob-root");
  await page.waitForTimeout(300);
  if (act) errors.push(...(await act(page)).map((f) => `check failed: ${f}`));
  // The whole page in one view: the save bar, fixed below the bottom edge, stays out of it.
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: viewport.width, height });
  await page.screenshot({ path: join(out, `${name}.png`) });
  await page.addScriptTag({ content: axeSource });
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
await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2));
console.log(`${report.length} states. Screenshots and report.json in ${out}`);
process.exitCode = report.some((r) => r.axe.length || r.contrast.length || r.errors.length || r.untabbable.length) ? 1 : 0;
