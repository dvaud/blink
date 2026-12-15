import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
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
import { SettingsQueue } from "./settingsQueue";
import { PAGES, Sidebar, pageLabel, type Badge, type PageId } from "./Sidebar";
import { NO_DEADLINES, deadlines, settle, untilNextSecond, type Deadlines } from "./countdown";
import { startSky } from "./sky";
import { describeUpdate } from "./update";
import { Week } from "./Week";
import { WEEK, crossesMidnight, describeHoursBegin, minutesToTime, timeToMinutes, toggleDay } from "./workHours";

/** How often the overview is read again on every page but "Smart pause" (every second). */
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
  excludedApps: "The list of excluded apps",
  workHours: "Work hours",
  "workHours.days": "Work days",
  "workHours.startMinute": "The start of work hours",
  "workHours.endMinute": "The end of work hours",
  "shortcuts.takeBreak": "The shortcut to take a break",
  "shortcuts.togglePause": "The shortcut to pause and resume",
  "shortcuts.skipBreak": "The shortcut to skip a break",
  "shortcuts.snoozeBreak": "The shortcut to snooze a break",
};

const SHORTCUTS: { key: keyof Settings["shortcuts"]; label: string; hint: string }[] = [
  { key: "takeBreak", label: "Take a break", hint: "An eye break now, or the break a warning announces." },
  { key: "togglePause", label: "Pause / resume", hint: "Pauses until you press it again." },
  { key: "skipBreak", label: "Skip break", hint: "Skips the warning or break that is showing." },
  { key: "snoozeBreak", label: "Snooze break", hint: "Postpones it by the snooze time." },
];

/** Whether reminders play while a fullscreen app (a film, a game, slides) is in front, or during a call. */
const REMIND: { value: RemindPolicy; label: string }[] = [
  { value: "never", label: "Never" },
  { value: "minimal", label: "Only minimised" },
  { value: "always", label: "Always" },
];

const FULLSCREEN_HINT: Record<RemindPolicy, string> = {
  never: "Reminders wait until the app in front is no longer fullscreen. After 2 hours of waiting they play minimised. A fullscreen app on another display is left alone.",
  minimal: "Over a fullscreen app, reminders are only a thin line of light on the screen edges. Nothing is covered or stopped.",
  always: "Reminders play over a fullscreen app as they do anywhere else: a break covers it.",
};

const CALLS_HINT: Record<RemindPolicy, string> = {
  never: "Reminders wait while the microphone is in use. After 2 hours of waiting they play minimised.",
  minimal: "Reminders wait for the first minute, then are only a thin line of light on the screen edges.",
  always: "The microphone is ignored: a break covers a call too.",
};

/** Something the status says, and the page where it is decided. */
type Note = { text: string; page?: PageId };

/** Why reminders are waiting, and where that is decided. */
const HOLD_REASON: Record<Hold, Note> = {
  fullscreen: { text: "Reminders wait while a fullscreen app is in front. To get them anyway, change “Remind on fullscreen”.", page: "reminders" },
  call: { text: "Reminders wait while the microphone is in use. To get them anyway, change “Remind during calls”.", page: "smartPause" },
  offHours: { text: "Outside your work hours no reminder comes by itself; screen time still counts. Breaks, the blink nudge and the shortcuts still work when you ask.", page: "hours" },
  excludedApp: { text: "No reminder comes and no screen time counts while an app you excluded is open. To get reminders anyway, take it off the list.", page: "smartPause" },
  tour: { text: "Reminders wait while the welcome tour is open, and start afresh when it closes." },
};

/** Reminders waited so long that they now play anyway, minimised (`MAX_HOLD_MS` in the scheduler). Never the work hours or an excluded app: they are the user's choice, no signal. */
const OUTLASTED_REASON: Partial<Record<Hold, Note>> = {
  fullscreen: { text: "A fullscreen app has been in front for over 2 hours. Reminders play minimised until it no longer is.", page: "reminders" },
  call: { text: "The microphone has been in use for over 2 hours. Reminders play minimised until it no longer is.", page: "smartPause" },
  tour: { text: "The welcome tour has been open for over 2 hours. Reminders play minimised until it closes." },
};

