// GREEN system — Habits. Strictly separated math (Option C):
//
//   Blue  = Today tasks (editable, nested 75%, auto-rollover)
//   Green = Habits (fixed recurring, NEVER in Today/7-Day/30-Day/Deadline
//           %, NEVER rolled over — a missed day stays missed in the grid)
//   Amber = Deadlines (multi-day goals, separate)
//
// Nothing in this file reads a todo percentage, and no todo selector reads
// a habit: the separation is structural, not a filter someone can forget.
// Inside Today habits can be ticked/cycled and renamed (double-click),
// and states can be added; delete/archive management lives in the Habits tab.
// Multi-state (2026-12-22): each habit has ordered states low → high,
// partial credit index/(count-1), streak from the second state.

import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  addDays, daysInMonth, fmtAmount, fmtDay, fmtPct, habitLogScore, habitStateIndex, habitStateScore,
  habitStates, habitStreakThreshold, isImeComposing, monthStart, safePct, stateColor,
  type Habit, type HabitLogs,
} from "./lib";
import { Checkbox, CollapsibleSection, HoldProgress, Icon, InlineText, ProgressBar, useDragReorder, useEscapeLayer, useStateNamePress } from "./ui";

export const HABIT_GREEN = "var(--habit)";

/** Whole habit, or an updater applied to the CURRENT stored habit —
 *  rename/archive/restore use the updater so a stale snapshot cannot
 *  revert fields that changed underneath it. */
export type HabitSave = Habit | { id: string; update: (current: Habit) => Habit };

export interface HabitHandlers {
  onToggle: (date: string, habit: Habit) => void;
  /** Picker pick: a state score, or null for Untouched (clears the day). */
  onSetState: (date: string, habit: Habit, score: number | null) => void;
  /** Slide-reorder a habit's states; logged days keep their state identity. */
  onReorderStates: (habit: Habit, from: number, to: number) => void;
  onAdd: (title: string) => void;
  onSave: (save: HabitSave) => void;
  onDelete: (habit: Habit) => void;
  onReorder: (habit: Habit, dir: -1 | 1) => void;
}

/* ------------------------------------------------------------------ math */

export const sortedHabits = (habits: Habit[]): Habit[] =>
  habits.slice().sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt));

/**
 * The day a habit was archived, as far as the model can tell. There is
 * no `archivedAt` field yet (that needs a schema change in lib/storage),
 * so this uses `updatedAt`: archiving stamps it, and an archived habit
 * cannot be edited afterwards (only restored or deleted), so for an
 * archived habit updatedAt IS the archive moment. Null when unknown.
 */
export const archivedOn = (h: Habit): string | null =>
  h.archived && /^\d{4}-\d{2}-\d{2}/.test(h.updatedAt ?? "") ? h.updatedAt.slice(0, 10) : null;

/**
 * Active on a day: started, and not yet archived ON that day. Archiving
 * today must not rewrite history — yesterday's habit-days still count
 * in yesterday's %, the month grid's Daily % and range stats.
 */
export const activeHabits = (habits: Habit[], date: string): Habit[] =>
  sortedHabits(habits).filter((h) => {
    if (h.startDate > date) return false;
    if (!h.archived) return true;
    const on = archivedOn(h);
    return on !== null && date < on;
  });

export const isTicked = (logs: HabitLogs, date: string, habitId: string): boolean =>
  (habitLogScore(logs, date, habitId) ?? 0) >= 1;
export const habitScore = (logs: HabitLogs, date: string, habitId: string): number =>
  habitLogScore(logs, date, habitId) ?? 0;

export interface HabitStats { done: number; count: number; pct: number }
const stats = (done: number, count: number): HabitStats =>
  ({ done, count, pct: count === 0 ? 0 : (done / count) * 100 });

export function habitDayStats(habits: Habit[], logs: HabitLogs, date: string): HabitStats {
  const active = activeHabits(habits, date);
  // Partial credit: কাজা (1/3) counts a third, জামাত counts whole.
  return stats(active.reduce((acc, h) => acc + habitScore(logs, date, h.id), 0), active.length);
}

