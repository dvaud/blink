import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  api,
  errorMessage,
  formatDuration,
  isAppError,
  type DesktopApp,
  type Hold,
  type Overview,
  type RemindPolicy,
  type ReminderSettings,
  type Settings,
  type SettingsError,
  type State,
  type WorkHours,
} from "../lib/api";
import { CHIME_OPTIONS, chime } from "../effects/chime";
import { acceleratorKeys, formatAccelerator, recordKey, speakAccelerator, type Platform } from "./shortcut";
import { log } from "../lib/log";
import { Onboarding, OnboardingCurtain } from "./Onboarding";
import { REMIND_OPTIONS } from "./onboardingModel";
import { SettingsQueue } from "./settingsQueue";
import { PAGES, Sidebar, pageLabel, type Badge, type PageId } from "./Sidebar";
import { NO_DEADLINES, deadlines, settle, untilNextSecond, type Deadlines } from "./countdown";
import { startSky } from "./sky";
import { stepped } from "./stepping";
import { describeUpdate } from "./update";
import { Week } from "./Week";
import { WEEK, crossesMidnight, describeHoursBegin, minutesToTime, timeToMinutes, toggleDay } from "./workHours";

/** How often the overview is read again on every page but "Advanced" (every second). */
const OVERVIEW_EVERY_MS = 5000;

const STATE_LABEL: Record<State, string> = {
  working: "Active",
  idle: "Away",
  busy: "Holding reminders",
  paused: "Paused",
  excluded: "Paused by an app",
  offHours: "Outside your hours",
  warning: "Break soon",
  onBreak: "On a break",
};

/** How validation errors name a field (`SettingsError.field`); the error's message follows it. */
const FIELD_LABEL: Record<string, string> = {
  blink: "Blink nudge",
  "blink.intervalSecs": "Blink nudge interval",
  "blink.durationSecs": "Blink nudge duration",
  shortBreak: "Eye break",
  "shortBreak.intervalSecs": "Eye break interval",
  "shortBreak.durationSecs": "Eye break duration",
  longBreak: "Long break",
  "longBreak.intervalSecs": "Long break interval",
  "longBreak.durationSecs": "Long break duration",
  preBreakWarningSecs: "The warning before a break",
  snoozeSecs: "Snooze time",
  "smartPause.idleThresholdSecs": "Away time",
  excludedApps: "The list of apps that pause Blink",
  workHours: "Work hours",
  "workHours.days": "Work days",
  "workHours.startMinute": "The start of work hours",
  "workHours.endMinute": "The end of work hours",
  "shortcuts.takeBreak": "The shortcut to take a break",
  "shortcuts.togglePause": "The shortcut to pause and resume",
  "shortcuts.skipBreak": "The shortcut to skip a break",
  "shortcuts.snoozeBreak": "The shortcut to snooze a break",
};

const SHORTCUTS: { key: keyof Settings["shortcuts"]; label: string }[] = [
  { key: "takeBreak", label: "Take a break" },
  { key: "togglePause", label: "Pause / resume" },
  { key: "skipBreak", label: "Skip break" },
  { key: "snoozeBreak", label: "Snooze break" },
];

/** What the choice means for reminders over a fullscreen app. The words themselves are the tour's (`REMIND_OPTIONS`). */
const FULLSCREEN_HINT: Record<RemindPolicy, string> = {
  never: "Reminders wait until the app is closed, for 2 hours at most.",
  minimal: "A thin line of light on the screen edges.",
  always: "Breaks cover the app.",
};

const CALLS_HINT: Record<RemindPolicy, string> = {
  never: "Reminders wait while the microphone is in use, for 2 hours at most.",
  minimal: "A call is whenever the microphone is in use.",
  always: "Breaks cover the call.",
};

/** The settings a note can lead to: the row's `data-setting`. */
type SettingId = "fullscreen" | "calls" | "excludedApps" | "workHours" | "style" | "secondSnooze";

/** Something the status says, and where it is decided. */
type Note = { text: string; at?: { page: PageId; setting: SettingId } };

const FULLSCREEN_SETTING = { page: "smartPause", setting: "fullscreen" } as const;
const CALLS_SETTING = { page: "smartPause", setting: "calls" } as const;

/** What reminders are waiting for (`headline`), and what the user can't tell from that. */
const HOLD_REASON: Record<Hold, Note & { headline: string }> = {
  fullscreen: { headline: "Waiting for a fullscreen app", text: "It may be behind another window or on another display.", at: FULLSCREEN_SETTING },
  call: { headline: "Waiting for your call to end", text: "The microphone is in use.", at: CALLS_SETTING },
  offHours: { headline: "Outside your work hours", text: "You're outside your work hours. Screen time still counts.", at: { page: "hours", setting: "workHours" } },
  excludedApp: { headline: "Paused by an app", text: "No reminders, and no screen time counted.", at: { page: "smartPause", setting: "excludedApps" } },
  tour: { headline: "Waiting for the welcome tour", text: "Reminders start afresh when it closes." },
};

/** Reminders waited so long that they now play anyway, minimised (`MAX_HOLD_MS` in the scheduler). Never the work hours or an excluded app: they are the user's choice, no signal. */
const OUTLASTED_REASON: Partial<Record<Hold, Note>> = {
  fullscreen: { text: "A fullscreen app has been open for over 2 hours, so reminders are minimised.", at: FULLSCREEN_SETTING },
  call: { text: "The microphone has been in use for over 2 hours, so reminders are minimised.", at: CALLS_SETTING },
  tour: { text: "The welcome tour has been open for over 2 hours, so reminders are minimised." },
};

/** The settings kept under "Advanced" are away from their defaults. */
const advancedInUse = (s: Settings) => s.style === "minimal" || s.strictMode || s.powerSaving;

/** "Eye break interval must be between 30 s and 24 h." */
function describeProblems(fields: SettingsError[]): string {
  return fields.map((f) => `${FIELD_LABEL[f.field] ?? f.field} ${f.message}.`).join(" ");
}

/**
 * A message in the bar at the bottom: a change the app refused, or an action that failed. Each
 * one is a new object, so putting one away with OK never hides a later one with the same text.
 */
type Notice = { text: string } | null;

/** The settings window's title (`surfaces::open_settings`), and its title while the tour fills it. */
const SETTINGS_TITLE = "Blink Settings";
const TOUR_TITLE = "Blink";

function setWindowTitle(title: string) {
  void getCurrentWindow()
    .setTitle(title)
    .catch((err) => log.warn(`could not title the window ${JSON.stringify(title)}: ${errorMessage(err)}`));
}

/** The window's settings queue, so a close can wait for it (see `closeWhenSaved`). */
let activeQueue: SettingsQueue<Settings> | null = null;

/**
 * Closing the window first applies a number still being typed (leaving the field applies it)
 * and waits for the saves, so closing doesn't drop a change. After two seconds it closes anyway
 * and logs it: a save already sent still reaches the app, changes waiting behind it don't.
 */
export function closeWhenSaved() {
  void getCurrentWindow().onCloseRequested(async () => {
    if (!(await changesSaved())) log.warn("settings window closed while a change was still being saved");
  });
}

/** Applies a number still being typed and waits for the saves, two seconds at most. Whether they all got through. */
function changesSaved(): Promise<boolean> {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  const settled = (activeQueue?.settled() ?? Promise.resolve()).then(() => true);
  const late = new Promise<boolean>((done) => window.setTimeout(() => done(false), 2000));
  return Promise.race([settled, late]);
}

/** "Quit Blink": like closing the window, it first lets the changes be saved. */
async function quit() {
  if (!(await changesSaved())) log.warn("Blink quit while a change was still being saved");
  await api.quit();
}

/**
 * The settings, applied as they are changed, the way macOS settings windows work: a switch or a
 * choice applies at once, a number when it is entered (Return, Tab, or clicking elsewhere). A
 * change the app rejects is dropped on its own (`SettingsQueue`), its field is marked and the
 * reason shown until the next change.
 */
