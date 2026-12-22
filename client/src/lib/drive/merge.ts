// Google Drive sync — the pure merge. No fetch, no React, no storage:
// given the local store and the Drive document, produce the one store both
// devices should converge on. Tested in packaging/tests/merge.test.ts.
//
// Rules (schema v2, unchanged):
//   * Per entity id, the higher `updatedAt` wins the fields. Equal stamps
//     break ties on canonical content, so merge(A,B) === merge(B,A).
//   * A tombstone whose `deletedAt` is newer than the entity deletes it;
//     a live entity newer than its tombstone (Undo) revives it.
//   * Sub-tasks merge recursively inside their todo, so ticking video 3 on
//     the phone and video 9 on the laptop keeps both ticks. A deleted
//     sub-task leaves a tombstone in the registry below, so the other
//     device cannot resurrect it.
//   * Habit ticks merge per (date, habitId) by their stamp; an untick is a
//     stamped `done:false`, never just an absence.
//   * Settings are last-write-wins by their own stamp.
//   * Nothing is ever dropped for being absent on one side: absence means
//     "not seen yet", only a tombstone means "deleted". That is what makes
//     first connect safe — an empty phone adopts, never wipes.
//   * Stamps compare by Date.parse, never lexicographically. An invalid
//     stamp never wins; a stamp >5 min in the future is clamped to now,
//     so a skewed clock cannot win forever.
//   * Tombstones and habit stamps (done:true AND done:false alike) prune
//     after 180 days.
//   * The remote document is untrusted input (anyone the file is shared
//     with can edit it): sanitizeDriveDoc strict-validates and rebuilds
//     it field by field before anything merges. Malformed => null =>
//     sync pauses, nothing is overwritten.

import { cleanStateNames, isDone, syncSubFlags, type Habit, type State, type SubTask, type Todo } from "../../lib.ts";

export type Tombstone = State["tombstones"][number];

export interface SubtaskTombstone {
  todoId: string;
  id: string;
  deletedAt: string;
}

export interface HabitLogStamp {
  done: boolean;
  /** Multi-state score 0..1; null = absent that day. Absent on legacy
   *  stamps: done:true reads as 1, done:false as absent. An explicit 0
   *  is the lowest state (পড়ি নাই) — recorded, not absent. */
  score?: number | null;
  updatedAt: string;
}
export const stampScore = (s: HabitLogStamp): number | null =>
  s.score !== undefined ? (s.score === null ? null : Math.min(1, Math.max(0, s.score)))
  : s.done ? 1 : null;

/** Everything that travels, besides the store itself. */
export interface SyncRegistries {
  subtaskTombstones: SubtaskTombstone[];
  /** key: `${date}|${habitId}` */
  habitLogStamps: Record<string, HabitLogStamp>;
  settingsUpdatedAt: string;
}

export const emptyRegistries = (): SyncRegistries => ({
  subtaskTombstones: [],
  habitLogStamps: Object.create(null) as Record<string, HabitLogStamp>,
  settingsUpdatedAt: "",
});

/** The visible Drive file: Focus/focus-data.json. Human- and agent-readable
 *  on purpose — copy its link, share it with a specific account, and an AI
 *  with Drive access can read/edit this exact document. */
export interface DriveDoc {
  app: "focus-today-deadlines";
  kind: "focus-drive-sync";
  schemaVersion: 2;
  updatedAt: string;
  deviceId: string;
  state: State;
  subtaskTombstones: SubtaskTombstone[];
  habitLogStamps: Record<string, HabitLogStamp>;
  settingsUpdatedAt: string;
}

/* ------------------------------------------------------------ stamp math */

const PRUNE_MS = 180 * 86_400_000;
const FUTURE_SKEW_MS = 5 * 60_000;
const MAX_DEPTH = 32;
const MAX_NODES = 200_000;
const MAX_ARRAY = 20_000;
const MAX_STRING = 1_000_000;

const STAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A well-formed ISO timestamp string ("" is the legacy "unstamped"). */
export function isValidStamp(s: unknown): s is string {
  return typeof s === "string" && STAMP_RE.test(s) && !Number.isNaN(Date.parse(s));
}

const isDateKey = (s: unknown): s is string =>
  typeof s === "string" && DATE_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/** Stamp -> epoch ms for comparison. Invalid/empty => -Infinity (never
 *  wins); far-future => clamped to now (skewed clock wins at most once). */