/** What holds reminders because the user set it so: said plainly, not as something in the way. */
const OWN_CHOICE: Hold[] = ["offHours", "excludedApp"];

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
  /** Fields the last rejected change named. */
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
    // Only "Smart pause" reads every second, for its live detection readings. The overview's
    // counts tick on by themselves between two reads (`Remaining`): reading and redrawing the
    // whole window every second cost about 1.8 % of a core (an M4, 2026-12-15).
    const intervalMs = page === "smartPause" ? 1000 : OVERVIEW_EVERY_MS;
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
      show(await api.getOverview());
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
  // As in the menu (`Status::can_pause`): a strict break can't be paused.
  const current = overview?.status.current;
  const strictBreak = current?.strict === true && current.phase === "break";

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
          setWelcomed(true);
          setTourOpen(false);
          setTourShown(false);
          // Keep keyboard and VoiceOver anchored on the settings page once onboarding closes.
          window.requestAnimationFrame(() => headline.current?.focus());
        }}
        onStartBlink={() => {
          void getCurrentWindow().close();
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
              <StatusCard overview={overview} due={due} onDue={onDue} settings={saved} headline={headline} onPage={setPage}>
                <div className="buttons" role="group" aria-label="Try it">
                  <button tabIndex={0} onClick={() => act(api.testBlink)}>Blink nudge</button>
                  <button tabIndex={0} onClick={() => act(() => api.takeBreak("short"))}>Eye break now</button>
                  <button tabIndex={0} onClick={() => act(() => api.takeBreak("long"))}>Long break now</button>
                  {overview.status.state === "paused" ? (
                    <button tabIndex={0} className="primary" onClick={() => act(api.resume)}>Resume</button>
                  ) : (
                    <button tabIndex={0} disabled={strictBreak} aria-describedby={strictBreak ? "strict-pause" : undefined} onClick={() => act(() => api.pause(30))}>
                      Pause 30 min
                    </button>
                  )}
                </div>
                {strictBreak && (
                  <p className="hint" id="strict-pause">
                    Strict mode: no pausing until this break ends.
                  </p>
                )}
              </StatusCard>
              <Week history={overview.history} firstDay={overview.firstDay} />
            </>
          )}

          {/* Both are needed: the platform decides how shortcuts are shown and which switches exist. */}
          {page !== "overview" && draft && overview && (
            <Controls page={page} draft={draft} saved={saved} change={change} bad={bad} badExactly={(field) => invalid.get(field)} reminderErrors={reminderErrors} overview={overview} act={act} onOpenTour={() => setTourOpen(true)} />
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
  onOpenTour: () => void;
}) {
  const { page, draft, saved, change, bad, reminderErrors, overview, act } = props;
  const platform: Platform = overview.platform;
  const mac = platform === "macos";
  const minimal = draft.style === "minimal";
  /** Shortcuts that are set but couldn't be registered (another app has them). */
  const unavailable = overview.shortcutProblems;

  switch (page) {
    case "reminders":
      return (
        <>
          <Group label="Reminders" className="table reminders">
            <div className="thead" aria-hidden="true">
              <span>Reminder</span>
              <span>Every</span>
              <span>For</span>
              <span />
            </div>
            <ReminderRow
              name="Blink nudges"
              hint="A soft glow that reminds you to blink. Click-through."
              value={draft.blink}
              invalid={reminderErrors("blink")}
              durationUnit="s"
              onChange={(patch) => change((s) => ({ ...s, blink: { ...s.blink, ...patch } }))}
            />
            <ReminderRow
              name="Eye breaks"
              hint="Look far away for a moment (20-20-20)."
              value={draft.shortBreak}
              invalid={reminderErrors("shortBreak")}
              durationUnit="s"
              onChange={(patch) => change((s) => ({ ...s, shortBreak: { ...s.shortBreak, ...patch } }))}
            />
            <ReminderRow
              name="Long breaks"
              hint="Get up and move."
              value={draft.longBreak}
              invalid={reminderErrors("longBreak")}
              durationUnit="min"
              onChange={(patch) => change((s) => ({ ...s, longBreak: { ...s.longBreak, ...patch } }))}
            />
          </Group>
          <Group title="Fullscreen apps">
            <Segmented
              label="Remind on fullscreen"
              hint={
                minimal && draft.smartPause.fullscreen !== "never"
                  ? "Reminders are always minimised (under Advanced), also over a fullscreen app."
                  : FULLSCREEN_HINT[draft.smartPause.fullscreen]
              }
              value={draft.smartPause.fullscreen}
              options={REMIND}
              onChange={(fullscreen) => change((s) => ({ ...s, smartPause: { ...s.smartPause, fullscreen } }))}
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

    case "breaks":
      return (
        <>
          <Group title="Timing">
            <Field label="Warning before a break" hint={minimal ? "Minimised breaks start without one." : undefined}>
              {(describedBy) => (
                <NumberInput label="Warning before a break, in seconds" describedBy={describedBy} value={draft.preBreakWarningSecs} unit="s" invalid={bad("preBreakWarningSecs")} onChange={(v) => change((s) => ({ ...s, preBreakWarningSecs: Math.round(v) }))} />
              )}
            </Field>
            <Field label="Snooze for">
              {(describedBy) => (
                <NumberInput label="Snooze for, in minutes" describedBy={describedBy} value={draft.snoozeSecs / 60} unit="min" step={0.5} invalid={bad("snoozeSecs")} onChange={(v) => change((s) => ({ ...s, snoozeSecs: Math.round(v * 60) }))} />
              )}
            </Field>
            <Toggle
              label="Minimise on second snooze"
              hint={
                minimal
                  ? "Not used while reminders are always minimised."
                  : draft.strictMode
                    ? "Not used in strict mode: a break that comes always closes the screen."
                    : "Snoozed twice in a row, a break comes back as a thin line on the screen edges."
              }
              checked={draft.minimiseOnSecondSnooze}
              onChange={(minimiseOnSecondSnooze) => change((s) => ({ ...s, minimiseOnSecondSnooze }))}
            />
          </Group>
          <Group title="Sound">
            <Toggle
              label="Chime when a break ends"
              hint={minimal ? "Minimised breaks end without one (they may be playing over a film)." : "A soft sound, so you can keep your eyes off the screen."}
              checked={draft.breakEndSound}
              onChange={(breakEndSound) => change((s) => ({ ...s, breakEndSound }))}
            />
            <Segmented
              label="Chime sound"
              hint={draft.breakEndSound ? "Choose a sound to hear it." : "Not used while “Chime when a break ends” is off."}
              value={draft.breakEndChime}
              options={CHIME_OPTIONS}
              onChange={(breakEndChime) => {
                void chime(breakEndChime).catch((err) => log.warn(`no chime preview: ${errorMessage(err)}`));
                if (breakEndChime !== draft.breakEndChime) {
                  void change((s) => ({ ...s, breakEndChime }));
                }
              }}
            />
          </Group>
        </>
      );

    case "smartPause":
      return (
        <>
          <Group label="Smart pause">
            <Toggle label="Pause while I'm away" checked={draft.smartPause.idleEnabled} onChange={(idleEnabled) => change((s) => ({ ...s, smartPause: { ...s.smartPause, idleEnabled } }))} />
            <Field label="Away after" hint={draft.smartPause.idleEnabled ? "Without keyboard or mouse input." : "Not used while “Pause while I'm away” is off."}>
              {(describedBy) => (
                <NumberInput
                  label="Away after, in minutes"
                  describedBy={describedBy}
                  value={draft.smartPause.idleThresholdSecs / 60}
                  unit="min"
                  step={0.5}
                  invalid={bad("smartPause.idleThresholdSecs")}
                  onChange={(v) => change((s) => ({ ...s, smartPause: { ...s.smartPause, idleThresholdSecs: Math.round(v * 60) } }))}
                />
              )}
            </Field>
            <Segmented
              label="Remind during calls"
              hint={
                draft.style === "minimal" && draft.smartPause.calls !== "never"
                  ? "Reminders are always minimised (under Advanced), also during a call."
                  : CALLS_HINT[draft.smartPause.calls]
              }
              value={draft.smartPause.calls}
              options={REMIND}
              onChange={(calls) => change((s) => ({ ...s, smartPause: { ...s.smartPause, calls } }))}
            />
          </Group>
          <ExcludedApps apps={draft.excludedApps} problem={bad("excludedApps")} onChange={(patch) => change((s) => ({ ...s, excludedApps: patch(s.excludedApps) }))} />
        </>
      );

    case "shortcuts":
      return (
        <Group label="Keyboard shortcuts" className="table shortcuts" note="Global shortcuts work in any app. Click one and press the new keys. Backspace removes it, Esc cancels.">
          <div className="thead" aria-hidden="true">
            <span>Action</span>
            <span>Shortcut</span>
          </div>
          {SHORTCUTS.map(({ key, label, hint }) => {
            const field = `shortcuts.${key}`;
            const taken = draft.shortcuts[key] === saved?.shortcuts[key] ? unavailable.find((p) => p.field === field) : undefined;
            return (
              <Field key={key} label={label} hint={hint} labelable={false} className="trow">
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
              hint={`Without it, open Blink again (${mac ? "Spotlight or the Applications folder" : "the Start menu"}) to come back to this window. Reminders and shortcuts carry on.`}
              checked={draft.menuBarIcon}
              onChange={(menuBarIcon) => change((s) => ({ ...s, menuBarIcon }))}
            />
            {mac && (
              <Toggle
                label="Show the time to the next break in the menu bar"
                hint={draft.menuBarIcon ? "Without it, only the eye is shown; it closes while Blink is paused." : "Not used while Blink is not in the menu bar."}
                checked={draft.menuBarTimer}
                onChange={(menuBarTimer) => change((s) => ({ ...s, menuBarTimer }))}
              />
            )}
          </Group>
          <Group title="Updates">
            <Toggle
              label="Update Blink automatically"
              hint="New versions download in the background and install when Blink restarts."
              checked={draft.autoUpdate}
              onChange={(autoUpdate) => change((s) => ({ ...s, autoUpdate }))}
            />
            <UpdateRow overview={overview} act={act} />
          </Group>
          <Group title="More">
            <div className="row">
              <span className="text">
                <span>Welcome tour</span>
                <small>Preview Blink's reminders and setup again.</small>
              </span>
              <button tabIndex={0} onClick={props.onOpenTour}>Open tour</button>
            </div>
            {/* The menu of the icon is where Blink is quit; without the icon, here. */}
            {!draft.menuBarIcon && (
              <div className="row">
                <span className="text">
                  <span>Blink keeps running when this window is closed</span>
                  <small>{mac ? "It is not in the menu bar, so quit it here." : "It is not in the notification area, so quit it here."}</small>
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
              label="Always minimised"
              hint="Every reminder is only a thin line of light on the screen edges, in any app. Nothing is covered, stopped or sounded, and breaks start without a warning."
              checked={minimal}
              onChange={(on) => change((s) => ({ ...s, style: on ? "minimal" : "full" }))}
            />
            <Toggle label="Strict mode" hint="No skipping, snoozing or pausing during a break." checked={draft.strictMode} onChange={(strictMode) => change((s) => ({ ...s, strictMode }))} />
            <Toggle
              label="Power saving"
              hint="Reminders are drawn at fewer frames per second: they use less CPU and battery, and move less smoothly."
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
  return (
    <Group label="Work hours">
      <Toggle
        label="Remind me only during my work hours"
        hint={hours.enabled ? "Outside them, no reminder comes by itself. Screen time still counts, and what you ask for (a break, a nudge, the shortcuts) still works." : "Reminders come at any time you're at the screen."}
        checked={hours.enabled}
        onChange={(enabled) => onChange(() => ({ enabled }))}
      />
      <div className="row segmented-field" role="group" aria-labelledby={daysLabel} aria-describedby={badDays ? daysHint : undefined}>
        <span className="text">
          <span id={daysLabel}>Days</span>
          {badDays && <small id={daysHint} className="problem">{badDays}</small>}
        </span>
        <span className={`segmented ${badDays ? "invalid" : ""}`}>
          {WEEK.map(({ day, short, name }) => (
            <button key={day} type="button" tabIndex={0} aria-pressed={hours.days.includes(day)} onClick={() => onChange((h) => ({ days: toggleDay(h.days, day) }))}>
              <span aria-hidden="true">{short}</span>
              <span className="sr-only">{name}</span>
            </button>
          ))}
        </span>
      </div>
      <div className="row hours">
        <span className="text">
          <span>Hours</span>
          <small id={timesHint}>{hours.endMinute === 0 ? "They end at midnight." : crossesMidnight(hours) ? "They end the next day." : "Your local time, wherever you are."}</small>
        </span>
        <span className="reminder-fields">
          <span aria-hidden="true">from</span>
          <TimeInput label="Work hours from" describedBy={timesHint} value={hours.startMinute} invalid={bad("workHours.startMinute")} onChange={(startMinute) => onChange(() => ({ startMinute }))} />
          <span aria-hidden="true">to</span>
          <TimeInput label="Work hours to" describedBy={timesHint} value={hours.endMinute} invalid={bad("workHours.endMinute")} onChange={(endMinute) => onChange(() => ({ endMinute }))} />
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
function TimeInput(props: { label: string; describedBy?: string; value: number; invalid?: string; onChange: (minute: number) => void }) {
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
    <Group title="Excluded apps" hint="Blink pauses completely while one of these apps is open: no reminders, and no screen time counted.">
      {apps.map((app) => (
        <div className="row" key={app.id}>
          <span className="text">
            <span>{app.name}</span>
            <small>{app.id}</small>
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
      <div className="row">
        <span className="text">
          <span id={labelId}>Add an app</span>
          <small id={hintId} className={problem ? "problem" : undefined}>{problem ?? "Open the app, then choose it here."}</small>
        </span>
        <span className="select">
          <select
            ref={picker}
            tabIndex={0}
            aria-labelledby={labelId}
            aria-describedby={hintId}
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
  // In front: it decides what kind of reminder comes. On another display: only how it is drawn there.
  const fullscreen = signals.fullscreen ? "in front" : fullscreenElsewhere ? "other display" : "no";
  return (
    <Group title="Detection right now" hint="What smart pause sees, updated every second." className="signals">
      <Signal label="Idle" value={`${Math.floor(signals.idleMs / 1000)} s`} />
      <Signal label="Fullscreen app" value={fullscreen} on={signals.fullscreen || fullscreenElsewhere} />
      <Signal label="Microphone in use" value={signals.inCall ? "yes" : "no"} on={signals.inCall} />
      <Signal label="Excluded app open" value={signals.excludedApp ? (excludedApp ?? "yes") : "no"} on={signals.excludedApp} />
    </Group>
  );
}

/** What Blink is doing and why, with the things to try under it (`children`). */
function StatusCard({ overview, due, onDue, settings, headline: ref, onPage, children }: {
  overview: Overview;
  /** When its counts of time left run out (`countdown.ts`). */
  due: Deadlines;
  /** A count ran out: read the overview again. */
  onDue: () => void;
  settings: Settings | null;
  headline: RefObject<HTMLDivElement | null>;
  onPage: (page: PageId) => void;
  children: ReactNode;
}) {
  const { status, signals } = overview;
  // Why reminders are waiting or look different, so that silence is never a mystery.
  let note: Note | null = null;
  if (status.heldBy === "call" && settings?.smartPause.calls === "minimal") note = { text: "The microphone is in use. Reminders wait for a minute, then play minimised.", page: "smartPause" };
  else if (status.heldBy) note = HOLD_REASON[status.heldBy];
  else if (status.outlasted) note = OUTLASTED_REASON[status.outlasted] ?? null;
  else if (settings?.style === "minimal") note = { text: "Reminders are always minimised: a thin line of light on the screen edges.", page: "advanced" };
  else if (status.minimisedBySnooze) note = { text: "Snoozed twice: this break is minimised, a thin line of light on the screen edges.", page: "breaks" };
  else if (signals.fullscreen && settings?.smartPause.fullscreen === "minimal") note = { text: "A fullscreen app is in front: reminders are minimised.", page: "reminders" };
  else if (signals.inCall && settings?.smartPause.calls === "minimal") note = { text: "The microphone is in use: reminders are minimised.", page: "smartPause" };
  else if (overview.fullscreenElsewhere && settings?.smartPause.fullscreen === "minimal") note = { text: "A fullscreen app is on another display: reminders are minimised there.", page: "reminders" };
  else if (overview.fullscreenElsewhere && settings?.smartPause.fullscreen === "never") note = { text: "A fullscreen app is on another display: reminders don’t show there.", page: "reminders" };
  let headline: ReactNode = STATE_LABEL[status.state];
  if (status.state === "working" && status.nextBreak) {
    headline = (
      <>
        {status.nextBreak.kind === "long" ? "Long break" : "Eye break"} in <Remaining ms={status.nextBreak.inMs} until={due.nextBreak} onDue={onDue} />
      </>
    );
  } else if (status.state === "working") {
    headline = "Breaks are off";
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
        {status.current.phase === "break" ? "Break ends" : "Break starts"} in <Remaining ms={0} until={due.current} onDue={onDue} />
      </>
    );
  }
  return (
    <section className="hero status" aria-label="Status">
      <div className="headline" ref={ref} tabIndex={-1}>{headline}</div>
      {status.nextBlinkInMs !== null && (
        <div className="sub">
          Next blink nudge in <Remaining ms={status.nextBlinkInMs} until={due.nextBlink} onDue={onDue} />
        </div>
      )}
      {note && (
        <div className={`note ${status.heldBy && !OWN_CHOICE.includes(status.heldBy) ? "held" : ""}`}>
          {note.text}
          {note.page && (
            <>
              {" "}
              <button type="button" tabIndex={0} className="link" onClick={() => onPage(note.page!)}>
                Open {pageLabel(note.page)}
              </button>
            </>
          )}
        </div>
      )}
      {children}
    </section>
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
function Group({ title, label, hint, note, className = "", children }: { title?: string; label?: string; hint?: string; note?: string; className?: string; children: ReactNode }) {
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
 * those name themselves.
 */
function Field({ label, hint, labelable = true, className = "row", children }: { label: string; hint?: string; labelable?: boolean; className?: string; children: (describedBy: string | undefined) => ReactNode }) {
  const hintId = useId();
  const Row = labelable ? "label" : "div";
  return (
    <Row className={`field ${className}`}>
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

  /** Starts or ends recording. Resolves once the app has its shortcuts back (or off). */
  const setActive = useCallback(async (active: boolean, news = "") => {
    if (recordingRef.current === active) return;
    recordingRef.current = active;
    setRecording(active);
    setHeld("");
    setProblem(null);
    setSpokenNews(active ? "Recording. Press the new keys; Escape cancels, Backspace removes the shortcut." : news);
    await api.recordShortcut(active).catch((err) => log.warn(`could not ${active ? "start" : "end"} recording a shortcut: ${errorMessage(err)}`));
  }, []);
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
  const shown = recording ? (held ? <>{caps}…</> : "Press keys…") : value ? caps : "Add shortcut";
  const spoken = recording ? "recording" : value ? speakAccelerator(value, platform) : "none";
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
  hint: string;
  value: ReminderSettings;
  /** Which of the two numbers the last rejected change named. */
  invalid: { interval?: string; duration?: string };
  durationUnit: "s" | "min";
  /** Changes some of the reminder's fields, and only those: the others keep what is in effect. */
  onChange: (patch: Partial<ReminderSettings>) => void;
}) {
  const { name, value, invalid, onChange, durationUnit } = props;
  const durationFactor = durationUnit === "min" ? 60 : 1;
  const nameId = useId();
  const hintId = useId();
  return (
    <div className="trow reminder">
      <span className="text">
        <span id={nameId}>{name}</span>
        <small id={hintId}>{props.hint}</small>
      </span>
      {/* The words stand in for the column headings where the table is too narrow for them. */}
      <span className="reminder-fields">
        <span className="word" aria-hidden="true">every</span>
        <NumberInput label={`${name}: every how many minutes`} value={value.intervalSecs / 60} unit="min" step={0.5} invalid={invalid.interval} onChange={(v) => onChange({ intervalSecs: Math.round(v * 60) })} />
        <span className="word" aria-hidden="true">for</span>
        <NumberInput
          label={`${name}: for how many ${durationUnit === "min" ? "minutes" : "seconds"}`}
          value={value.durationSecs / durationFactor}
          unit={durationUnit}
          step={durationUnit === "min" ? 0.5 : 1}
          invalid={invalid.duration}
          onChange={(v) => onChange({ durationSecs: Math.round(v * durationFactor) })}
        />
      </span>
      <Switch labelledBy={nameId} describedBy={hintId} checked={value.enabled} onChange={(enabled) => onChange({ enabled })} />
    </div>
  );
}

/**
 * A number that applies when it is entered: on Return, Tab or clicking elsewhere, as in a macOS
 * settings window, and with each step of the arrow keys or the stepper arrows. Esc puts back the
 * value in effect; so does an empty or unreadable field.
 */
function NumberInput(props: {
  label: string;
  describedBy?: string;
  value: number;
  unit: string;
  step?: number;
  /** Why the app rejected the last value entered here; the field is marked and describes it. */
  invalid?: string;
  onChange: (v: number) => void;
}) {
  const { label, value, unit, step = 1, invalid, onChange } = props;
  const reasonId = useId();
  const shown = Number.isFinite(value) ? String(+value.toFixed(2)) : "";
  // The text being typed, so the field can be empty or half-typed ("1.") without snapping back.
  const [text, setText] = useState<string | null>(null);
  /** The arrow keys or the stepper arrows are changing the number. */
  const stepping = useRef(false);
  const commit = (input: HTMLInputElement) => {
    // Entered again unchanged still counts: it clears a mark left by a rejected value.
    if (text !== null && text.trim() !== "" && Number.isFinite(input.valueAsNumber)) onChange(readable(input.valueAsNumber));
    setText(null);
  };
  return (
    <span className={`number ${invalid ? "invalid" : ""}`}>
      <input
        type="number"
        aria-label={label}
        // The reason stays with the field after the notice is put away.
        aria-describedby={[props.describedBy, invalid ? reasonId : null].filter(Boolean).join(" ") || undefined}
        aria-invalid={invalid !== undefined}
        title={invalid}
        min={0}
        step={step}
        value={text ?? shown}
        onChange={(e) => {
          if (stepping.current && Number.isFinite(e.target.valueAsNumber)) {
            onChange(readable(e.target.valueAsNumber));
            setText(null);
          } else {
            setText(e.target.value);
          }
        }}
        // A press on the stepper arrows steps until it is released (a click to type in the field
        // is released before any typing). Not a right click: it opens the menu with Paste, and
        // pasted text waits for Return like typed text.
        onPointerDown={(e) => {
          stepping.current = e.button === 0;
          // Released anywhere, also outside the field after dragging out of it.
          window.addEventListener("pointerup", () => (stepping.current = false), { once: true });
        }}
        onPointerCancel={() => {
          stepping.current = false;
        }}
        onKeyDown={(e) => {
          stepping.current = e.key === "ArrowUp" || e.key === "ArrowDown";
          if (e.key === "Enter") commit(e.currentTarget);
          if (e.key === "Escape") {
            e.preventDefault();
            setText(null);
          }
        }}
        onKeyUp={() => {
          stepping.current = false;
        }}
        onBlur={(e) => {
          stepping.current = false;
          commit(e.currentTarget);
        }}
      />
      <span className="unit" aria-hidden="true">{unit}</span>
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

/** A choice between a few options, all in view: one of them is pressed. */
function Segmented<T extends string>(props: { label: string; hint?: string; value: T; options: readonly { value: T; label: string }[]; onChange: (v: T) => void }) {
  const { label, hint, value, options, onChange } = props;
  const labelId = useId();
  const hintId = useId();
  return (
    <div className="row segmented-field" role="group" aria-labelledby={labelId} aria-describedby={hint ? hintId : undefined}>
      <span className="text">
        <span id={labelId}>{label}</span>
        {hint && <small id={hintId}>{hint}</small>}
      </span>
      <span className="segmented">
        {options.map((option) => (
          <button key={option.value} type="button" tabIndex={0} aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
            {option.label}
          </button>
        ))}
      </span>
    </div>
  );
}

/** A row with a switch at its end. The hint is the switch's description, not part of its name. */
function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  const labelId = useId();
  const hintId = useId();
  return (
    <label className="row toggle">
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