function useSettings() {
  const [saved, setSaved] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [problem, setProblem] = useState<unknown>(null);
  const queue = useRef<SettingsQueue<Settings> | null>(null);

  useEffect(() => {
    api.getSettings().then(
      (s) => {
        queue.current = activeQueue = new SettingsQueue(s, api.saveSettings, (state) => {
          setSaved(state.saved);
          setDraft(state.draft);
          setProblem(state.error);
        });
        setSaved(s);
        setDraft(s);
      },
      (err) => setProblem(err),
    );
  }, []);

  const change = useCallback((patch: (s: Settings) => Settings) => queue.current?.change(patch) ?? Promise.resolve(false), []);
  /** Each field (or group) the last rejected change named, with why. */
  const invalid = new Map(isAppError(problem) && problem.code === "invalidSettings" ? problem.fields.map((f) => [f.field, describeProblems([f])]) : []);
  // One notice object per rejection: each rejection is a new error, so the same mistake made
  // again after OK is a new notice and is shown again (the dismissed one is compared by identity).
  const rejection = useMemo<Notice>(() => {
    if (problem === null) return null;
    return { text: isAppError(problem) && problem.code === "invalidSettings" && problem.fields.length > 0 ? describeProblems(problem.fields) : errorMessage(problem) };
  }, [problem]);
  return { saved, draft, change, invalid, rejection };
}

export function App() {
  const { saved, draft, change, invalid, rejection } = useSettings();
  const [overview, setOverview] = useState<Overview | null>(null);
  /** When the overview's counts of time left run out, on this window's clock (`countdown.ts`). */
  const [due, setDue] = useState<Deadlines>(NO_DEADLINES);
  const show = useCallback((next: Overview) => {
    setOverview(next);
    const now = Date.now();
    setDue((previous) => settle(previous, deadlines(next.status, now), now));
  }, []);
  /** An action (a button) that failed; a rejected setting is `rejection`. */
  const [failure, setFailure] = useState<Notice>(null);
  const [dismissed, setDismissed] = useState<Notice>(null);
  /** The welcome onboarding was finished or dismissed. */
  const [welcomed, setWelcomed] = useState(false);
  /** Opened manually via "Welcome tour" in General settings. */
  const [tourOpen, setTourOpen] = useState(false);
  /**
   * The replayed tour's first page is on screen. Until then Settings stays as it is (and can't be
   * used) while the desktop's lids close over it; the tour appears under them.
   */
  const [tourShown, setTourShown] = useState(false);
  /** Lifts the silk eyelid over Settings after leaving the tour through the closing curtain. */
  const [revealRun, setRevealRun] = useState<{ id: number; mode: "reveal" } | null>(null);
  /** The page shown; the window opens on the overview. */
  const [page, setPage] = useState<PageId>("overview");
  const headline = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  /** Opens a setting's page with the keyboard on it, which also shows which row it is. */
  const goTo = useCallback((to: PageId, setting: SettingId) => {
    setPage(to);
    window.requestAnimationFrame(() => {
      const control = document.querySelector<HTMLElement>(`main [data-setting="${setting}"] :is(input, select, button[aria-pressed="true"])`);
      (control ?? title.current)?.focus({ focusVisible: true } as FocusOptions);
    });
  }, []);
  /** The page is scrolled: the bar with its name then covers what passes under it. */
  const [scrolled, setScrolled] = useState(false);
  const sky = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 0);
    window.addEventListener("scroll", onScroll, { passive: true });
    // The sky's lights drift on a timer (`sky.ts`), standing still while the window can't be seen.
    const stopSky = sky.current ? startSky(sky.current) : undefined;
    return () => {
      window.removeEventListener("scroll", onScroll);
      stopSky?.();
    };
  }, []);

  // A new page starts at its top. (Braces: newer browsers return a promise from `scrollTo`, and an
  // effect may only return its cleanup.)
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [page]);

  const lastOverviewJson = useRef<string | null>(null);
  /** Reads the overview again now; set by the effect below for the page shown. */
  const refreshOverview = useRef<() => void>(() => {});
  useEffect(() => {
    let active = true;
    // Only "Advanced" reads every second, for its live detection readings. The overview's
    // counts tick on by themselves between two reads (`Remaining`): reading and redrawing the
    // whole window every second cost about 1.8 % of a core (an M4, 2026-12-15).
    const intervalMs = page === "advanced" ? 1000 : OVERVIEW_EVERY_MS;
    const refresh = () => {
      if (document.hidden) return;
      void api.getOverview().then(
        (next) => {
          if (!active) return;
          const json = JSON.stringify(next);
          if (json === lastOverviewJson.current) return;
          lastOverviewJson.current = json;
          show(next);
        },
        () => {},
      );
    };
    refreshOverview.current = refresh;
    const onVisibility = () => {
      if (!document.hidden) refresh();
    };
    refresh();
    const id = window.setInterval(refresh, intervalMs);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      refreshOverview.current = () => {};
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [page]);

  // A count on the overview ran out: what comes next is the scheduler's to say. Asked a moment
  // later, once its ticker (500 ms) has moved on, and once however many counts ran out.
  const dueTimer = useRef<number | undefined>(undefined);
  const onDue = useCallback(() => {
    if (dueTimer.current !== undefined) return;
    dueTimer.current = window.setTimeout(() => {
      dueTimer.current = undefined;
      refreshOverview.current();
    }, 600);
  }, []);
  useEffect(() => () => window.clearTimeout(dueTimer.current), []);

  const act = useCallback(async (action: () => Promise<void>) => {
    try {
      await action();
      setFailure(null);
      const next = await api.getOverview();
      lastOverviewJson.current = JSON.stringify(next);
      show(next);
    } catch (err) {
      setFailure({ text: errorMessage(err) });
    }
  }, []);

  const notice = failure ?? rejection;
  const shownNotice = notice !== dismissed ? notice : null;
  /** Why the last rejected change named this field, or the group it belongs to; undefined if it didn't. */
  const bad = (field: string) => invalid.get(field) ?? invalid.get(field.split(".")[0]);
  const reminderErrors = (group: string) => ({
    interval: bad(`${group}.intervalSecs`),
    duration: bad(`${group}.durationSecs`),
  });
  const showOnboarding = Boolean(draft && overview && (tourOpen || (overview.welcome && !welcomed)));
  /** The tour fills the window: the first run's from the start, a replayed one once it is shown. */
  const tourOnScreen = showOnboarding && (!tourOpen || tourShown);

  // Reminders wait while the tour shows (`Hold::Tour`), and their intervals start afresh after it.
  // A replay holds them from the click on, while the lids close.
  useEffect(() => {
    if (!showOnboarding) return;
    void api.setTourOpen(true).catch((err) => log.warn(`could not hold reminders for the tour: ${errorMessage(err)}`));
    return () => void api.setTourOpen(false).catch((err) => log.warn(`could not end the tour's hold: ${errorMessage(err)}`));
  }, [showOnboarding]);

  // The window is titled "Blink" while the tour fills it, "Blink Settings" (`surfaces.rs`) otherwise.
  // On macOS the tour also reaches under the title bar, so the window is one surface (the user
  // asked for the white strip to go); elsewhere the command changes nothing.
  useEffect(() => {
    if (!tourOnScreen) return;
    setWindowTitle(TOUR_TITLE);
    const seamless = (on: boolean) =>
      void api.setTourChrome(on).catch((err) => log.warn(`could not ${on ? "hide" : "restore"} the title bar for the tour: ${errorMessage(err)}`));
    seamless(true);
    return () => {
      setWindowTitle(SETTINGS_TITLE);
      seamless(false);
    };
  }, [tourOnScreen]);

  const notices = (inSettings: boolean) => (
    <footer className={shownNotice ? "show" : ""}>
      <span className="notice" role="alert">{shownNotice?.text}</span>
      {shownNotice && (
        <button
          tabIndex={0}
          onClick={() => {
            setFailure(null);
            setDismissed(notice);
            // The button goes away: keep the keyboard where the problem is (or at the top).
            if (inSettings) (document.querySelector<HTMLElement>("main [aria-invalid=true]") ?? headline.current ?? title.current)?.focus();
          }}
        >
          OK
        </button>
      )}
    </footer>
  );

  /** The tour makes way for the settings page. */
  const leaveTour = () => {
    setWelcomed(true);
    setTourOpen(false);
    setTourShown(false);
    // Keep keyboard and VoiceOver anchored on the settings page once onboarding closes.
    window.requestAnimationFrame(() => headline.current?.focus());
  };

  const onboarding =
    showOnboarding && draft && overview ? (
      <Onboarding
        overview={overview}
        draft={draft}
        mode={tourOpen ? "tour" : "firstRun"}
        change={change}
        onPlayTourEffect={(effect) => void api.playTourEffect(effect).catch((err) => log.warn(`could not play the tour's ${effect}: ${errorMessage(err)}`))}
        onShown={() => setTourShown(true)}
        onOpenSettings={(viaCurtain = false) => {
          if (viaCurtain) setRevealRun({ id: Date.now(), mode: "reveal" });
          leaveTour();
        }}
        onStartBlink={() => {
          // The tour has faded out by now: if the window can't close, Settings must take its place.
          void getCurrentWindow()
            .close()
            .catch((err) => {
              log.error(`closing the window after the tour: ${errorMessage(err)}`);
              leaveTour();
            });
        }}
      />
    ) : null;

  if (tourOnScreen) {
    return (
      <>
        {onboarding}
        {notices(false)}
      </>
    );
  }

  const unavailable = overview?.shortcutProblems.length ?? 0;
  const badges: Partial<Record<PageId, Badge>> = {
    ...(draft && advancedInUse(draft) ? { advanced: { text: "On", spoken: "in use", tone: "accent" } } : {}),
    ...(overview?.update.state === "ready" ? { general: { text: "Update", spoken: "an update is ready", tone: "accent" } } : {}),
    ...(unavailable > 0 ? { shortcuts: { text: String(unavailable), spoken: `${unavailable} unavailable`, tone: "warn" } } : {}),
  };
  const shown = PAGES.find((p) => p.id === page)!;

  return (
    <>
      {/* A replayed tour, hidden over Settings until the desktop's lids have closed. */}
      {onboarding}
      <div className="app" inert={onboarding !== null || undefined}>
      {revealRun && <OnboardingCurtain run={revealRun} onFinished={() => setRevealRun(null)} />}
      <div className="sky" aria-hidden="true" ref={sky}>
        <i />
        <i />
        <i />
      </div>
      <Sidebar page={page} onPage={setPage} state={overview ? { id: overview.status.state, label: STATE_LABEL[overview.status.state] } : null} badges={badges} />

      <div className="pane">
        <header className={`pane-head ${scrolled ? "scrolled" : ""}`}>
          <div className="inner">
            <h1 id="page-title" ref={title} tabIndex={-1}>{shown.label}</h1>
          </div>
        </header>

        <main aria-labelledby="page-title">
          {page === "overview" && overview && (
            <>
              <StatusCard overview={overview} due={due} onDue={onDue} settings={saved} headline={headline} onSetting={goTo} act={act} />
              <Week history={overview.history} firstDay={overview.firstDay} />
            </>
          )}

          {/* Both are needed: the platform decides how shortcuts are shown and which switches exist. */}
          {page !== "overview" && draft && overview && (
            <Controls page={page} draft={draft} saved={saved} change={change} bad={bad} badExactly={(field) => invalid.get(field)} reminderErrors={reminderErrors} overview={overview} act={act} onSetting={goTo} onOpenTour={() => setTourOpen(true)} />
          )}
        </main>
      </div>

      {notices(true)}
      </div>
    </>
  );
}