function stampMs(stamp: string | null | undefined, now: number): number {
  if (!stamp || !isValidStamp(stamp)) return Number.NEGATIVE_INFINITY;
  const t = Date.parse(stamp);
  return t > now + FUTURE_SKEW_MS ? now : t;
}

/** Within the prune window. Invalid stamps are NOT fresh (they used to be
 *  kept forever — a malformed stamp must not become immortal). */
const fresh = (stamp: string, now: number): boolean => {
  const t = stampMs(stamp, now);
  return t !== Number.NEGATIVE_INFINITY && now - t < PRUNE_MS;
};

/** Canonical JSON: object keys sorted, so content comparison and the
 *  change-detection key are identical from either merge direction. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`).join(",")}}`;
}

/** Deterministic winner among versions of one entity: newest stamp, then
 *  canonical content. Same winner whichever side each version came from. */
function pickWinner<T extends { updatedAt?: string | null }>(versions: T[], now: number): T {
  let best = versions[0] as T;
  let bestMs = stampMs(best.updatedAt, now);
  let bestKey: string | null = null;
  for (let i = 1; i < versions.length; i++) {
    const v = versions[i] as T;
    const ms = stampMs(v.updatedAt, now);
    if (ms > bestMs) {
      best = v; bestMs = ms; bestKey = null;
    } else if (ms === bestMs) {
      bestKey ??= stableStringify(best);
      const key = stableStringify(v);
      if (key > bestKey) { best = v; bestKey = key; }
    }
  }
  return best;
}

/* ------------------------------------------------- remote doc validation */
/* Strict sanitize: rebuild whitelisted fields only, reject dangerous keys
 * anywhere, cap depth/size, validate every stamp and field type. Returns
 * null on anything malformed — the caller pauses sync, never overwrites. */

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown, max = MAX_STRING): v is string =>
  typeof v === "string" && v.length <= max;
const isId = (v: unknown): v is string => isStr(v, 200) && v.length > 0 && !v.includes("|");
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const nullProto = <T,>(): Record<string, T> => Object.create(null) as Record<string, T>;

/** Walk the raw value once: reject dangerous keys, cap depth and nodes. */
function scanRaw(raw: unknown): boolean {
  let nodes = 0;
  const stack: { v: unknown; depth: number }[] = [{ v: raw, depth: 0 }];
  while (stack.length > 0) {
    const { v, depth } = stack.pop() as { v: unknown; depth: number };
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) return false;
    if (Array.isArray(v)) {
      if (v.length > MAX_ARRAY) return false;
      for (const item of v) stack.push({ v: item, depth: depth + 1 });
    } else if (isRecord(v)) {
      for (const k of Object.keys(v)) {
        if (DANGEROUS_KEYS.has(k)) return false;
        stack.push({ v: v[k], depth: depth + 1 });
      }
    } else if (typeof v === "string" && v.length > MAX_STRING) {
      return false;
    }
  }
  return true;
}

/** Clamp a far-future stamp to now so it cannot win every future merge. */
const clampStamp = (stamp: string, now: number): string =>
  Date.parse(stamp) > now + FUTURE_SKEW_MS ? new Date(now).toISOString() : stamp;

function sanitizeSubtask(raw: unknown, now: number, depth: number): SubTask | null {
  if (!isRecord(raw) || depth > MAX_DEPTH) return null;
  if (!isId(raw.id) || !isStr(raw.title, 10_000) || !isBool(raw.completed)) return null;
  if (!(raw.description === null || raw.description === undefined || isStr(raw.description))) return null;
  if (!isValidStamp(raw.updatedAt)) return null;
  if (!(raw.deletedAt === null || raw.deletedAt === undefined || isValidStamp(raw.deletedAt))) return null;
  if (!(raw.state === undefined || (isNum(raw.state) && raw.state >= 0 && raw.state <= 1))) return null;
  if (!Array.isArray(raw.subtasks) || raw.subtasks.length > MAX_ARRAY) return null;
  const subtasks: SubTask[] = [];
  for (const kid of raw.subtasks) {
    const s = sanitizeSubtask(kid, now, depth + 1);
    if (!s) return null;
    subtasks.push(s);
  }
  return {
    id: raw.id,
    title: raw.title,
    description: (raw.description as string | null | undefined) ?? null,
    completed: raw.state !== undefined ? (raw.state as number) >= 1 : raw.completed,
    ...(raw.state !== undefined ? { state: raw.state as number } : {}),
    ...(cleanStateNames(raw.stateNames) ? { stateNames: cleanStateNames(raw.stateNames) } : {}),
    subtasks,
    updatedAt: clampStamp(raw.updatedAt, now),
    deletedAt: raw.deletedAt ? clampStamp(raw.deletedAt as string, now) : null,
  } as SubTask;
}

