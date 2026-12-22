// Daily & Deadlines — Today, Deadlines, Habits, Stats.
//
// One calm store, three strictly separated systems (Option C):
//   Blue  = Today tasks (nested sub-tasks, fractional progress, rollover)
//   Green = Habits (fixed daily habits, never in Blue/Amber math)
//   Amber = Deadlines (multi-day goals, counted only in their own area)
//
// Auto-rollover never copies a task. A daily task keeps its original
// `originDate` forever; Today also shows older unfinished tasks (or ones
// finished today), quietly labelled "(from Sat, 19 Dec)".
//
// Storage lives behind adapters (lib/storage): the Muse Space backend in
// the Space, localStorage offline mirror everywhere, and optional Google
// Drive sync (lib/drive) merging by updatedAt + tombstones.
//
// UI: one flat canvas, borderless rows, inline editing, "+ New task"
// under every list, a small ⋯ popover for optional fields. No cards
// around todos, no create/edit sheet.

import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DebouncedSync, SCHEMA_VERSION, cache, loadState, migrateState, remote, type SyncStatus } from "./lib/storage";
import {
  clearSubtaskTombstones, drive, loadRegistries, recordHabitStamp,
  recordSettingsStamp, recordSubtaskDeletions,
} from "./lib/drive/engine";
import type { MergedStore } from "./lib/drive/merge";
// Settings-only and Habits-tab-only UI loads lazily: the first paint
// (Today) should not pay for the month grid or Drive settings.
const DriveSyncSettings = lazy(() =>
  import("./drive-ui").then((m) => ({ default: m.DriveSyncSettings })));
const HabitsView = lazy(() =>
  import("./habits-view").then((m) => ({ default: m.HabitsView })));
import { CalendarButton, CalendarPicker } from "./calendar";
import { DeadlineQuickAdd, TodoRow, type TaskEnv, type TodoHandlers, type TodoSave } from "./task";
import {
  DailyHabitsSection, HABIT_GREEN, HabitRefLine, habitDayStats,
  habitRangeStats, monthDayKeys, sortedHabits, type HabitHandlers, type HabitSave,
} from "./habits";
import {
activeDeadlines, activeStreak, addDays, addMonths, allDeadlines, countdown, countdownPill,
dayInitial, dayName, dayNumber, daysInMonth, diffDays, fmtAmount, fmtDay, fmtFraction,
fmtMonth, fmtPct, fmtRange, fmtShort, isDone, monthOf, monthStart, monthTodos, newId,
habitLogScore, habitStates, remapHabitLogs, remapTodoStateScores, reorderHabitStates, reorderTaskStateDefs, setSubtaskState, setTodoState, msUntilDhakaMidnight, nextHabitScore, nowIso, taskStates, periodStats, progress, rolledOverFor, safePct, todayKey, toggleSubtask, toggleTodo, weekDays,
weekStartOf, weekTodos, withCompletion,
type Habit, type HabitLogs, type PeriodStats, type Settings, type State, type Todo,
} from "./lib";
import {
CollapsibleSection, DeadlineStrip, Donut, EmptyState, Icon, NavArrow, ProgressBar, QuickAdd,
Segmented, useEscapeLayer, useScrollLock, type QuickAddExtras,
} from "./ui";

type View = "daily" | "deadline" | "habits" | "statistics";
const NO_TODOS: Todo[] = [];
const NO_HABITS: Habit[] = [];
const EMPTY_LOGS: HabitLogs = {};