/** The page's settings. Only the page shown is built: a control exists once, where the sidebar says. */
function Controls(props: {
  page: Exclude<PageId, "overview">;
  draft: Settings;
  saved: Settings | null;
  change: (patch: (s: Settings) => Settings) => Promise<boolean>;
  bad: (field: string) => string | undefined;
  /** Why the last rejected change named exactly this field (not its group). */
  badExactly: (field: string) => string | undefined;
  reminderErrors: (group: string) => { interval?: string; duration?: string };
  overview: Overview;
  act: (action: () => Promise<void>) => Promise<void>;
  onSetting: (page: PageId, setting: SettingId) => void;
  onOpenTour: () => void;
}) {
  const { page, draft, saved, change, bad, reminderErrors, overview, act } = props;
  const platform: Platform = overview.platform;
  const mac = platform === "macos";
  const minimal = draft.style === "minimal";
  const alwaysMinimised = (
    <button type="button" tabIndex={0} className="link" onClick={() => props.onSetting("advanced", "style")}>
      Always minimised
    </button>
  );
  /** Shortcuts that are set but couldn't be registered (another app has them). */
  const unavailable = overview.shortcutProblems;

  switch (page) {
    case "reminders":
      return (
        <>
          <Group label="Reminders" className="table reminders">
            <div className="thead" aria-hidden="true">
              <span />
              <span>Every</span>
              <span>For</span>
              <span />
            </div>
            <ReminderRow
              name="Blink nudges"
              hint="Light dips over the screen like an eyelid."
              value={draft.blink}
              invalid={reminderErrors("blink")}
              every={1}
              lasts={{ unit: "s", step: 1 }}
              onChange={(patch) => change((s) => ({ ...s, blink: { ...s.blink, ...patch } }))}
            />
            <ReminderRow
              name="Eye breaks"
              hint="A short look into the distance."
              value={draft.shortBreak}
              invalid={reminderErrors("shortBreak")}
              every={1}
              lasts={{ unit: "s", step: 5 }}
              onChange={(patch) => change((s) => ({ ...s, shortBreak: { ...s.shortBreak, ...patch } }))}
            />
            <ReminderRow
              name="Long breaks"
              hint="Time away from the desk."
              value={draft.longBreak}
              invalid={reminderErrors("longBreak")}
              every={5}
              lasts={{ unit: "min", step: 1 }}
              onChange={(patch) => change((s) => ({ ...s, longBreak: { ...s.longBreak, ...patch } }))}
            />
          </Group>
          {/* What a minimised break doesn't have is switched off here, and why is said once. */}
          <Group title="Breaks" hint={minimal ? <>{alwaysMinimised} is on: breaks have no warning and no chime.</> : undefined}>
            <Field label="Warning before a break" hint="0 turns it off." disabled={minimal}>
              {(describedBy) => (
                <NumberInput label="Warning before a break, in seconds" describedBy={describedBy} disabled={minimal} value={draft.preBreakWarningSecs} unit="s" step={5} min={0} invalid={bad("preBreakWarningSecs")} onChange={(v) => change((s) => ({ ...s, preBreakWarningSecs: Math.round(v) }))} />
              )}
            </Field>
            <Field label="Snooze for">
              {(describedBy) => (
                <NumberInput label="Snooze for, in minutes" describedBy={describedBy} value={draft.snoozeSecs / 60} unit="min" invalid={bad("snoozeSecs")} onChange={(v) => change((s) => ({ ...s, snoozeSecs: Math.round(v * 60) }))} />
              )}
            </Field>
            <Toggle
              setting="secondSnooze"
              label="Minimise on second snooze"
              hint={draft.strictMode && !minimal ? "Not in strict mode." : "The break comes back as a thin line on the screen edges."}
              disabled={minimal || draft.strictMode}
              checked={draft.minimiseOnSecondSnooze}
              onChange={(minimiseOnSecondSnooze) => change((s) => ({ ...s, minimiseOnSecondSnooze }))}
            />
            <Segmented
              label="Chime when a break ends"
              disabled={minimal}
              value={draft.breakEndSound ? draft.breakEndChime : "off"}
              options={CHIMES}
              onChange={(choice) => {
                if (choice === "off") return void change((s) => ({ ...s, breakEndSound: false }));
                // Choosing a sound plays it, also the one that is on already.
                void chime(choice).catch((err) => log.warn(`no chime preview: ${errorMessage(err)}`));
                void change((s) => ({ ...s, breakEndSound: true, breakEndChime: choice }));
              }}
            />
          </Group>
        </>
      );

    case "hours":
      return (
        <WorkHoursSection
          hours={draft.workHours}
          bad={bad}
          badDays={props.badExactly("workHours.days")}
          onChange={(patch) => change((s) => ({ ...s, workHours: { ...s.workHours, ...patch(s.workHours) } }))}
        />
      );

    case "smartPause": {
      const { idleEnabled, idleThresholdSecs, fullscreen, calls } = draft.smartPause;
      const patchSmart = (patch: Partial<Settings["smartPause"]>) => change((s) => ({ ...s, smartPause: { ...s.smartPause, ...patch } }));
      // The one choice "Always minimised" overrules, and the only time it has to be mentioned here.
      const remindHint = (policy: RemindPolicy, hints: Record<RemindPolicy, string>) =>
        minimal && policy === "always" ? <>Still minimised: {alwaysMinimised} is on.</> : hints[policy];
      return (
        <>
          <Group label="Smart pause">
            <AwayRow
              enabled={idleEnabled}
              minutes={idleThresholdSecs / 60}
              invalid={bad("smartPause.idleThresholdSecs")}
              onEnabled={(on) => patchSmart({ idleEnabled: on })}
              onMinutes={(v) => patchSmart({ idleThresholdSecs: Math.round(v * 60) })}
            />
            <Segmented
              setting="fullscreen"
              label="Reminders in fullscreen apps"
              hint={remindHint(fullscreen, FULLSCREEN_HINT)}
              value={fullscreen}
              options={REMIND}
              onChange={(value) => patchSmart({ fullscreen: value })}
            />
            <Segmented
              setting="calls"
              label="Reminders during calls"
              hint={remindHint(calls, CALLS_HINT)}
              value={calls}
              options={REMIND}
              onChange={(value) => patchSmart({ calls: value })}
            />
          </Group>
          <ExcludedApps apps={draft.excludedApps} problem={bad("excludedApps")} onChange={(patch) => change((s) => ({ ...s, excludedApps: patch(s.excludedApps) }))} />
        </>
      );
    }

    case "shortcuts":
      return (
        <Group label="Keyboard shortcuts" className="table shortcuts" note="They work in any app. Click one to change it.">
          {SHORTCUTS.map(({ key, label }) => {
            const field = `shortcuts.${key}`;
            const taken = draft.shortcuts[key] === saved?.shortcuts[key] ? unavailable.find((p) => p.field === field) : undefined;
            return (
              <Field key={key} label={label} labelable={false} className="trow">
                {(describedBy) => (
                  <ShortcutInput
                    label={label}
                    describedBy={describedBy}
                    value={draft.shortcuts[key]}
                    platform={platform}
                    invalid={bad(field) !== undefined || taken !== undefined}
                    unavailable={taken ? `${formatAccelerator(draft.shortcuts[key] ?? "", platform)} ${taken.message}.` : null}
                    onChange={(value) => change((s) => ({ ...s, shortcuts: { ...s.shortcuts, [key]: value } }))}
                  />
                )}
              </Field>
            );
          })}
        </Group>
      );

    case "general":
      return (
        <>
          <Group title={mac ? "Startup and menu bar" : "Startup and notification area"}>
            <Toggle label="Launch Blink at login" checked={draft.launchAtLogin} onChange={(launchAtLogin) => change((s) => ({ ...s, launchAtLogin }))} />
            <Toggle
              label={mac ? "Show Blink in the menu bar" : "Show Blink in the notification area"}
              hint={draft.menuBarIcon ? undefined : `To get back to this window, open Blink from ${mac ? "Spotlight or Applications" : "the Start menu"}.`}
              checked={draft.menuBarIcon}
              onChange={(menuBarIcon) => change((s) => ({ ...s, menuBarIcon }))}
            />
            {mac && (
              <Toggle
                label="Show the time to the next break in the menu bar"
                disabled={!draft.menuBarIcon}
                checked={draft.menuBarTimer}
                onChange={(menuBarTimer) => change((s) => ({ ...s, menuBarTimer }))}
              />
            )}
          </Group>
          <Group title="Updates">
            <Toggle
              label="Update Blink automatically"
              hint="New versions install when Blink restarts."
              checked={draft.autoUpdate}
              onChange={(autoUpdate) => change((s) => ({ ...s, autoUpdate }))}
            />
            <UpdateRow overview={overview} act={act} />
          </Group>
          <Group title="More">
            <div className="row">
              <span className="text">
                <span>Welcome tour</span>
              </span>
              <button tabIndex={0} onClick={props.onOpenTour}>Open tour</button>
            </div>
            {/* The menu of the icon is where Blink is quit; without the icon, here. */}
            {!draft.menuBarIcon && (
              <div className="row">
                <span className="text">
                  <span>Blink keeps running when this window is closed</span>
                </span>
                <button tabIndex={0} onClick={() => act(quit)}>Quit Blink</button>
              </div>
            )}
          </Group>
        </>
      );

    case "advanced":
      return (
        <>
          <Group label="Advanced">
            <Toggle
              setting="style"
              label="Always minimised"
              hint="Every reminder is only a thin line of light on the screen edges."
              checked={minimal}
              onChange={(on) => change((s) => ({ ...s, style: on ? "minimal" : "full" }))}
            />
            <Toggle label="Strict mode" hint="Breaks can't be skipped, snoozed or paused." checked={draft.strictMode} onChange={(strictMode) => change((s) => ({ ...s, strictMode }))} />
            <Toggle
              label="Power saving"
              hint="Reminders move less smoothly and use less battery."
              checked={draft.powerSaving}
              onChange={(powerSaving) => change((s) => ({ ...s, powerSaving }))}
            />
          </Group>
          <Detection signals={overview.signals} excludedApp={overview.excludedApp} fullscreenElsewhere={overview.fullscreenElsewhere} />
        </>
      );
  }
}