function sanitizeTodo(raw: unknown, now: number): Todo | null {
  if (!isRecord(raw)) return null;
  if (!isId(raw.id) || !isStr(raw.title, 10_000) || !isBool(raw.completed)) return null;
  if (raw.scope !== "daily" && raw.scope !== "deadline") return null;
  if (raw.type !== "single" && raw.type !== "nested") return null;
  if (!(raw.description === null || raw.description === undefined || isStr(raw.description))) return null;
  for (const k of ["originDate", "completedDate", "startDate", "endDate"] as const)
    if (!(raw[k] === null || raw[k] === undefined || isDateKey(raw[k]))) return null;
  if (!isBool(raw.autoRollover) || !isBool(raw.isDemo) || !isNum(raw.sortOrder)) return null;
  if (!isValidStamp(raw.createdAt) || !isValidStamp(raw.updatedAt)) return null;
  if (!(raw.deletedAt === null || raw.deletedAt === undefined || isValidStamp(raw.deletedAt))) return null;
  if (!(raw.state === undefined || (isNum(raw.state) && raw.state >= 0 && raw.state <= 1))) return null;
  if (!Array.isArray(raw.subtasks) || raw.subtasks.length > MAX_ARRAY) return null;
  const subtasks: SubTask[] = [];
  for (const kid of raw.subtasks) {
    const s = sanitizeSubtask(kid, now, 1);
    if (!s) return null;
    subtasks.push(s);
  }
  return {
    id: raw.id,
    scope: raw.scope,
    type: subtasks.length > 0 ? "nested" : "single",
    title: raw.title,
    description: (raw.description as string | null | undefined) ?? null,
    completed: raw.state !== undefined ? (raw.state as number) >= 1 : raw.completed,
    ...(raw.state !== undefined ? { state: raw.state as number } : {}),
    ...(cleanStateNames(raw.stateNames) ? { stateNames: cleanStateNames(raw.stateNames) } : {}),
    subtasks,
    originDate: (raw.originDate as string | null | undefined) ?? null,
    completedDate: (raw.completedDate as string | null | undefined) ?? null,
    autoRollover: raw.autoRollover,
    startDate: (raw.startDate as string | null | undefined) ?? null,
    endDate: (raw.endDate as string | null | undefined) ?? null,
    isDemo: raw.isDemo,
    sortOrder: raw.sortOrder,
    createdAt: clampStamp(raw.createdAt, now),
    updatedAt: clampStamp(raw.updatedAt, now),
    deletedAt: raw.deletedAt ? clampStamp(raw.deletedAt as string, now) : null,
  } as Todo;
}

function sanitizeHabit(raw: unknown, now: number): Habit | null {
  if (!isRecord(raw)) return null;
  if (!isId(raw.id) || !isStr(raw.title, 10_000) || !isNum(raw.order)) return null;
  if (!isDateKey(raw.startDate) || !isBool(raw.archived) || !isBool(raw.isDemo)) return null;
  if (!isValidStamp(raw.createdAt) || !isValidStamp(raw.updatedAt)) return null;
  if (!(raw.deletedAt === null || raw.deletedAt === undefined || isValidStamp(raw.deletedAt))) return null;
  if (!(raw.states === undefined || (Array.isArray(raw.states) && raw.states.length <= 12
    && raw.states.every((x) => isStr(x, 60) && x.trim() !== "")))) return null;
  return {
    id: raw.id,
    title: raw.title,
    ...(Array.isArray(raw.states) && raw.states.length ? { states: raw.states.map((x: string) => x.trim()) } : {}),
    order: raw.order,
    startDate: raw.startDate,
    archived: raw.archived,
    isDemo: raw.isDemo,
    createdAt: clampStamp(raw.createdAt, now),
    updatedAt: clampStamp(raw.updatedAt, now),
    deletedAt: raw.deletedAt ? clampStamp(raw.deletedAt as string, now) : null,
  } as Habit;
}