/** Elapsed active habit-days only — future days and pre-start days never count. */
export function habitRangeStats(habits: Habit[], logs: HabitLogs, days: string[], today: string): HabitStats {
  let done = 0, count = 0;
  for (const day of days) {
    if (day > today) continue;
    const s = habitDayStats(habits, logs, day);
    done += s.done; count += s.count;
  }
  return stats(done, count);
}

export const monthDayKeys = (month: string): string[] =>
  Array.from({ length: daysInMonth(month) }, (_, i) => addDays(monthStart(month), i));

const streakCounts = (habit: Habit, logs: HabitLogs, date: string): boolean =>
  habitScore(logs, date, habit.id) >= habitStreakThreshold(habitStates(habit).length);

export function currentStreak(habit: Habit, logs: HabitLogs, today: string): number {
  // An untouched today does not break yesterday's streak yet.
  let cursor = streakCounts(habit, logs, today) ? today : addDays(today, -1);
  let n = 0;
  while (cursor >= habit.startDate && streakCounts(habit, logs, cursor) && n < 3650) {
    n++; cursor = addDays(cursor, -1);
  }
  return n;
}

export function bestStreak(habit: Habit, logs: HabitLogs, today: string): number {
  // Capped scan: at most the last 3650 days, however old the habit is —
  // a malformed ancient startDate can never turn this into a hang.
  const floor = addDays(today, -3649);
  let best = 0, run = 0, scanned = 0;
  for (let day = habit.startDate > floor ? habit.startDate : floor;
    day <= today && scanned < 3650; day = addDays(day, 1), scanned++) {
    run = streakCounts(habit, logs, day) ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return best;
}

/** The one tiny muted green reference line under a Blue Stats chart. */
export function HabitRefLine({ label, s }: { label: string; s: HabitStats }) {
  if (s.count === 0) return null;
  return (
    <p className="mt-4 border-t border-[var(--divider)] pt-3 text-[12.5px] tabular-nums" style={{ color: HABIT_GREEN }}>
      {label}: {fmtAmount(s.done)}/{s.count} · {fmtPct(s.pct)}
      <span className="text-[var(--faint)]"> · not in the % above</span>
    </p>
  );
}


/** Long-press (touch/mouse) opens the state sheet; the click that
 *  follows a long-press is swallowed so it never also cycles. */
export function useLongPress(onLong: () => void) {
  const timer = useRef<number | null>(null);
  const fired = useRef(false);
  const clear = () => { if (timer.current) window.clearTimeout(timer.current); timer.current = null; };
  useEffect(() => clear, []);
  return {
    bind: {
      onPointerDown: (e: React.PointerEvent) => {
        if (e.button !== 0) return;
        fired.current = false; clear();
        timer.current = window.setTimeout(() => { fired.current = true; onLong(); }, 500);
      },
      onPointerUp: clear, onPointerLeave: clear, onPointerCancel: clear,
      onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); clear(); onLong(); },
    },
    /** True when this click is the tail of a long-press — skip cycling. */
    swallowClick: () => { const f = fired.current; fired.current = false; return f; },
  };
}

export function HabitDotsButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} aria-haspopup="dialog" onClick={onClick}
      className="hover-wash flex h-8 w-7 shrink-0 items-center justify-center rounded-md text-[var(--faint)]">
      <Icon name="dots" size={15} />
    </button>
  );
}

/**
 * The ONE habit state sheet — identical system to Today's task states:
 * Untouched, then red→green dot + name + %, × deletes a state,
 * + Add state appends one. Single tap picks immediately; holding a
 * name ~450ms renames it FOR THIS HABIT ONLY (release click never
 * picks). Desktop double-click / F2 also rename.
 * `children` renders below a divider (Month: move/archive/delete).
 */