export function App() {
  const [today, setToday] = useState(todayKey);
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState("");

  // Flicker guard: per-entity sync never refetches. The query loads once;
  // only whole-store ops (import/clear/error recovery) invalidate it, and
  // a load that was in flight while the user tapped can never overwrite
  // the newer optimistic state (revision check below).
  const revisionRef = useRef(0);
  const stateQuery = useQuery({
    queryKey: ["state"],
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
    queryFn: async () => {
      const rev = revisionRef.current;
      const loaded = await loadState(today);
      if (rev !== revisionRef.current) {
        const current = queryClient.getQueryData<State>(["state"]);
        if (current) return current; // a tap landed mid-load; it wins
      }
      return loaded;
    },
  });
  const state = stateQuery.data;

  // Background sync engine (500ms debounce) + its tiny header status.
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("synced");
  const syncRef = useRef<DebouncedSync | null>(null);
  if (!syncRef.current) syncRef.current = new DebouncedSync(setSyncStatus);
  const sync = syncRef.current;
  const todosRef = useRef<Todo[]>([]);

  /**
   * Drive merge landing: replace local state with the merged store and
   * diff it into the Muse backend through the same outbox ops as a local
   * edit (standalone APK/EXE: those ops are no-ops, local store is truth).
   * Stamps are preserved, so a merge never masquerades as a fresh edit.
   */
  const applyMerged = useCallback((merged: MergedStore) => {
    const current = queryClient.getQueryData<State>(["state"]);
    if (!current) return;
    const next = merged.state;
    if (JSON.stringify(current) === JSON.stringify(next)) return;
    applyingMergeRef.current = true;
    revisionRef.current++;
    try {
      cache.write(next);
      queryClient.setQueryData<State>(["state"], next);
    } finally {
      applyingMergeRef.current = false;
    }
    const curTodos = new Map(current.todos.map((t: Todo) => [t.id, t]));
    for (const t of next.todos)
      if (JSON.stringify(curTodos.get(t.id)) !== JSON.stringify(t)) sync.upsert(t);
    const nextTodoIds = new Set(next.todos.map((t: Todo) => t.id));
    for (const t of current.todos) if (!nextTodoIds.has(t.id)) sync.remove(t.id);
    const curHabits = new Map(current.habits.map((h: Habit) => [h.id, h]));
    for (const h of next.habits)
      if (JSON.stringify(curHabits.get(h.id)) !== JSON.stringify(h)) sync.upsertHabit(h);
    const nextHabitIds = new Set(next.habits.map((h: Habit) => h.id));
    for (const h of current.habits) if (!nextHabitIds.has(h.id)) sync.removeHabit(h.id);
    const stamps = loadRegistries().habitLogStamps;
    const keys = new Set<string>();
    for (const [date, by] of Object.entries(current.habitLogs))
      for (const id of Object.keys(by)) keys.add(`${date}|${id}`);
    for (const [date, by] of Object.entries(next.habitLogs))
      for (const id of Object.keys(by)) keys.add(`${date}|${id}`);
    for (const key of keys) {
      const [date = "", habitId = ""] = key.split("|");
      const was = habitLogScore(current.habitLogs, date, habitId);
      const is = habitLogScore(next.habitLogs, date, habitId);
      if (was !== is) sync.setHabitLog(date, habitId, is ?? false, stamps[key]?.updatedAt || undefined);
    }
    if (JSON.stringify(current.settings) !== JSON.stringify(next.settings))
      sync.saveSettings(next.settings);
  }, [queryClient, sync]);

  useEffect(() => {
    drive.attach({
      getState: () => queryClient.getQueryData<State>(["state"]) ?? null,
      applyMerged,
    });
  }, [queryClient, applyMerged]);
  const [undo, setUndo] = useState<{ todo: Todo; index: number } | null>(null);
  const [habitUndo, setHabitUndo] = useState<{ habit: Habit; logs: Record<string, boolean | number> } | null>(null);

  useEffect(() => {
    if (!habitUndo) return;
    const t = setTimeout(() => setHabitUndo(null), 8000);
    return () => clearTimeout(t);
  }, [habitUndo]);

  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), 8000);
    return () => clearTimeout(t);
  }, [undo]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 3600);
    return () => clearTimeout(t);
  }, [notice]);

  /* ---------------------------------------------------------- navigation */
  const [view, setView] = useState<View>("daily");
  const [sidebar, setSidebar] = useState(false);
  const [dailyCursor, setDailyCursor] = useState(today);
  // Stats cursors only — 7-Day and 30-Day are reports, not lists.
  const [weekAnchor, setWeekAnchor] = useState(today);
  const [monthCursor, setMonthCursor] = useState(monthOf(today));
  const [deadlineFilter, setDeadlineFilter] = useState<string>("active");
  const [statsTab, setStatsTab] = useState<string>("overview");
  const [confirmClear, setConfirmClear] = useState(false);
  const [picker, setPicker] = useState<"daily" | "stats-daily" | "stats-weekly" | "stats-monthly" | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useScrollLock(sidebar);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const sidebarCloseRef = useRef<HTMLButtonElement>(null);
  const openSidebar = () => setSidebar(true);
  const closeSidebar = () => {
    // Focus returns to the ≡ button BEFORE the panel goes inert /
    // aria-hidden, so focus is never stranded inside a hidden subtree.
    menuButtonRef.current?.focus({ preventScroll: true });
    setSidebar(false);
  };
  useEffect(() => {
    if (sidebar) sidebarCloseRef.current?.focus({ preventScroll: true });
  }, [sidebar]);
  useEscapeLayer(sidebar, closeSidebar);

  /**
   * Midnight & tab-resume: left open overnight, Today (and auto-rollover,
   * which derives from it) shifts to the new Asia/Dhaka date by itself —
   * a timer aimed at Dhaka midnight, plus a check whenever the tab wakes.
   * If you were looking at the old Today you land on the new one; a past or
   * future date you deliberately opened stays put.
   */
  const todayRef = useRef(today);
  useEffect(() => {
    let timer = 0;
    const check = () => {
      const next = todayKey();
      if (next !== todayRef.current) {
        const old = todayRef.current;
        todayRef.current = next;
        setToday(next);
        setDailyCursor((c) => (c === old ? next : c));
        setWeekAnchor((c) => (c === old ? next : c));
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(check, msUntilDhakaMidnight());
    };
    timer = window.setTimeout(check, msUntilDhakaMidnight());
    const onWake = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("focus", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("focus", check);
    };
  }, []);

  /* ----------------------------------------------------------- mutations */
  /** Optimistic core: state + localStorage in the same tick, server later. */
  const applyingMergeRef = useRef(false);
  const setState = useCallback((updater: (s: State) => State) => {
    const old = queryClient.getQueryData<State>(["state"]);
    if (!old) return;
    const next = updater(old);
    revisionRef.current++;
    cache.write(next);
    queryClient.setQueryData<State>(["state"], next);
    // Drive sync queues behind the same optimistic write (debounced in the
    // engine); applying a merge must not re-queue itself.
    if (!applyingMergeRef.current) drive.schedule();
  }, [queryClient]);
  const fail = (what: string) => () => {
    setNotice(`Couldn't save ${what} — check your connection and try again.`);
    void queryClient.invalidateQueries({ queryKey: ["state"] });
  };

  const clearMut = useMutation({
    mutationFn: () => remote.clearDemoData(),
    onError: fail("clearing demo data"),
    onSuccess: () => setNotice("Demo data cleared. The app is yours now."),
  });
  const importMut = useMutation({
    mutationFn: (s: State) => remote.replaceAll(s),
    onError: () => setNotice("That file doesn't look like a backup from this app."),
    onSuccess: (_r, s) => {
      const previous = queryClient.getQueryData<State>(["state"]) ?? s;
      revisionRef.current++;
      cache.write(s);
      queryClient.setQueryData<State>(["state"], s);
      setNotice(`Backup restored — ${s.todos.length} todos, ${s.habits.length} habits.`);
      // An import is a whole-store replace: push it over the Drive doc
      // (with tombstones for what it removed) instead of merging it back.
      void drive.replaceRemote(s, previous);
    },
  });

  todosRef.current = state?.todos ?? NO_TODOS;
  const ws = state?.settings.weekStart ?? 6;
  const taskStateDefs = useMemo(() => taskStates(state?.settings), [state?.settings]);
  const env: TaskEnv = useMemo(() => ({
    today, weekStart: ws, todosRef, taskStateDefs,
    onSaveTaskStates: (defs) => saveSettings((cur: Settings) => ({ ...cur, taskStates: defs })),
    onReorderTaskStates: (from, to) => {
      const current = queryClient.getQueryData<State>(["state"]);
      if (!current || from === to) return;
      const { defs, remap } = reorderTaskStateDefs(taskStates(current.settings), from, to);
      if (remap.size === 0) return;
      saveSettings((cur: Settings) => ({ ...cur, taskStates: defs }));
      // Stored tasks keep their state identity at the new score slot.
      for (const todo of current.todos) {
        const next = remapTodoStateScores(todo, remap);
        if (next !== todo) upsert(next);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [today, ws, taskStateDefs]);

  /** Map<originDate, Todo[]> — day lists and reports never rescan the store. */
  const byDate = useMemo(() => {
    const map = new Map<string, Todo[]>();
    for (const t of state?.todos ?? NO_TODOS) {
      if (t.scope !== "daily" || !t.originDate) continue;
      const list = map.get(t.originDate);
      if (list) list.push(t);
      else map.set(t.originDate, [t]);
    }
    return map;
  }, [state?.todos]);
  const daily = (key: string): Todo[] => byDate.get(key) ?? NO_TODOS;
  /** What carried into Today — recomputed only when the store changes. */
  const rolled = useMemo(() => rolledOverFor(state?.todos ?? NO_TODOS, today), [state?.todos, today]);
  /** Exactly what a date shows: Today adds the carried-over tasks; past and
   *  future dates show only their own. */
  const visible = (key: string): Todo[] => (key === today ? [...daily(key), ...rolled] : daily(key));

  const upsert = useCallback((save: TodoSave) => {
    // Functional form: the updater runs against the CURRENT stored todo,
    // so an editor holding an old row snapshot can never revert fields
    // (sub-tasks, dates, description) that changed underneath it.
    let raw: Todo;
    if ("update" in save) {
      const current = queryClient.getQueryData<State>(["state"])?.todos.find((t: Todo) => t.id === save.id);
      if (!current) return; // deleted underneath the editor — nothing to patch
      raw = save.update(current);
    } else {
      raw = save;
    }
    // Blank titles are stopped at the input itself (inline revert / composer notice).
    // One gate for completedDate: finishing stamps today, unfinishing clears.
    const todo = { ...withCompletion({ ...raw, title: raw.title.trim() }, today), updatedAt: nowIso(), deletedAt: null };
    // Drive merge bookkeeping: a removed sub-task leaves a tombstone so the
    // other device cannot resurrect it; a live one clears any old tombstone.
    const collectIds = (nodes: Todo["subtasks"], into = new Set<string>()): Set<string> => {
      for (const n of nodes) { into.add(n.id); collectIds(n.subtasks ?? [], into); }
      return into;
    };
    const previous = queryClient.getQueryData<State>(["state"])?.todos.find((t: Todo) => t.id === todo.id);
    const liveIds = collectIds(todo.subtasks);
    if (previous) {
      const removed = [...collectIds(previous.subtasks)].filter((id) => !liveIds.has(id));
      recordSubtaskDeletions(todo.id, removed);
    }
    clearSubtaskTombstones(todo.id, liveIds);
    setState((s) => ({
      ...s,
      todos: s.todos.some((t: Todo) => t.id === todo.id) ? s.todos.map((t: Todo) => (t.id === todo.id ? todo : t)) : [...s.todos, todo],
    }));
    sync.upsert(todo);
  }, [queryClient, setState, sync, today]);
  const saveSettings = (save: Settings | ((current: Settings) => Settings)) => {
    recordSettingsStamp();
    const current = queryClient.getQueryData<State>(["state"])?.settings;
    const next = typeof save === "function" ? (current ? save(current) : null) : save;
    if (!next) return;
    setState((s) => ({ ...s, settings: next }));
    sync.saveSettings(next);
  };

  /** Instant delete, no confirm popup — an 8s "Deleted · Undo" toast instead. */
  const deleteTodo = useCallback((todo: Todo) => {
    const index = (queryClient.getQueryData<State>(["state"])?.todos ?? []).findIndex((t: Todo) => t.id === todo.id);
    const stamp = nowIso();
    setState((s) => ({
      ...s,
      todos: s.todos.filter((t: Todo) => t.id !== todo.id),
      tombstones: [...s.tombstones.filter((t: { kind: string; id: string }) => !(t.kind === "todo" && t.id === todo.id)),
        { kind: "todo" as const, id: todo.id, date: null, deletedAt: stamp, updatedAt: stamp }],
    }));
    sync.remove(todo.id);
    setUndo({ todo, index: Math.max(0, index) });
  }, [queryClient, setState, sync]);

  const handlers: TodoHandlers = useMemo(() => ({
    // Toggles patch the current stored todo, not the row's snapshot.
    onToggle: (todo: Todo) => upsert({ id: todo.id, update: (current: Todo) =>
      toggleTodo(current, taskStates(queryClient.getQueryData<State>(["state"])?.settings)) }),
    onToggleSub: (todo: Todo, subId: string) =>
      upsert({ id: todo.id, update: (current: Todo) =>
        toggleSubtask(current, subId, taskStates(queryClient.getQueryData<State>(["state"])?.settings)) }),
    onSetState: (todo: Todo, score: number) =>
      upsert({ id: todo.id, update: (current: Todo) => setTodoState(current, score) }),
    onSetSubState: (todo: Todo, subId: string, score: number) =>
      upsert({ id: todo.id, update: (current: Todo) => setSubtaskState(current, subId, score) }),
    onSave: upsert,
    onDelete: deleteTodo,
  }), [upsert, deleteTodo]);

  /* GREEN habits — same 0ms optimistic + debounced engine, separate math.
     No habit handler ever touches a todo, so Blue/Amber % cannot move. */
  const habitHandlers: HabitHandlers = useMemo(() => ({
    onToggle: (date, habit) => {
      const current = queryClient.getQueryData<State>(["state"]);
      if (!current || date > today) return;
      // Tap cycles the habit's states: absent → lowest → … → top → absent.
      const live = current.habits.find((h: Habit) => h.id === habit.id) ?? habit;
      const next = nextHabitScore(habitLogScore(current.habitLogs, date, habit.id), habitStates(live).length);
      const stamp = nowIso();
      recordHabitStamp(date, habit.id, next ?? false, stamp);
      setState((st) => {
        const day = { ...(st.habitLogs[date] ?? {}) };
        if (next === null) delete day[habit.id]; else day[habit.id] = next;
        return { ...st, habitLogs: { ...st.habitLogs, [date]: day } };
      });
      sync.setHabitLog(date, habit.id, next ?? false, stamp);
    },
    onSetState: (date, habit, score) => {
      const current = queryClient.getQueryData<State>(["state"]);
      if (!current || date > today) return;
      const stamp = nowIso();
      recordHabitStamp(date, habit.id, score ?? false, stamp);
      setState((st) => {
        const day = { ...(st.habitLogs[date] ?? {}) };
        if (score === null) delete day[habit.id]; else day[habit.id] = score;
        return { ...st, habitLogs: { ...st.habitLogs, [date]: day } };
      });
      sync.setHabitLog(date, habit.id, score ?? false, stamp);
    },
    onReorderStates: (habit, from, to) => {
      const current = queryClient.getQueryData<State>(["state"]);
      if (!current || from === to) return;
      const live = current.habits.find((h: Habit) => h.id === habit.id) ?? habit;
      const { states, remap } = reorderHabitStates(habitStates(live), from, to);
      if (remap.size === 0) return;
      // Logged days keep their state identity: scores move to the new slot.
      const { logs, changed } = remapHabitLogs(current.habitLogs, habit.id, remap);
      const stamp = nowIso();
      for (const [date, score] of changed) {
        recordHabitStamp(date, habit.id, score, stamp);
        sync.setHabitLog(date, habit.id, score, stamp);
      }
      const nextHabit = { ...live, states, updatedAt: stamp, deletedAt: null };
      setState((st) => ({
        ...st,
        habits: st.habits.map((h: Habit) => (h.id === habit.id ? nextHabit : h)),
        habitLogs: logs,
      }));
      sync.upsertHabit(nextHabit);
    },
    onAdd: (rawTitle) => {
      const title = rawTitle.trim();
      const current = queryClient.getQueryData<State>(["state"]);
      const habit: Habit = {
        id: newId(), title,
        order: Math.max(-1, ...(current?.habits ?? []).map((h: Habit) => h.order)) + 1,
        startDate: today, archived: false, isDemo: false, createdAt: nowIso(), updatedAt: nowIso(), deletedAt: null,
      };
      setState((st) => ({ ...st, habits: [...st.habits, habit] }));
      sync.upsertHabit(habit);
    },
    onSave: (save: HabitSave) => {
      let raw: Habit;
      if ("update" in save) {
        const current = queryClient.getQueryData<State>(["state"])?.habits.find((h: Habit) => h.id === save.id);
        if (!current) return;
        raw = save.update(current);
      } else {
        raw = save;
      }
      const habit = { ...raw, title: raw.title.trim(), updatedAt: nowIso(), deletedAt: null };
      setState((st) => ({ ...st, habits: st.habits.map((h: Habit) => (h.id === habit.id ? habit : h)) }));
      sync.upsertHabit(habit);
    },
    onDelete: (habit) => {
      const current = queryClient.getQueryData<State>(["state"]);
      const logs: Record<string, boolean | number> = {};
      for (const [date, byHabit] of Object.entries(current?.habitLogs ?? {}))
        if (byHabit[habit.id] !== undefined) logs[date] = byHabit[habit.id] as boolean | number;
      const stamp = nowIso();
      setState((st) => ({
        ...st,
        tombstones: [...st.tombstones.filter((t: { kind: string; id: string }) => !(t.kind === "habit" && t.id === habit.id)),
          { kind: "habit" as const, id: habit.id, date: null, deletedAt: stamp, updatedAt: stamp }],
        habits: st.habits.filter((h: Habit) => h.id !== habit.id),
        habitLogs: Object.fromEntries(Object.entries(st.habitLogs).map(([date, byHabit]) => {
          const next = { ...byHabit }; delete next[habit.id]; return [date, next];
        })),
      }));
      sync.removeHabit(habit.id);
      setUndo(null);
      setHabitUndo({ habit, logs });
    },
    onReorder: (habit, dir) => {
      const current = queryClient.getQueryData<State>(["state"]);
      if (!current) return;
      const live = sortedHabits(current.habits).filter((h: Habit) => !h.archived);
      const i = live.findIndex((h: Habit) => h.id === habit.id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= live.length) return;
      const next = live.slice();
      const a = next[i], b = next[j];
      if (!a || !b) return;
      next[i] = b; next[j] = a;
      const reordered = next.map((h: Habit, idx: number) => ({ ...h, order: idx, updatedAt: nowIso() }));
      setState((st) => ({
        ...st,
        habits: st.habits.map((h: Habit) => reordered.find((r: Habit) => r.id === h.id) ?? h),
      }));
      for (const h of reordered) if (current.habits.find((x: Habit) => x.id === h.id)?.order !== h.order) sync.upsertHabit(h);
    },
  }), [queryClient, setState, sync, today]);

  /* ------------------------------------------------- memoized statistics
   * The heavy derivations (week/month scans, per-day period stats,
   * streaks, habit ranges) run only when their inputs change — never on
   * every render (a toast or sidebar toggle must not rescan the store).
   * Hooks live above the loading return, fed by empty fallbacks. */
  const allTodos: Todo[] = state?.todos ?? NO_TODOS;
  const allHabits: Habit[] = state?.habits ?? NO_HABITS;
  const allLogs: HabitLogs = state?.habitLogs ?? EMPTY_LOGS;
  const weekStart = weekStartOf(weekAnchor, ws);
  const days = useMemo(() => [...new Set(weekDays(weekStart))], [weekStart]);
  const dailyItems = useMemo(
    () => visible(dailyCursor),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [byDate, rolled, dailyCursor, today]);
  const dailyStats = useMemo(() => periodStats(dailyItems), [dailyItems]);
  const deadlinesAll = useMemo(() => allDeadlines(allTodos), [allTodos]);
  const deadlineItems = useMemo(
    () => deadlineFilter === "active" ? deadlinesAll.filter((t: Todo) => !isDone(t))
      : deadlineFilter === "completed" ? deadlinesAll.filter(isDone) : deadlinesAll,
    [deadlinesAll, deadlineFilter]);
  const activeDeadlineItems = useMemo(() => activeDeadlines(allTodos, today), [allTodos, today]);
  const overview = useMemo(() => {
    const currentWeek = weekStartOf(today, ws);
    return {
      currentWeek,
      todayStats: periodStats(visible(today)),
      weekStats: periodStats(weekTodos(allTodos, currentWeek, today)),
      monthStats: periodStats(monthTodos(allTodos, monthOf(today), today)),
      deadlineStats: periodStats(deadlinesAll),
      streak: activeStreak(allTodos, today),
      doneCount: allTodos.filter(isDone).length,
      hToday: habitDayStats(allHabits, allLogs, today),
      hMonth: habitRangeStats(allHabits, allLogs, monthDayKeys(monthOf(today)), today),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allTodos, allHabits, allLogs, today, ws, byDate, rolled, deadlinesAll]);
  const weekly = useMemo(() => ({
    stats: periodStats(weekTodos(allTodos, weekStart, today)),
    dayStats: days.map((day) => ({ day, s: periodStats(visible(day)) })),
    habits: habitRangeStats(allHabits, allLogs, days, today),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [allTodos, allHabits, allLogs, weekStart, days, today, byDate, rolled]);
  const monthly = useMemo(() => {
    const monthDays = Array.from({ length: daysInMonth(monthCursor) }, (_, i) => addDays(monthStart(monthCursor), i));
    return {
      stats: periodStats(monthTodos(allTodos, monthCursor, today)),
      monthDays,
      blanks: diffDays(weekStartOf(monthStart(monthCursor), ws), monthStart(monthCursor)),
      cells: new Map(monthDays.map((day) => [day, periodStats(visible(day))] as const)),
      habits: habitRangeStats(allHabits, allLogs, monthDays, today),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allTodos, allHabits, allLogs, monthCursor, today, ws, byDate, rolled]);
  const habitDailyRef = useMemo(
    () => habitDayStats(allHabits, allLogs, dailyCursor), [allHabits, allLogs, dailyCursor]);

  if (!state) {
    return (
      <div className="app-shell flex min-h-dvh flex-col items-center justify-center gap-3 bg-[var(--bg)] px-6 text-center text-[var(--text)]">
        {stateQuery.error ? (
          <>
            <p className="text-[17px] font-semibold">Couldn't open your todos</p>
            <p className="max-w-[300px] text-[14px] text-[var(--dim)]">Nothing is lost — the store just didn't answer.</p>
            <button type="button" onClick={() => void stateQuery.refetch()}
              className="mt-2 min-h-9 rounded-md px-4 text-[14.5px] font-medium" style={{ background: "var(--blue)", color: "var(--on-blue)" }}>
              Try again
            </button>
          </>
        ) : (
          <div className="h-7 w-7 animate-spin rounded-full border-[2.5px] border-[var(--track)] border-t-[var(--dim)]" aria-label="Loading" />
        )}
      </div>
    );
  }

  const { todos, settings } = state;
  /** Inline "+ New" creation — same store, same shape, zero popup. Extras
   *  from the composer's quiet buttons make it born nested / described. */
  const addTodo = (partial: Partial<Todo> & Pick<Todo, "scope" | "title">, extras?: QuickAddExtras) =>
    upsert({
      id: newId(),
      type: extras?.subtasks.length ? "nested" : "single",
      description: extras?.description ?? null,
      completed: false,
      subtasks: (extras?.subtasks ?? []).filter((sub) => sub.title.trim()).map((sub) => ({ id: newId(), title: sub.title.trim(), description: sub.description, completed: false, subtasks: [], updatedAt: nowIso(), deletedAt: null })),
      originDate: null,
      completedDate: null,
      autoRollover: true,
      startDate: null,
      endDate: null,
      isDemo: false,
      sortOrder: Date.now() % 1_000_000_000,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      deletedAt: null,
      ...partial,
    });
  const addDaily = (originDate: string) => (title: string, extras: QuickAddExtras) => addTodo({ scope: "daily", title, originDate }, extras);

  const jumpToDay = (key: string) => { setDailyCursor(key); setView("daily"); };

  /* -------------------------------------------------------------- backup */
  const exportJson = () => {
    const blob = new Blob([JSON.stringify({ app: "focus-today-deadlines", version: SCHEMA_VERSION, exportedAt: nowIso(), ...state, schemaVersion: SCHEMA_VERSION }, null, 2)],
      { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `focus-todos-${today}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice("Backup downloaded.");
  };
  const importJson = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    // Cap before reading/parsing: a backup is small; anything huge is
    // the wrong file and must not freeze the tab trying to parse it.
    if (file.size > 10 * 1024 * 1024) {
      setNotice("That file is over 10 MB — too large for a backup from this app, so nothing was imported.");
      return;
    }
    try {
      const parsed = JSON.parse(await file.text()) as Partial<State> & { todos?: Record<string, unknown>[] };
      if (!Array.isArray(parsed.todos) || !parsed.settings) throw new Error("shape");
      // A backup from the old Connected app also opens here: its daily tasks
      // and deadlines come across (dateKey becomes the original date), and
      // its weekly/monthly target lists simply have no home in Focus.
      const todos = parsed.todos
        .filter((t: Record<string, unknown>) => t.scope === "daily" || t.scope === "deadline")
        .map((t: Record<string, unknown>) => {
          const { dateKey, weekStartKey: _w, monthKey: _m, ...rest } = t as Record<string, unknown> & { dateKey?: string | null };
          const originDate = (rest.originDate as string | null | undefined) ?? dateKey ?? null;
          return {
            ...rest,
            originDate,
            completedDate: (rest.completedDate as string | null | undefined) ?? (rest.completed ? originDate : null),
            autoRollover: (rest.autoRollover as boolean | undefined) ?? true,
          } as unknown as Todo;
        });
      // Old backups have no habits — they open cleanly with an empty green system.
      const rawHabits = Array.isArray((parsed as { habits?: unknown }).habits)
        ? (parsed as unknown as { habits: Record<string, unknown>[] }).habits : [];
      const habits = rawHabits
        .filter((h) => typeof h.id === "string" && typeof h.title === "string" && typeof h.startDate === "string")
        .map((h, i) => ({
          id: h.id as string, title: h.title as string,
          order: typeof h.order === "number" ? h.order : i,
          startDate: h.startDate as string,
          archived: h.archived === true, isDemo: h.isDemo === true,
          createdAt: typeof h.createdAt === "string" ? h.createdAt : nowIso(),
          updatedAt: typeof h.updatedAt === "string" ? h.updatedAt : "",
          deletedAt: typeof h.deletedAt === "string" ? h.deletedAt : null,
        }));
      const rawLogs = (parsed as { habitLogs?: unknown }).habitLogs;
      const habitLogs = rawLogs && typeof rawLogs === "object" && !Array.isArray(rawLogs)
        ? rawLogs as State["habitLogs"] : {};
      // One validator/migrator for every file: v1 backups gain sync
      // metadata, duplicate ids and blank titles are dropped, malformed
      // logs are ignored — a bad file gets a notice, never a white screen.
      const clean = migrateState({ todos, settings: parsed.settings, habits, habitLogs, tombstones: (parsed as { tombstones?: unknown }).tombstones });
      if (!clean) throw new Error("shape");
      // Never let an empty file wipe a real store (the server refuses too).
      if (clean.todos.length === 0 && clean.habits.length === 0
        && ((state?.todos.length ?? 0) > 0 || (state?.habits.length ?? 0) > 0)) {
        setNotice("That backup is empty, so nothing was changed — your data is untouched.");
        return;
      }
      importMut.mutate(clean);
    } catch {
      setNotice("That file doesn't look like a backup from this app.");
    }
  };

  /* --------------------------------------------------------- shared bits */
  const pageTitle = (text: string) => (
    <h1 className="text-[32px] font-bold leading-tight tracking-[-0.02em] sm:text-[36px]">{text}</h1>
  );

  /**
   * The Blue system's one tinted surface: an ultra-soft ice-blue capsule
   * (#F5F8FF, whisper border) holding the day's percentage, a 6px rounded
   * bar and — only when something really carried over — its quiet caption.
   * The numbers are the same pure Blue math as always; Habits and Deadlines
   * are never in them, and the bar stays blue even at 100%.
   */
  const progressLine = (stats: PeriodStats, caption?: string) => (
    <div className="today-capsule mt-5 rounded-xl px-4 py-3.5">
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-[18px] font-bold leading-none tabular-nums text-[var(--blue)]">{fmtPct(stats.pct)}</span>
        <span className="text-[13.5px] tabular-nums text-[var(--dim)]">
          {stats.count === 0 ? "No tasks yet" : `${fmtFraction(stats)} done`}
        </span>
      </p>
      <div className="today-capsule-track mt-2.5 h-[6px] overflow-hidden rounded-full"
        role="progressbar" aria-label="Day progress" aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={Math.round(safePct(stats.pct))} aria-valuetext={fmtPct(stats.pct)}>
        <div className="progress-fill today-capsule-fill h-full w-full rounded-full"
          style={{ transform: `scaleX(${safePct(stats.pct) / 100})` }} />
      </div>
      {caption && <p className="mt-2 text-[12px] leading-snug text-[var(--dim)]">{caption}</p>}
    </div>
  );

  const todoList = (items: Todo[], opts?: { openSubs?: boolean; showDeadline?: boolean; viewDate?: string }) => (
    /* Borderless rows breathe on air alone: 3px between tasks, no lines. */
    <div className="flex flex-col gap-[3px]">
      {items.map((t: Todo) => (
        <TodoRow key={t.id} todo={t} handlers={handlers} env={env}
          defaultOpenSubs={opts?.openSubs} showDeadline={opts?.showDeadline} viewDate={opts?.viewDate} />
      ))}
    </div>
  );

  /**
   * The one quiet line under Today: "▸ Active deadlines · 2 active · nearest
   * 23d left · not in %". Collapsed by default, and strictly outside Today % —
   * the daily selectors never see a deadline at all.
   */
  const deadlineSection = () => {
    const items = activeDeadlineItems;
    if (items.length === 0) return null;
    const nearest = items[0] ? countdownPill(items[0], today) : null;
    return (
      <CollapsibleSection id="today-deadlines" title="Active deadlines"
        summary={`${items.length} active${nearest ? ` · nearest ${nearest.label}` : ""} · not in %`}>
        <div className="flex flex-col gap-[3px]">
          {items.map((t: Todo) => (
            <DeadlineStrip key={t.id} todo={t} today={today}
              onOpen={() => { setDeadlineFilter("all"); setView("deadline"); }} />
          ))}
        </div>
      </CollapsibleSection>
    );
  };

  /* ---------------------------------------------------------------- views */
  const renderDaily = () => {
    // Today: own tasks + what carried over. Any other date: only its own.
    const items = dailyItems;
    const stats = dailyStats;
    const isToday = dailyCursor === today;
    return (
      <div className="view-enter" key={`daily-${dailyCursor}`}>
        {pageTitle(isToday ? "Today" : dailyCursor === addDays(today, 1) ? "Tomorrow" : dailyCursor === addDays(today, -1) ? "Yesterday" : dayName(dailyCursor))}
        <div className="relative mt-2">
          <div className="-ml-2 flex flex-wrap items-center gap-0.5">
            <NavArrow dir="left" label="Previous day" onClick={() => setDailyCursor(addDays(dailyCursor, -1))} />
            <CalendarButton label={fmtDay(dailyCursor)} open={picker === "daily"}
              ariaLabel={`${fmtDay(dailyCursor)} — open calendar to jump to a date`}
              onClick={() => setPicker((p) => (p === "daily" ? null : "daily"))} />
            <NavArrow dir="right" label="Next day" onClick={() => setDailyCursor(addDays(dailyCursor, 1))} />
            {!isToday && (
              <button type="button" onClick={() => setDailyCursor(today)}
                className="hover-wash ml-2 min-h-8 shrink-0 whitespace-nowrap rounded-md px-2.5 text-[13.5px] font-medium text-[var(--blue)]">
                Back to today
              </button>
            )}
          </div>
          {picker === "daily" && (
            <CalendarPicker today={today} weekStart={ws} todos={todos}
              initialMonth={monthOf(dailyCursor)} selectedKey={dailyCursor}
              onPick={setDailyCursor} onClose={() => setPicker(null)} />
          )}
        </div>
        {progressLine(stats, isToday && rolled.length > 0
          ? `${rolled.length} carried over · original date preserved`
          : undefined)}
        <div className="mt-5">
          {todoList(items, { openSubs: true, viewDate: dailyCursor })}
          <QuickAdd label="New task" placeholder="Task title" onAdd={addDaily(dailyCursor)} />
        </div>
        <div className="mt-8">
          <DailyHabitsSection onSave={habitHandlers.onSave} habits={state.habits} logs={state.habitLogs}
            date={dailyCursor} today={today}
            onToggle={habitHandlers.onToggle} onSetState={habitHandlers.onSetState} onReorderStates={habitHandlers.onReorderStates} onManage={() => setView("habits")} />
        </div>
        {isToday && <div className="mt-6">{deadlineSection()}</div>}
      </div>
    );
  };

  const renderDeadline = () => {
    const items = deadlineItems;
    return (
      <div className="view-enter">
        {pageTitle("Deadlines")}
        <p className="mt-1.5 text-[14.5px] text-[var(--dim)]">Thirty days or five years — sorted by what ends first.</p>
        <div className="mt-4 max-w-[320px]">
          <Segmented label="Deadline filter" small value={deadlineFilter} onChange={setDeadlineFilter}
            options={[
              { id: "active", label: "Active" },
              { id: "completed", label: "Completed" },
              { id: "all", label: "All" },
            ]} />
        </div>
        <div className="mt-5">
          {items.length ? todoList(items, { showDeadline: true })
            : <EmptyState title={deadlineFilter === "completed" ? "Nothing finished yet" : "No deadlines"} />}
          {deadlineFilter !== "completed" && (
            <DeadlineQuickAdd env={env}
              onAdd={(title, extras, startDate, endDate) => addTodo({ scope: "deadline", title, startDate, endDate }, extras)} />
          )}
        </div>
      </div>
    );
  };

  /* ----------------------------------------------------------- statistics */
  const bigDonut = (stats: PeriodStats, caption: string, color = "var(--blue)") => (
    <div className="flex flex-col items-center py-4">
      <Donut pct={stats.pct} size={184} stroke={15} color={color}>
        <span className="text-[42px] font-bold leading-none tabular-nums">{fmtPct(stats.pct)}</span>
        <span className="mt-1.5 text-[13.5px] tabular-nums text-[var(--dim)]">
          {stats.count === 0 ? "No tasks yet" : fmtFraction(stats)}
        </span>
      </Donut>
      <p className="mt-4 max-w-[340px] text-center text-[13px] leading-relaxed text-[var(--dim)]">{caption}</p>
    </div>
  );

  /**
   * Stats navigators are the SAME custom calendar as Today — calendar icon
   * + chevron, clearly clickable — never plain text
   * between two arrows. Picking moves the shared cursor, so the donut, the
   * bars and the breakdown all answer for the period you chose.
   */
  const statsNavigator = (
    prev: () => void, next: () => void, prevLabel: string, nextLabel: string,
    button: ReactNode, popover: ReactNode,
  ) => (
    <div className="relative mt-5">
      <div className="-ml-2 flex items-center gap-0.5">
        <NavArrow dir="left" label={prevLabel} onClick={prev} />
        {button}
        <NavArrow dir="right" label={nextLabel} onClick={next} />
      </div>
      {popover}
    </div>
  );

  const renderStatistics = () => {
    const { currentWeek } = overview;
    const deadlines = deadlinesAll;
    return (
      <div className="view-enter">
        {pageTitle("Stats")}
        <div className="mt-4 max-w-[480px]">
          <Segmented label="Stats tab" small value={statsTab} onChange={(id) => { setStatsTab(id); setPicker(null); }}
            options={[
              { id: "overview", label: "Overview" },
              { id: "daily", label: "Daily" },
              { id: "weekly", label: "7-Day" },
              { id: "monthly", label: "30-Day" },
              { id: "deadline", label: "Deadlines" },
            ]} />
        </div>

        {statsTab === "overview" && (() => {
          const cards = [
            { id: "daily", label: "Today", sub: fmtShort(today), stats: overview.todayStats, color: "var(--blue)", go: () => { setDailyCursor(today); setView("daily"); } },
            { id: "weekly", label: "7-Day", sub: fmtRange(currentWeek, addDays(currentWeek, 6)), stats: overview.weekStats, color: "var(--blue)", go: () => { setWeekAnchor(today); setStatsTab("weekly"); } },
            { id: "monthly", label: "30-Day", sub: fmtMonth(monthOf(today)), stats: overview.monthStats, color: "var(--blue)", go: () => { setMonthCursor(monthOf(today)); setStatsTab("monthly"); } },
            { id: "deadline", label: "Deadlines", sub: `${deadlines.length} ${deadlines.length === 1 ? "goal" : "goals"}`, stats: overview.deadlineStats, color: "var(--amber)", go: () => setView("deadline") },
          ];
          const { streak, doneCount } = overview;
          return (
            <>
              <div className="mt-6 grid grid-cols-2 gap-3">
                {cards.map((c) => (
                  <button key={c.id} type="button" onClick={c.go} aria-label={`Open ${c.label}`}
                    className="card hover-wash flex flex-col items-center px-3 py-5">
                    <Donut pct={c.stats.pct} size={108} stroke={10} color={c.color}>
                      <span className="text-[23px] font-bold leading-none tabular-nums">{fmtPct(c.stats.pct)}</span>
                      <span className="mt-1 text-[11px] tabular-nums text-[var(--dim)]">
                        {c.stats.count === 0 ? "No tasks" : fmtFraction(c.stats)}
                      </span>
                    </Donut>
                    <span className="mt-3 text-[14.5px] font-semibold">{c.label}</span>
                    <span className="text-[11.5px] tabular-nums text-[var(--dim)]">{c.sub}</span>
                  </button>
                ))}
              </div>
              {(() => {
                const { hToday, hMonth } = overview;
                return (
                  <button type="button" onClick={() => setView("habits")} aria-label="Open Habits"
                    className="card hover-wash mt-3 flex w-full items-center gap-4 px-4 py-4 text-left">
                    <Donut pct={hToday.pct} size={76} stroke={8} color={HABIT_GREEN}>
                      <span className="text-[16px] font-bold leading-none tabular-nums">{fmtPct(hToday.pct)}</span>
                    </Donut>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14.5px] font-semibold" style={{ color: HABIT_GREEN }}>Habits</span>
                      <span className="block text-[13px] tabular-nums text-[var(--dim)]">
                        {hToday.count === 0 ? "No habits yet" : `Today ${fmtAmount(hToday.done)}/${hToday.count} · ${fmtPct(hToday.pct)}`}
                      </span>
                      <span className="block text-[12px] tabular-nums text-[var(--faint)]">
                        {fmtMonth(monthOf(today))} {fmtPct(hMonth.pct)} · never in task %
                      </span>
                    </span>
                    <span className="shrink-0 text-[var(--dim)]">→</span>
                  </button>
                );
              })()}
              <div className="mt-6 flex flex-wrap gap-x-10 gap-y-3 border-t border-[var(--divider)] pt-5">
                <p className="flex items-baseline gap-2">
                  <span className="translate-y-[3px] text-[var(--amber)]"><Icon name="flame" size={18} /></span>
                  <span className="text-[20px] font-bold tabular-nums">{streak}</span>
                  <span className="text-[13px] text-[var(--dim)]">day active streak</span>
                </p>
                <p className="flex items-baseline gap-2">
                  <span className="translate-y-[3px] text-[var(--green)]"><Icon name="list" size={18} /></span>
                  <span className="text-[20px] font-bold tabular-nums">{doneCount}</span>
                  <span className="text-[13px] text-[var(--dim)]">todos fully completed</span>
                </p>
              </div>
              <p className="mt-4 text-[12.5px] leading-relaxed text-[var(--faint)]">
                Deadlines count here only · never in Today, 7-Day or 30-Day
              </p>
            </>
          );
        })()}

        {statsTab === "daily" && (() => {
          const items = dailyItems;
          return (
            <>
              {statsNavigator(
                () => setDailyCursor(addDays(dailyCursor, -1)),
                () => setDailyCursor(addDays(dailyCursor, 1)), "Previous day", "Next day",
                <CalendarButton label={fmtDay(dailyCursor)} open={picker === "stats-daily"}
                  ariaLabel={`${fmtDay(dailyCursor)} — open calendar to pick a day for statistics`}
                  onClick={() => setPicker((v) => (v === "stats-daily" ? null : "stats-daily"))} />,
                picker === "stats-daily" && (
                  <CalendarPicker today={today} weekStart={ws} todos={todos}
                    initialMonth={monthOf(dailyCursor)} selectedKey={dailyCursor}
                    onPick={setDailyCursor} onClose={() => setPicker(null)} />
                ),
              )}
              <div className="mt-2">{bigDonut(dailyStats, "Sub-tasks weighted fractionally")}</div>
              {dailyCursor <= today && (
                <HabitRefLine label="Habits that day" s={habitDailyRef} />
              )}
              <CollapsibleSection id="stats-daily-breakdown" title="Breakdown" defaultOpen>
                {items.length ? todoList(items, { openSubs: true, viewDate: dailyCursor }) : <EmptyState title="No tasks this day" />}
              </CollapsibleSection>
            </>
          );
        })()}

        {statsTab === "weekly" && (() => {
          const { stats, dayStats } = weekly;
          return (
            <>
              {statsNavigator(
                () => setWeekAnchor(addDays(weekStart, -7)),
                () => setWeekAnchor(addDays(weekStart, 7)), "Previous week", "Next week",
                <CalendarButton label={fmtRange(weekStart, addDays(weekStart, 6))} open={picker === "stats-weekly"}
                  ariaLabel={`Week of ${fmtRange(weekStart, addDays(weekStart, 6))} — open calendar to pick a week for statistics`}
                  onClick={() => setPicker((v) => (v === "stats-weekly" ? null : "stats-weekly"))} />,
                picker === "stats-weekly" && (
                  <CalendarPicker today={today} weekStart={ws} todos={todos}
                    initialMonth={monthOf(weekStart)} selectedKey={weekStart}
                    range={{ from: weekStart, to: addDays(weekStart, 6) }}
                    quickJump={{ label: "This week", onJump: () => setWeekAnchor(today) }}
                    onPick={setWeekAnchor} onClose={() => setPicker(null)} />
                ),
              )}
              <div className="mt-2">{bigDonut(stats, "Daily tasks, each counted once · Deadlines excluded")}</div>

              <CollapsibleSection id="stats-weekly-bars" title="7-day fill-up" defaultOpen>
                <div className="card mt-2 px-3 pb-3 pt-4 sm:px-5">
                  {/* ONE coordinate system: the % labels, the bars and the day
                      names are separate rows, and inside the 170px plot a
                      guide sits at bottom: g% while a bar fills scaleY(pct)
                      of that same 170px. A 50% bar therefore ends exactly
                      on the 50% line and an 80% bar exactly on the 80% one —
                      no label heights left to drift apart. */}
                  <div className="ml-9 grid grid-cols-7" aria-hidden="true">
                    {dayStats.map(({ day, s }) => (
                      <span key={day} className="flex h-5 items-start justify-center text-[11.5px] font-semibold tabular-nums"
                        style={{ color: s.count === 0 ? "var(--faint)" : s.pct >= 100 ? "var(--green)" : undefined }}>
                        {s.count === 0 ? "—" : fmtPct(s.pct)}
                      </span>
                    ))}
                  </div>
                  <div className="relative" style={{ height: 170 }}>
                    {[80, 50].map((g) => (
                      <div key={g} aria-hidden="true" className="pointer-events-none absolute inset-x-0 z-20"
                        style={{ bottom: `${g}%` }}>
                        <span className="absolute left-0 top-0 w-7 -translate-y-1/2 text-right text-[10px] tabular-nums text-[var(--faint)]">
                          {g}%
                        </span>
                        <span className="absolute left-9 right-0 top-0 block h-px" style={{ background: "var(--border)" }} />
                      </div>
                    ))}
                    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 z-20">
                      <span className="absolute bottom-0 left-9 right-0 block h-px" style={{ background: "var(--border)" }} />
                    </div>
                    <div className="relative z-10 ml-9 grid h-full grid-cols-7">
                      {dayStats.map(({ day, s }) => (
                        <button key={day} type="button" onClick={() => jumpToDay(day)}
                          aria-label={`${fmtDay(day)}: ${s.count ? `${fmtFraction(s)}, ${fmtPct(s.pct)}` : "no tasks"}. Open day`}
                          className="flex h-full items-stretch justify-center">
                          <span className="relative block h-full w-[22px] overflow-hidden rounded-[5px] bg-[var(--track)] sm:w-[30px]">
                            <span className="bar-fill absolute inset-0 rounded-[5px]"
                              style={{
                                transform: `scaleY(${safePct(s.pct) / 100})`,
                                background: s.pct >= 100 ? "var(--green)" : day === today ? "var(--blue)" : "color-mix(in srgb, var(--blue) 52%, transparent)",
                              }} />
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="ml-9 grid grid-cols-7" aria-hidden="true">
                    {dayStats.map(({ day }) => (
                      <span key={day} className="flex flex-col items-center pt-2">
                        <span className="text-[11px] font-medium leading-tight" style={{ color: day === today ? "var(--blue)" : "var(--dim)" }}>
                          {dayName(day)}
                        </span>
                        <span className="text-[12px] font-semibold leading-tight tabular-nums" style={{ color: day === today ? "var(--blue)" : undefined }}>
                          {dayNumber(day)}
                        </span>
                      </span>
                    ))}
                  </div>
                  <p className="mt-3 text-[12px] text-[var(--faint)]">Tap a bar to open that day.</p>
                </div>
              </CollapsibleSection>
              <HabitRefLine label="Habits this week" s={weekly.habits} />
            </>
          );
        })()}

        {statsTab === "monthly" && (() => {
          const { stats, monthDays, blanks } = monthly;
          const pickMonth = (month: string) => setMonthCursor(month);
          // Calm fill, never a loud block: the ink stays readable at every level.
          const cellBg = (pct: number, count: number) =>
            count === 0 ? "var(--hover)"
              : pct >= 100 ? "color-mix(in srgb, var(--green) 52%, transparent)"
                : `color-mix(in srgb, var(--blue) ${Math.round(10 + pct * 0.42)}%, transparent)`;
          return (
            <>
              {statsNavigator(
                () => pickMonth(addMonths(monthCursor, -1)),
                () => pickMonth(addMonths(monthCursor, 1)), "Previous month", "Next month",
                <CalendarButton label={fmtMonth(monthCursor)} open={picker === "stats-monthly"}
                  ariaLabel={`${fmtMonth(monthCursor)} — open month and year picker for statistics`}
                  onClick={() => setPicker((v) => (v === "stats-monthly" ? null : "stats-monthly"))} />,
                picker === "stats-monthly" && (
                  <CalendarPicker today={today} weekStart={ws} todos={todos}
                    initialMonth={monthCursor} initialMode="months"
                    selectedKey={monthOf(today) === monthCursor ? today : monthStart(monthCursor)}
                    quickJump={{ label: "This month", onJump: () => pickMonth(monthOf(today)) }}
                    onPick={(key) => setMonthCursor(monthOf(key))}
                    onPickMonth={pickMonth}
                    onClose={() => setPicker(null)} />
                ),
              )}
              <div className="mt-2">{bigDonut(stats, "Daily tasks, each counted once · Deadlines excluded")}</div>
              <CollapsibleSection id="stats-monthly-heatmap" title="Day by day" defaultOpen>
                <div className="card mt-2 px-3 py-4 sm:px-5">
                  <div className="mx-auto max-w-[500px]">
                    <div className="grid grid-cols-7 gap-1.5" aria-hidden="true">
                      {weekDays(weekStartOf(monthStart(monthCursor), ws)).map((day) => (
                        <span key={day} className="pb-1 text-center text-[11px] font-medium text-[var(--dim)]">
                          {dayInitial(day)}
                        </span>
                      ))}
                    </div>
                    <div className="grid grid-cols-7 gap-1.5">
                      {Array.from({ length: blanks }, (_, i) => <span key={`blank-${i}`} aria-hidden="true" />)}
                      {monthDays.map((day) => {
                        const st = monthly.cells.get(day) ?? { sum: 0, count: 0, pct: 0 };
                        return (
                          <button key={day} type="button" onClick={() => jumpToDay(day)}
                            aria-label={`${fmtDay(day)}: ${st.count ? `${fmtFraction(st)}, ${fmtPct(st.pct)}` : "no tasks"}. Open day`}
                            className="flex h-11 items-center justify-center rounded-lg text-[13px] font-medium tabular-nums sm:h-12"
                            style={{
                              background: cellBg(st.pct, st.count),
                              color: st.count === 0 ? "var(--faint)" : "var(--text)",
                              boxShadow: day === today ? "inset 0 0 0 1.5px var(--blue)" : undefined,
                              fontWeight: day === today ? 700 : undefined,
                            }}>
                            {dayNumber(day)}
                          </button>
                        );
                      })}
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--faint)]">
                      <span className="flex items-center gap-1.5">
                        Less
                        {[0, 25, 50, 75, 100].map((pct) => (
                          <span key={pct} aria-hidden="true" className="h-3 w-3 rounded-[4px]"
                            style={{ background: cellBg(pct, pct === 0 ? 0 : 1) }} />
                        ))}
                        More
                      </span>
                      <span>Tap a day to open it.</span>
                    </div>
                  </div>
                </div>
              </CollapsibleSection>
              <HabitRefLine label="Habits this month" s={monthly.habits} />
            </>
          );
        })()}

        {statsTab === "deadline" && (
          <>
            <div className="mt-2">{bigDonut(overview.deadlineStats, "Sub-tasks weighted fractionally", "var(--amber)")}</div>
            <CollapsibleSection id="stats-deadline-goals" title="Each goal" defaultOpen>
            {deadlines.length ? (
              <div>
                {deadlines.map((t: Todo) => {
                  const cd = countdown(t, today);
                  return (
                    <div key={t.id} className="border-b border-[var(--divider)] py-3.5">
                      <div className="flex items-baseline justify-between gap-3">
                        <p className={`todo-title min-w-0 flex-1 text-[15px] font-medium leading-snug ${isDone(t) ? "done" : ""}`}>{t.title}</p>
                        <span className="text-[14px] font-semibold tabular-nums">{fmtPct(progress(t) * 100)}</span>
                      </div>
                      {cd && (
                        <p className="mt-1 text-[12.5px] tabular-nums"
                          style={{ color: cd.state === "overdue" ? "var(--red)" : "var(--amber)" }}>
                          {cd.label} · {fmtAmount(cd.elapsed * 100)}% of the time gone
                        </p>
                      )}
                      <div className="mt-2.5 flex"><ProgressBar pct={progress(t) * 100} color="var(--amber)" thin /></div>
                      {cd && (
                        <div className="mt-1.5 flex">
                          <span className="block h-[3px] flex-1 overflow-hidden rounded-full bg-[var(--track)]">
                            <span className="progress-fill block h-full w-full rounded-full bg-[var(--faint)]" style={{ transform: `scaleX(${cd.elapsed})` }} />
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
                <p className="mt-3 text-[12px] text-[var(--faint)]">Top: work done · Thin: time gone</p>
              </div>
            ) : <EmptyState title="No deadlines yet" />}
            </CollapsibleSection>
          </>
        )}
      </div>
    );
  };

  /* --------------------------------------------------------------- shell */
  const demoCount = todos.filter((t: Todo) => t.isDemo).length + state.habits.filter((h: Habit) => h.isDemo).length;

  return (
    <div className="app-shell min-h-dvh bg-[var(--bg)] text-[var(--text)]" data-theme={settings.theme}>
      <header className="glass sticky top-0 z-40 pt-safe">
        <div className="flex items-center gap-2 px-3 py-1.5">
          <button type="button" ref={menuButtonRef} aria-label="Settings" aria-expanded={sidebar}
            aria-haspopup="dialog" onClick={openSidebar}
            className="hover-wash flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--dim)]">
            <Icon name="menu" size={18} strokeWidth={2} />
          </button>
          <div className="mx-auto min-w-0 max-w-[280px] flex-1 sm:max-w-[320px]">
            <Segmented label="Quick switcher" small value={view} onChange={(id) => { setView(id as View); setPicker(null); }}
              options={[
                { id: "daily", label: "Today" },
                { id: "deadline", label: "Deadlines" },
                { id: "habits", label: "Habits" },
              ]} />
          </div>
          <span role="status" aria-label={syncStatus === "offline" ? "Offline — changes are saved on this device and will sync later" : syncStatus === "syncing" ? "Saving" : "Synced"}
            className="flex shrink-0 items-center gap-1.5 pr-1">
            <span className="h-[7px] w-[7px] rounded-full"
              style={{ background: syncStatus === "offline" ? "var(--red)" : syncStatus === "syncing" ? "var(--amber)" : "var(--green)", transition: "background-color .15s ease" }} />
            <span className="text-[11px] text-[var(--faint)]">
              {syncStatus === "offline" ? "Offline" : syncStatus === "syncing" ? "Saving" : "Synced"}
            </span>
          </span>
          <button type="button" aria-label="Stats" aria-pressed={view === "statistics"}
            onClick={() => setView("statistics")}
            className="hover-wash flex h-8 w-8 shrink-0 items-center justify-center rounded-md"
            style={view === "statistics" ? { background: "var(--hover-strong)" } : { color: "var(--dim)" }}>
            <Icon name="chart" size={17} strokeWidth={2} />
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-[760px] px-5 pb-40 pt-6 sm:px-8 sm:pb-24 sm:pt-10">
        {view === "daily" && renderDaily()}
        {view === "deadline" && renderDeadline()}
        {view === "habits" && (
          <Suspense fallback={<p className="py-10 text-center text-[13.5px] text-[var(--dim)]">Loading habits…</p>}>
            <HabitsView habits={state.habits} logs={state.habitLogs} today={today}
              weekStart={ws} todos={todos} handlers={habitHandlers} />
          </Suspense>
        )}
        {view === "statistics" && renderStatistics()}
      </main>

      {/* One toast stack: notice, habit-undo and todo-undo pile up in a
          column instead of covering each other at the same spot. */}
      <div className="pointer-events-none fixed bottom-safe-offset-6 left-1/2 z-[70] flex w-[calc(100%-40px)] max-w-[420px] -translate-x-1/2 flex-col items-center gap-2">
      {notice && (
        <div role="status" className="popover pointer-events-auto w-full px-4 py-3 text-center text-[13.5px] font-medium">
          {notice}
        </div>
      )}
      {undo && (
        <div role="status" className="popover pointer-events-auto flex items-center gap-3 py-2 pl-4 pr-2 text-[13.5px]">
          <span className="max-w-[200px] truncate text-[var(--dim)]">Deleted</span>
          <button type="button"
            onClick={() => {
              const { todo: rawTodo, index } = undo;
              const todo = { ...rawTodo, updatedAt: nowIso(), deletedAt: null };
              setUndo(null);
              setState((s) => {
                if (s.todos.some((t: Todo) => t.id === todo.id)) return s;
                const next = s.todos.slice();
                next.splice(Math.min(index, next.length), 0, todo);
                return { ...s, todos: next, tombstones: s.tombstones.filter((t: { kind: string; id: string }) => !(t.kind === "todo" && t.id === todo.id)) };
              });
              sync.upsert(todo);
            }}
            className="hover-wash min-h-8 rounded-md px-2.5 font-semibold text-[var(--blue)]">
            Undo
          </button>
        </div>
      )}

      {habitUndo && (
        <div role="status" className="popover pointer-events-auto flex items-center gap-3 py-2 pl-4 pr-2 text-[13.5px]">
          <span className="max-w-[200px] truncate text-[var(--dim)]">Deleted {habitUndo.habit.title}</span>
          <button type="button"
            onClick={() => {
              const { habit: rawHabit, logs } = habitUndo;
              const habit = { ...rawHabit, updatedAt: nowIso(), deletedAt: null };
              setHabitUndo(null);
              setState((s) => {
                if (s.habits.some((h: Habit) => h.id === habit.id)) return s;
                const habitLogs = { ...s.habitLogs };
                for (const date of Object.keys(logs)) habitLogs[date] = { ...(habitLogs[date] ?? {}), [habit.id]: true };
                return { ...s, habits: [...s.habits, habit], habitLogs, tombstones: s.tombstones.filter((t: { kind: string; id: string }) => !(t.kind === "habit" && t.id === habit.id)) };
              });
              sync.restoreHabit(habit, logs);
            }}
            className="hover-wash min-h-8 rounded-md px-2.5 font-semibold" style={{ color: HABIT_GREEN }}>
            Undo
          </button>
        </div>
      )}

      </div>

      {/* ≡ — Settings only. Navigation is the pill and the Stats icon. */}
      <div className={`fixed inset-0 z-50 ${sidebar ? "" : "pointer-events-none"}`}
        aria-hidden={!sidebar} inert={!sidebar}
        onKeyDown={(e) => {
          if (!sidebar || e.key !== "Tab") return;
          const focusable = [...e.currentTarget.querySelectorAll<HTMLElement>(
            "button:not([disabled]), [href], input:not([type='file']), select, textarea, [tabindex]:not([tabindex='-1'])",
          )].filter((el) => el.getClientRects().length > 0);
          if (focusable.length === 0) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
        }}>
        <button type="button" aria-label="Close settings" tabIndex={sidebar ? 0 : -1} onClick={closeSidebar}
          className="scrim absolute inset-0 bg-black/30" style={{ opacity: sidebar ? 1 : 0 }} />
        <aside role="dialog" aria-modal={sidebar} aria-label="Settings"
          className="sidebar-panel absolute inset-y-0 left-0 flex w-[280px] max-w-[86vw] flex-col overflow-y-auto px-3 pb-safe pt-safe"
          style={{ background: "var(--sidebar)", transform: sidebar ? "translateX(0)" : "translateX(-105%)" }}>
          <div className="flex items-center justify-between py-3 pl-2">
            <p className="text-[13px] font-semibold text-[var(--dim)]">Settings</p>
            <button type="button" ref={sidebarCloseRef} aria-label="Close settings panel" onClick={closeSidebar}
              className="hover-wash flex h-8 w-8 items-center justify-center rounded-md text-[var(--dim)]">
              <Icon name="x" size={15} strokeWidth={2.2} />
            </button>
          </div>

          <div className="mt-2 pt-2">
            <p className="mb-1.5 px-2 text-[12px] text-[var(--dim)]">Week starts · for Stats</p>
            <Segmented label="Week start" small value={String(ws)}
              onChange={(id) => saveSettings((current: Settings) => ({ ...current, weekStart: Number(id) }))}
              options={[
                { id: "6", label: "Sat–Fri", aria: "Week Saturday to Friday" },
                { id: "0", label: "Sun–Sat", aria: "Week Sunday to Saturday" },
                { id: "1", label: "Mon–Sun", aria: "Week Monday to Sunday" },
              ]} />

            <div className="mt-3">
              <button type="button" onClick={() => saveSettings((current: Settings) => ({ ...current, theme: current.theme === "light" ? "dark" : "light" }))}
                className="hover-wash flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-[14.5px]">
                <span className="text-[var(--dim)]"><Icon name={settings.theme === "light" ? "moon" : "sun"} size={17} /></span>
                <span className="flex-1">{settings.theme === "light" ? "Dark mode" : "Light mode"}</span>
                <span aria-hidden="true" className="relative h-[18px] w-[32px] rounded-full"
                  style={{ background: settings.theme === "dark" ? "var(--blue)" : "var(--track)", transition: "background .2s ease" }}>
                  <span className="absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white shadow"
                    style={{ left: 2, transform: settings.theme === "dark" ? "translateX(14px)" : "none", transition: "transform .3s var(--spring)" }} />
                </span>
              </button>
              <button type="button" onClick={exportJson}
                className="hover-wash flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-[14.5px]">
                <span className="text-[var(--dim)]"><Icon name="download" size={17} /></span> Export JSON
              </button>
              <button type="button" onClick={() => fileRef.current?.click()}
                className="hover-wash flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-[14.5px]">
                <span className="text-[var(--dim)]"><Icon name="upload" size={17} /></span> Import JSON
              </button>
              <input ref={fileRef} type="file" accept="application/json,.json" className="hidden"
                aria-label="Import JSON backup file" onChange={(e) => void importJson(e)} />

              {demoCount > 0 && (confirmClear ? (
                <div className="flex items-center gap-1 px-2 py-1">
                  <span className="flex-1 text-[13.5px] text-[var(--dim)]">Clear {demoCount} demo items?</span>
                  <button type="button"
                    onClick={() => {
                      const prev = queryClient.getQueryData<State>(["state"]);
                      if (prev) {
                        const demoIds = new Set(prev.habits.filter((h: Habit) => h.isDemo).map((h: Habit) => h.id));
                        const next: State = {
                          ...prev,
                          todos: prev.todos.filter((t: Todo) => !t.isDemo),
                          habits: prev.habits.filter((h: Habit) => !h.isDemo),
                          habitLogs: Object.fromEntries(Object.entries(prev.habitLogs as Record<string, Record<string, boolean | number>>).map(([d, by]) =>
                            [d, Object.fromEntries(Object.entries(by).filter(([id]) => !demoIds.has(id)))])),
                        };
                        setState(() => next);
                        void drive.replaceRemote(next, prev);
                      }
                      clearMut.mutate();
                      setConfirmClear(false);
                      closeSidebar();
                    }}
                    className="hover-wash min-h-8 rounded-md px-2.5 text-[13.5px] font-semibold" style={{ color: "var(--red)" }}>
                    Clear
                  </button>
                  <button type="button" onClick={() => setConfirmClear(false)}
                    className="hover-wash min-h-8 rounded-md px-2.5 text-[13.5px] text-[var(--dim)]">
                    Keep
                  </button>
                </div>
              ) : (
                <button type="button" onClick={() => setConfirmClear(true)}
                  className="hover-wash flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-[14.5px]"
                  style={{ color: "var(--red)" }}>
                  <Icon name="trash" size={17} /> Clear demo data
                </button>
              ))}
            </div>
          </div>

          <Suspense fallback={null}>
            <DriveSyncSettings onNotice={setNotice} />
          </Suspense>

          <p className="mt-auto px-2 py-6 text-[13px] italic leading-relaxed text-[var(--dim)]">
            “It's not about profit or valuation — it's about impact.”
          </p>
        </aside>
      </div>
    </div>
  );
}