function sanitizeTombstone(raw: unknown, now: number): Tombstone | null {
  if (!isRecord(raw)) return null;
  if (raw.kind !== "todo" && raw.kind !== "habit" && raw.kind !== "habitLog") return null;
  if (!isId(raw.id)) return null;
  if (!(raw.date === null || raw.date === undefined || isDateKey(raw.date))) return null;
  if (!isValidStamp(raw.deletedAt) || !isValidStamp(raw.updatedAt)) return null;
  return {
    kind: raw.kind,
    id: raw.id,
    date: (raw.date as string | null | undefined) ?? null,
    deletedAt: clampStamp(raw.deletedAt, now),
    updatedAt: clampStamp(raw.updatedAt, now),
  } as Tombstone;
}

export function sanitizeRegistries(raw: unknown, now: number = Date.now()): SyncRegistries | null {
  if (!isRecord(raw)) return null;
  if (!Array.isArray(raw.subtaskTombstones) || raw.subtaskTombstones.length > MAX_ARRAY) return null;
  const subtaskTombstones: SubtaskTombstone[] = [];
  for (const t of raw.subtaskTombstones) {
    if (!isRecord(t) || !isId(t.todoId) || !isId(t.id) || !isValidStamp(t.deletedAt)) return null;
    subtaskTombstones.push({ todoId: t.todoId, id: t.id, deletedAt: clampStamp(t.deletedAt, now) });
  }
  if (!isRecord(raw.habitLogStamps)) return null;
  const habitLogStamps = nullProto<HabitLogStamp>();
  for (const [key, s] of Object.entries(raw.habitLogStamps)) {
    const [date, habitId, ...rest] = key.split("|");
    if (rest.length > 0 || !isDateKey(date) || !isId(habitId)) return null;
    if (!isRecord(s) || !isBool(s.done)) return null;
    if (!(s.score === undefined || s.score === null || (isNum(s.score) && s.score >= 0 && s.score <= 1))) return null;
    if (!(s.updatedAt === "" || isValidStamp(s.updatedAt))) return null;
    habitLogStamps[key] = {
      done: s.done,
      ...(s.score !== undefined ? { score: s.score as number | null } : {}),
      updatedAt: s.updatedAt === "" ? "" : clampStamp(s.updatedAt as string, now),
    };
  }
  if (!(raw.settingsUpdatedAt === "" || raw.settingsUpdatedAt === undefined || isValidStamp(raw.settingsUpdatedAt)))
    return null;
  return {
    subtaskTombstones,
    habitLogStamps,
    settingsUpdatedAt:
      raw.settingsUpdatedAt && raw.settingsUpdatedAt !== ""
        ? clampStamp(raw.settingsUpdatedAt as string, now)
        : "",
  };
}