export function HabitStateSheet({ habit: h, date, score, onPick, onSave, onReorderStates, onClose, children }: {
  habit: Habit; date: string; score: number | null;
  onPick: (score: number | null) => void;
  onSave: (save: HabitSave) => void;
  onReorderStates: (habit: Habit, from: number, to: number) => void;
  onClose: () => void; children?: ReactNode;
}) {
  const states = habitStates(h);
  const activeIdx = score === null ? -1 : habitStateIndex(score, states.length);
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const cancelled = useRef(false);
  useEscapeLayer(true, onClose);
  const pick = (v: number | null) => { onPick(v); onClose(); };
  const startRename = (i: number) => { cancelled.current = false; setDraft(states[i] ?? ""); setEditing(i); };
  const press = useStateNamePress<number>({
    onPick: (i) => pick(habitStateScore(i, states.length)),
    onRename: startRename,
  });
  const drag = useDragReorder((from, to) => onReorderStates(h, from, to));
  const commitName = (i: number) => {
    setEditing(null);
    const name = draft.trim();
    if (!cancelled.current && name) onSave({ id: h.id, update: (c: Habit) => ({
      ...c, states: habitStates(c).map((x, j) => (j === i ? name : x)),
    }) });
  };
  const row = "hover-wash flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-[15px]";
  return (
    <>
      <button type="button" aria-label="Close state picker" onClick={onClose} className="fixed inset-0 z-50" />
      <div role="dialog" aria-label={`State of ${h.title} for ${fmtDay(date)}`}
        className="popover sheet-panel fixed inset-x-3 bottom-3 z-[60] mx-auto max-w-[420px] p-2 sm:inset-x-auto sm:right-6 sm:w-[360px]">
        <p className="truncate px-3 pb-1 pt-2 text-[12px] font-semibold text-[var(--dim)]">
          {h.title} · {fmtDay(date)}
        </p>
        <button type="button" onClick={() => pick(null)} aria-pressed={score === null} className={row}
          style={score === null ? { background: "var(--hover-strong)" } : undefined}>
          <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full bg-[var(--faint)]" />
          <span className="min-w-0 flex-1">Untouched</span>
        </button>
        <div ref={(el) => { drag.containerRef.current = el; }}>
        {states.map((name, i) => {
          const sc = habitStateScore(i, states.length);
          return editing === i ? (
            <div key={i} data-reorder-row className={row}>
              <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: stateColor(sc) }} />
              <input autoFocus value={draft} maxLength={60} aria-label={`Rename state ${name} for ${h.title}`}
                className="inline-input min-w-0 flex-1 text-[15px]"
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => commitName(i)}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  if (e.key === "Enter") commitName(i);
                  if (e.key === "Escape") { cancelled.current = true; setEditing(null); }
                }} />
              <span className="shrink-0 tabular-nums text-[var(--dim)]">{fmtPct(sc * 100)}</span>
            </div>
          ) : (
            <div key={i} data-reorder-row className="flex items-center"
              style={drag.rowStyle(i)}>
              {states.length > 1 && (
                <button type="button" {...drag.bindHandle(i)}
                  aria-label={`Drag to reorder state ${name}, or use arrow keys`}
                  title="Slide up/down to reorder"
                  className="drag-handle flex h-11 w-9 shrink-0 items-center justify-center rounded-md text-[var(--faint)]">
                  <Icon name="grip" size={15} />
                </button>
              )}
              <button type="button" {...press.bind(i)} aria-pressed={i === activeIdx}
                aria-label={`Set ${h.title} to ${name}, ${fmtPct(sc * 100)}. Hold to rename for this habit`}
                title="Tap to pick · hold to rename for this habit"
                className={`${row} hold-rename min-w-0 flex-1`}
                style={i === activeIdx ? { background: "var(--hover-strong)" } : undefined}>
                <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: stateColor(sc) }} />
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <span className="shrink-0 tabular-nums text-[var(--dim)]">{fmtPct(sc * 100)}</span>
                {press.holding === i && <HoldProgress />}
              </button>
              <button type="button" aria-label={`Rename state ${name} for ${h.title}`}
                title="Rename this state"
                onClick={() => startRename(i)}
                className="hover-wash flex h-9 w-8 shrink-0 items-center justify-center rounded-md text-[var(--faint)]">
                <Icon name="pencil" size={13} />
              </button>
              {states.length > 1 && (
                <button type="button" aria-label={`Delete state ${name} from ${h.title}`}
                  onClick={() => onSave({ id: h.id, update: (c: Habit) => ({
                    ...c, states: habitStates(c).filter((_, j) => j !== i),
                  }) })}
                  className="hover-wash flex h-9 w-8 shrink-0 items-center justify-center rounded-md text-[var(--faint)]">
                  <Icon name="x" size={14} />
                </button>
              )}
            </div>
          );
        })}
        </div>
        {states.length < 12 && (
          <button type="button" aria-label={`Add a state to ${h.title}`}
            onClick={() => onSave({ id: h.id, update: (c: Habit) => ({
              ...c, states: [...habitStates(c), `State ${habitStates(c).length + 1}`],
            }) })}
            className={`${row} font-medium`} style={{ color: "var(--accent, #2563eb)" }}>
            <Icon name="plus" size={15} strokeWidth={2.4} /> Add state
          </button>
        )}
        {children && <div className="mt-1 border-t border-[var(--divider)] pt-1">{children}</div>}
      </div>
    </>
  );
}

