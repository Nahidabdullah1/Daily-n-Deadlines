// Custom Apple-style calendar picker — never the browser's native date input.
//
// One component serves every date field in the app, so navigators can
// never drift apart: the grid always honours the saved week start, today gets
// a ring, the selection a solid Apple Blue circle, and days carrying daily
// todos get a dot read straight from the one store. On a phone it rises as a
// frosted bottom sheet; on desktop it drops down as a popover under the
// navigator it was opened from. Outside tap and Escape both close it.

import { useEffect, useMemo, useRef, useState } from "react";
import {
addDays, addMonths, dayNumber, fmtDay, fmtMonth, monthOf, monthStart,
progress, weekStartOf, type Todo,
} from "./lib";
import { Icon, useEscapeLayer, useScrollLock } from "./ui";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The navigator's date: plain Notion text, visibly clickable on hover/tap. */
export function CalendarButton({
  label, ariaLabel, open, onClick,
}: {
  label: string; ariaLabel: string; open: boolean; onClick: () => void;
}) {
  return (
    <button type="button" aria-label={ariaLabel} aria-expanded={open} aria-haspopup="dialog"
      onClick={onClick}
      className="picker-button flex min-h-9 shrink-0 items-center gap-1.5 rounded-md px-2"
      style={{ background: open ? "var(--hover-strong)" : undefined }}>
      <span className="shrink-0 text-[var(--dim)]"><Icon name="calendar" size={16} /></span>
      <span className="whitespace-nowrap text-[15.5px] font-semibold tabular-nums">{label}</span>
      <span className="shrink-0 text-[var(--dim)]"
        style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform .3s var(--spring)", display: "inline-flex" }}>
        <Icon name="chevronDown" size={13} strokeWidth={2.4} />
      </span>
    </button>
  );
}