/** Strict-validate + rebuild a downloaded document. Null = malformed. */
export function sanitizeDriveDoc(raw: unknown, now: number = Date.now()): DriveDoc | null {
  if (!isRecord(raw) || !scanRaw(raw)) return null;
  if (raw.app !== "focus-today-deadlines" || raw.kind !== "focus-drive-sync") return null;
  if (raw.schemaVersion !== 2 || !isValidStamp(raw.updatedAt) || !isId(raw.deviceId)) return null;
  const s = raw.state;
  if (!isRecord(s) || s.schemaVersion !== 2) return null;
  if (!Array.isArray(s.todos) || s.todos.length > MAX_ARRAY) return null;
  if (!Array.isArray(s.habits) || s.habits.length > MAX_ARRAY) return null;
  if (!Array.isArray(s.tombstones) || s.tombstones.length > MAX_ARRAY) return null;
  if (!isRecord(s.habitLogs) || !isRecord(s.settings)) return null;
  // Settings whitelist: only these two fields, only these values.
  const { weekStart, theme, taskStates } = s.settings;
  if (!Number.isInteger(weekStart) || (weekStart as number) < 0 || (weekStart as number) > 6) return null;
  if (theme !== "light" && theme !== "dark") return null;
  if (!(taskStates === undefined || (Array.isArray(taskStates) && taskStates.length <= 12
    && taskStates.every((d) => isRecord(d) && isStr(d.name, 60) && d.name.trim() !== ""
      && isNum(d.score) && d.score > 0 && d.score <= 1)))) return null;

  const todos: Todo[] = [];
  for (const t of s.todos) {
    const v = sanitizeTodo(t, now);
    if (!v) return null;
    todos.push(v);
  }
  const habits: Habit[] = [];
  for (const h of s.habits) {
    const v = sanitizeHabit(h, now);
    if (!v) return null;
    habits.push(v);
  }
  const tombstones: Tombstone[] = [];
  for (const t of s.tombstones) {
    const v = sanitizeTombstone(t, now);
    if (!v) return null;
    tombstones.push(v);
  }
  const habitLogs: State["habitLogs"] = nullProto();
  for (const [date, byHabit] of Object.entries(s.habitLogs)) {
    if (!isDateKey(date) || !isRecord(byHabit)) return null;
    const inner = nullProto<boolean | number>();
    for (const [habitId, done] of Object.entries(byHabit)) {
      if (!isId(habitId) || !(isBool(done) || (isNum(done) && done >= 0 && done <= 1))) return null;
      inner[habitId] = done;
    }
    habitLogs[date] = inner;
  }
  const reg = sanitizeRegistries(
    {
      subtaskTombstones: raw.subtaskTombstones,
      habitLogStamps: raw.habitLogStamps,
      settingsUpdatedAt: raw.settingsUpdatedAt,
    },
    now,
  );
  if (!reg) return null;
  return {
    app: "focus-today-deadlines",
    kind: "focus-drive-sync",
    schemaVersion: 2,
    updatedAt: clampStamp(raw.updatedAt, now),
    deviceId: raw.deviceId,
    state: {
      schemaVersion: 2,
      todos,
      habits,
      habitLogs,
      tombstones,
      settings: {
        weekStart: weekStart as number, theme,
        ...(Array.isArray(taskStates) && taskStates.length
          ? { taskStates: taskStates.map((d) => ({ name: (d as {name:string}).name.trim(), score: (d as {score:number}).score })) }
          : {}),
      },
    } as State,
    subtaskTombstones: reg.subtaskTombstones,
    habitLogStamps: reg.habitLogStamps,
    settingsUpdatedAt: reg.settingsUpdatedAt,
  };
}

export function isDriveDoc(raw: unknown): raw is DriveDoc {
  return sanitizeDriveDoc(raw) !== null;
}

/* ------------------------------------------------------------------ merge */

function mergeTombstones(a: Tombstone[], b: Tombstone[], now: number): Map<string, Tombstone> {
  const map = new Map<string, Tombstone>();
  for (const t of [...a, ...b]) {
    if (!t || typeof t.id !== "string" || !fresh(t.deletedAt ?? "", now)) continue;
    const key = `${t.kind}|${t.date ?? ""}|${t.id}`;
    const prev = map.get(key);
    if (!prev) { map.set(key, t); continue; }
    const ms = stampMs(t.deletedAt, now);
    const prevMs = stampMs(prev.deletedAt, now);
    if (ms > prevMs || (ms === prevMs && stableStringify(t) > stableStringify(prev))) map.set(key, t);
  }
  return map;
}

const maxSubStamp = (nodes: SubTask[], now: number): string => {
  let best = "";
  let bestMs = Number.NEGATIVE_INFINITY;
  const walk = (list: SubTask[], depth: number) => {
    if (depth > MAX_DEPTH) return;
    for (const n of list) {
      const ms = stampMs(n.updatedAt, now);
      if (ms > bestMs) { bestMs = ms; best = n.updatedAt ?? ""; }
      walk(n.subtasks ?? [], depth + 1);
    }
  };
  walk(nodes, 0);
  return best;
};

/**
 * Merge every version's sub-task list (duplicates fold, not just two).
 * Order: the winning parent's order first, then leftover ids sorted —
 * identical from either merge direction.
 */