/**
 * The work hours: a switch, the days (each one a button that is pressed or not, like the choices
 * of `Segmented`) and the time they run from and to. Outside them no reminder comes by itself.
 */
function WorkHoursSection(props: {
  hours: WorkHours;
  bad: (field: string) => string | undefined;
  /** Why the last rejected change refused the days. */
  badDays: string | undefined;
  /** Changes some of the hours' fields, from the hours in effect. */
  onChange: (patch: (h: WorkHours) => Partial<WorkHours>) => void;
}) {
  const { hours, bad, badDays, onChange } = props;
  const daysLabel = useId();
  const daysHint = useId();
  const timesHint = useId();
  const off = !hours.enabled;
  const timesNote = hours.endMinute === 0 ? "Ends at midnight." : crossesMidnight(hours) ? "Ends the next day." : undefined;
  return (
    <Group label="Work hours">
      <Toggle
        setting="workHours"
        label="Remind me only during my work hours"
        hint="Screen time counts outside them too."
        checked={hours.enabled}
        onChange={(enabled) => onChange(() => ({ enabled }))}
      />
      <div className={`row segmented-field ${off ? "off" : ""}`} role="group" aria-labelledby={daysLabel} aria-describedby={badDays ? daysHint : undefined}>
        <span className="text">
          <span id={daysLabel}>Days</span>
          {badDays && <small id={daysHint} className="problem">{badDays}</small>}
        </span>
        <span className={`segmented ${badDays ? "invalid" : ""}`}>
          {WEEK.map(({ day, short, name }) => (
            <button key={day} type="button" tabIndex={0} disabled={off} aria-pressed={hours.days.includes(day)} onClick={() => onChange((h) => ({ days: toggleDay(h.days, day) }))}>
              <span aria-hidden="true">{short}</span>
              <span className="sr-only">{name}</span>
            </button>
          ))}
        </span>
      </div>
      <div className={`row hours ${off ? "off" : ""}`}>
        <span className="text">
          <span>Hours</span>
          {timesNote && <small id={timesHint}>{timesNote}</small>}
        </span>
        <span className="reminder-fields">
          <span aria-hidden="true">from</span>
          <TimeInput label="Work hours from" disabled={off} describedBy={timesNote ? timesHint : undefined} value={hours.startMinute} invalid={bad("workHours.startMinute")} onChange={(startMinute) => onChange(() => ({ startMinute }))} />
          <span aria-hidden="true">to</span>
          <TimeInput label="Work hours to" disabled={off} describedBy={timesNote ? timesHint : undefined} value={hours.endMinute} invalid={bad("workHours.endMinute")} onChange={(endMinute) => onChange(() => ({ endMinute }))} />
        </span>
      </div>
    </Group>
  );
}

