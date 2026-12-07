import { useRef, useState } from "react";
import { api, errorMessage, formatSpan, type HistoryDay } from "../lib/api";
import { log } from "../lib/log";
import { axisMax, count, dayOfMonth, fullDay, maxWeeksBack, weekday, weekTitle, weekTotals } from "./weekStats";

/**
 * Screen time per day for the last seven days, with the week's totals. Pointing at (or tabbing
 * to) a day shows its numbers in the line under the chart; today's are shown otherwise. The
 * arrows step back through earlier weeks, as far as the oldest day on record.
 */
export function Week({ history, firstDay }: { history: HistoryDay[]; firstDay: string | null }) {
  const [picked, setPicked] = useState<string | null>(null);
  /** An earlier week being shown; `null` for the last seven days, which stay live. */
  const [earlier, setEarlier] = useState<{ weeksBack: number; days: HistoryDay[] } | null>(null);
  /** The week asked for last, so quick clicks step on from it rather than from the week still shown. */
  const asked = useRef(0);
  /** The week on screen, for going back to it when a step fails. */
  const onScreen = useRef(0);
  if (history.length === 0) return null;

  const weeksBack = earlier?.weeksBack ?? 0;
  const days = earlier?.days ?? history;
  const today = weeksBack === 0 ? days[days.length - 1] : null;
  const shown = days.find((day) => day.date === picked) ?? days[days.length - 1];
  const top = axisMax(Math.max(...days.map((day) => day.stats.activeMs)));
  const totals = weekTotals(days);
  const oldest = maxWeeksBack(firstDay, history);
  const canGoBack = weeksBack < oldest;
  const title = weekTitle(days, weeksBack, new Date().getFullYear());

  const step = (by: number) => {
    const target = Math.min(oldest, Math.max(0, asked.current + by));
    if (target === asked.current) return;
    asked.current = target;
    if (target === 0) {
      onScreen.current = 0;
      setEarlier(null);
      return;
    }
    const failed = (why: string) => {
      log.warn(`could not show the week ${target} back: ${why}`);
      // The next step starts from the week still on screen.
      if (asked.current === target) asked.current = onScreen.current;
    };
    api.getHistory(target).then((days) => {
      if (asked.current !== target) return;
      if (days.length === 0) return failed("no days");
      onScreen.current = target;
      setEarlier({ weeksBack: target, days });
    }, (err) => failed(errorMessage(err)));
  };

  const header = (
    <div className="week-head">
      <h2 id="week-title" aria-live="polite">{title}</h2>
      {(canGoBack || weeksBack > 0) && (
        <div className="week-steps">
          <StepButton label="Earlier week" enabled={canGoBack} onClick={() => step(1)}>‹</StepButton>
          <StepButton label="Later week" enabled={weeksBack > 0} onClick={() => step(-1)}>›</StepButton>
        </div>
      )}
    </div>
  );

  if (totals.activeMs < 60_000 && weeksBack === 0 && !canGoBack) {
    return (
      <section className="group week" aria-labelledby="week-title">
        {header}
        <p className="rows empty">Your screen time and breaks show here, day by day, once you've used Blink for a while.</p>
      </section>
    );
  }

  return (
    <section className="group week" aria-labelledby="week-title">
      {header}
      <div className="rows tiles">
        <Tile label="Screen time" value={formatSpan(totals.activeMs)} />
        <Tile label="Breaks taken" value={String(totals.breaksCompleted)} notes={[`${totals.breaksWorkedThrough} worked through`, `${totals.breaksSkipped} skipped`]} />
        <Tile label="Blink nudges" value={String(totals.blinkNudges)} />
      </div>

      <div className="rows plot-panel">
        <WeekChart days={days} today={today} shown={shown} top={top} setPicked={setPicked} />
      </div>
    </section>
  );
}

/**
 * A step to an earlier or later week. Unavailable, it stays focusable (`aria-disabled`) so focus
 * isn't lost when the last step there is taken.
 */
function StepButton({ label, enabled, onClick, children }: { label: string; enabled: boolean; onClick: () => void; children: string }) {
  return (
    <button type="button" className="step" tabIndex={0} aria-label={label} aria-disabled={!enabled} onClick={() => enabled && onClick()}>
      <span aria-hidden="true">{children}</span>
    </button>
  );
}

function WeekChart({ days, today, shown, top, setPicked }: { days: HistoryDay[]; today: HistoryDay | null; shown: HistoryDay; top: number; setPicked: (date: string | null) => void }) {
  return (
    <>
      <div className="chart">
        <div className="scale" aria-hidden="true">
          <span>{formatSpan(top)}</span>
          <span>{formatSpan(top / 2)}</span>
          <span>0</span>
        </div>
        <div className="plot">
          {days.map((day) => {
            const isToday = day === today;
            const share = Math.min(1, day.stats.activeMs / top);
            return (
              <button
                key={day.date}
                type="button"
                className={`day ${isToday ? "today" : ""} ${day === shown ? "shown" : ""}`}
                tabIndex={0}
                aria-label={describe(day, isToday)}
                onPointerEnter={() => setPicked(day.date)}
                onPointerLeave={() => setPicked(null)}
                onFocus={() => setPicked(day.date)}
                onBlur={() => setPicked(null)}
              >
                <span className="track">
                  {day.stats.activeMs > 0 && <span className="bar" style={{ height: `max(2px, ${share * 100}%)` }} />}
                </span>
                <span className="name">{isToday ? "Today" : weekday(day.date)}</span>
              </button>
            );
          })}
        </div>
      </div>

      <p className="readout">
        <b className="when">{shown === today ? "Today" : fullDay(shown.date)}</b>
        <span><b>{formatSpan(shown.stats.activeMs)}</b> screen time</span>
        <span><b>{shown.stats.breaksCompleted}</b> {shown.stats.breaksCompleted === 1 ? "break" : "breaks"} taken</span>
        <span><b>{shown.stats.breaksWorkedThrough}</b> worked through</span>
        <span><b>{shown.stats.breaksSkipped}</b> skipped</span>
        <span><b>{shown.stats.breaksSnoozed}</b> snoozed</span>
        <span><b>{shown.stats.blinkNudges}</b> {shown.stats.blinkNudges === 1 ? "nudge" : "nudges"}</span>
      </p>
    </>
  );
}

/** One day in a sentence, for screen readers. It starts with the name shown under the bar: "Tue, December 1: …", "Today, December 3: …". */
function describe({ date, stats }: HistoryDay, isToday: boolean): string {
  return [
    `${isToday ? "Today" : weekday(date)}, ${dayOfMonth(date)}: ${formatSpan(stats.activeMs)} of screen time`,
    `${count(stats.breaksCompleted, "break")} taken`,
    `${stats.breaksWorkedThrough} worked through`,
    `${stats.breaksSkipped} skipped`,
    `${stats.breaksSnoozed} snoozed`,
    count(stats.blinkNudges, "blink nudge"),
  ].join(", ");
}

function Tile({ label, value, notes = [] }: { label: string; value: string; notes?: string[] }) {
  return (
    <div className="tile">
      <span>{label}</span>
      <b>{value}</b>
      {notes.map((note) => (
        <small key={note}>{note}</small>
      ))}
    </div>
  );
}