function mergeSubLists(
  lists: SubTask[][],
  todoId: string,
  subTombs: Map<string, SubtaskTombstone>,
  now: number,
  preferredOrder: string[],
  depth = 0,
): SubTask[] {
  if (depth > MAX_DEPTH) return [];
  const byId = new Map<string, SubTask[]>();
  for (const list of lists)
    for (const n of list ?? []) {
      if (!n || typeof n.id !== "string") continue;
      const versions = byId.get(n.id);
      if (versions) versions.push(n);
      else byId.set(n.id, [n]);
    }
  const order: string[] = [];
  for (const id of preferredOrder) if (byId.has(id) && !order.includes(id)) order.push(id);
  for (const id of [...byId.keys()].sort()) if (!order.includes(id)) order.push(id);

  const out: SubTask[] = [];
  for (const id of order) {
    const versions = byId.get(id) ?? [];
    const winner = pickWinner(versions, now);
    const winnerMs = stampMs(winner.updatedAt, now);
    const deletedMs = Math.max(
      stampMs(winner.deletedAt, now),
      stampMs(subTombs.get(`${todoId}|${id}`)?.deletedAt, now),
    );
    if (deletedMs > winnerMs) continue; // deleted on purpose
    const kids = mergeSubLists(
      versions.map((v) => v.subtasks ?? []),
      todoId,
      subTombs,
      now,
      (winner.subtasks ?? []).map((k: SubTask) => k.id),
      depth + 1,
    );
    const kidStamp = maxSubStamp(kids, now);
    out.push({
      ...winner,
      deletedAt: null,
      subtasks: kids,
      updatedAt:
        stampMs(kidStamp, now) > winnerMs ? kidStamp : (winner.updatedAt ?? ""),
    });
  }
  return syncSubFlags(out);
}

function mergeTodos(
  local: Todo[],
  remote: Todo[],
  tombs: Map<string, Tombstone>,
  subTombs: Map<string, SubtaskTombstone>,
  now: number,
): Todo[] {
  const byId = new Map<string, Todo[]>();
  for (const t of [...local, ...remote]) {
    if (!t || typeof t.id !== "string") continue;
    const list = byId.get(t.id);
    if (list) list.push(t);
    else byId.set(t.id, [t]);
  }
  const out: Todo[] = [];
  for (const [id, versions] of byId) {
    const winner = pickWinner(versions, now);
    const winnerMs = stampMs(winner.updatedAt, now);
    const tomb = tombs.get(`todo||${id}`);
    if (tomb && stampMs(tomb.deletedAt, now) > winnerMs) continue;
    if (stampMs(winner.deletedAt, now) > winnerMs) continue;
    const subtasks = mergeSubLists(
      versions.map((v) => v.subtasks ?? []),
      id,
      subTombs,
      now,
      (winner.subtasks ?? []).map((k: SubTask) => k.id),
    );
    const merged: Todo = {
      ...winner,
      subtasks,
      deletedAt: null,
      type: subtasks.length > 0 ? "nested" : "single",
    };
    const done = subtasks.length > 0 ? isDone(merged) : winner.completed;
    merged.completed = done;
    if (done) {
      // completedDate must be set when completion arrives via merge:
      // earliest date any version recorded, else the winning stamp's day,
      // else today.
      const dates = versions
        .map((v) => v.completedDate)
        .filter((d): d is string => isDateKey(d))
        .sort();
      const subStamp = maxSubStamp(subtasks, now);
      const stampDay = [winner.updatedAt ?? "", subStamp]
        .filter((s) => isValidStamp(s))
        .sort((x, y) => stampMs(y, now) - stampMs(x, now))[0]
        ?.slice(0, 10);
      merged.completedDate = dates[0] ?? stampDay ?? new Date(now).toISOString().slice(0, 10);
    } else {
      merged.completedDate = null;
    }
    const subStamp = maxSubStamp(subtasks, now);
    if (stampMs(subStamp, now) > winnerMs) merged.updatedAt = subStamp;
    out.push(merged);
  }
  return out.sort(
    (x, y) =>
      x.sortOrder - y.sortOrder ||
      String(x.createdAt).localeCompare(String(y.createdAt)) ||
      x.id.localeCompare(y.id),
  );
}

function mergeHabits(local: Habit[], remote: Habit[], tombs: Map<string, Tombstone>, now: number): Habit[] {
  const byId = new Map<string, Habit[]>();
  for (const h of [...local, ...remote]) {
    if (!h || typeof h.id !== "string") continue;
    const list = byId.get(h.id);
    if (list) list.push(h);
    else byId.set(h.id, [h]);
  }
  const out: Habit[] = [];
  for (const [id, versions] of byId) {
    const winner = pickWinner(versions, now);
    const winnerMs = stampMs(winner.updatedAt, now);
    const tomb = tombs.get(`habit||${id}`);
    if (tomb && stampMs(tomb.deletedAt, now) > winnerMs) continue;
    if (stampMs(winner.deletedAt, now) > winnerMs) continue;
    out.push({ ...winner, deletedAt: null });
  }
  return out.sort(
    (x, y) =>
      x.order - y.order ||
      String(x.createdAt).localeCompare(String(y.createdAt)) ||
      x.id.localeCompare(y.id),
  );
}