/**
 * A time of day, shown and typed in the system's 12- or 24-hour form (the platform's own time
 * field). Like `NumberInput` it applies when it is entered: on Return or on leaving the field, so
 * a half-typed time is never saved. Esc, or an emptied field, puts back the time in effect.
 */
function TimeInput(props: { label: string; describedBy?: string; disabled: boolean; value: number; invalid?: string; onChange: (minute: number) => void }) {
  const { label, value, invalid, onChange } = props;
  const reasonId = useId();
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    const minute = text === null ? null : timeToMinutes(text);
    // Entered again unchanged still counts: it clears a mark left by a rejected value.
    if (minute !== null) onChange(minute);
    setText(null);
  };
  return (
    <span className={`number time ${invalid ? "invalid" : ""}`}>
      <input
        type="time"
        tabIndex={0}
        disabled={props.disabled}
        step={60}
        aria-label={label}
        aria-describedby={[props.describedBy, invalid ? reasonId : null].filter(Boolean).join(" ") || undefined}
        aria-invalid={invalid !== undefined}
        title={invalid}
        value={text ?? minutesToTime(value)}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") {
            e.preventDefault();
            setText(null);
          }
        }}
        onBlur={commit}
      />
      {invalid && <span className="sr-only" id={reasonId}>{invalid}</span>}
    </span>
  );
}

/** How often the list of open apps to choose from is read again, while it is shown. */
const OPEN_APPS_EVERY_MS = 2000;

/** Upper and lower case are the same app (`DesktopApp::is` in the core). */
const sameApp = (a: DesktopApp, b: DesktopApp) => a.id.toLowerCase() === b.id.toLowerCase();

/**
 * The apps that pause Blink completely while they are open: none unless the user adds one. An
 * app is added by choosing it from the apps that are open now, so its name never has to be
 * typed or looked up; the list is read again every two seconds, since the menu of a `<select>`
 * is built from what is there when it opens.
 */
function ExcludedApps(props: {
  apps: DesktopApp[];
  /** Why the last change to the list was refused. */
  problem: string | undefined;
  /** Changes the list, from the list in effect. */
  onChange: (patch: (apps: DesktopApp[]) => DesktopApp[]) => void;
}) {
  const { apps, problem, onChange } = props;
  const [open, setOpen] = useState<DesktopApp[] | null>(null);
  const labelId = useId();
  const hintId = useId();
  const picker = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    let shown = true;
    const read = () => {
      // Not while the window can't be seen: nobody is choosing from the list then.
      if (document.hidden) return;
      void api.openApps().then(
        (found) => shown && setOpen(found ?? []),
        (err) => log.warn(`could not list the open apps: ${errorMessage(err)}`),
      );
    };
    read();
    const id = window.setInterval(read, OPEN_APPS_EVERY_MS);
    return () => {
      shown = false;
      window.clearInterval(id);
    };
  }, []);

  const choices = (open ?? []).filter((app) => !apps.some((excluded) => sameApp(excluded, app)));
  const none = open === null ? "Looking for open apps…" : open.length === 0 ? "No app is open" : "Every open app is on the list";
  return (
    <Group title="Pause while these apps are open" hint="Reminders stop, and screen time isn't counted.">
      {apps.map((app) => (
        <div className="row" key={app.id}>
          <span className="text">
            <span title={app.id}>{app.name}</span>
          </span>
          <button
            type="button"
            tabIndex={0}
            aria-label={`Remove ${app.name}`}
            onClick={() => {
              onChange((list) => list.filter((a) => !sameApp(a, app)));
              // The button goes away with its row: keep the keyboard in the list.
              picker.current?.focus();
            }}
          >
            Remove
          </button>
        </div>
      ))}
      <div className="row" data-setting="excludedApps">
        <span className="text">
          <span id={labelId}>Add an app</span>
          {problem && <small id={hintId} className="problem">{problem}</small>}
        </span>
        <span className="select">
          <select
            ref={picker}
            tabIndex={0}
            aria-labelledby={labelId}
            aria-describedby={problem ? hintId : undefined}
            aria-invalid={problem !== undefined}
            value=""
            onChange={(e) => {
              const app = choices.find((a) => a.id === e.target.value);
              if (app) onChange((list) => (list.some((a) => sameApp(a, app)) ? list : [...list, app]));
            }}
          >
            <option value="" disabled>
              {choices.length > 0 ? "Choose an open app…" : none}
            </option>
            {choices.map((app) => (
              <option key={app.id} value={app.id}>{app.name}</option>
            ))}
          </select>
        </span>
      </div>
    </Group>
  );
}

/** What the detection reads right now: why reminders wait, or not. */
function Detection({ signals, excludedApp, fullscreenElsewhere }: { signals: Overview["signals"]; excludedApp: string | null; fullscreenElsewhere: boolean }) {
  // In front: it decides what kind of reminder comes. Elsewhere: how it is drawn on that display,
  // or, with `never`, that it waits.
  const fullscreen = signals.fullscreen ? "in front" : fullscreenElsewhere ? "other display" : signals.fullscreenOpen ? "in the background" : "no";
  return (
    <Group title="Detection right now" className="signals">
      <Signal label="Idle" value={`${Math.floor(signals.idleMs / 1000)} s`} />
      <Signal label="Fullscreen app" value={fullscreen} on={fullscreen !== "no"} />
      <Signal label="Microphone in use" value={signals.inCall ? "yes" : "no"} on={signals.inCall} />
      <Signal label="Pausing app" value={signals.excludedApp ? (excludedApp ?? "yes") : "no"} on={signals.excludedApp} />
    </Group>
  );
}

