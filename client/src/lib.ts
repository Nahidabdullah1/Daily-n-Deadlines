// Core domain logic — pure, framework-free, and portable.
//
// This file is deliberately free of React and of any storage engine, so the
// same math ships unchanged in the Muse Space, the Android APK and the
// Windows EXE. Storage sits behind the adapters in lib/storage; Drive sync
// merge logic lives in lib/drive/merge.ts.

import type { api, ApiResponse } from "./api";

export type State = ApiResponse<typeof api, "loadState">;
export type Todo = State["todos"][number];
export type SubTask = Todo["subtasks"][number];
export type Settings = State["settings"];
export type Scope = Todo["scope"];
/** GREEN: fixed recurring habit — never in Blue/Amber math, never rolled over. */
export type Habit = State["habits"][number];
/** dateKey ('YYYY-MM-DD') -> habitId -> boolean */
export type HabitLogs = State["habitLogs"];

/** Current adapter: Muse Space actions + a localStorage offline mirror. */
export interface TodoRepository {
  load(todayKey: string): Promise<State>;
  upsert(todo: Todo): Promise<void>;
  remove(id: string): Promise<void>;
  replaceAll(state: State): Promise<void>;
  saveSettings(settings: Settings): Promise<void>;
}

/* ------------------------------------------------------------------ dates */
// Everything is a local 'YYYY-MM-DD' key. No Date objects cross the store
// boundary, so timezones can never shift a task to the wrong day.

export const keyOf = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * Today in Asia/Dhaka, wherever the device thinks it is — rollover must turn
 * over at Dhaka midnight, not at some travelling phone's midnight.
 */
