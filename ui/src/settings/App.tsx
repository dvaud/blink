import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import {
  api,
  errorMessage,
  formatDuration,
  isAppError,
  type FullscreenReminders,
  type Hold,
  type Overview,
  type ReminderSettings,
  type Settings,
  type SettingsError,
  type State,
} from "../lib/api";
import { formatAccelerator, recordKey, type Platform } from "./shortcut";
import { describeUpdate } from "./update";
import { Week } from "./Week";

const STATE_LABEL: Record<State, string> = {
  working: "Active",
  idle: "Away",
  busy: "Holding reminders",
  paused: "Paused",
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

/** Whether reminders play while a fullscreen app (a film, a game, slides) is in front. */
const FULLSCREEN: { value: FullscreenReminders; label: string }[] = [
  { value: "never", label: "Never" },
  { value: "minimal", label: "Only minimised" },
  { value: "always", label: "Always" },
];

const FULLSCREEN_HINT: Record<FullscreenReminders, string> = {
  never: "Reminders wait until the app in front is no longer fullscreen. After 2 hours of waiting they play minimised.",
  minimal: "Over a fullscreen app, reminders are only a thin line of light on the screen edges. Nothing is covered or stopped.",
  always: "Reminders play over a fullscreen app as they do anywhere else: a break covers it.",
};

/** Why reminders are waiting, and where that is decided. */
const HOLD_REASON: Record<Hold, string> = {
  fullscreen: "Reminders wait while a fullscreen app is in front. To get them anyway, change “Remind on fullscreen” below.",
  call: "Reminders wait while the microphone is in use. To get them anyway, turn off “Hold reminders during calls” below.",
};

/** Reminders waited so long that they now play anyway, minimised (`MAX_HOLD_MS` in the scheduler). */
const OUTLASTED_REASON: Record<Hold, string> = {
  fullscreen: "A fullscreen app has been in front for over 2 hours. Reminders play minimised until it no longer is.",
  call: "The microphone has been in use for over 2 hours. Reminders play minimised until it no longer is.",
};

/** The settings kept under "Advanced" are away from their defaults. */
const advancedInUse = (s: Settings) => s.style === "minimal" || s.strictMode;

/** "Eye break interval must be between 30 s and 24 h." */
function describeProblems(fields: SettingsError[]): string {
  return fields.map((f) => `${FIELD_LABEL[f.field] ?? f.field} ${f.message}.`).join(" ");
}

type Notice = { kind: "ok" | "error"; text: string } | null;

export function App() {
  const [saved, setSaved] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  /** Fields the last save rejected, until the draft changes. */
  const [invalid, setInvalid] = useState<ReadonlySet<string>>(new Set());
  /** "Advanced" is closed unless something in it is in use, or the user opened it. */
  const [advanced, setAdvanced] = useState(false);

  useEffect(() => {
    api.getSettings().then((s) => {
      setSaved(s);
      setDraft(s);
      setAdvanced(advancedInUse(s));
    }, (err) => setNotice({ kind: "error", text: errorMessage(err) }));
  }, []);

  useEffect(() => {
    const refresh = () => api.getOverview().then(setOverview, () => {});
    refresh();
    const id = window.setInterval(refresh, 1000);
    return () => window.clearInterval(id);
  }, []);

  const act = useCallback(async (action: () => Promise<void>) => {
    try {
      await action();
      setNotice(null);
      setOverview(await api.getOverview());
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  }, []);

  const save = async () => {
    if (!draft) return;
    try {
      const result = await api.saveSettings(draft);
      setSaved(result);
      setDraft(result);
      setInvalid(new Set());
      setNotice({ kind: "ok", text: "Settings saved." });
    } catch (err) {
      if (isAppError(err) && err.code === "invalidSettings" && err.fields.length > 0) {
        setInvalid(new Set(err.fields.map((f) => f.field)));
        setNotice({ kind: "error", text: describeProblems(err.fields) });
      } else {
        setNotice({ kind: "error", text: errorMessage(err) });
      }
    }
  };

  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
  const update = (patch: (s: Settings) => Settings) => {
    setDraft((d) => (d ? patch(structuredClone(d)) : d));
    setInvalid(new Set());
  };
  const revert = () => {
    setDraft(saved);
    setInvalid(new Set());
    setNotice(null);
  };
  /** Whether the last save rejected this field, or the group it belongs to. */
  const bad = (field: string) => invalid.has(field) || invalid.has(field.split(".")[0]);
  const platform: Platform = overview?.platform ?? "windows";
  /** Shortcuts that are set but couldn't be registered (another app has them). */
  const unavailable = overview?.shortcutProblems ?? [];
  const reminderErrors = (group: string) => ({
    interval: bad(`${group}.intervalSecs`),
    duration: bad(`${group}.durationSecs`),
  });

  return (
    <div className="app">
      <header>
        <div className="brand">
          <div className="logo" />
          <h1>Blink</h1>
        </div>
        {overview && <span className={`pill state-${overview.status.state}`}>{STATE_LABEL[overview.status.state]}</span>}
      </header>

      {overview && <StatusCard overview={overview} settings={saved} />}
      {overview && <Week history={overview.history} />}

      <Section title="Try it">
        <div className="buttons">
          <button onClick={() => act(api.testBlink)}>Blink nudge</button>
          <button onClick={() => act(() => api.takeBreak("short"))}>Eye break now</button>
          <button onClick={() => act(() => api.takeBreak("long"))}>Long break now</button>
          {overview?.status.state === "paused" ? (
            <button className="primary" onClick={() => act(api.resume)}>Resume</button>
          ) : (
            <button onClick={() => act(() => api.pause(30))}>Pause 30 min</button>
          )}
        </div>
      </Section>

      {draft && (
        <>
          <Section title="Reminders">
            <ReminderRow
              name="Blink nudges"
              hint="A soft glow that reminds you to blink. Click-through."
              value={draft.blink}
              invalid={reminderErrors("blink")}
              durationUnit="s"
              onChange={(blink) => update((s) => ({ ...s, blink }))}
            />
            <ReminderRow
              name="Eye breaks"
              hint="Look far away for a moment (20-20-20)."
              value={draft.shortBreak}
              invalid={reminderErrors("shortBreak")}
              durationUnit="s"
              onChange={(shortBreak) => update((s) => ({ ...s, shortBreak }))}
            />
            <ReminderRow
              name="Long breaks"
              hint="Get up and move."
              value={draft.longBreak}
              invalid={reminderErrors("longBreak")}
              durationUnit="min"
              onChange={(longBreak) => update((s) => ({ ...s, longBreak }))}
            />
            <Segmented
              label="Remind on fullscreen"
              hint={
                draft.style === "minimal" && draft.smartPause.fullscreen !== "never"
                  ? "Reminders are always minimised (under Advanced), also over a fullscreen app."
                  : FULLSCREEN_HINT[draft.smartPause.fullscreen]
              }
              value={draft.smartPause.fullscreen}
              options={FULLSCREEN}
              onChange={(fullscreen) => update((s) => ({ ...s, smartPause: { ...s.smartPause, fullscreen } }))}
            />
          </Section>

          <Section title="Breaks">
            <Field label="Warning before a break" hint={draft.style === "minimal" ? "Minimised breaks start without one." : undefined}>
              <NumberInput value={draft.preBreakWarningSecs} unit="s" invalid={bad("preBreakWarningSecs")} onChange={(v) => update((s) => ({ ...s, preBreakWarningSecs: v }))} />
            </Field>
            <Field label="Snooze for">
              <NumberInput value={draft.snoozeSecs / 60} unit="min" step={0.5} invalid={bad("snoozeSecs")} onChange={(v) => update((s) => ({ ...s, snoozeSecs: Math.round(v * 60) }))} />
            </Field>
            <Toggle label="Chime when a break ends" hint="A soft sound, so you can keep your eyes off the screen." checked={draft.breakEndSound} onChange={(breakEndSound) => update((s) => ({ ...s, breakEndSound }))} />
          </Section>

          <Section title="Smart pause">
            <Toggle label="Pause while I'm away" checked={draft.smartPause.idleEnabled} onChange={(idleEnabled) => update((s) => ({ ...s, smartPause: { ...s.smartPause, idleEnabled } }))} />
            <Field label="Away after">
              <NumberInput
                value={draft.smartPause.idleThresholdSecs / 60}
                unit="min"
                step={0.5}
                invalid={bad("smartPause.idleThresholdSecs")}
                onChange={(v) => update((s) => ({ ...s, smartPause: { ...s.smartPause, idleThresholdSecs: Math.round(v * 60) } }))}
              />
            </Field>
            <Toggle label="Hold reminders during calls (microphone in use)" hint="For 2 hours at most; after that they play minimised." checked={draft.smartPause.callsEnabled} onChange={(callsEnabled) => update((s) => ({ ...s, smartPause: { ...s.smartPause, callsEnabled } }))} />
          </Section>

          <Section title="Keyboard shortcuts">
            <p className="hint">They work in any app. Click one and press the new keys; Backspace removes it, Esc cancels.</p>
            {SHORTCUTS.map(({ key, label, hint }) => {
              const field = `shortcuts.${key}`;
              return (
                <Field key={key} label={label} hint={hint}>
                  <ShortcutInput
                    value={draft.shortcuts[key]}
                    platform={platform}
                    invalid={bad(field) || (draft.shortcuts[key] === saved?.shortcuts[key] && unavailable.some((p) => p.field === field))}
                    onChange={(value) => update((s) => ({ ...s, shortcuts: { ...s.shortcuts, [key]: value } }))}
                  />
                </Field>
              );
            })}
            {unavailable.length > 0 && <p className="hint warn">{describeProblems(unavailable)}</p>}
          </Section>

          <Section title="Startup and updates">
            <Toggle label="Launch Blink at login" checked={draft.launchAtLogin} onChange={(launchAtLogin) => update((s) => ({ ...s, launchAtLogin }))} />
            <Toggle
              label="Update Blink automatically"
              hint="New versions download in the background and install when Blink restarts."
              checked={draft.autoUpdate}
              onChange={(autoUpdate) => update((s) => ({ ...s, autoUpdate }))}
            />
            {overview && <UpdateRow overview={overview} act={act} />}
          </Section>

          <details className="card advanced" open={advanced} onToggle={(e) => setAdvanced(e.currentTarget.open)}>
            <summary>
              <h2>Advanced</h2>
              {advancedInUse(draft) && <small>in use</small>}
            </summary>
            <Toggle
              label="Always minimised"
              hint="Every reminder is only a thin line of light on the screen edges, in any app. Nothing is covered, stopped or sounded, and breaks start without a warning."
              checked={draft.style === "minimal"}
              onChange={(minimal) => update((s) => ({ ...s, style: minimal ? "minimal" : "full" }))}
            />
            <Toggle label="Strict mode" hint="No skipping, snoozing or pausing during a break." checked={draft.strictMode} onChange={(strictMode) => update((s) => ({ ...s, strictMode }))} />
          </details>
        </>
      )}

      <footer className={dirty || notice ? "show" : ""}>
        {notice && <span className={`notice ${notice.kind}`}>{notice.text}</span>}
        {dirty && (
          <div className="buttons">
            <button onClick={revert}>Revert</button>
            <button className="primary" onClick={save}>Save</button>
          </div>
        )}
      </footer>
    </div>
  );
}

function StatusCard({ overview, settings }: { overview: Overview; settings: Settings | null }) {
  const { status, signals } = overview;
  // Why reminders are waiting or look different, so that silence is never a mystery.
  let note: string | null = null;
  if (status.heldBy) note = HOLD_REASON[status.heldBy];
  else if (status.outlasted) note = OUTLASTED_REASON[status.outlasted];
  else if (settings?.style === "minimal") note = "Reminders are always minimised: a thin line of light on the screen edges (under Advanced).";
  else if (signals.fullscreen && settings?.smartPause.fullscreen === "minimal") note = "A fullscreen app is in front: reminders are minimised.";
  let headline = STATE_LABEL[status.state];
  if (status.state === "working" && status.nextBreak) {
    headline = `${status.nextBreak.kind === "long" ? "Long break" : "Eye break"} in ${formatDuration(status.nextBreak.inMs)}`;
  } else if (status.state === "paused") {
    headline = status.pausedUntil ? `Paused for ${formatDuration(status.pausedUntil - Date.now())}` : "Paused until you resume";
  } else if (status.current) {
    headline = `${status.current.phase === "break" ? "Break ends" : "Break starts"} in ${formatDuration(status.current.endsAt - Date.now())}`;
  }
  return (
    <section className="card status">
      <div className="headline">{headline}</div>
      {status.nextBlinkInMs !== null && <div className="sub">Next blink nudge in {formatDuration(status.nextBlinkInMs)}</div>}
      {note && <div className={`note ${status.heldBy ? "held" : ""}`}>{note}</div>}
      <div className="signals">
        <Signal label="Idle" value={`${Math.floor(signals.idleMs / 1000)} s`} />
        <Signal label="Fullscreen app" value={signals.fullscreen ? "yes" : "no"} on={signals.fullscreen} />
        <Signal label="Microphone in use" value={signals.inCall ? "yes" : "no"} on={signals.inCall} />
      </div>
    </section>
  );
}

function Signal({ label, value, on = false }: { label: string; value: string; on?: boolean }) {
  return (
    <div className={`signal ${on ? "on" : ""}`}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="text">
        <span>{label}</span>
        {hint && <small>{hint}</small>}
      </span>
      {children}
    </label>
  );
}

function UpdateRow({ overview, act }: { overview: Overview; act: (action: () => Promise<void>) => Promise<void> }) {
  const { text, action } = describeUpdate(overview.update, Date.now());
  return (
    <div className="update">
      <span className="text">
        <span>Blink {overview.version}</span>
        <small>{text}</small>
      </span>
      {action === "check" && (
        <button onClick={() => act(async () => void (await api.checkForUpdates()))}>Check now</button>
      )}
      {action === "install" && (
        <button className="primary" onClick={() => act(api.installUpdate)}>Restart to update</button>
      )}
    </div>
  );
}

/**
 * A global shortcut: shows the keys, and records new ones when clicked. Global shortcuts are
 * off while recording, so pressing a registered one reaches this field instead of starting it.
 */
function ShortcutInput({ value, platform, invalid, onChange }: { value: string | null; platform: Platform; invalid: boolean; onChange: (v: string | null) => void }) {
  const [recording, setRecording] = useState(false);
  const [held, setHeld] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const recordingRef = useRef(false);

  const setActive = useCallback((active: boolean) => {
    if (recordingRef.current === active) return;
    recordingRef.current = active;
    setRecording(active);
    setHeld("");
    if (active) setProblem(null);
    api.recordShortcut(active).catch(() => {});
  }, []);
  // Leaving the page mid-recording must turn the shortcuts back on.
  useEffect(() => () => setActive(false), [setActive]);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (!recording) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        setActive(true);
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
        setActive(false);
        break;
      case "clear":
        onChange(null);
        setActive(false);
        break;
      case "done":
        onChange(result.accelerator);
        setActive(false);
        break;
    }
  };

  const shown = recording ? (held ? formatAccelerator(held, platform) + "…" : "Press keys…") : value ? formatAccelerator(value, platform) : "None";
  return (
    <span className="shortcut-wrap">
      <span
        role="button"
        tabIndex={0}
        aria-invalid={invalid}
        title={problem ?? undefined}
        className={`shortcut ${recording ? "recording" : ""} ${invalid || problem ? "invalid" : ""} ${value || recording ? "" : "empty"}`}
        onClick={(e) => {
          e.preventDefault();
          setActive(!recording);
        }}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => {
          // Releasing a modifier: show what is still held.
          const result = recording ? recordKey(e.nativeEvent, platform) : null;
          if (result?.kind === "pending") setHeld(result.accelerator);
        }}
        onBlur={() => setActive(false)}
      >
        {shown}
      </span>
      {problem && recording && <small className="shortcut-problem">{problem}</small>}
    </span>
  );
}

