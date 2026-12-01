import { useState } from "react";
import { formatSpan, type HistoryDay } from "../lib/api";
import { axisMax, count, fullDay, weekday, weekTotals } from "./weekStats";

/**
 * Screen time per day for the last seven days, with the week's totals. Pointing at (or tabbing
 * to) a day shows its numbers in the line under the chart; today's are shown otherwise.
 */
export function Week({ history }: { history: HistoryDay[] }) {
  const [picked, setPicked] = useState<string | null>(null);
  if (history.length === 0) return null;

  const today = history[history.length - 1];
  const shown = history.find((day) => day.date === picked) ?? today;
  const top = axisMax(Math.max(...history.map((day) => day.stats.activeMs)));
  const totals = weekTotals(history);

  return (
    <section className="card week">
      <h2>Last 7 days</h2>
      <div className="tiles">
        <Tile label="Screen time" value={formatSpan(totals.activeMs)} />
        <Tile label="Breaks taken" value={String(totals.breaksCompleted)} note={`${totals.breaksSkipped} skipped`} />
        <Tile label="Blink nudges" value={String(totals.blinkNudges)} />
      </div>

      <div className="chart">
        <div className="scale" aria-hidden="true">
          <span>{formatSpan(top)}</span>
          <span>{formatSpan(top / 2)}</span>
          <span>0</span>
        </div>
        <div className="plot">
          {history.map((day) => {
            const isToday = day === today;
            const share = Math.min(1, day.stats.activeMs / top);
            return (
              <button
                key={day.date}
                type="button"
                className={`day ${isToday ? "today" : ""} ${day === shown ? "shown" : ""}`}
                aria-label={describe(day)}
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

      <p className="readout" aria-live="polite">
        <b className="when">{shown === today ? "Today" : fullDay(shown.date)}</b>
        <span><b>{formatSpan(shown.stats.activeMs)}</b> screen time</span>
        <span><b>{shown.stats.breaksCompleted}</b> {shown.stats.breaksCompleted === 1 ? "break" : "breaks"} taken</span>
        <span><b>{shown.stats.breaksSkipped}</b> skipped</span>
        <span><b>{shown.stats.breaksSnoozed}</b> snoozed</span>
        <span><b>{shown.stats.blinkNudges}</b> {shown.stats.blinkNudges === 1 ? "nudge" : "nudges"}</span>
      </p>
    </section>
  );
}

/** One day in a sentence, for screen readers. */
function describe({ date, stats }: HistoryDay): string {
  return [
    `${fullDay(date)}: ${formatSpan(stats.activeMs)} of screen time`,
    `${count(stats.breaksCompleted, "break")} taken`,
    `${stats.breaksSkipped} skipped`,
    `${stats.breaksSnoozed} snoozed`,
    count(stats.blinkNudges, "blink nudge"),
  ].join(", ");
}

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="tile">
      <span>{label}</span>
      <b>{value}</b>
      {note && <small>{note}</small>}
    </div>
  );
}