/** What Blink is doing and why, and what can be done about it now: pause, start a reminder, or end the one that is on. */
function StatusCard({ overview, due, onDue, settings, headline: ref, onSetting, act }: {
  overview: Overview;
  /** When its counts of time left run out (`countdown.ts`). */
  due: Deadlines;
  /** A count ran out: read the overview again. */
  onDue: () => void;
  settings: Settings | null;
  headline: RefObject<HTMLDivElement | null>;
  onSetting: (page: PageId, setting: SettingId) => void;
  act: (action: () => Promise<void>) => Promise<void>;
}) {
  const { status, signals } = overview;
  const startLabel = useId();
  // Why reminders are waiting or look different, so that silence is never a mystery.
  let note: Note | null = null;
  if (status.heldBy === "call" && settings?.smartPause.calls === "minimal") note = { text: "If it stays in use for a minute, reminders come minimised.", at: CALLS_SETTING };
  else if (status.heldBy) note = HOLD_REASON[status.heldBy];
  else if (status.outlasted) note = OUTLASTED_REASON[status.outlasted] ?? null;
  else if (settings?.style === "minimal") note = { text: "Reminders are always minimised.", at: { page: "advanced", setting: "style" } };
  else if (status.minimisedBySnooze) note = { text: "Snoozed twice, so this break is minimised.", at: { page: "reminders", setting: "secondSnooze" } };
  else if (signals.fullscreen && settings?.smartPause.fullscreen === "minimal") note = { text: "A fullscreen app is in front, so reminders are minimised.", at: FULLSCREEN_SETTING };
  else if (signals.inCall && settings?.smartPause.calls === "minimal") note = { text: "The microphone is in use, so reminders are minimised.", at: CALLS_SETTING };
  else if (overview.fullscreenElsewhere && settings?.smartPause.fullscreen === "minimal") note = { text: "A fullscreen app is on another display, so reminders are minimised there.", at: FULLSCREEN_SETTING };
  let headline: ReactNode = STATE_LABEL[status.state];
  if (status.state === "working" && status.nextBreak) {
    headline = (
      <>
        {status.nextBreak.kind === "long" ? "Long break" : "Eye break"} in <Remaining ms={status.nextBreak.inMs} until={due.nextBreak} onDue={onDue} />
      </>
    );
  } else if (status.state === "working") {
    headline = "Breaks are off";
  } else if (status.state === "idle") {
    headline = "Paused while you're away";
  } else if (status.state === "busy" && status.heldBy) {
    headline = status.heldBy === "call" && settings?.smartPause.calls === "minimal" ? "Microphone in use" : HOLD_REASON[status.heldBy].headline;
  } else if (status.state === "offHours") {
    headline = status.hoursBegin ? `Back ${describeHoursBegin(status.hoursBegin)}` : STATE_LABEL.offHours;
  } else if (status.state === "excluded") {
    headline = overview.excludedApp ? `Paused while ${overview.excludedApp} is open` : "Paused while an excluded app is open";
  } else if (status.state === "paused") {
    headline = status.pausedUntil ? (
      <>
        Paused for <Remaining ms={0} until={due.pausedUntil} onDue={onDue} />
      </>
    ) : (
      "Paused until you resume"
    );
  } else if (status.current) {
    headline = (
      <>
        {status.current.kind === "long" ? "Long break" : "Eye break"} {status.current.phase === "break" ? "ends" : "starts"} in <Remaining ms={0} until={due.current} onDue={onDue} />
      </>
    );
  }
  // As the tray's menu (`Status::can_pause`, `can_end`): a break in strict mode can't be ended or paused.
  const { current } = status;
  const strictBreak = current?.strict === true && current.phase === "break";
  return (
    <section className="rows status" aria-label="Status">
      <div className="row status-head">
        <span className="text">
          <span className="headline" ref={ref} tabIndex={-1}>{headline}</span>
          {/* Held reminders don't come when their count says: the headline says what they wait for. */}
          {status.nextBlinkInMs !== null && status.state === "working" && (
            <span className="sub">
              Blink nudge in <Remaining ms={status.nextBlinkInMs} until={due.nextBlink} onDue={onDue} />
            </span>
          )}
        </span>
        {status.state === "paused" ? (
          <button tabIndex={0} className="primary" onClick={() => act(api.resume)}>Resume</button>
        ) : (
          !strictBreak && <PauseMenu act={act} />
        )}
      </div>
      {note && (
        <div className="row note">
          <span className="text">
            <span>{note.text}</span>
          </span>
          {note.at && (
            <button type="button" tabIndex={0} className="link" onClick={() => onSetting(note.at!.page, note.at!.setting)}>
              Open {pageLabel(note.at.page)}
            </button>
          )}
        </div>
      )}
      {strictBreak ? (
        <div className="row note">
          <span className="text">
            <span>Strict mode: this break can't be skipped, snoozed or paused.</span>
          </span>
        </div>
      ) : (
        <div className="row start" role="group" aria-labelledby={startLabel}>
          <span className="text">
            <span id={startLabel}>{current ? (current.phase === "break" ? "This break" : "The next break") : "Start now"}</span>
          </span>
          <span className="buttons">
            {current ? (
              <>
                {current.phase === "warning" && <button tabIndex={0} onClick={() => act(() => api.takeBreak(current.kind))}>Start now</button>}
                <button tabIndex={0} onClick={() => act(api.snoozeBreak)}>Snooze</button>
                <button tabIndex={0} onClick={() => act(api.skipBreak)}>Skip</button>
              </>
            ) : (
              <>
                <button tabIndex={0} onClick={() => act(api.testBlink)}>Blink nudge</button>
                <button tabIndex={0} onClick={() => act(() => api.takeBreak("short"))}>Eye break</button>
                <button tabIndex={0} onClick={() => act(() => api.takeBreak("long"))}>Long break</button>
              </>
            )}
          </span>
        </div>
      )}
    </section>
  );
}

/** How long to pause: the tray menu's choices, in its words. */
const PAUSES: { id: string; label: string; start: () => Promise<void> }[] = [
  { id: "30", label: "For 30 minutes", start: () => api.pause(30) },
  { id: "60", label: "For 1 hour", start: () => api.pause(60) },
  { id: "tomorrow", label: "Until tomorrow", start: api.pauseUntilTomorrow },
  { id: "open", label: "Until I resume", start: () => api.pause(null) },
];

/** "Pause", which opens the system's own menu of lengths. Choosing one pauses at once. */
function PauseMenu({ act }: { act: (action: () => Promise<void>) => Promise<void> }) {
  return (
    <span className="select pause">
      <select
        tabIndex={0}
        aria-label="Pause"
        value=""
        onChange={(e) => {
          const pause = PAUSES.find((p) => p.id === e.target.value);
          if (pause) void act(pause.start);
        }}
      >
        <option value="" disabled hidden>Pause</option>
        {PAUSES.map(({ id, label }) => (
          <option key={id} value={id}>{label}</option>
        ))}
      </select>
    </span>
  );
}

/**
 * Time left, as `formatDuration` writes it. A count that runs (`until`, when it runs out on this
 * window's clock) ticks down here once a second, redrawing only this text, and says when it runs
 * out; a count that stands still shows `ms` as read. It stops while the window is hidden.
 */
function Remaining({ ms, until, onDue }: { ms: number; until: number | null; onDue: () => void }) {
  const [, tick] = useState(0);
  const due = useRef(onDue);
  due.current = onDue;
  useEffect(() => {
    if (until === null) return;
    // Only a count seen running out says so. One read as run out already stays at 0:00 until the
    // next read: the scheduler holds a nudge that is due during a call, and asking again at once
    // would go on for as long as the call does.
    let running = until > Date.now();
    let id: number | undefined;
    const step = () => {
      window.clearTimeout(id);
      id = undefined;
      if (document.hidden) return;
      tick((n) => n + 1);
      const left = until - Date.now();
      if (left > 0) id = window.setTimeout(step, untilNextSecond(left));
      else if (running) {
        running = false;
        due.current();
      }
    };
    step();
    document.addEventListener("visibilitychange", step);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener("visibilitychange", step);
    };
  }, [until]);
  return <>{formatDuration(until === null ? ms : until - Date.now())}</>;
}