function ReminderRow(props: {
  name: string;
  hint: string;
  value: ReminderSettings;
  /** Which of the two numbers the last save rejected. */
  invalid: { interval: boolean; duration: boolean };
  durationUnit: "s" | "min";
  onChange: (value: ReminderSettings) => void;
}) {
  const { value, invalid, onChange, durationUnit } = props;
  const durationFactor = durationUnit === "min" ? 60 : 1;
  return (
    <div className={`reminder ${value.enabled ? "" : "off"}`}>
      <Toggle label={props.name} hint={props.hint} checked={value.enabled} onChange={(enabled) => onChange({ ...value, enabled })} />
      <div className="reminder-fields">
        <span>every</span>
        <NumberInput value={value.intervalSecs / 60} unit="min" step={0.5} invalid={invalid.interval} onChange={(v) => onChange({ ...value, intervalSecs: Math.round(v * 60) })} />
        <span>for</span>
        <NumberInput
          value={value.durationSecs / durationFactor}
          unit={durationUnit}
          step={durationUnit === "min" ? 0.5 : 1}
          invalid={invalid.duration}
          onChange={(v) => onChange({ ...value, durationSecs: Math.round(v * durationFactor) })}
        />
      </div>
    </div>
  );
}

function NumberInput({ value, unit, step = 1, invalid = false, onChange }: { value: number; unit: string; step?: number; invalid?: boolean; onChange: (v: number) => void }) {
  const shown = Number.isFinite(value) ? String(+value.toFixed(2)) : "";
  // The text being typed, so the field can be empty or half-typed ("1.") without snapping back.
  const [text, setText] = useState<string | null>(null);
  return (
    <span className={`number ${invalid ? "invalid" : ""}`}>
      <input
        type="number"
        aria-invalid={invalid}
        min={0}
        step={step}
        value={text ?? shown}
        onChange={(e) => {
          setText(e.target.value);
          if (e.target.value.trim() !== "" && Number.isFinite(e.target.valueAsNumber)) onChange(e.target.valueAsNumber);
        }}
        onBlur={() => setText(null)}
      />
      <span className="unit">{unit}</span>
    </span>
  );
}

/** A choice between a few options, all in view: one of them is pressed. */
function Segmented<T extends string>(props: { label: string; hint?: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  const { label, hint, value, options, onChange } = props;
  return (
    <div className="field segmented-field" role="group" aria-label={label}>
      <span className="text">
        <span>{label}</span>
        {hint && <small aria-live="polite">{hint}</small>}
      </span>
      <span className="segmented">
        {options.map((option) => (
          <button key={option.value} type="button" aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
            {option.label}
          </button>
        ))}
      </span>
    </div>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="switch" />
      <span className="text">
        <span>{label}</span>
        {hint && <small>{hint}</small>}
      </span>
    </label>
  );
}
