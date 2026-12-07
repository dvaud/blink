import type { KeyboardEvent, ReactNode } from "react";
import { BrandMark } from "./BrandMark";

/** The pages of the settings window, in the order the sidebar lists them. */
export const PAGES = [
  { id: "overview", label: "Overview", group: 0 },
  { id: "reminders", label: "Reminders", group: 1 },
  { id: "breaks", label: "Breaks", group: 1 },
  { id: "hours", label: "Work hours", group: 1 },
  { id: "smartPause", label: "Smart pause", group: 1 },
  { id: "shortcuts", label: "Shortcuts", group: 2 },
  { id: "general", label: "General", group: 2 },
  { id: "advanced", label: "Advanced", group: 2 },
] as const;

export type PageId = (typeof PAGES)[number]["id"];

export const pageLabel = (id: PageId) => PAGES.find((p) => p.id === id)!.label;

/** A mark next to a page's name: something on that page is in use, or needs a look. */
export type Badge = { text: string; spoken: string; tone: "accent" | "warn" };

const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** One glyph per page, drawn on a 16-unit grid. */
const GLYPH: Record<PageId, ReactNode> = {
  overview: <path {...stroke} strokeWidth={2} d="M3.75 12.25v-3M8 12.25v-8.5M12.25 12.25v-5.5" />,
  reminders: (
    <>
      <path {...stroke} d="M1.9 8s2.3-3.9 6.1-3.9S14.1 8 14.1 8s-2.3 3.9-6.1 3.9S1.9 8 1.9 8z" />
      <circle cx="8" cy="8" r="1.9" fill="currentColor" />
    </>
  ),
  breaks: (
    <>
      <path {...stroke} d="M3.25 6.75h7.5v2.5a3.75 3.75 0 0 1-7.5 0z" />
      <path {...stroke} d="M10.75 7.6h.9a1.6 1.6 0 0 1 0 3.2h-1.2M5.6 4.4V3M8.4 4.4V3" />
    </>
  ),
  hours: (
    <>
      <circle {...stroke} cx="8" cy="8" r="5.6" />
      <path {...stroke} d="M8 4.9V8l2.1 1.4" />
    </>
  ),
  smartPause: <path {...stroke} strokeWidth={2.2} d="M5.9 4.5v7M10.1 4.5v7" />,
  shortcuts: (
    <>
      <rect {...stroke} x="1.9" y="4" width="12.2" height="8" rx="2" />
      <path {...stroke} d="M4.6 6.7h.01M6.9 6.7h.01M9.1 6.7h.01M11.4 6.7h.01M5.4 9.4h5.2" />
    </>
  ),
  general: (
    <>
      <circle {...stroke} strokeWidth={1.7} cx="8" cy="8" r="5" strokeDasharray="1.96 1.96" strokeLinecap="butt" />
      <circle {...stroke} strokeWidth={1.9} cx="8" cy="8" r="3.2" />
    </>
  ),
  advanced: (
    <>
      <path {...stroke} d="M2.6 5h4.2M10.6 5h2.8M2.6 11h1.8M8.2 11h5.2" />
      <circle {...stroke} cx="8.7" cy="5" r="1.7" />
      <circle {...stroke} cx="6.3" cy="11" r="1.7" />
    </>
  ),
};

/**
 * The sidebar: Blink and what it is doing, then the pages. Each page is a button; the one shown
 * is `aria-current`. The arrow keys, Home and End step through the pages as in a list.
 */
export function Sidebar(props: {
  page: PageId;
  onPage: (page: PageId) => void;
  /** What Blink is doing, under its name. */
  state: { id: string; label: string } | null;
  badges: Partial<Record<PageId, Badge>>;
}) {
  const { page, onPage, state, badges } = props;

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const at = PAGES.findIndex((p) => p.id === page);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: PAGES.length - 1 }[e.key];
    if (to === undefined || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const next = PAGES[Math.min(PAGES.length - 1, Math.max(0, to))];
    onPage(next.id);
    e.currentTarget.querySelector<HTMLElement>(`[data-page="${next.id}"]`)?.focus();
  };

  return (
    <aside className="sidebar">
      <div className="brand">
        <BrandMark />
        <div className="who">
          <span className="name">Blink</span>
          {state && <span className={`state state-${state.id}`}>{state.label}</span>}
        </div>
      </div>
      <nav aria-label="Settings" onKeyDown={onKeyDown}>
        {[0, 1, 2].map((group) => (
          <div className="nav-group" key={group}>
            {PAGES.filter((p) => p.group === group).map((p) => {
              const badge = badges[p.id];
              return (
                <button key={p.id} type="button" tabIndex={0} data-page={p.id} title={p.label} aria-current={p.id === page ? "page" : undefined} onClick={() => onPage(p.id)}>
                  <span className={`glyph glyph-${p.id}`} aria-hidden="true">
                    <svg viewBox="0 0 16 16">{GLYPH[p.id]}</svg>
                  </span>
                  <span className="label">{p.label}</span>
                  {badge && (
                    <>
                      <span className={`badge ${badge.tone}`} aria-hidden="true">{badge.text}</span>
                      <span className="sr-only">, {badge.spoken}</span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </nav>
    </aside>
  );
}