function Signal({ label, value, on = false }: { label: string; value: string; on?: boolean }) {
  return (
    <div className={`signal ${on ? "on" : ""}`}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

/**
 * A group of rows in one panel, under its title. A group that is all of its page has no title
 * to show (the page's says it) and takes a `label` instead. `note` is small print under the panel.
 */
function Group({ title, label, hint, note, className = "", children }: { title?: string; label?: string; hint?: ReactNode; note?: string; className?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="group" aria-labelledby={title ? id : undefined} aria-label={title ? undefined : label}>
      {title && (
        <div className="group-head">
          <h2 id={id}>{title}</h2>
          {hint && <p>{hint}</p>}
        </div>
      )}
      <div className={`rows ${className}`}>{children}</div>
      {note && <p className="hint">{note}</p>}
    </section>
  );
}

/**
 * A labelled row with one control. The control gets the id of the hint, to use as its
 * description. `labelable` is false for controls a `<label>` can't name (the shortcut field):
 * those name themselves. `disabled` is for the row's text; the control is told on its own.
 */
function Field({ label, hint, labelable = true, disabled = false, className = "row", children }: { label: string; hint?: string; labelable?: boolean; disabled?: boolean; className?: string; children: (describedBy: string | undefined) => ReactNode }) {
  const hintId = useId();
  const Row = labelable ? "label" : "div";
  return (
    <Row className={`field ${className} ${disabled ? "off" : ""}`}>
      <span className="text">
        <span>{label}</span>
        {hint && <small id={hintId}>{hint}</small>}
      </span>
      {children(hint ? hintId : undefined)}
    </Row>
  );
}

function UpdateRow({ overview, act }: { overview: Overview; act: (action: () => Promise<void>) => Promise<void> }) {
  const { text, action } = describeUpdate(overview.update, Date.now());
  return (
    <div className="row">
      <span className="text">
        <span>Blink {overview.version}</span>
        <small>{text}</small>
      </span>
      {/* Read out when the state changes, not when "checked 5 min ago" ticks on. */}
      <span className="sr-only" aria-live="polite">{UPDATE_SPOKEN[overview.update.state]}</span>
      {action === "check" && (
        <button tabIndex={0} onClick={() => act(async () => void (await api.checkForUpdates()))}>Check now</button>
      )}
      {action === "install" && (
        <button tabIndex={0} className="primary" onClick={() => act(api.installUpdate)}>Restart to update</button>
      )}
    </div>
  );
}

const UPDATE_SPOKEN: Record<Overview["update"]["state"], string> = {
  unavailable: "",
  idle: "",
  checking: "Checking for updates.",
  upToDate: "Blink is up to date.",
  downloading: "Downloading an update.",
  ready: "An update is ready. It installs when Blink restarts.",
  failed: "Updating failed.",
};

/** Serializes `recordShortcut` IPC calls so switching directly between fields preserves order. */
let recordChain: Promise<void> = Promise.resolve();
function enqueueRecordShortcut(active: boolean): Promise<void> {
  const next = recordChain.then(() =>
    api.recordShortcut(active).catch((err) => log.warn(`could not ${active ? "start" : "end"} recording a shortcut: ${errorMessage(err)}`)),
  );
  recordChain = next;
  return next;
}

/**
 * A global shortcut: shows the keys, and records new ones when clicked. Global shortcuts are
 * off while recording, so pressing a registered one reaches this field instead of starting it.
 */
function ShortcutInput(props: {
  label: string;
  describedBy: string | undefined;
  value: string | null;
  platform: Platform;
  invalid: boolean;
  /** Why the shortcut set here doesn't work (another app has it). */
  unavailable: string | null;
  /** Resolves with whether the app took the new shortcut. */
  onChange: (v: string | null) => Promise<boolean>;
}) {
  const { label, value, platform, invalid, unavailable, onChange } = props;
  const [recording, setRecording] = useState(false);
  const [held, setHeld] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  /** What a screen reader is told when recording starts or ends. */
  const [spokenNews, setSpokenNews] = useState("");
  const recordingRef = useRef(false);
  const problemId = useId();
  const unavailableId = useId();
  /** The key that removes the shortcut, by the name on the keyboard. */
  const removeKey = platform === "macos" ? "Delete" : "Backspace";

  /** Starts or ends recording. Resolves once the app has its shortcuts back (or off). */
  const setActive = useCallback(async (active: boolean, news = "") => {
    if (recordingRef.current === active) return;
    recordingRef.current = active;
    setRecording(active);
    setHeld("");
    setProblem(null);
    setSpokenNews(active ? `Recording. Press the new keys; Escape cancels, ${removeKey} removes the shortcut.` : news);
    await enqueueRecordShortcut(active);
  }, [removeKey]);
  /**
   * Ends recording, then saves: while recording, the app registers no shortcuts, so a shortcut
   * saved before the end would not be tried, and one another app holds would be accepted. The
   * news is spoken once the app has taken it; a rejection is spoken by the notice instead.
   */
  const finish = async (accelerator: string | null, news: string) => {
    await setActive(false);
    if (await onChange(accelerator)) setSpokenNews(news);
  };
  // Leaving the page mid-recording must turn the shortcuts back on.
  useEffect(() => () => void setActive(false), [setActive]);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (!recording) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        void setActive(true);
      }
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const result = recordKey(e.nativeEvent, platform);
    switch (result.kind) {
      case "pending":
        setHeld(result.accelerator);
        break;
      case "invalid":
        setProblem(result.reason);
        break;
      case "cancel":
        void setActive(false, "Not changed.");
        break;
      case "clear":
        void finish(null, "Shortcut removed.");
        break;
      case "done":
        void finish(result.accelerator, `Set to ${speakAccelerator(result.accelerator, platform)}.`);
        break;
    }
  };

  /** The keys as key caps: the ones held while recording, the shortcut otherwise. */
  const caps = acceleratorKeys(recording ? held : (value ?? ""), platform).map((key, i) => (
    <Fragment key={i}>
      {i > 0 ? " " : null}
      <kbd>{key}</kbd>
    </Fragment>
  ));
  const ways = `${value ? `${removeKey} removes it, ` : ""}Esc cancels`;
  const prompt = (
    <>
      Press the new keys <small>{ways}</small>
    </>
  );
  const shown = recording ? (held ? <>{caps}…</> : prompt) : value ? caps : "Add shortcut";
  const spoken = recording ? (held ? "recording" : `Press the new keys ${ways}`) : value ? speakAccelerator(value, platform) : "none";
  const described = [props.describedBy, problem && recording ? problemId : null, unavailable && !recording ? unavailableId : null].filter(Boolean).join(" ");
  return (
    <span className="shortcut-wrap">
      <span
        role="button"
        tabIndex={0}
        aria-label={`${label} shortcut: ${spoken}`}
        aria-invalid={invalid}
        aria-describedby={described || undefined}
        title={problem ?? undefined}
        className={`shortcut ${recording ? "recording" : ""} ${invalid || problem ? "invalid" : ""} ${value || recording ? "" : "empty"}`}
        onClick={(e) => {
          e.preventDefault();
          void setActive(!recording, "Not changed.");
        }}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => {
          // Releasing a modifier: show what is still held.
          const result = recording ? recordKey(e.nativeEvent, platform) : null;
          if (result?.kind === "pending") setHeld(result.accelerator);
        }}
        onBlur={() => void setActive(false, "Not changed.")}
      >
        {shown}
      </span>
      {problem && recording && <small className="shortcut-problem" id={problemId} role="alert">{problem}</small>}
      {unavailable && !recording && <small className="shortcut-problem" id={unavailableId}>{unavailable}</small>}
      <span className="sr-only" role="status">{spokenNews}</span>
    </span>
  );
}

function ReminderRow(props: {
  name: string;
  hint?: string;
  value: ReminderSettings;
  /** Which of the two numbers the last rejected change named. */
  invalid: { interval?: string; duration?: string };
  /** The step of the interval's arrows, in minutes. */
  every: number;
  /** The unit the duration is set in, and the step of its arrows. */
  lasts: { unit: "s" | "min"; step: number };
  /** Changes some of the reminder's fields, and only those: the others keep what is in effect. */
  onChange: (patch: Partial<ReminderSettings>) => void;
}) {
  const { name, value, invalid, onChange, every, lasts } = props;
  const durationFactor = lasts.unit === "min" ? 60 : 1;
  const off = !value.enabled;
  const nameId = useId();
  const hintId = useId();
  return (
    <div className={`trow reminder ${off ? "off" : ""}`}>
      <span className="text">
        <span id={nameId}>{name}</span>
        {props.hint && <small id={hintId}>{props.hint}</small>}
      </span>
      {/* The words stand in for the column headings where the table is too narrow for them. */}
      <span className="reminder-fields">
        <span className="word" aria-hidden="true">every</span>
        <NumberInput label={`${name}: every how many minutes`} disabled={off} value={value.intervalSecs / 60} unit="min" step={every} invalid={invalid.interval} onChange={(v) => onChange({ intervalSecs: Math.round(v * 60) })} />
        <span className="word" aria-hidden="true">for</span>
        <NumberInput
          label={`${name}: for how many ${lasts.unit === "min" ? "minutes" : "seconds"}`}
          disabled={off}
          value={value.durationSecs / durationFactor}
          unit={lasts.unit}
          step={lasts.step}
          invalid={invalid.duration}
          onChange={(v) => onChange({ durationSecs: Math.round(v * durationFactor) })}
        />
      </span>
      <Switch labelledBy={nameId} describedBy={props.hint ? hintId : undefined} checked={value.enabled} onChange={(enabled) => onChange({ enabled })} />
    </div>
  );
}