/** Partial-state pill (কাজা · 50%) — quiet, only below the top state. */
export function HabitStatePill({ habit: h, score }: { habit: Habit; score: number | null }) {
  const states = habitStates(h);
  if (score === null || score >= 1 || states.length <= 1) return null;
  return (
    <span className="shrink-0 rounded-full px-2 py-[2px] text-[11.5px] font-medium leading-[1.35] tabular-nums"
      style={{ background: stateColor(score), color: "#fff" }}>
      {states[habitStateIndex(score, states.length)]} · {fmtPct(score * 100)}
    </span>
  );
}

/* --------------------------------------- Today: cycle + rename, calm */

export function DailyHabitsSection({ habits, logs, date, today, onToggle, onSetState, onSave, onReorderStates, onManage }: {
  habits: Habit[]; logs: HabitLogs; date: string; today: string;
  onToggle: (date: string, habit: Habit) => void;
  onSetState: (date: string, habit: Habit, score: number | null) => void;
  onSave: (save: HabitSave) => void;
  onReorderStates: (habit: Habit, from: number, to: number) => void;
  onManage: () => void;
}) {
  const active = useMemo(() => activeHabits(habits, date), [habits, date]);
  const s = useMemo(() => habitDayStats(habits, logs, date), [habits, logs, date]);
  if (date > today) return null; // future habits are never pre-ticked
  return (
    <CollapsibleSection
      id="today-habits" title="Daily Habits" defaultOpen
      tag={s.count ? { label: `${fmtAmount(s.done)}/${s.count} · ${fmtPct(s.pct)}`, tone: "done" } : undefined}
      right={(
        <button type="button" onClick={onManage} aria-label="Manage habits in the Habits tab"
          className="hover-wash min-h-8 shrink-0 whitespace-nowrap rounded-md px-2 text-[12.5px] font-medium text-[var(--dim)]">
          Manage →
        </button>
      )}>
      {active.length === 0 ? (
        <p className="py-1.5 text-[14px] text-[var(--dim)]">
          No habits yet <span className="text-[var(--faint)]">— add them in the Habits tab.</span>
        </p>
      ) : (
        <div>
          {active.map((h) => (
            <DailyHabitRow key={h.id} habit={h} date={date}
              score={habitLogScore(logs, date, h.id)} onToggle={onToggle} onSetState={onSetState} onSave={onSave} onReorderStates={onReorderStates} />
          ))}
          <div className="mt-2 flex px-1"><ProgressBar pct={s.pct} color={HABIT_GREEN} thin /></div>
        </div>
      )}
    </CollapsibleSection>
  );
}