export function CalendarPicker({
  today, weekStart, todos, initialMonth, selectedKey, range, onPick, onPickMonth, onClose, align = "center",
  initialMode = "days", quickJump,
}: {
  today: string;
  /** Saved week start (6 Sat / 0 Sun / 1 Mon) — the grid columns follow it. */
  weekStart: number;
  todos: Todo[];
  initialMonth: string;
  selectedKey: string;
  /** Weekly passes its 7 days so the whole week reads as one tinted row. */
  range?: { from: string; to: string };
  onPick: (key: string) => void;
  /** Monthly only: choosing a month applies it at once instead of returning to the grid. */
  onPickMonth?: (month: string) => void;
  onClose: () => void;
  /** "right" when opened from a task's ⋯ popover at the screen's right edge. */
  align?: "center" | "right";
  /** Statistics → Monthly opens straight on the Month/Year picker. */
  initialMode?: "days" | "months";
  /** Footer quick-jump: "Today" by default, "This week" / "This month" in Statistics. */
  quickJump?: { label: string; onJump: () => void };
}) {
  const [browseMonth, setBrowseMonth] = useState(initialMonth);
  const [mode, setMode] = useState<"days" | "months">(initialMode);
  const [direction, setDirection] = useState(0);
  const [closing, setClosing] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const leaving = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);
  // Bottom sheet on a phone: the page behind it must not scroll away.
  useScrollLock(typeof window !== "undefined" && window.innerWidth < 640);

  const todayYear = Number(today.slice(0, 4));
  const browseYear = Number(browseMonth.slice(0, 4));
  const [yearWindow, setYearWindow] = useState(() => {
    const start = todayYear - 1;
    const y = Number(initialMonth.slice(0, 4));
    return y >= start && y <= start + 9 ? start : y - 4;
  });

  // Hold the tapped date blue for a beat, then slide away and apply it — the
  // view underneath remounts on its new date, so applying first would cut
  // the closing animation off mid-flight.
  const finish = (after?: () => void, hold = 0) => {
    if (leaving.current) return;
    leaving.current = true;
    timer.current = window.setTimeout(() => {
      setClosing(true);
      timer.current = window.setTimeout(() => {
        after?.();
        onClose();
      }, 190);
    }, hold);
  };

  // Escape closes only this layer if it is the topmost one (a calendar
  // opened from a task menu leaves the menu standing underneath).
  useEscapeLayer(true, () => finish());

  useEffect(() => {
    // Focus lands on the selected day (arrow keys walk the grid from
    // there); on close it returns to whatever opened the picker — unless
    // the caller already moved focus somewhere deliberate (the deadline
    // composer's title input), which we must not steal back.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    const selectedBtn = panel?.querySelector<HTMLElement>("[data-date][aria-pressed='true']");
    (selectedBtn ?? panel)?.focus({ preventScroll: true });
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      const now = document.activeElement;
      const focusLost = !now || now === document.body || (panel !== null && panel.contains(now));
      if (focusLost && opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Dot indicators: daily todos per day, straight from the one store. */
  const todoDays = useMemo(() => {
    const map = new Map<string, { count: number; sum: number }>();
    for (const t of todos) {
      if (t.scope !== "daily" || !t.originDate) continue;
      const entry = map.get(t.originDate) ?? { count: 0, sum: 0 };
      entry.count += 1;
      entry.sum += progress(t);
      map.set(t.originDate, entry);
    }
    return map;
  }, [todos]);

  const shiftMonth = (n: number) => {
    setDirection(n);
    setBrowseMonth((m) => addMonths(m, n));
  };

  const pickDay = (key: string) => {
    setPicked(key);
    finish(() => onPick(key), 120);
  };

  const pickMonth = (month: string) => {
    if (onPickMonth) {
      setBrowseMonth(month);
      finish(() => onPickMonth(month), 120);
      return;
    }
    setDirection(month > browseMonth ? 1 : month < browseMonth ? -1 : 0);
    setBrowseMonth(month);
    setMode("days");
  };

  const selected = picked ?? selectedKey;
  const gridStart = weekStartOf(monthStart(browseMonth), weekStart);
  // Always six rows, so the sheet never changes height between months.
  const gridDays = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  const columns = Array.from({ length: 7 }, (_, i) => WEEKDAYS[(weekStart + i) % 7] ?? "");
  const gridClass = direction > 0 ? "calendar-grid-next" : direction < 0 ? "calendar-grid-prev" : "calendar-grid-in";

  return (
    <>
      <button type="button" aria-label="Close calendar" tabIndex={-1} onClick={() => finish()}
        className={`calendar-scrim fixed inset-0 z-50 bg-black/35 sm:bg-transparent ${closing ? "closing" : ""}`} />
      <div ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Choose a date"
        onKeyDown={(e) => {
          const panel = panelRef.current;
          if (!panel) return;
          if (e.key === "Tab") {
            // Focus trap: aria-modal means Tab cycles inside the picker.
            const focusable = [...panel.querySelectorAll<HTMLElement>(
              "button:not([disabled]), [href], input, [tabindex]:not([tabindex='-1'])",
            )].filter((el) => el.getClientRects().length > 0);
            if (focusable.length === 0) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (e.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
              e.preventDefault(); last?.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault(); first?.focus();
            }
            return;
          }
          if (mode !== "days") return;
          const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1
            : e.key === "ArrowDown" ? 7 : e.key === "ArrowUp" ? -7 : 0;
          if (step !== 0) {
            const days = [...panel.querySelectorAll<HTMLElement>("[data-date]")];
            const i = days.indexOf(document.activeElement as HTMLElement);
            e.preventDefault();
            if (i < 0) {
              (panel.querySelector<HTMLElement>("[data-date][aria-pressed='true']") ?? days[0])?.focus();
            } else {
              days[Math.min(days.length - 1, Math.max(0, i + step))]?.focus();
            }
          } else if (e.key === "PageDown" || e.key === "PageUp") {
            e.preventDefault();
            shiftMonth(e.key === "PageDown" ? 1 : -1);
          }
        }}
        className={`calendar-pop fixed inset-x-3 bottom-safe-offset-5 z-[60] max-h-[92dvh] overflow-y-auto rounded-[14px] p-4 outline-none sm:absolute sm:bottom-auto sm:top-[calc(100%+8px)] sm:max-h-none sm:w-[360px] sm:overflow-visible sm:rounded-[12px] sm:p-5 ${align === "right" ? "sm:inset-x-auto sm:right-0" : "sm:inset-x-0 sm:mx-auto"} ${closing ? "closing" : ""}`}
        style={{ background: "var(--glass-solid)", boxShadow: "var(--pop-shadow)" }}>
        <span aria-hidden="true" className="mx-auto mb-3 block h-[5px] w-10 rounded-full bg-[var(--track)] sm:hidden" />

        <div className="flex items-center justify-between gap-2">
          <button type="button"
            aria-label={`${fmtMonth(browseMonth)} — ${mode === "days" ? "choose month and year" : "back to days"}`}
            aria-expanded={mode === "months"}
            onClick={() => setMode((m) => (m === "days" ? "months" : "days"))}
            className="press -ml-2 flex min-h-11 items-center gap-1.5 rounded-full px-2.5">
            <span className="text-[18px] font-extrabold tracking-tight tabular-nums">{fmtMonth(browseMonth)}</span>
            <span className="text-[var(--blue)]"
              style={{ transform: mode === "months" ? "rotate(180deg)" : "none", transition: "transform .4s var(--spring)", display: "inline-flex" }}>
              <Icon name="chevronDown" size={15} strokeWidth={2.6} />
            </span>
          </button>
          {mode === "days" && (
            <div className="flex items-center gap-2">
              <button type="button" aria-label="Show previous month" onClick={() => shiftMonth(-1)}
                className="press flex h-10 w-10 items-center justify-center rounded-full bg-[var(--inset)] text-[var(--blue)]">
                <Icon name="chevronLeft" size={18} strokeWidth={2.4} />
              </button>
              <button type="button" aria-label="Show next month" onClick={() => shiftMonth(1)}
                className="press flex h-10 w-10 items-center justify-center rounded-full bg-[var(--inset)] text-[var(--blue)]">
                <Icon name="chevronRight" size={18} strokeWidth={2.4} />
              </button>
            </div>
          )}
        </div>

        {mode === "days" ? (
          <div key={browseMonth} className={gridClass}>
            <div className="mt-2 grid grid-cols-7" aria-hidden="true">
              {columns.map((name) => (
                <span key={name} className="flex h-7 items-center justify-center text-[11px] font-bold uppercase tracking-[0.04em] text-[var(--dim)]">
                  {name}
                </span>
              ))}
            </div>
            <div className="grid grid-cols-7">
              {gridDays.map((key) => {
                const inMonth = monthOf(key) === browseMonth;
                const isSelected = key === selected;
                const isToday = key === today;
                const inRange = range !== undefined && picked === null && key >= range.from && key <= range.to;
                const dayTodos = todoDays.get(key);
                return (
                  <button key={key} type="button" data-date={key} onClick={() => pickDay(key)}
                    aria-pressed={isSelected}
                    aria-current={isToday ? "date" : undefined}
                    aria-label={`${fmtDay(key)}${isToday ? ", today" : ""}${dayTodos ? `, ${dayTodos.count} ${dayTodos.count === 1 ? "todo" : "todos"}` : ""}`}
                    className="press flex h-12 flex-col items-center justify-center"
                    style={inRange ? {
                      background: "color-mix(in srgb, var(--blue) 12%, transparent)",
                      borderRadius: key === range.from ? "999px 0 0 999px" : key === range.to ? "0 999px 999px 0" : 0,
                    } : undefined}>
                    <span className="flex h-9 w-9 items-center justify-center rounded-full text-[15px] tabular-nums"
                      style={isSelected
                        ? { background: "var(--blue)", color: "var(--on-blue)", fontWeight: 800 }
                        : isToday
                          ? { boxShadow: "inset 0 0 0 2px var(--blue)", color: "var(--blue)", fontWeight: 800 }
                          : { color: inMonth ? "var(--text)" : "var(--faint)", fontWeight: inMonth ? 600 : 500 }}>
                      {dayNumber(key)}
                    </span>
                    <span aria-hidden="true" className="mt-[3px] h-[5px] w-[5px] rounded-full"
                      style={{
                        background: !dayTodos ? "transparent"
                          : isSelected ? "var(--blue)"
                            : dayTodos.sum >= dayTodos.count ? "var(--green)" : "var(--blue)",
                        opacity: inMonth ? 1 : 0.45,
                      }} />
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="calendar-grid-in">
            <div className="mt-2 flex items-center justify-between">
              <p className="text-[12px] font-bold uppercase tracking-[0.07em] text-[var(--dim)]">Year</p>
              <div className="flex items-center gap-1.5">
                <button type="button" aria-label="Show earlier years" onClick={() => setYearWindow((y) => y - 10)}
                  className="press flex h-9 w-9 items-center justify-center rounded-full bg-[var(--inset)] text-[var(--blue)]">
                  <Icon name="chevronLeft" size={16} strokeWidth={2.4} />
                </button>
                <button type="button" aria-label="Show later years" onClick={() => setYearWindow((y) => y + 10)}
                  className="press flex h-9 w-9 items-center justify-center rounded-full bg-[var(--inset)] text-[var(--blue)]">
                  <Icon name="chevronRight" size={16} strokeWidth={2.4} />
                </button>
              </div>
            </div>
            <div className="mt-2 grid grid-cols-5 gap-2">
              {Array.from({ length: 10 }, (_, i) => yearWindow + i).map((year) => (
                <button key={year} type="button" aria-pressed={year === browseYear}
                  onClick={() => setBrowseMonth(`${year}-${browseMonth.slice(5, 7)}`)}
                  className="press flex min-h-11 items-center justify-center rounded-2xl text-[14px] font-bold tabular-nums"
                  style={year === browseYear
                    ? { background: "var(--blue)", color: "var(--on-blue)" }
                    : year === todayYear
                      ? { boxShadow: "inset 0 0 0 2px var(--blue)", color: "var(--blue)" }
                      : { background: "var(--inset)" }}>
                  {year}
                </button>
              ))}
            </div>

            <p className="mt-5 text-[12px] font-bold uppercase tracking-[0.07em] text-[var(--dim)]">Month</p>
            <div className="mt-2 grid grid-cols-3 gap-2">
              {MONTHS.map((name, i) => {
                const month = `${browseYear}-${String(i + 1).padStart(2, "0")}`;
                const isBrowse = month === browseMonth;
                const isThisMonth = month === monthOf(today);
                return (
                  <button key={month} type="button" aria-label={fmtMonth(month)} aria-pressed={isBrowse}
                    onClick={() => pickMonth(month)}
                    className="press flex min-h-11 items-center justify-center rounded-2xl text-[14.5px] font-bold"
                    style={isBrowse
                      ? { background: "var(--blue)", color: "var(--on-blue)" }
                      : isThisMonth
                        ? { boxShadow: "inset 0 0 0 2px var(--blue)", color: "var(--blue)" }
                        : { background: "var(--inset)" }}>
                    {name}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="mt-3.5 flex items-center justify-between border-t border-[var(--hairline)] pt-3.5">
          <button type="button"
            onClick={() => {
              if (quickJump) { finish(quickJump.onJump, 60); return; }
              setPicked(today);
              finish(() => onPick(today), 60);
            }}
            className="press min-h-11 rounded-full px-6 text-[15px] font-bold"
            style={{ background: "var(--blue)", color: "var(--on-blue)" }}>
            {quickJump?.label ?? "Today"}
          </button>
          <button type="button" onClick={() => finish()}
            className="press min-h-11 rounded-full px-4 text-[15px] font-bold text-[var(--dim)]">
            Close
          </button>
        </div>
      </div>
    </>
  );
}
