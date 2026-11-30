import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  api,
  errorMessage,
  formatDuration,
  type Overview,
  type ReminderSettings,
  type Settings,
  type State,
} from "../lib/api";

const STATE_LABEL: Record<State, string> = {
  working: "Active",
  idle: "Away",
  busy: "Holding reminders",
  paused: "Paused",
  warning: "Break soon",
  onBreak: "On a break",
};

type Notice = { kind: "ok" | "error"; text: string } | null;

export function App() {
  const [saved, setSaved] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [notice, setNotice] = useState<Notice>(null);

  useEffect(() => {
    api.getSettings().then((s) => {
      setSaved(s);
      setDraft(s);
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
      setNotice({ kind: "ok", text: "Settings saved." });
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
  const update = (patch: (s: Settings) => Settings) => setDraft((d) => (d ? patch(structuredClone(d)) : d));

  return (
    <div className="app">
      <header>
        <div className="brand">
          <div className="logo" />
          <h1>Blink</h1>
        </div>
        {overview && <span className={`pill state-${overview.status.state}`}>{STATE_LABEL[overview.status.state]}</span>}
      </header>

      {overview && <StatusCard overview={overview} />}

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
              durationUnit="s"
              onChange={(blink) => update((s) => ({ ...s, blink }))}
            />
            <ReminderRow
              name="Eye breaks"
              hint="Look far away for a moment (20-20-20)."
              value={draft.shortBreak}
              durationUnit="s"
              onChange={(shortBreak) => update((s) => ({ ...s, shortBreak }))}
            />
            <ReminderRow
              name="Long breaks"
              hint="Get up and move."
              value={draft.longBreak}
              durationUnit="min"
              onChange={(longBreak) => update((s) => ({ ...s, longBreak }))}
            />
          </Section>

          <Section title="Breaks">
            <Field label="Warning before a break">
              <NumberInput value={draft.preBreakWarningSecs} unit="s" onChange={(v) => update((s) => ({ ...s, preBreakWarningSecs: v }))} />
            </Field>
            <Field label="Snooze for">
              <NumberInput value={draft.snoozeSecs / 60} unit="min" step={0.5} onChange={(v) => update((s) => ({ ...s, snoozeSecs: Math.round(v * 60) }))} />
            </Field>
            <Toggle label="Strict mode" hint="No skipping, snoozing or pausing during a break." checked={draft.strictMode} onChange={(strictMode) => update((s) => ({ ...s, strictMode }))} />
          </Section>

          <Section title="Smart pause">
            <Toggle label="Pause while I'm away" checked={draft.smartPause.idleEnabled} onChange={(idleEnabled) => update((s) => ({ ...s, smartPause: { ...s.smartPause, idleEnabled } }))} />
            <Field label="Away after">
              <NumberInput
                value={draft.smartPause.idleThresholdSecs / 60}
                unit="min"
                step={0.5}
                onChange={(v) => update((s) => ({ ...s, smartPause: { ...s.smartPause, idleThresholdSecs: Math.round(v * 60) } }))}
              />
            </Field>
            <Toggle label="Hold reminders during fullscreen apps" checked={draft.smartPause.fullscreenEnabled} onChange={(fullscreenEnabled) => update((s) => ({ ...s, smartPause: { ...s.smartPause, fullscreenEnabled } }))} />
            <Toggle label="Hold reminders during calls (microphone in use)" checked={draft.smartPause.callsEnabled} onChange={(callsEnabled) => update((s) => ({ ...s, smartPause: { ...s.smartPause, callsEnabled } }))} />
          </Section>

          <Section title="Startup">
            <Toggle label="Launch Blink at login" checked={draft.launchAtLogin} onChange={(launchAtLogin) => update((s) => ({ ...s, launchAtLogin }))} />
          </Section>
        </>
      )}

      <footer className={dirty || notice ? "show" : ""}>
        {notice && <span className={`notice ${notice.kind}`}>{notice.text}</span>}
        {dirty && (
          <div className="buttons">
            <button onClick={() => setDraft(saved)}>Revert</button>
            <button className="primary" onClick={save}>Save</button>
          </div>
        )}
      </footer>
    </div>
  );
}

function StatusCard({ overview }: { overview: Overview }) {
  const { status, signals, today } = overview;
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
      <div className="signals">
        <Signal label="Idle" value={`${Math.floor(signals.idleMs / 1000)} s`} />
        <Signal label="Fullscreen app" value={signals.fullscreen ? "yes" : "no"} on={signals.fullscreen} />
        <Signal label="Microphone in use" value={signals.inCall ? "yes" : "no"} on={signals.inCall} />
      </div>
      <div className="today">
        <span><b>{today.blinkNudges}</b> nudges</span>
        <span><b>{today.breaksCompleted}</b> breaks taken</span>
        <span><b>{today.breaksSkipped}</b> skipped</span>
        <span><b>{today.breaksSnoozed}</b> snoozed</span>
        <span><b>{formatDuration(today.activeMs)}</b> active today</span>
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

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function ReminderRow(props: {
  name: string;
  hint: string;
  value: ReminderSettings;
  durationUnit: "s" | "min";
  onChange: (value: ReminderSettings) => void;
}) {
  const { value, onChange, durationUnit } = props;
  const durationFactor = durationUnit === "min" ? 60 : 1;
  return (
    <div className={`reminder ${value.enabled ? "" : "off"}`}>
      <Toggle label={props.name} hint={props.hint} checked={value.enabled} onChange={(enabled) => onChange({ ...value, enabled })} />
      <div className="reminder-fields">
        <span>every</span>
        <NumberInput value={value.intervalSecs / 60} unit="min" step={0.5} onChange={(v) => onChange({ ...value, intervalSecs: Math.round(v * 60) })} />
        <span>for</span>
        <NumberInput
          value={value.durationSecs / durationFactor}
          unit={durationUnit}
          step={durationUnit === "min" ? 0.5 : 1}
          onChange={(v) => onChange({ ...value, durationSecs: Math.round(v * durationFactor) })}
        />
      </div>
    </div>
  );
}

function NumberInput({ value, unit, step = 1, onChange }: { value: number; unit: string; step?: number; onChange: (v: number) => void }) {
  return (
    <span className="number">
      <input
        type="number"
        min={0}
        step={step}
        value={Number.isFinite(value) ? +value.toFixed(2) : 0}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="unit">{unit}</span>
    </span>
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