const DailyHabitRow = memo(function DailyHabitRow({ habit: h, date, score, onToggle, onSetState, onSave, onReorderStates }: {
  habit: Habit; date: string; score: number | null;
  onToggle: (date: string, habit: Habit) => void;
  onSetState: (date: string, habit: Habit, score: number | null) => void;
  onSave: (save: HabitSave) => void;
  onReorderStates: (habit: Habit, from: number, to: number) => void;
}) {
  const [sheet, setSheet] = useState(false);
  const lp = useLongPress(() => setSheet(true));
  const states = habitStates(h);
  const done = (score ?? 0) >= 1;
  const stateName = score === null ? null : states[habitStateIndex(score, states.length)];
  return (
    <div className="notion-row -mx-2 flex items-center gap-1 rounded-md px-2" {...lp.bind}>
      <Checkbox done={done} partial={score !== null && score > 0 && score < 1}
        color={score === null ? HABIT_GREEN : stateColor(score)}
        label={`Cycle state of habit ${h.title} for ${fmtDay(date)}${stateName ? ` — now ${stateName}` : ""}`}
        onToggle={() => { if (!lp.swallowClick()) onToggle(date, h); }} />
      <span className="min-w-0 flex-1">
        <InlineText value={h.title} done={done} className="text-[15.5px] leading-[1.45]"
          onSave={(title) => onSave({ id: h.id, update: (c: Habit) => ({ ...c, title }) })} />
      </span>
      <HabitStatePill habit={h} score={score} />
      <HabitDotsButton label={`State options for ${h.title}`} onClick={() => setSheet(true)} />
      {sheet && (
        <HabitStateSheet habit={h} date={date} score={score} onSave={onSave} onReorderStates={onReorderStates}
          onPick={(v) => onSetState(date, h, v)} onClose={() => setSheet(false)} />
      )}
    </div>
  );
});

/* -------------------------------------------------------- the Habits tab */

/** 44px: a real touch target. The grid scrolls sideways, so honesty costs nothing. */
export const CELL = 44;