/** "Pause while I'm away": how long without input counts as away, and the switch, in one row. */
function AwayRow(props: { enabled: boolean; minutes: number; invalid: string | undefined; onEnabled: (on: boolean) => void; onMinutes: (v: number) => void }) {
  const { enabled, minutes, invalid, onEnabled, onMinutes } = props;
  const labelId = useId();
  const hintId = useId();
  return (
    <div className={`row away ${enabled ? "" : "off"}`}>
      <span className="text">
        <span id={labelId}>Pause while I'm away</span>
        <small id={hintId}>After this long without keyboard or mouse.</small>
      </span>
      <NumberInput label="Away after, in minutes" describedBy={hintId} disabled={!enabled} value={minutes} unit="min" invalid={invalid} onChange={onMinutes} />
      <Switch labelledBy={labelId} describedBy={hintId} checked={enabled} onChange={onEnabled} />
    </div>
  );
}

/** Holding an arrow of a number field down: the first repeat comes after a moment, the others quickly. */
const REPEAT_AFTER_MS = 400;
const REPEAT_EVERY_MS = 70;

/**
 * A number that applies when it is entered: on Return, Tab or clicking elsewhere, as in a macOS
 * settings window, and with each step of the arrow keys or the field's arrows. Esc puts back the
 * value in effect; so does an empty or unreadable field. The arrows are the window's own: WebKit
 * and Chromium draw theirs differently, between the number and its unit, and step by the same
 * amount as may be typed. Any number can be typed; `step` is for the arrows.
 */
function NumberInput(props: {
  label: string;
  describedBy?: string;
  value: number;
  unit: string;
  step?: number;
  /** Where the arrows stop going down; one step, unless 0 means something. */
  min?: number;
  disabled?: boolean;
  /** Why the app rejected the last value entered here; the field is marked and describes it. */
  invalid?: string;
  onChange: (v: number) => void;
}) {
  const { label, value, unit, step = 1, min = step, disabled = false, invalid, onChange } = props;
  const reasonId = useId();
  const field = useRef<HTMLInputElement>(null);
  const shown = Number.isFinite(value) ? String(+value.toFixed(2)) : "";
  // The text being typed, so the field can be empty or half-typed ("1.") without snapping back.
  const [text, setText] = useState<string | null>(null);
  const commit = (input: HTMLInputElement) => {
    // Entered again unchanged still counts: it clears a mark left by a rejected value.
    if (text !== null && text.trim() !== "" && Number.isFinite(input.valueAsNumber)) onChange(readable(input.valueAsNumber));
    setText(null);
  };
  /** One step from the number shown, typed or in effect. */
  const move = (direction: 1 | -1) => {
    const from = field.current?.valueAsNumber ?? NaN;
    const next = stepped(Number.isFinite(from) ? from : value, step, direction, min);
    setText(null);
    if (next !== value) onChange(next);
  };
  // A held arrow steps from the latest number, not from the one it was pressed at.
  const latest = useRef(move);
  latest.current = move;
  const repeat = useRef<number | undefined>(undefined);
  const release = useCallback(() => {
    window.clearTimeout(repeat.current);
    window.removeEventListener("pointerup", release);
    window.removeEventListener("pointercancel", release);
  }, []);
  useEffect(() => release, [release]);
  const press = (direction: 1 | -1) => (e: ReactPointerEvent) => {
    // Not a right click. The press leaves the keyboard where it is, then takes it to the number.
    if (e.button !== 0 || disabled) return;
    e.preventDefault();
    field.current?.focus();
    release();
    const again = (after: number) => {
      latest.current(direction);
      repeat.current = window.setTimeout(() => again(REPEAT_EVERY_MS), after);
    };
    again(REPEAT_AFTER_MS);
    // Released anywhere, also outside the field after dragging out of it.
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
  };
  return (
    <span className={`number ${invalid ? "invalid" : ""}`}>
      <input
        ref={field}
        type="number"
        disabled={disabled}
        aria-label={label}
        // The reason stays with the field after the notice is put away.
        aria-describedby={[props.describedBy, invalid ? reasonId : null].filter(Boolean).join(" ") || undefined}
        aria-invalid={invalid !== undefined}
        title={invalid}
        min={0}
        step="any"
        value={text ?? shown}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            move(e.key === "ArrowUp" ? 1 : -1);
          }
          if (e.key === "Enter") commit(e.currentTarget);
          if (e.key === "Escape") {
            e.preventDefault();
            setText(null);
          }
        }}
        onBlur={(e) => commit(e.currentTarget)}
      />
      <span className="unit" aria-hidden="true">{unit}</span>
      <span className="steps" aria-hidden="true">
        <i onPointerDown={press(1)} />
        <i onPointerDown={press(-1)} />
      </span>
      {invalid && <span className="sr-only" id={reasonId}>{invalid}</span>}
    </span>
  );
}

/**
 * A number the app can read: settings are whole, unsigned numbers of seconds. A negative or huge
 * one becomes a number above every allowed range (not 0, which some fields allow), so the app
 * rejects it with that range ("must be between 0 s and 2 min") instead of a message about the
 * number's type, or taking it as something else.
 */
const readable = (n: number) => (n < 0 ? 1_000_000 : Math.min(n, 1_000_000));

type Choice<T extends string> = { value: T; label: string; icon?: ReactNode };

/** A choice between a few options, all in view: one of them is pressed. */
function Segmented<T extends string>(props: { label: string; hint?: ReactNode; setting?: SettingId; disabled?: boolean; value: T; options: readonly Choice<T>[]; onChange: (v: T) => void }) {
  const { label, hint, setting, disabled = false, value, options, onChange } = props;
  const labelId = useId();
  const hintId = useId();
  return (
    <div className={`row segmented-field ${disabled ? "off" : ""}`} data-setting={setting} role="group" aria-labelledby={labelId} aria-describedby={hint ? hintId : undefined}>
      <span className="text">
        <span id={labelId}>{label}</span>
        {hint && <small id={hintId}>{hint}</small>}
      </span>
      <span className="segmented">
        {options.map((option) => (
          <button key={option.value} type="button" tabIndex={0} disabled={disabled} aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
            {option.icon}
            {option.label}
          </button>
        ))}
      </span>
    </div>
  );
}

/** A small screen: empty, with light round its edges, or covered. What "Minimised" means, without a sentence. */
const SCREEN: Record<RemindPolicy, ReactNode> = {
  never: <rect x="1" y="1" width="14" height="10" rx="2" fill="none" stroke="currentColor" />,
  minimal: <rect x="1.4" y="1.4" width="13.2" height="9.2" rx="1.6" fill="none" stroke="currentColor" strokeWidth="2.25" />,
  always: <rect x="0.5" y="0.5" width="15" height="11" rx="2.5" fill="currentColor" />,
};

/** The tour's choices, each with its picture. */
const REMIND: Choice<RemindPolicy>[] = REMIND_OPTIONS.map((option) => ({
  ...option,
  icon: (
    <svg viewBox="0 0 16 12" aria-hidden="true">
      {SCREEN[option.value]}
    </svg>
  ),
}));

/** The chime a break ends with; "Off" is `breakEndSound`, the others are `breakEndChime`. */
const CHIMES: Choice<"off" | Settings["breakEndChime"]>[] = [{ value: "off", label: "Off" }, ...CHIME_OPTIONS];

/** A row with a switch at its end. The hint is the switch's description, not part of its name. */
function Toggle({ label, hint, setting, disabled = false, checked, onChange }: { label: string; hint?: string; setting?: SettingId; disabled?: boolean; checked: boolean; onChange: (v: boolean) => void }) {
  const labelId = useId();
  const hintId = useId();
  return (
    <label className={`row toggle ${disabled ? "off" : ""}`} data-setting={setting}>
      <span className="text">
        <span id={labelId}>{label}</span>
        {hint && <small id={hintId}>{hint}</small>}
      </span>
      <input
        type="checkbox"
        role="switch"
        tabIndex={0}
        aria-labelledby={labelId}
        aria-describedby={hint ? hintId : undefined}
        disabled={disabled}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="switch" aria-hidden="true" />
    </label>
  );
}

/** A switch by itself, named and described by text elsewhere in its row. */
function Switch({ labelledBy, describedBy, checked, onChange }: { labelledBy: string; describedBy?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle">
      <input type="checkbox" role="switch" tabIndex={0} aria-labelledby={labelledBy} aria-describedby={describedBy} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="switch" aria-hidden="true" />
    </label>
  );
}