export interface MergedStore {
  state: State;
  registries: SyncRegistries;
}

/**
 * Merge local with the Drive document. `remote === null` means no file yet
 * (first connect): the local store is the result, unchanged in content.
 * The remote doc must already have passed sanitizeDriveDoc (engine does).
 */
export function mergeStores(
  local: State,
  localReg: SyncRegistries,
  remote: DriveDoc | null,
  now: number = Date.now(),
): MergedStore {
  const remoteState: State = remote?.state ?? {
    schemaVersion: 2, todos: [], habits: [], habitLogs: {}, tombstones: [],
    settings: local.settings,
  };
  const remoteReg: SyncRegistries = {
    subtaskTombstones: remote?.subtaskTombstones ?? [],
    habitLogStamps: remote?.habitLogStamps ?? {},
    settingsUpdatedAt: remote?.settingsUpdatedAt ?? "",
  };

  const tombs = mergeTombstones(local.tombstones ?? [], remoteState.tombstones ?? [], now);

  const subTombs = new Map<string, SubtaskTombstone>();
  for (const t of [...(localReg.subtaskTombstones ?? []), ...remoteReg.subtaskTombstones]) {
    if (!t || typeof t.todoId !== "string" || typeof t.id !== "string" || !fresh(t.deletedAt, now)) continue;
    const key = `${t.todoId}|${t.id}`;
    const prev = subTombs.get(key);
    if (!prev) { subTombs.set(key, t); continue; }
    const ms = stampMs(t.deletedAt, now);
    const prevMs = stampMs(prev.deletedAt, now);
    if (ms > prevMs || (ms === prevMs && stableStringify(t) > stableStringify(prev))) subTombs.set(key, t);
  }

  const todos = mergeTodos(local.todos ?? [], remoteState.todos ?? [], tombs, subTombs, now);
  const habits = mergeHabits(local.habits ?? [], remoteState.habits ?? [], tombs, now);

  // Habit ticks: union of stamps; unstamped live ticks count as very old,
  // so a stamped untick from the other device still wins over them, while
  // any tick made by this version of the app carries its real stamp.
  const stamps = nullProto<HabitLogStamp>();
  const offer = (key: string, stamp: HabitLogStamp) => {
    if (!stamp || typeof stamp.done !== "boolean") return;
    if (stamp.updatedAt !== "" && !isValidStamp(stamp.updatedAt)) return; // invalid stamp rejected
    const prev = stamps[key];
    if (!prev) { stamps[key] = stamp; return; }
    const ms = stampMs(stamp.updatedAt, now);
    const prevMs = stampMs(prev.updatedAt, now);
    // Equal stamps: content tiebreak (higher score wins), same both ways.
    const sc = stampScore(stamp) ?? -1;
    const prevSc = stampScore(prev) ?? -1;
    if (ms > prevMs || (ms === prevMs && sc > prevSc)) stamps[key] = stamp;
  };
  for (const [key, s] of Object.entries(localReg.habitLogStamps ?? {})) offer(key, s);
  for (const [key, s] of Object.entries(remoteReg.habitLogStamps)) offer(key, s);
  for (const state of [local, remoteState]) {
    for (const [date, byHabit] of Object.entries(state.habitLogs ?? {})) {
      if (!isRecord(byHabit)) continue;
      for (const [habitId, done] of Object.entries(byHabit)) {
        if (done === true)
          offer(`${date}|${habitId}`, { done: true, score: 1, updatedAt: "" }); // unstamped: never borrow a stamp, or it would tie-beat a stamped untick
        else if (typeof done === "number" && Number.isFinite(done)) {
          const score = Math.min(1, Math.max(0, done));
          offer(`${date}|${habitId}`, { done: score > 0, score, updatedAt: "" });
        }
      }
    }
    for (const t of state.tombstones ?? [])
      if (t.kind === "habitLog" && t.date)
        offer(`${t.date}|${t.id}`, { done: false, score: null, updatedAt: t.deletedAt ?? "" });
  }
  // Prune symmetry: a stamped tick and a stamped untick expire by the same
  // 180-day rule. Only legacy unstamped ticks (age unknown) are kept.
  const habitLogs: State["habitLogs"] = nullProto();
  const keptStamps = nullProto<HabitLogStamp>();
  for (const key of Object.keys(stamps).sort()) {
    const s = stamps[key] as HabitLogStamp;
    const stamped = s.updatedAt !== "";
    if (stamped && !fresh(s.updatedAt, now)) continue;
    const [date = "", habitId = ""] = key.split("|");
    // Store the clamped stamp, not the raw one: a skewed far-future clock
    // must not keep winning as "now" in every later merge.
    keptStamps[key] = stamped ? { ...s, updatedAt: clampStamp(s.updatedAt, now) } : s;
    const score = stampScore(s);
    // Full score keeps the legacy `true` shape; partials stay numeric.
    if (score !== null) (habitLogs[date] ??= nullProto<boolean | number>())[habitId] = score >= 1 ? true : score;
  }

  // Tombstones that lost to a newer live entity are dropped; the rest travel.
  const liveTodoIds = new Set(todos.map((t) => t.id));
  const liveHabitIds = new Set(habits.map((h) => h.id));
  const tombstones: Tombstone[] = [];
  for (const t of tombs.values()) {
    if (t.kind === "todo" && liveTodoIds.has(t.id)) continue;
    if (t.kind === "habit" && liveHabitIds.has(t.id)) continue;
    if (t.kind === "habitLog") continue; // regenerated from stamps below
    tombstones.push(t);
  }
  for (const [key, s] of Object.entries(keptStamps)) {
    if (stampScore(s) !== null || s.updatedAt === "") continue;
    const [date = "", habitId = ""] = key.split("|");
    tombstones.push({ kind: "habitLog", id: habitId, date, deletedAt: s.updatedAt, updatedAt: s.updatedAt });
  }
  tombstones.sort((x, y) =>
    `${x.kind}|${x.date ?? ""}|${x.id}`.localeCompare(`${y.kind}|${y.date ?? ""}|${y.id}`));

  const localSettingsMs = stampMs(localReg.settingsUpdatedAt, now);
  const remoteSettingsMs = stampMs(remoteReg.settingsUpdatedAt, now);
  const settingsFromRemote =
    remote !== null &&
    (remoteSettingsMs > localSettingsMs ||
      // Tie (including both unstamped/legacy): deterministic content
      // tiebreak, so merging A→B and B→A pick the same settings.
      (remoteSettingsMs === localSettingsMs &&
        stableStringify(remoteState.settings) > stableStringify(local.settings)));
  return {
    state: {
      schemaVersion: 2,
      todos,
      habits,
      habitLogs,
      tombstones,
      settings: settingsFromRemote ? remoteState.settings : local.settings,
    },
    registries: {
      subtaskTombstones: [...subTombs.values()].sort((x, y) =>
        `${x.todoId}|${x.id}`.localeCompare(`${y.todoId}|${y.id}`)),
      habitLogStamps: keptStamps,
      settingsUpdatedAt: settingsFromRemote ? remoteReg.settingsUpdatedAt : localReg.settingsUpdatedAt,
    },
  };
}

/** Canonical content for "did anything actually change?" — ignores the
 *  doc's own updatedAt/deviceId so a no-op sync never rewrites the file. */
export function docContentKey(doc: DriveDoc): string {
  return stableStringify({
    state: doc.state,
    subtaskTombstones: doc.subtaskTombstones,
    habitLogStamps: doc.habitLogStamps,
    settingsUpdatedAt: doc.settingsUpdatedAt,
  });
}

export function buildDoc(merged: MergedStore, deviceId: string, updatedAt: string): DriveDoc {
  return {
    app: "focus-today-deadlines",
    kind: "focus-drive-sync",
    schemaVersion: 2,
    updatedAt,
    deviceId,
    state: merged.state,
    subtaskTombstones: merged.registries.subtaskTombstones,
    habitLogStamps: merged.registries.habitLogStamps,
    settingsUpdatedAt: merged.registries.settingsUpdatedAt,
  };
}
