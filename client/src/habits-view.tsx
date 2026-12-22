// Habits tab (Today list + Month grid) — split from habits.tsx so the
// month grid, streak analytics and habit management load lazily, only
// when the Habits tab is first opened. The tick-only DailyHabitsSection
// in Today stays in the main bundle (habits.tsx).

import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarButton, CalendarPicker } from "./calendar";
import {
  addMonths, fmtAmount, habitLogScore, dayInitial, dayNumber, fmtMonth, fmtPct,
  isImeComposing, monthOf, monthStart, safePct, type Habit, type HabitLogs, type Todo,
} from "./lib";
import { CollapsibleSection, Donut, FIELDS, Icon, InlineText, NavArrow, ProgressBar, Segmented } from "./ui";
import {
  CELL, HABIT_GREEN, HabitCell, HabitStateSheet, HabitTodayList, bestStreak, currentStreak,
  habitDayStats, habitRangeStats, habitScore, monthDayKeys, sortedHabits,
  type HabitHandlers, type HabitStats,
} from "./habits";

export function HabitsView({ habits, logs, today, weekStart, todos, handlers }: {
  habits: Habit[]; logs: HabitLogs; today: string; weekStart: number; todos: Todo[]; handlers: HabitHandlers;
}) {
  // Today first, always: the tab opens on the simple list, Month is one tap away.
  const [view, setView] = useState<"today" | "month">("today");
  const [month, setMonth] = useState(monthOf(today));
  const [picker, setPicker] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [sheet, setSheet] = useState<{ habit: Habit; date: string; manage: boolean } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const days = useMemo(() => monthDayKeys(month), [month]);
  const live = useMemo(() => sortedHabits(habits).filter((h) => !h.archived), [habits]);
  const archived = useMemo(() => sortedHabits(habits).filter((h) => h.archived), [habits]);
  const monthStats = useMemo(
    () => (view === "month" ? habitRangeStats(habits, logs, days, today) : { done: 0, count: 0, pct: 0 }),
    [view, habits, logs, days, today]);
  /** Per-habit month analytics + streaks, computed once per data change
   *  (bestStreak scans up to 3650 days — never per render). */
  const habitRows = useMemo(() => new Map(live.map((h) => {
    const elapsed = days.filter((d) => d <= today && d >= h.startDate);
    const done = elapsed.reduce((acc, d) => acc + habitScore(logs, d, h.id), 0);
    return [h.id, {
      elapsed: elapsed.length, done,
      pct: elapsed.length === 0 ? 0 : (done / elapsed.length) * 100,
      current: currentStreak(h, logs, today),
      best: bestStreak(h, logs, today),
    }] as const;
  })), [live, days, logs, today]);
  /** O(1) per-day stats — computed once, shared by the % row and the bars. */
  const dayStats = useMemo(
    () => (view === "month"
      ? new Map(days.map((d) => [d, habitDayStats(habits, logs, d)]))
      : new Map<string, HabitStats>()),
    [view, habits, logs, days]);

  // Land with today in view, names still pinned on the left.
  useEffect(() => {
    if (view !== "month") return;
    const el = scrollRef.current;
    if (!el || month !== monthOf(today)) { if (el) el.scrollLeft = 0; return; }
    const nameW = el.querySelector(".habit-name")?.getBoundingClientRect().width ?? 138;
    const idx = dayNumber(today) - 1;
    el.scrollLeft = Math.max(0, idx * CELL + CELL / 2 - (el.clientWidth - nameW) / 2);
  }, [view, month, today]);

  const commitAdd = (keepOpen: boolean) => {
    const title = draft.trim();
    if (title) handlers.onAdd(title);
    setDraft("");
    if (!keepOpen || !title) setAdding(false);
  };

  const nameCell = (children: React.ReactNode, extra = "") => (
    <div className={`habit-name sticky left-0 z-10 flex shrink-0 items-center border-r border-[var(--divider)] pr-1 ${extra}`}
      style={{ background: "var(--bg)" }}>
      {children}
    </div>
  );

  const menuItem = (label: string, onClick: () => void, opts?: { red?: boolean; disabled?: boolean }) => (
    <button key={label} type="button" disabled={opts?.disabled}
      onClick={() => { setSheet(null); onClick(); }}
      className="hover-wash flex min-h-9 w-full items-center rounded-md px-2.5 text-left text-[14px] disabled:opacity-35"
      style={opts?.red ? { color: "var(--red)" } : undefined}>
      {label}
    </button>
  );

  /** One inline composer, shared by both views — never two ways to add a habit. */
  const newHabit = adding ? (
    <div className="mt-3 flex items-center gap-1">
      <span className="flex h-9 w-8 shrink-0 items-center justify-center" aria-hidden="true">
        <span style={{ width: 18, height: 18, borderRadius: 3.5, border: `1.5px solid ${HABIT_GREEN}` }} />
      </span>
      <input autoFocus aria-label="New habit" placeholder="Habit title — starts today"
        className="inline-input min-w-0 flex-1 text-[16px] leading-[1.45]"
        value={draft} {...FIELDS.upsertHabit.habit.title}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => commitAdd(false)}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return;
          if (e.key === "Enter") { e.preventDefault(); commitAdd(true); }
          if (e.key === "Escape") { setDraft(""); setAdding(false); }
        }} />
    </div>
  ) : (
    <button type="button" onClick={() => setAdding(true)}
      className="hover-wash -ml-2 mt-2 flex min-h-9 items-center gap-1.5 rounded-md px-2 text-[14.5px]"
      style={{ color: HABIT_GREEN }}>
      <Icon name="plus" size={15} strokeWidth={2} /> New habit
    </button>
  );

  return (
    <div className="view-enter">
      <h1 className="text-[32px] font-bold leading-tight tracking-[-0.02em] sm:text-[36px]">Habits</h1>
      <div className="mt-4 w-[192px]">
        <Segmented label="Habits view" small value={view} onChange={setView}
          options={[
            { id: "today", label: "Today", aria: "Habits today list" },
            { id: "month", label: "Month", aria: "Habits month grid" },
          ]} />
      </div>

      {view === "today" ? (
        <>
          <HabitTodayList habits={habits} logs={logs} today={today} onToggle={handlers.onToggle} onSetState={handlers.onSetState} onSave={handlers.onSave} onReorderStates={handlers.onReorderStates} />
          <div className="mt-3">{newHabit}</div>
        </>
      ) : (
        <>
      <div className="relative mt-4">
        <div className="-ml-2 flex flex-wrap items-center gap-0.5">
          <NavArrow dir="left" label="Previous month" onClick={() => setMonth(addMonths(month, -1))} />
          <CalendarButton label={fmtMonth(month)} open={picker}
            ariaLabel={`${fmtMonth(month)} — open month and year picker for habits`}
            onClick={() => setPicker((v) => !v)} />
          <NavArrow dir="right" label="Next month" onClick={() => setMonth(addMonths(month, 1))} />
          {month !== monthOf(today) && (
            <button type="button" onClick={() => setMonth(monthOf(today))}
              className="hover-wash ml-2 min-h-8 shrink-0 whitespace-nowrap rounded-md px-2.5 text-[13.5px] font-medium"
              style={{ color: HABIT_GREEN }}>
              This month
            </button>
          )}
        </div>
        {picker && (
          <CalendarPicker today={today} weekStart={weekStart} todos={todos}
            initialMonth={month} initialMode="months"
            selectedKey={monthOf(today) === month ? today : monthStart(month)}
            quickJump={{ label: "This month", onJump: () => setMonth(monthOf(today)) }}
            onPick={(key) => setMonth(monthOf(key))}
            onPickMonth={setMonth}
            onClose={() => setPicker(false)} />
        )}
      </div>

      {newHabit}
      {live.length === 0 ? (
        <p className="mt-4 text-[14.5px] text-[var(--dim)]">
          No habits yet <span className="text-[var(--faint)]">— add the first one above. It starts today, so nothing before today counts as missed.</span>
        </p>
      ) : (
        <>
          <div ref={scrollRef} className="habit-scroll mt-4 overflow-x-auto pb-2"
            aria-label={`Habit grid for ${fmtMonth(month)}`}>
            <div className="w-max">
              {/* date header */}
              <div className="flex items-stretch">
                {nameCell(<span className="px-1 text-[11.5px] font-medium text-[var(--faint)]">Habit</span>)}
                {days.map((day) => (
                  <div key={day} aria-hidden="true" className="flex shrink-0 flex-col items-center justify-end pb-1.5 pt-1"
                    style={{
                      width: CELL,
                      background: day === today ? "var(--habit-tint)" : undefined,
                      borderRadius: day === today ? "8px 8px 0 0" : undefined,
                    }}>
                    <span className="text-[10px] font-medium leading-tight text-[var(--faint)]">{dayInitial(day)}</span>
                    <span className="text-[12.5px] leading-tight tabular-nums"
                      style={{ color: day === today ? HABIT_GREEN : "var(--dim)", fontWeight: day === today ? 700 : 500 }}>
                      {dayNumber(day)}
                    </span>
                  </div>
                ))}
              </div>

              {live.map((h) => (
                <div key={h.id} className="flex items-center border-t border-[var(--divider)]">
                  {nameCell(
                    <>
                      <span className="min-w-0 flex-1">
                        <InlineText value={h.title} className="text-[13.5px] font-medium leading-tight"
                          onSave={(title) => handlers.onSave({ id: h.id, update: (current: Habit) => ({ ...current, title }) })} />
                      </span>
                      <button type="button" aria-label={`Habit options for ${h.title}`} aria-haspopup="dialog"
                        onClick={() => setSheet({ habit: h, date: today, manage: true })}
                        className="hover-wash flex h-8 w-7 shrink-0 items-center justify-center rounded-md text-[var(--faint)]">
                        <Icon name="dots" size={15} />
                      </button>
                    </>,
                    "min-h-10",
                  )}
                  {days.map((day) => (
                    <HabitCell key={day} habit={h} day={day} today={today}
                      score={habitLogScore(logs, day, h.id)} onToggle={handlers.onToggle}
                      onOpenPicker={(date, habit) => setSheet({ habit, date, manage: false })} />
                  ))}
                </div>
              ))}

              {/* daily % — same columns as the grid, so it can never drift */}
              <div className="flex items-center border-t border-[var(--border)]">
                {nameCell(<span className="px-1 text-[11.5px] font-semibold" style={{ color: HABIT_GREEN }}>Daily %</span>, "min-h-8")}
                {days.map((day) => {
                  const s = dayStats.get(day) ?? { done: 0, count: 0, pct: 0 };
                  return (
                    <span key={day} className="flex h-8 shrink-0 items-center justify-center text-[10.5px] font-semibold tabular-nums"
                      style={{
                        width: CELL,
                        color: day > today || s.count === 0 ? "var(--faint)" : HABIT_GREEN,
                        background: day === today ? "var(--habit-tint)" : undefined,
                      }}>
                      {day > today || s.count === 0 ? "—" : fmtPct(s.pct)}
                    </span>
                  );
                })}
              </div>

              {/* rising bars */}
              <div className="flex items-stretch">
                {nameCell(<span className="px-1 text-[11.5px] font-semibold" style={{ color: HABIT_GREEN }}>Progress</span>)}
                {days.map((day) => {
                  const s = dayStats.get(day) ?? { done: 0, count: 0, pct: 0 };
                  const pct = day > today ? 0 : s.pct;
                  return (
                    <span key={day} aria-hidden="true" className="flex shrink-0 items-end justify-center pb-1 pt-1"
                      style={{ width: CELL, height: 84, background: day === today ? "var(--habit-tint)" : undefined, borderRadius: day === today ? "0 0 8px 8px" : undefined }}>
                      <span className="relative block h-full w-[18px] overflow-hidden rounded-[5px] bg-[var(--track)]">
                        <span className="bar-fill absolute inset-0 rounded-[5px]"
                          style={{
                            transform: `scaleY(${safePct(pct) / 100})`,
                            background: day === today ? "var(--habit-bright)" : HABIT_GREEN,
                            opacity: day === today ? 1 : 0.78,
                          }} />
                      </span>
                    </span>
                  );
                })}
              </div>
            </div>
          </div>
          <p className="mt-1 text-[12px] text-[var(--faint)]">
            Tap a square to cycle its state · long-press for the state picker · future days are locked
          </p>

          {/* monthly analytics */}
          <div className="mt-8 flex flex-col items-center border-t border-[var(--divider)] pt-6">
            <Donut pct={monthStats.pct} size={168} stroke={14} color={HABIT_GREEN}>
              <span className="text-[38px] font-bold leading-none tabular-nums">{fmtPct(monthStats.pct)}</span>
              <span className="mt-1.5 text-[12.5px] tabular-nums text-[var(--dim)]">
                {monthStats.count === 0 ? "No elapsed days" : `${monthStats.done} / ${monthStats.count} habit-days`}
              </span>
            </Donut>
            <p className="mt-3 text-center text-[13px] text-[var(--dim)]">{fmtMonth(month)} · habits only</p>
          </div>

          <h2 className="mt-8 text-[16px] font-semibold tracking-[-0.01em]">Each habit</h2>
          <div className="mt-1">
            {live.map((h) => {
              const row = habitRows.get(h.id) ?? { elapsed: 0, done: 0, pct: 0, current: 0, best: 0 };
              const { done, pct } = row;
              return (
                <div key={h.id} className="border-b border-[var(--divider)] py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="todo-title min-w-0 flex-1 text-[15px] font-medium leading-snug">{h.title}</p>
                    <span className="shrink-0 text-[13px] tabular-nums text-[var(--dim)]">
                      {fmtAmount(done)} / {row.elapsed} days · <span className="font-semibold" style={{ color: HABIT_GREEN }}>{fmtPct(pct)}</span>
                    </span>
                  </div>
                  <div className="mt-2 flex"><ProgressBar pct={pct} color={HABIT_GREEN} thin /></div>
                  <p className="mt-1.5 text-[12.5px] tabular-nums text-[var(--dim)]">
                    Current streak {row.current}d · Best {row.best}d
                  </p>
                </div>
              );
            })}
          </div>
        </>
      )}

      {archived.length > 0 && (
        <CollapsibleSection id="habits-archived" title="Archived" summary={`${archived.length}`}>
          {archived.map((h) => (
            <div key={h.id} className="flex items-center gap-2 py-1">
              <span className="min-w-0 flex-1 text-[14.5px] text-[var(--dim)]">{h.title}</span>
              <button type="button" onClick={() => handlers.onSave({ id: h.id, update: (current: Habit) => ({ ...current, archived: false }) })}
                aria-label={`Restore habit ${h.title}`}
                className="hover-wash min-h-8 rounded-md px-2.5 text-[13px] font-medium" style={{ color: HABIT_GREEN }}>
                Restore
              </button>
              <button type="button" onClick={() => handlers.onDelete(h)}
                aria-label={`Delete habit ${h.title}`}
                className="hover-wash min-h-8 rounded-md px-2.5 text-[13px]" style={{ color: "var(--red)" }}>
                Delete
              </button>
            </div>
          ))}
        </CollapsibleSection>
      )}
        </>
      )}

      {sheet && (
        <HabitStateSheet habit={habits.find((h) => h.id === sheet.habit.id) ?? sheet.habit}
          date={sheet.date} score={habitLogScore(logs, sheet.date, sheet.habit.id)}
          onSave={handlers.onSave} onReorderStates={handlers.onReorderStates}
          onPick={(v) => handlers.onSetState(sheet.date, sheet.habit, v)}
          onClose={() => setSheet(null)}>
          {sheet.manage && (
            <>
              {menuItem("Move up ↑", () => handlers.onReorder(sheet.habit, -1),
                { disabled: live[0]?.id === sheet.habit.id })}
              {menuItem("Move down ↓", () => handlers.onReorder(sheet.habit, 1),
                { disabled: live[live.length - 1]?.id === sheet.habit.id })}
              {menuItem("Archive", () => handlers.onSave({ id: sheet.habit.id, update: (current: Habit) => ({ ...current, archived: true }) }))}
              {menuItem("Delete habit", () => handlers.onDelete(sheet.habit), { red: true })}
            </>
          )}
        </HabitStateSheet>
      )}
    </div>
  );
}