export function todayKey(): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(new Date());
    const get = (t: string) => parts.find((x) => x.type === t)?.value ?? "";
    const key = `${get("year")}-${get("month")}-${get("day")}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(key)) return key;
  } catch {
    // No Intl timezone data: the device's own day is the honest fallback.
  }
  return keyOf(new Date());
}

export const parseKey = (key: string): Date => new Date(`${key}T00:00:00`);

export function addDays(key: string, n: number): string {
  const d = parseKey(key);
  d.setDate(d.getDate() + n);
  return keyOf(d);
}

/** Whole days from a to b (b - a). */
export const diffDays = (a: string, b: string): number =>
  Math.round((parseKey(b).getTime() - parseKey(a).getTime()) / 86_400_000);

export function weekStartOf(key: string, weekStart: number): string {
  const offset = (parseKey(key).getDay() - weekStart + 7) % 7;
  return addDays(key, -offset);
}

export const weekDays = (start: string): string[] => Array.from({ length: 7 }, (_, i) => addDays(start, i));

export const monthOf = (key: string): string => key.slice(0, 7);
export const monthStart = (month: string): string => `${month}-01`;
export function monthEnd(month: string): string {
  const [y = 1970, m = 1] = month.split("-").map(Number);
  return keyOf(new Date(y, m, 0));
}
export function daysInMonth(month: string): number {
  const [y = 1970, m = 1] = month.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}
export function addMonths(month: string, n: number): string {
  const [y = 1970, m = 1] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
/** Week starts of every week overlapping the month, in order. */
export function weeksOfMonth(month: string, weekStart: number): string[] {
  const weeks: string[] = [];
  let cursor = weekStartOf(monthStart(month), weekStart);
  while (cursor <= monthEnd(month)) {
    weeks.push(cursor);
    cursor = addDays(cursor, 7);
  }
  return weeks;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_FULL = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export const dayName = (key: string): string => DAY_NAMES[parseKey(key).getDay()] ?? "";
export const dayInitial = (key: string): string => dayName(key).slice(0, 1);
export const dayNumber = (key: string): number => parseKey(key).getDate();
/** "22 Dec" */
export const fmtShort = (key: string): string => {
  const d = parseKey(key);
  return `${d.getDate()} ${MONTH_NAMES[d.getMonth()] ?? ""}`;
};
/** "Tue, 22 Dec 2026" */
export const fmtDay = (key: string): string => `${dayName(key)}, ${fmtShort(key)} ${parseKey(key).getFullYear()}`;
/** "Sat, 19 Dec" */
export const fmtDayShort = (key: string): string => `${dayName(key)}, ${fmtShort(key)}`;
/** "19 Dec – 25 Dec 2026" (year on both ends only when it changes) */
export function fmtRange(from: string, to: string): string {
  const fy = parseKey(from).getFullYear();
  const ty = parseKey(to).getFullYear();
  return fy === ty ? `${fmtShort(from)} – ${fmtShort(to)} ${ty}` : `${fmtShort(from)} ${fy} – ${fmtShort(to)} ${ty}`;
}
/** "15 Dec 2026 → 15 Jan 2027" */
export const fmtSpan = (from: string, to: string): string =>
  `${fmtShort(from)} ${parseKey(from).getFullYear()} → ${fmtShort(to)} ${parseKey(to).getFullYear()}`;
/** "December 2026" */
export function fmtMonth(month: string): string {
  const [y = 1970, m = 1] = month.split("-").map(Number);
  return `${MONTH_FULL[m - 1] ?? ""} ${y}`;
}

/**
 * The quiet carried-over badge: "(from Sat, 19 Dec)" — the ORIGINAL date,
 * always, with the year only when it is not this year. Never red, never loud.
 */
export function fmtFromBadge(originDate: string, today: string): string {
  const year = parseKey(originDate).getFullYear();
  return year === parseKey(today).getFullYear()
    ? `(from ${fmtDayShort(originDate)})`
    : `(from ${fmtDayShort(originDate)} ${year})`;
}


/* ---------------------------------------------------------- multi-state */
// Habits and tasks share one idea: a score in [0,1], never just done/not.
// Habit states are per-habit names ordered low → high (পড়ি নাই → কাজা →
// ওয়াক্ত → জামাত); the i-th of n states scores i/(n-1), a single "Done"
// state scores 1. Task states are global, customizable definitions
// (Started 25% → Tried 50% → Done 100% by default). Legacy booleans read
// losslessly everywhere: completed/ticked true = 1, false/absent = 0.

export interface TaskStateDef { name: string; score: number }
export const DEFAULT_TASK_STATES: TaskStateDef[] = [
  { name: "Started", score: 0.25 },
  { name: "Tried", score: 0.5 },
  { name: "Done", score: 1 },
];
export const clampScore = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;

/** Valid task-state definitions from settings, sorted by score. */
export function taskStates(settings?: Settings | null): TaskStateDef[] {
  const raw = settings?.taskStates;
  if (!Array.isArray(raw)) return DEFAULT_TASK_STATES;
  const clean = raw
    .filter((d) => d && typeof d.name === "string" && d.name.trim() !== ""
      && typeof d.score === "number" && Number.isFinite(d.score) && d.score > 0 && d.score <= 1)
    .map((d) => ({ name: d.name.trim().slice(0, 60), score: clampScore(d.score) }))
    .sort((a, b) => a.score - b.score)
    .slice(0, 12);
  return clean.length > 0 ? clean : DEFAULT_TASK_STATES;
}

/** Next score when tapping the one left box: none → Started → Tried →
 *  Done → none. A mixed branch (58%) jumps to the next state above it. */
export function nextTaskScore(current: number, defs: TaskStateDef[] = DEFAULT_TASK_STATES): number {
  const next = defs.find((d) => d.score > current + 1e-9);
  return next ? next.score : 0;
}
export const taskStateName = (score: number, defs: TaskStateDef[] = DEFAULT_TASK_STATES): string | null =>
  defs.find((d) => Math.abs(d.score - score) < 1e-9)?.name ?? null;

/** Per-task state-name overrides: score-key ("0.25") → this task's own name
 *  for that state. Renaming "Started" on one task never touches another. */
export type StateNames = Record<string, string>;
export const stateNameKey = (score: number): string => String(clampScore(score));
/** Whitelist-clean an untrusted stateNames map; undefined when empty. */
export function cleanStateNames(raw: unknown): StateNames | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: StateNames = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const score = Number(k);
    if (!Number.isFinite(score) || score <= 0 || score > 1) continue;
    if (typeof v !== "string" || v.trim() === "") continue;
    out[stateNameKey(score)] = v.trim().slice(0, 60);
    if (Object.keys(out).length >= 12) break;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
/** Global defs with this task's name overrides applied. */
export const taskStateDefsFor = (names: StateNames | undefined, defs: TaskStateDef[]): TaskStateDef[] =>
  names ? defs.map((d) => ({ ...d, name: names[stateNameKey(d.score)] ?? d.name })) : defs;
/** This task's name for a score (override first, then the global name). */
export const nodeStateName = (score: number, names: StateNames | undefined, defs: TaskStateDef[] = DEFAULT_TASK_STATES): string | null =>
  names?.[stateNameKey(score)] ?? taskStateName(score, defs);
/** Rename one state for one task; blank name clears the override. */
export function renameStateName(names: StateNames | undefined, score: number, name: string): StateNames | undefined {
  const next: StateNames = { ...(names ?? {}) };
  const clean = name.trim().slice(0, 60);
  if (clean) next[stateNameKey(score)] = clean; else delete next[stateNameKey(score)];
  return Object.keys(next).length > 0 ? next : undefined;
}

/** Move one item in a list (state slide-reorder); out-of-range = copy. */
export function reorderList<T>(items: T[], from: number, to: number): T[] {
  const next = items.slice();
  if (from < 0 || from >= next.length || to < 0 || to >= next.length || from === to) return next;
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved as T);
  return next;
}

/**
 * Slide-reorder task state definitions. The score SLOTS stay put
 * (25/50/100) and the names move between them, so colour and % always
 * follow the new order. `remap` carries every stored score to its
 * state's new slot — a task set to "Done" stays "Done" (identity),
 * only its score changes to Done's new position.
 */
export function reorderTaskStateDefs(
  defs: TaskStateDef[], from: number, to: number,
): { defs: TaskStateDef[]; remap: Map<number, number> } {
  const slots = defs.map((d) => d.score);
  const moved = reorderList(defs, from, to);
  const remap = new Map<number, number>();
  const next = moved.map((d, i) => {
    const score = slots[i] ?? d.score;
    if (Math.abs(score - d.score) > 1e-9) remap.set(d.score, score);
    return { name: d.name, score };
  });
  return { defs: next, remap };
}

/** Per-task name overrides follow their state to its new score slot. */
export function remapStateNames(
  names: StateNames | undefined, remap: Map<number, number>,
): StateNames | undefined {
  if (!names || remap.size === 0) return names;
  const out: StateNames = {};
  for (const [k, v] of Object.entries(names)) {
    const score = Number(k);
    out[stateNameKey(remap.get(score) ?? score)] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Rewrite one todo tree's stored state scores through a reorder remap.
 * Only exact state scores move (a mixed branch average like 0.58 is not
 * a state and is re-derived from its leaves); name overrides follow.
 * Returns the SAME todo when nothing changed, so callers can skip saves.
 */
export function remapTodoStateScores(todo: Todo, remap: Map<number, number>): Todo {
  if (remap.size === 0) return todo;
  const mapNode = <N extends { state?: number; completed: boolean; stateNames?: StateNames; subtasks: SubTask[] }>(n: N): N => {
    const subtasks = n.subtasks.map((s) => mapNode(s));
    const state = n.state !== undefined && remap.has(n.state) ? remap.get(n.state) : n.state;
    const stateNames = remapStateNames(n.stateNames, remap);
    const kidsChanged = subtasks.some((s, i) => s !== n.subtasks[i]);
    if (!kidsChanged && state === n.state && stateNames === n.stateNames) return n;
    return {
      ...n, subtasks, stateNames,
      ...(state !== undefined ? { state, completed: state >= 1 } : {}),
    };
  };
  return mapNode(todo);
}

/** A leaf node's score: explicit state wins, legacy boolean is the fallback. */
export const nodeScore = (n: { completed: boolean; state?: number }): number =>
  n.state !== undefined ? clampScore(n.state) : n.completed ? 1 : 0;

/** Habit state names, low → high. Legacy habits have exactly one: Done. */
export function habitStates(habit: Habit): string[] {
  const raw = habit.states;
  if (!Array.isArray(raw)) return ["Done"];
  const clean = raw.filter((x) => typeof x === "string" && x.trim() !== "")
    .map((x) => x.trim().slice(0, 60)).slice(0, 12);
  return clean.length > 0 ? clean : ["Done"];
}
/** Score of the i-th of n habit states: index/(count-1); one state = 1. */
export const habitStateScore = (index: number, count: number): number =>
  count <= 1 ? 1 : Math.min(1, Math.max(0, index / (count - 1)));
/** Nearest state index for a stored score (labels survive state edits). */
export const habitStateIndex = (score: number, count: number): number =>
  count <= 1 ? 0 : Math.round(clampScore(score) * (count - 1));
/**
 * Slide-reorder one habit's states. Names move; the score of position i
 * stays i/(n-1), so colour/% follow the new order. `remap` carries each
 * old position's score to its state's new position — a day logged as
 * জামাত stays জামাত (identity), only the stored score changes.
 */
export function reorderHabitStates(
  states: string[], from: number, to: number,
): { states: string[]; remap: Map<number, number> } {
  const next = reorderList(states, from, to);
  const remap = new Map<number, number>();
  // Track identity by original index, not name (names may repeat).
  const order = reorderList(states.map((_, i) => i), from, to);
  order.forEach((oldIdx, newIdx) => {
    const oldScore = habitStateScore(oldIdx, states.length);
    const newScore = habitStateScore(newIdx, states.length);
    if (Math.abs(oldScore - newScore) > 1e-9) remap.set(oldScore, newScore);
  });
  return { states: next, remap };
}

/**
 * Rewrite one habit's logged scores through a reorder remap. Explicit
 * scores move to their state's new slot; legacy `true` (= top state,
 * score 1) becomes the explicit new score of that same state. Returns
 * the changed [date, score] pairs so callers can stamp/sync only those.
 */
export function remapHabitLogs(
  logs: HabitLogs, habitId: string, remap: Map<number, number>,
): { logs: HabitLogs; changed: [string, number][] } {
  if (remap.size === 0) return { logs, changed: [] };
  const changed: [string, number][] = [];
  const next: HabitLogs = {};
  for (const [date, byHabit] of Object.entries(logs)) {
    const v = byHabit[habitId];
    const score = v === undefined ? undefined : v === true ? 1 : clampScore(v);
    if (score === undefined || !remap.has(score)) { next[date] = byHabit; continue; }
    const moved = remap.get(score) as number;
    next[date] = { ...byHabit, [habitId]: moved };
    changed.push([date, moved]);
  }
  return { logs: changed.length > 0 ? next : logs, changed };
}

/** Stored log value → score. Absent = null (never recorded that day);
 *  an explicit 0 is the lowest state (পড়ি নাই), which is information. */
export function habitLogScore(logs: HabitLogs, date: string, habitId: string): number | null {
  const v = logs[date]?.[habitId];
  if (v === undefined) return null;
  return v === true ? 1 : clampScore(v);
}
/** Tap-cycle for a habit day: absent → lowest state → … → top → absent. */
export function nextHabitScore(current: number | null, count: number): number | null {
  if (current === null) return habitStateScore(0, count);
  const idx = habitStateIndex(current, count);
  return idx >= count - 1 ? null : habitStateScore(idx + 1, count);
}
/** Streaks count from the second state up (কাজা counts, পড়ি নাই does not). */
export const habitStreakThreshold = (count: number): number =>
  count <= 1 ? 1 : habitStateScore(1, count);
/** Red → amber → green by score, for grid cells and state pills. */
export function stateColor(score: number): string {
  const t = clampScore(score);
  const stops: [number, [number, number, number]][] = [
    [0, [220, 38, 38]], [0.5, [217, 119, 6]], [1, [22, 163, 74]],
  ];
  const [a, b] = t <= 0.5 ? [stops[0]!, stops[1]!] : [stops[1]!, stops[2]!];
  const f = (t - a[0]) / (b[0] - a[0] || 1);
  const rgb = a[1].map((v, i) => Math.round(v + ((b[1][i] ?? v) - v) * f));
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
}

/* ------------------------------------------------------------------- math */

/**
 * STRICT completion rule, leaf-weighted at any depth (2026-12-22):
 * a node with sub-tasks counts its LEAVES — done leaves / total leaves —
 * so a deadline of 14 sections holding 60 videos reads 7/60, and a flat
 * nested task still reads exactly 3/4 = 0.75. A leaf (or a task with no
 * sub-tasks) is completed ? 1 : 0. Never rounded away.
 */
export interface LeafStats { done: number; total: number }
export function leafStats(nodes: SubTask[]): LeafStats {
  // Iterative (explicit stack): a pathologically deep imported tree can
  // never blow the call stack here, however it was nested.
  let done = 0;
  let total = 0;
  const stack: SubTask[] = [...nodes];
  while (stack.length > 0) {
    const n = stack.pop() as SubTask;
    const kids = n.subtasks ?? [];
    if (kids.length === 0) {
      total += 1;
      done += nodeScore(n); // Started .25 / Tried .5 / Done 1 — fractional leaves
    } else {
      for (const k of kids) stack.push(k);
    }
  }
  return { done, total };
}
/** One sub-task's own fraction: leaf-weighted, 1 for a checked leaf. */
export function subProgress(node: SubTask): number {
  const kids = node.subtasks ?? [];
  if (kids.length === 0) return nodeScore(node);
  const s = leafStats(kids);
  return s.total === 0 ? 0 : s.done / s.total;
}
export const isSubDone = (node: SubTask): boolean => subProgress(node) === 1;

export function progress(todo: Todo): number {
  if (todo.subtasks.length > 0) {
    const s = leafStats(todo.subtasks);
    return s.total === 0 ? 0 : s.done / s.total;
  }
  return nodeScore(todo);
}

export const isDone = (todo: Todo): boolean => progress(todo) === 1;

/* ------------------------------------------------------- sub-task tree */
// Pure tree surgery, shared by every level: the same update / move /
// remove / add-child works for a section, a video, or a step under a
// video. Ancestor `completed` flags are re-derived bottom-up after every
// change, so a parent is checked exactly when all its leaves are.

/** Set a whole subtree (node + descendants) to one state score.
 *  `completed` stays derived (score 1) so legacy readers stay correct. */
export function setSubtreeState(node: SubTask, score: number): SubTask {
  const target = clampScore(score);
  const kids = (node.subtasks ?? []).map((c: SubTask) => setSubtreeState(c, target));
  if (nodeScore(node) === target && kids.every((c: SubTask, i: number) => c === (node.subtasks ?? [])[i])) return node;
  return { ...node, state: target, completed: target >= 1, subtasks: kids, updatedAt: nowIso() };
}
export const setSubtreeCompleted = (node: SubTask, completed: boolean): SubTask =>
  setSubtreeState(node, completed ? 1 : 0);

/** Re-derive every ancestor flag from its leaves (identity-preserving,
 *  so memoized sibling rows skip re-rendering when one leaf is ticked). */
export function syncSubFlags(nodes: SubTask[]): SubTask[] {
  let changed = false;
  const next = nodes.map((n) => {
    const orig = n.subtasks ?? [];
    const kids = syncSubFlags(orig);
    if (kids.length === 0) return n;
    const completed = kids.every((c) => isSubDone(c));
    const state = subProgress({ ...n, subtasks: kids });
    if (completed === n.completed && n.state === state && kids.every((c, i) => c === orig[i])) return n;
    changed = true;
    return { ...n, subtasks: kids, completed, state };
  });
  return changed ? next : nodes;
}

/** Replace one node (by id, any depth) with fn(node). */
export function updateSubtask(nodes: SubTask[], id: string, fn: (n: SubTask) => SubTask): SubTask[] {
  return nodes.map((n) => {
    if (n.id === id) return fn(n);
    const kids = n.subtasks ?? [];
    if (kids.length === 0) return n;
    const next = updateSubtask(kids, id, fn);
    return next.every((c, i) => c === kids[i]) ? n : { ...n, subtasks: next };
  });
}

/** Remove one node (by id, any depth) with its whole subtree. */
export function removeSubtask(nodes: SubTask[], id: string): SubTask[] {
  return nodes
    .filter((n) => n.id !== id)
    .map((n) => {
      const kids = n.subtasks ?? [];
      if (kids.length === 0) return n;
      const next = removeSubtask(kids, id);
      return next.length === kids.length && next.every((c, i) => c === kids[i]) ? n : { ...n, subtasks: next };
    });
}

/** Find a node and where it sits (parent id + index) — for delete + Undo. */
export function findSubtask(
  nodes: SubTask[], id: string, parentId: string | null = null,
): { node: SubTask; parentId: string | null; index: number } | null {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (!n) continue;
    if (n.id === id) return { node: n, parentId, index: i };
    const hit = findSubtask(n.subtasks ?? [], id, n.id);
    if (hit) return hit;
  }
  return null;
}

/** Put a node back under its old parent (or at the top) — Undo. */
export function insertSubtask(nodes: SubTask[], node: SubTask, parentId: string | null, index: number): SubTask[] {
  if (parentId === null) {
    const next = nodes.slice();
    next.splice(Math.min(index, next.length), 0, node);
    return next;
  }
  return updateSubtask(nodes, parentId, (p) => {
    const kids = (p.subtasks ?? []).slice();
    kids.splice(Math.min(index, kids.length), 0, node);
    return { ...p, subtasks: kids };
  });
}

/** Swap a node with its sibling above/below, at whatever depth it lives. */
export function moveSubtask(nodes: SubTask[], id: string, dir: -1 | 1): SubTask[] {
  const i = nodes.findIndex((n) => n.id === id);
  if (i >= 0) {
    const j = i + dir;
    if (j < 0 || j >= nodes.length) return nodes;
    const next = nodes.slice();
    const a = next[i];
    const b = next[j];
    if (!a || !b) return nodes;
    next[i] = b;
    next[j] = a;
    return next;
  }
  return nodes.map((n) => {
    const kids = n.subtasks ?? [];
    if (kids.length === 0) return n;
    const next = moveSubtask(kids, id, dir);
    return next === kids ? n : { ...n, subtasks: next };
  });
}

export interface PeriodStats {
  sum: number;
  count: number;
  /** 0–100, always finite. Empty period = 0, never NaN. */
  pct: number;
}

export function periodStats(todos: Todo[]): PeriodStats {
  const count = todos.length;
  const sum = todos.reduce((acc, t) => acc + progress(t), 0);
  return { sum, count, pct: count === 0 ? 0 : (sum / count) * 100 };
}

/** 2.75 → "2.75", 2 → "2", 3.5 → "3.5", 2.666… → "2.67" */
export const fmtAmount = (n: number): string => String(Math.round(n * 100) / 100);
export const fmtFraction = (s: PeriodStats): string => `${fmtAmount(s.sum)} / ${s.count}`;
/** Finite 0–100, always: NaN/Infinity can never reach a label or a chart. */
export const safePct = (pct: number): number => (Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0);
/** "100%" means DONE: 99.6% caps at "99%", never rounds up to a false finish. */
export const fmtPct = (pct: number): string => {
  const p = safePct(pct);
  return p >= 100 ? "100%" : `${Math.min(99, Math.round(p))}%`;
};

/** Set a whole task to one state: every leaf moves together. */
export function setTodoState(todo: Todo, score: number): Todo {
  const target = clampScore(score);
  if (todo.subtasks.length > 0) {
    return { ...todo, state: target, completed: target >= 1,
      subtasks: todo.subtasks.map((s: SubTask) => setSubtreeState(s, target)) };
  }
  return { ...todo, state: target, completed: target >= 1 };
}

/** Tap the one left box: cycle none → Started → Tried → Done → none. */
export function toggleTodo(todo: Todo, defs: TaskStateDef[] = DEFAULT_TASK_STATES): Todo {
  return setTodoState(todo, nextTaskScore(progress(todo), defs));
}

/**
 * Tick/untick one sub-task at any depth. A branch (a section) moves all
 * its leaves together; ancestors auto-sync (all leaves done checks the
 * parent, one open leaf unchecks it).
 */
/** Set one sub-task (and its whole subtree) to a state; ancestors re-derive. */
export function setSubtaskState(todo: Todo, subtaskId: string, score: number): Todo {
  const subtasks = syncSubFlags(updateSubtask(todo.subtasks, subtaskId, (n) => setSubtreeState(n, score)));
  const done = subtasks.length > 0 && subtasks.every((s: SubTask) => isSubDone(s));
  const state = subtasks.length > 0 ? leafStats(subtasks).done / Math.max(1, leafStats(subtasks).total) : nodeScore(todo);
  return { ...todo, subtasks, completed: done, state };
}

export function toggleSubtask(todo: Todo, subtaskId: string, defs: TaskStateDef[] = DEFAULT_TASK_STATES): Todo {
  const hit = findSubtask(todo.subtasks, subtaskId);
  if (!hit) return todo;
  return setSubtaskState(todo, subtaskId, nextTaskScore(subProgress(hit.node), defs));
}

/**
 * The single gate every save passes through: `completedDate` exists exactly
 * while the task is fully done. Finishing it (parent tick, last sub-task,
 * deleting the one open sub-task) stamps today; unfinishing it clears the
 * stamp. An already-stamped task keeps its real completion day.
 */
export function withCompletion(todo: Todo, today: string): Todo {
  const done = isDone(todo);
  const completedDate = done ? (todo.completedDate ?? today) : null;
  const completed = done;
  const state = progress(todo);
  return completedDate === todo.completedDate && completed === todo.completed && todo.state === state
    ? todo
    : { ...todo, completed, completedDate, state };
}

/* -------------------------------------------------------------- selectors */
// Every view is a derivation of the one store. There are no Weekly or
// Monthly lists any more: 7-Day and 30-Day are automatic reports over daily
// tasks, and deadlines never enter a daily percentage — the selectors below
// simply do not include them, so the exclusion cannot be violated by a view.

/** Tasks ORIGINALLY created for this day. The honest historical log. */
export const dailyFor = (todos: Todo[], key: string): Todo[] =>
  todos.filter((t) => t.scope === "daily" && t.originDate === key);

/**
 * TRUE AUTO-ROLLOVER, zero duplication. A daily task from before today
 * carries into Today when it is still unfinished — or when it was finished
 * specifically today, so it stays visible, struck through, for the rest of
 * the day and never appears again tomorrow. `originDate` is never mutated,
 * so the badge always names the original day (12 Dec stays 12 Dec on the
 * 15th). Habits with autoRollover=false never carry. A nested task carries
 * intact: 3/4 · 75% arrives as 3/4 · 75%.
 */
export const rolledOverFor = (todos: Todo[], today: string): Todo[] =>
  todos.filter(
    (t) =>
      t.scope === "daily" &&
      t.originDate !== null &&
      t.originDate < today &&
      t.autoRollover !== false &&
      (!isDone(t) || t.completedDate === today),
  );

/**
 * Exactly what a date shows. Today: today's own tasks, then what carried
 * over. Past: only that day's own tasks. Future: only that day's own tasks —
 * rollover never pollutes a future date.
 */
export function visibleDaily(todos: Todo[], date: string, today: string): Todo[] {
  const own = dailyFor(todos, date);
  return date === today ? [...own, ...rolledOverFor(todos, today)] : own;
}

/**
 * A period's daily tasks, each counted ONCE. Days contribute what they show
 * (so today's carried-over task is in this week's report even if it began
 * last week), and ids de-duplicate it against its original day.
 */
export function periodDaily(todos: Todo[], days: string[], today: string): Todo[] {
  const seen = new Set<string>();
  return days
    // Future planned tasks never enter a stats denominator — the same rule
    // habit stats already use (elapsed days only). Rollover is untouched:
    // visibleDaily still shows a future day's own tasks when you open it.
    .filter((day) => day <= today)
    .flatMap((day) => visibleDaily(todos, day, today))
    .filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true)));
}

export const allDeadlines = (todos: Todo[]): Todo[] =>
  todos
    .filter((t) => t.scope === "deadline")
    .slice()
    .sort((a, b) => (a.endDate ?? "9999").localeCompare(b.endDate ?? "9999"));

/** Deadlines already running and not finished — the quiet line under Today. */
export const activeDeadlines = (todos: Todo[], today: string): Todo[] =>
  allDeadlines(todos).filter((t) => !isDone(t) && t.startDate !== null && t.startDate <= today);

/** What 7-Day % counts: that week's daily tasks, once each. No deadlines. */
export const weekTodos = (todos: Todo[], start: string, today: string): Todo[] =>
  periodDaily(todos, weekDays(start), today);

/** What 30-Day % counts: that month's daily tasks, once each. No deadlines. */
export function monthTodos(todos: Todo[], month: string, today: string): Todo[] {
  const days = Array.from({ length: daysInMonth(month) }, (_, i) => addDays(monthStart(month), i));
  return periodDaily(todos, days, today);
}

/** Consecutive days (ending today, or yesterday if today is still untouched) with something done. */
export function activeStreak(todos: Todo[], today: string): number {
  // One pass into a date set — never rescan the whole store per streak day.
  const progressDays = new Set<string>();
  for (const t of todos) {
    if (t.scope === "daily" && t.originDate !== null && progress(t) > 0) progressDays.add(t.originDate);
  }
  let cursor = progressDays.has(today) ? today : addDays(today, -1);
  let streak = 0;
  while (progressDays.has(cursor) && streak < 3650) {
    streak++;
    cursor = addDays(cursor, -1);
  }
  return streak;
}

/* -------------------------------------------------------------- countdown */

export interface Countdown {
  total: number;
  /** "342 days left of 365 total days" / "Starts in 12 days" / "3 days overdue" / "Ends today" */
  label: string;
  state: "upcoming" | "active" | "overdue" | "done";
  /** 0–1 of the time span elapsed. */
  elapsed: number;
}

export function countdown(todo: Todo, today: string): Countdown | null {
  if (!todo.startDate || !todo.endDate) return null;
  // Inclusive span: start and end are both days OF the deadline, so a
  // same-day deadline is 1 total day and the morning of the end date is
  // (total-1)/total elapsed — never already 100% gone. `left` stays the
  // plain calendar distance to the end date ("1 day left" = ends tomorrow,
  // "Ends today" = 0), matching countdownPill.
  const total = Math.max(1, diffDays(todo.startDate, todo.endDate) + 1);
  const left = diffDays(today, todo.endDate);
  const startsIn = diffDays(today, todo.startDate);
  const elapsed = Math.min(1, Math.max(0, diffDays(todo.startDate, today) / total));
  if (isDone(todo)) return { total, label: `Completed · ${total} total days`, state: "done", elapsed };
  if (startsIn > 0)
    return { total, label: `Starts in ${startsIn} ${startsIn === 1 ? "day" : "days"} · ${total} total days`, state: "upcoming", elapsed: 0 };
  if (left < 0)
    return { total, label: `${-left} ${left === -1 ? "day" : "days"} overdue · ${total} total days`, state: "overdue", elapsed: 1 };
  if (left === 0) return { total, label: `Ends today · ${total} total days`, state: "active", elapsed };
  return { total, label: `${left} ${left === 1 ? "day" : "days"} left of ${total} total days`, state: "active", elapsed };
}

/** The quiet badge on a collapsed deadline row: "23d left", "Ends today", "3d overdue". */
export function countdownPill(todo: Todo, today: string): { label: string; state: Countdown["state"] } | null {
  const cd = countdown(todo, today);
  if (!cd || !todo.startDate || !todo.endDate) return null;
  if (cd.state === "done") return { label: "Done", state: "done" };
  const left = diffDays(today, todo.endDate);
  if (cd.state === "upcoming") return { label: `In ${diffDays(today, todo.startDate)}d`, state: "upcoming" };
  if (left < 0) return { label: `${-left}d overdue`, state: "overdue" };
  if (left === 0) return { label: "Ends today", state: "active" };
  return { label: `${left}d left`, state: "active" };
}

let idCounter = 0;
export const newId = (): string => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // Old Android WebView fallback: time + monotonic counter + 64 random bits.
  const rand = typeof crypto !== "undefined" && crypto.getRandomValues
    ? [...crypto.getRandomValues(new Uint32Array(2))].map((n) => n.toString(36)).join("")
    : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  return `id-${Date.now().toString(36)}-${(++idCounter).toString(36)}-${rand}`;
};

/**
 * Strictly increasing ISO instant for schema-v2 `updatedAt`. Rapid-fire
 * tapping (5 prayers in 2s, several ticks inside one millisecond) still
 * gets a decidable order, so the server's revision guard can drop a late
 * older write instead of letting it overwrite a newer one.
 */
let lastStamp = 0;
export function nowIso(): string {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return new Date(lastStamp).toISOString();
}

/**
 * Bangla / mobile IME safety (Avro, Ridmik, Gboard): while a word is being
 * composed, Enter confirms the composition — it must never submit or close
 * the inline input. `keyCode 229` covers Android WebViews that report the
 * composition key without setting isComposing.
 */
export const isImeComposing = (e: { nativeEvent?: { isComposing?: boolean }; keyCode?: number }): boolean =>
  e.nativeEvent?.isComposing === true || e.keyCode === 229;

/** Milliseconds until the next Asia/Dhaka midnight (the day rollover turns on). */
export function msUntilDhakaMidnight(): number {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Dhaka", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date());
    const get = (t: string) => Number(parts.find((x) => x.type === t)?.value ?? 0);
    const elapsed = ((get("hour") % 24) * 3600 + get("minute") * 60 + get("second")) * 1000;
    return Math.max(1000, 86_400_000 - elapsed + 250);
  } catch {
    const d = new Date(); d.setHours(24, 0, 0, 250);
    return Math.max(1000, d.getTime() - Date.now());
  }
}