function CheckMark() {
  return (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4.5 12.5 9.5 17.5 19.5 6.5" stroke="var(--on-habit)" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}


/**
 * One memoized grid cell (31 × N of them). Props are primitives plus the
 * habit object (stable identity while unchanged) and a stable toggle, so
 * ticking one square re-renders that square and the day's summary — never
 * the whole matrix.
 */
export const HabitCell = memo(function HabitCell({ habit: h, day, today, score, onToggle, onOpenPicker }: {
  habit: Habit; day: string; today: string; score: number | null;
  onToggle: (date: string, habit: Habit) => void;
  onOpenPicker?: (date: string, habit: Habit) => void;
}) {
  const done = (score ?? 0) >= 1;
  const states = habitStates(h);
  const stateName = score === null ? null : states[habitStateIndex(score, states.length)];
  const before = day < h.startDate;
  const future = day > today;
  const isToday = day === today;
  const locked = before || future;
  const lp = useLongPress(() => { if (!locked) onOpenPicker?.(day, h); });
  return (
    <button type="button" disabled={locked} {...lp.bind}
      onClick={() => { if (!lp.swallowClick()) onToggle(day, h); }}
      aria-pressed={done ? true : score !== null && score > 0 ? "mixed" : false}
      aria-label={before ? `${h.title}, ${fmtDay(day)} — before this habit started`
        : future ? `${h.title}, ${fmtDay(day)} — future day, locked`
        : `Cycle state of ${h.title} for ${fmtDay(day)}${isToday ? " (today)" : ""}${stateName ? ` — now ${stateName}` : ""}`}
      className="flex h-11 shrink-0 items-center justify-center"
      style={{ width: CELL, background: isToday ? "var(--habit-tint)" : undefined }}>
      <span className="habit-cell flex items-center justify-center"
        style={{
          width: 28, height: 28, borderRadius: 7,
          // Month reads as a gradient: red (lowest) → green (top state).
          background: score !== null && !locked ? stateColor(score)
            : before ? "transparent"
            : future ? "var(--hover)"
            : isToday ? "transparent" : "var(--habit-missed)",
          border: isToday && !done ? `1.5px solid ${HABIT_GREEN}` : "1.5px solid transparent",
          opacity: future ? 0.55 : 1,
        }}>
        {done && !locked ? <CheckMark />
          : score !== null && score > 0 && !locked
            ? <span aria-hidden="true" className="text-[10px] font-bold tabular-nums" style={{ color: "#fff" }}>{Math.round(score * 100)}</span>
          : before ? <span aria-hidden="true" className="h-1 w-1 rounded-full bg-[var(--faint)] opacity-50" />
          : null}
      </span>
    </button>
  );
});

/**
 * The Habits tab's DEFAULT view (2026-12-22, Nahid's request): just today,
 * one habit per row — name on the left, a big Done button in its own column
 * on the right. It writes through the very same `onToggle` / `habitLogs` as
 * the month grid and the tick-only section in Today, so the grid, streaks
 * and Stats can never disagree with it: same data, second presentation.
 * Rows are memoized on primitives + the stable habit object, and the month
 * grid (31 x N cells) is not rendered at all until Month is chosen, so the
 * default view is lighter than the old tab, not heavier.
 */
const HabitTodayRow = memo(function HabitTodayRow({ habit: h, today, score, streak, onToggle, onSetState, onSave, onReorderStates }: {
  habit: Habit; today: string; score: number | null; streak: number;
  onToggle: (date: string, habit: Habit) => void;
  onSetState: (date: string, habit: Habit, score: number | null) => void;
  onSave: (save: HabitSave) => void;
  onReorderStates: (habit: Habit, from: number, to: number) => void;
}) {
  const [sheet, setSheet] = useState(false);
  const lp = useLongPress(() => setSheet(true));
  const done = (score ?? 0) >= 1;
  const states = habitStates(h);
  const stateName = score === null ? null : states[habitStateIndex(score, states.length)];
  const btnColor = score === null ? HABIT_GREEN : stateColor(score);
  return (
    <div className="notion-row -mx-2 flex items-center gap-3 rounded-[12px] px-2 py-2"
      style={done ? { background: "var(--habit-tint)" } : undefined} {...lp.bind}>
      <div className="min-w-0 flex-1 pl-1">
        <InlineText value={h.title} done={done} className="text-[16.5px] font-medium leading-[1.4]"
          onSave={(title) => onSave({ id: h.id, update: (c: Habit) => ({ ...c, title }) })} />
        {streak >= 2 && (
          <p className="mt-0.5 text-[12px] tabular-nums" style={{ color: HABIT_GREEN }}>{streak}-day streak</p>
        )}
      </div>
      <HabitStatePill habit={h} score={score} />
      <button type="button" onClick={() => { if (!lp.swallowClick()) onToggle(today, h); }} aria-pressed={done}
        aria-label={`Cycle state of ${h.title} for today, ${fmtDay(today)}${stateName ? ` — now ${stateName}` : ""}`}
        className={`habit-done-btn flex h-11 w-[112px] shrink-0 items-center justify-center gap-2 rounded-full text-[14.5px] font-semibold ${done ? "done" : ""}`}
        style={score !== null
          ? { background: btnColor, border: "1.5px solid transparent", color: "#fff" }
          : { background: "var(--surface)", border: `1.5px solid ${HABIT_GREEN}`, color: HABIT_GREEN }}>
        <span aria-hidden="true" className="flex shrink-0 items-center justify-center rounded-full"
          style={{
            width: 20, height: 20,
            border: score !== null ? "1.5px solid transparent" : `1.5px solid ${HABIT_GREEN}`,
            background: score !== null ? "rgba(255, 255, 255, 0.22)" : "transparent",
          }}>
          <svg width={13} height={13} viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path className="check-mark" d="M4.5 12.5 9.5 17.5 19.5 6.5" stroke="currentColor"
              strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        {states.length > 1 && stateName ? stateName : "Done"}
      </button>
      <HabitDotsButton label={`State options for ${h.title}`} onClick={() => setSheet(true)} />
      {sheet && (
        <HabitStateSheet habit={h} date={today} score={score} onSave={onSave} onReorderStates={onReorderStates}
          onPick={(v) => onSetState(today, h, v)} onClose={() => setSheet(false)} />
      )}
    </div>
  );
});

export function HabitTodayList({ habits, logs, today, onToggle, onSetState, onSave, onReorderStates }: {
  habits: Habit[]; logs: HabitLogs; today: string;
  onToggle: (date: string, habit: Habit) => void;
  onSetState: (date: string, habit: Habit, score: number | null) => void;
  onSave: (save: HabitSave) => void;
  onReorderStates: (habit: Habit, from: number, to: number) => void;
}) {
  const active = useMemo(() => activeHabits(habits, today), [habits, today]);
  const s = useMemo(() => habitDayStats(habits, logs, today), [habits, logs, today]);
  const streaks = useMemo(
    () => new Map(active.map((h) => [h.id, currentStreak(h, logs, today)])),
    [active, logs, today]);
  if (active.length === 0) {
    return (
      <p className="mt-5 text-[14.5px] text-[var(--dim)]">
        No habits for today yet <span className="text-[var(--faint)]">— add the first one below. It starts today, so nothing before today counts as missed.</span>
      </p>
    );
  }
  return (
    <>
      {/* The Green twin of Today's ice-blue capsule: same shape, sage. */}
      <div className="habit-capsule mt-5 rounded-xl px-4 py-3.5">
        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-[18px] font-bold leading-none tabular-nums" style={{ color: HABIT_GREEN }}>{fmtPct(s.pct)}</span>
          <span className="text-[13.5px] tabular-nums text-[var(--dim)]">
            {fmtAmount(s.done)} / {s.count} done · {fmtDay(today)}
          </span>
        </p>
        <div className="mt-2.5 h-[6px] overflow-hidden rounded-full"
          role="progressbar" aria-label="Habits progress today" aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={Math.round(safePct(s.pct))} aria-valuetext={fmtPct(s.pct)}
          style={{ background: "var(--habit-track)" }}>
          <div className="progress-fill h-full w-full rounded-full"
            style={{
              transform: `scaleX(${safePct(s.pct) / 100})`,
              background: "linear-gradient(90deg, var(--habit), var(--habit-bright))",
            }} />
        </div>
        {s.count > 0 && s.done === s.count && (
          <p className="mt-2 text-[12px] font-medium leading-snug" style={{ color: HABIT_GREEN }}>All done today.</p>
        )}
      </div>

      <div className="-mx-2 mt-5 flex items-center gap-3 px-2 pb-1" aria-hidden="true">
        <span className="min-w-0 flex-1 pl-1 text-[11.5px] font-semibold text-[var(--faint)]">Habit</span>
        <span className="w-[112px] shrink-0 text-center text-[11.5px] font-semibold text-[var(--faint)]">Done</span>
      </div>
      <div className="flex flex-col gap-[3px]">
        {active.map((h) => (
          <HabitTodayRow key={h.id} habit={h} today={today}
            score={habitLogScore(logs, today, h.id)} streak={streaks.get(h.id) ?? 0}
            onToggle={onToggle} onSetState={onSetState} onSave={onSave} onReorderStates={onReorderStates} />
        ))}
      </div>
      <p className="mt-3 text-[12px] text-[var(--faint)]">
        The full month grid, streaks and habit settings are in Month.
      </p>
    </>
  );
}

