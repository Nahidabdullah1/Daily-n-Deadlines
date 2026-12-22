// Storage & sync — the ONLY place that knows where data lives.
// Contracts (StorageAdapter / RemoteAdapter / SyncEngine / CloudSyncProvider)
// live in ./contracts.ts; packaging notes in /PACKAGING_NOTES.md.
//
// Focus has its OWN backend and its OWN localStorage key
// (focus-today-deadlines:v1 — the key name is kept across schema v2 so an
// existing offline mirror migrates in place, zero loss). The Connected Todo
// & Goal App's data and cache are never read or written from here.
//
// Speed + durability contract:
//   1. Every change lands in React state AND localStorage synchronously
//      (0ms feel), and its sync operation is written to a persistent
//      OUTBOX in the same tick.
//   2. The outbox drains to the backend debounced (500ms), non-blocking,
//      latest-write-wins per entity, with strictly increasing `updatedAt`
//      stamps so the server can drop a late older write.
//   3. visibilitychange(hidden) / pagehide / beforeunload flush at once.
//      Even if the network call is killed mid-close, the outbox on disk
//      replays on next launch BEFORE the backend state is read — closing
//      the app 100ms after a tick can never lose that tick.
//
// Standalone (Capacitor .apk / Tauri .exe / file://): no Muse endpoint is
// ever called; the local store is the whole truth and sync reports "synced".

import { api } from "../../api";
import { cleanStateNames, nowIso, type Habit, type Settings, type State, type Todo } from "../../lib";
import type { RemoteAdapter, StorageAdapter, SyncEngine, SyncStatus } from "./contracts";

export type { CloudSyncProvider, RemoteAdapter, StorageAdapter, SyncEngine, SyncStatus } from "./contracts";

const CACHE_KEY = "focus-today-deadlines:v1";
const OUTBOX_KEY = "focus-today-deadlines:outbox-v2";
export const SYNC_DEBOUNCE_MS = 500;
export const SCHEMA_VERSION = 2;

/** Capacitor / Tauri / plain file — there is no Muse backend to call. */
export function isStandaloneNative(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as Record<string, unknown>;
  const cap = w.Capacitor as { isNativePlatform?: () => boolean } | undefined;
  return Boolean(
    w.__TAURI__ || w.__TAURI_INTERNALS__ ||
    (cap && (typeof cap.isNativePlatform !== "function" || cap.isNativePlatform())) ||
    window.location.protocol === "file:" || window.location.protocol === "tauri:",
  );
}

/* ------------------------------------------------- storage write failures */
// A failed localStorage write (full / blocked / private mode) must never be
// silent: writers return boolean, set this flag, log, and notify a listener
// the UI can register for a notice. Existing callers that ignore the return
// value keep working unchanged.
const failedWriteSources = new Set<string>();
let storageErrorListener: ((message: string) => void) | null = null;
export const hasStorageWriteFailed = (): boolean => failedWriteSources.size > 0;
export function setStorageErrorListener(fn: ((message: string) => void) | null): void {
  storageErrorListener = fn;
}
function reportStorageFailure(what: string, err: unknown): false {
  failedWriteSources.add(what);
  const message = `Local storage write failed (${what}) — changes may not survive a restart.`;
  console.warn(message, err);
  try { storageErrorListener?.(message); } catch { /* a broken listener must not break saving */ }
  return false;
}
function reportStorageSuccess(what: string): true {
  failedWriteSources.delete(what);
  return true;
}

/* ------------------------------------------------------------ migration */
// Strict whitelist rebuild: every entity is reconstructed field by field
// with type coercion, so extra/garbage fields from an old backup, a hand-
// edited file, or a corrupt mirror can never reach the UI or a merge.
type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar 'YYYY-MM-DD' key, or null (2026-02-31 is not a day). */
const validDateKey = (v: unknown): string | null => {
  if (typeof v !== "string" || !DATE_KEY_RE.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
};
/** A parseable ISO timestamp string, or null. */
const validIso = (v: unknown): string | null =>
  typeof v === "string" && v !== "" && !Number.isNaN(Date.parse(v)) ? v : null;
/** Deterministic floor for a missing/corrupt stamp: loses every merge, never "now". */
const EPOCH_ISO = "1970-01-01T00:00:00.000Z";
const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);
const finiteOr = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;
export const MAX_SUBTASK_DEPTH = 32;

/**
 * Lossless v1 → v2 migration for any store that predates sync metadata
 * (offline mirror, old JSON backup): every valid todo, sub-task, habit and
 * log is kept; `updatedAt` backfills from `createdAt`, `deletedAt` starts
 * null. Duplicate ids keep the first copy; sub-task nesting is capped at
 * MAX_SUBTASK_DEPTH so a hostile/corrupt tree cannot overflow the stack.
 */
export function migrateState(raw: unknown): State | null {
  if (!isRec(raw)) return null;
  const p = raw;
  if (!Array.isArray(p.todos) || !isRec(p.settings)) return null;

  type RawSub = Todo["subtasks"][number];
  const cleanSubs = (list: unknown, depth: number, seen: Set<string>, parentCreatedAt: string): RawSub[] => {
    if (!Array.isArray(list) || depth > MAX_SUBTASK_DEPTH) return [];
    const out: RawSub[] = [];
    for (const item of list) {
      if (!isRec(item)) continue;
      const id = item.id;
      const title = item.title;
      if (typeof id !== "string" || id === "" || typeof title !== "string" || title.trim() === "") continue;
      if (validIso(item.deletedAt)) continue; // tombstoned: never reaches the UI
      if (seen.has(id)) continue; // duplicate id anywhere in this tree: first wins
      seen.add(id);
      const score = typeof item.state === "number" && Number.isFinite(item.state)
        ? Math.min(1, Math.max(0, item.state)) : undefined;
      out.push({
        id, title,
        description: strOrNull(item.description),
        completed: score !== undefined ? score >= 1 : item.completed === true,
        ...(score !== undefined ? { state: score } : {}),
        ...(cleanStateNames(item.stateNames) ? { stateNames: cleanStateNames(item.stateNames) } : {}),
        subtasks: cleanSubs(item.subtasks, depth + 1, seen, parentCreatedAt),
        updatedAt: validIso(item.updatedAt) ?? parentCreatedAt,
        deletedAt: null,
      });
    }
    return out;
  };

  const seenTodos = new Set<string>();
  const todos: Todo[] = [];
  (p.todos as unknown[]).forEach((item: unknown, index: number) => {
    if (!isRec(item)) return;
    const { id, title, scope } = item;
    if (typeof id !== "string" || id === "" || typeof title !== "string" || title.trim() === "") return;
    if (scope !== "daily" && scope !== "deadline") return;
    if (validIso(item.deletedAt)) return;
    if (seenTodos.has(id)) return;
    seenTodos.add(id);
    const createdAt = validIso(item.createdAt) ?? validIso(item.updatedAt) ?? EPOCH_ISO;
    const subtasks = cleanSubs(item.subtasks, 1, new Set<string>(), createdAt);
    const todoScore = typeof item.state === "number" && Number.isFinite(item.state)
      ? Math.min(1, Math.max(0, item.state)) : undefined;
    todos.push({
      id, scope, title,
      type: item.type === "nested" || item.type === "single"
        ? item.type
        : subtasks.length > 0 ? "nested" : "single",
      description: strOrNull(item.description),
      completed: todoScore !== undefined ? todoScore >= 1 : item.completed === true,
      ...(todoScore !== undefined ? { state: todoScore } : {}),
      ...(cleanStateNames(item.stateNames) ? { stateNames: cleanStateNames(item.stateNames) } : {}),
      subtasks,
      originDate: validDateKey(item.originDate),
      completedDate: validDateKey(item.completedDate),
      autoRollover: item.autoRollover !== false,
      startDate: validDateKey(item.startDate),
      endDate: validDateKey(item.endDate),
      isDemo: item.isDemo === true,
      sortOrder: finiteOr(item.sortOrder, index),
      createdAt,
      updatedAt: validIso(item.updatedAt) ?? createdAt,
      deletedAt: null,
    });
  });

  const seenHabits = new Set<string>();
  const habits: Habit[] = [];
  (Array.isArray(p.habits) ? p.habits : []).forEach((item: unknown, index: number) => {
    if (!isRec(item)) return;
    const { id, title } = item;
    const startDate = validDateKey(item.startDate);
    if (typeof id !== "string" || id === "" || typeof title !== "string" || title.trim() === "") return;
    if (!startDate || validIso(item.deletedAt) || seenHabits.has(id)) return;
    seenHabits.add(id);
    const createdAt = validIso(item.createdAt) ?? validIso(item.updatedAt) ?? EPOCH_ISO;
    const states = Array.isArray(item.states)
      ? item.states.filter((x: unknown) => typeof x === "string" && x.trim() !== "")
          .map((x: string) => x.trim().slice(0, 60)).slice(0, 12)
      : [];
    habits.push({
      id, title, startDate,
      ...(states.length ? { states } : {}),
      order: finiteOr(item.order, index),
      archived: item.archived === true,
      isDemo: item.isDemo === true,
      createdAt,
      updatedAt: validIso(item.updatedAt) ?? createdAt,
      deletedAt: null,
    });
  });

  const logs = isRec(p.habitLogs) ? p.habitLogs : {};
  // Null-prototype maps: a habit literally id'd "__proto__" must survive.
  const habitLogs: State["habitLogs"] = Object.create(null) as State["habitLogs"];
  for (const [date, byHabit] of Object.entries(logs)) {
    if (!validDateKey(date) || !isRec(byHabit)) continue;
    const day: Record<string, boolean | number> = Object.create(null) as Record<string, boolean | number>;
    for (const [id, done] of Object.entries(byHabit)) {
      if (done === true) day[id] = true;
      else if (typeof done === "number" && Number.isFinite(done)) day[id] = Math.min(1, Math.max(0, done));
    }
    if (Object.keys(day).length) habitLogs[date] = day;
  }

  type Tombstone = State["tombstones"][number];
  const tombByKey = new Map<string, Tombstone>();
  for (const item of Array.isArray(p.tombstones) ? p.tombstones : []) {
    if (!isRec(item)) continue;
    const { kind, id } = item;
    if (kind !== "todo" && kind !== "habit" && kind !== "habitLog") continue;
    if (typeof id !== "string" || id === "") continue;
    const deletedAt = validIso(item.deletedAt);
    if (!deletedAt) continue;
    const date = validDateKey(item.date);
    if (kind === "habitLog" && !date) continue;
    const tomb: Tombstone = {
      kind, id, date: kind === "habitLog" ? date : null,
      deletedAt, updatedAt: validIso(item.updatedAt) ?? deletedAt,
    };
    const key = `${kind}|${id}|${tomb.date ?? ""}`;
    const prev = tombByKey.get(key);
    if (!prev || tomb.deletedAt > prev.deletedAt) tombByKey.set(key, tomb);
  }

  const settings = p.settings as Rec;
  return {
    schemaVersion: SCHEMA_VERSION,
    todos, habits, habitLogs,
    tombstones: [...tombByKey.values()],
    settings: {
      ...(Array.isArray(settings.taskStates) ? {
        taskStates: settings.taskStates
          .filter((d: unknown) => isRec(d) && typeof d.name === "string" && d.name.trim() !== ""
            && typeof d.score === "number" && Number.isFinite(d.score) && d.score > 0 && d.score <= 1)
          .map((d: Rec) => ({ name: String(d.name).trim().slice(0, 60), score: Math.min(1, Math.max(0, d.score as number)) }))
          .sort((a: {score:number}, b: {score:number}) => a.score - b.score).slice(0, 12),
      } : {}),
      weekStart: typeof settings.weekStart === "number" && Number.isFinite(settings.weekStart)
        ? Math.min(6, Math.max(0, Math.trunc(settings.weekStart)))
        : 6,
      theme: settings.theme === "dark" ? "dark" : "light",
    },
  };
}

export const localStorageAdapter: StorageAdapter = {
  read(): State | null {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      return raw ? migrateState(JSON.parse(raw)) : null;
    } catch {
      return null; // corrupt mirror: the backend still has everything
    }
  },
  /** Synchronous by design — called in the same tick as the state change.
   *  Returns false (and reports via the storage-error hook) when the
   *  mirror could not be written; never fails silently. */
  write(state: State): boolean {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ ...state, schemaVersion: SCHEMA_VERSION }));
      return reportStorageSuccess("offline mirror");
    } catch (err) {
      return reportStorageFailure("offline mirror", err);
    }
  },
};
export const cache = localStorageAdapter;

/** Raw on-device store, for the ErrorBoundary's emergency backup. */
export const emergencyBackupJson = (): string => {
  try {
    return localStorage.getItem(CACHE_KEY) ?? JSON.stringify({ app: "focus-today-deadlines", schemaVersion: SCHEMA_VERSION, todos: [], habits: [], habitLogs: {} });
  } catch {
    return "{}";
  }
};

export const museDbAdapter: RemoteAdapter = {
  load: (todayKey) => api.loadState({ todayKey }),
  upsertTodo: async (todo) => { await api.upsertTodo({ todo }); },
  deleteTodo: async (id) => { await api.deleteTodo({ id }); },
  upsertHabit: async (habit) => { await api.upsertHabit({ habit }); },
  deleteHabit: async (id) => { await api.deleteHabit({ id }); },
  restoreHabit: async (habit, logs) => { await api.restoreHabit({ habit, logs }); },
  setHabitLog: async (date, habitId, done, updatedAt) => { await api.setHabitLog({ date, habitId, done, updatedAt }); },
  saveSettings: async (settings) => { await api.saveSettings({ settings }); },
  clearDemoData: async () => { await api.clearDemoData({}); },
  replaceAll: async (s) => { await api.replaceAll({ todos: s.todos, settings: s.settings, habits: s.habits, habitLogs: s.habitLogs }); },
};

/* ------------------------------------------------------------- the outbox */

type Op =
  | { kind: "upsert"; todo: Todo }
  | { kind: "delete"; id: string }
  | { kind: "upsertHabit"; habit: Habit }
  | { kind: "deleteHabit"; id: string }
  | { kind: "restoreHabit"; habit: Habit; logs: Record<string, boolean | number> }
  | { kind: "habitLog"; date: string; habitId: string; done: boolean | number; updatedAt: string };
interface Outbox { ops: Record<string, Op>; settings: Settings | null }

const opKey = (op: Op): string =>
  op.kind === "upsert" ? op.todo.id
  : op.kind === "delete" ? op.id
  : op.kind === "habitLog" ? `log:${op.date}:${op.habitId}`
  : `habit:${op.kind === "deleteHabit" ? op.id : op.habit.id}`;

/** Null-prototype ops map: an entity id of "__proto__" is a real key, not a setter. */
const emptyOps = (): Record<string, Op> => Object.create(null) as Record<string, Op>;

/** Shape-check one persisted op; unknown kinds / malformed payloads are dropped. */
function validateOp(raw: unknown): Op | null {
  if (!isRec(raw)) return null;
  switch (raw.kind) {
    case "upsert": {
      const clean = migrateState({ todos: [raw.todo], settings: {} });
      const todo = clean?.todos[0];
      return todo ? { kind: "upsert", todo } : null;
    }
    case "delete":
      return typeof raw.id === "string" && raw.id !== "" ? { kind: "delete", id: raw.id } : null;
    case "upsertHabit":
    case "restoreHabit": {
      const clean = migrateState({ todos: [], habits: [raw.habit], settings: {} });
      const habit = clean?.habits[0];
      if (!habit) return null;
      if (raw.kind === "upsertHabit") return { kind: "upsertHabit", habit };
      const logs: Record<string, boolean | number> = Object.create(null) as Record<string, boolean | number>;
      if (isRec(raw.logs)) {
        for (const [date, done] of Object.entries(raw.logs)) {
          if (validDateKey(date) && typeof done === "boolean") logs[date] = done;
        }
      }
      return { kind: "restoreHabit", habit, logs };
    }
    case "deleteHabit":
      return typeof raw.id === "string" && raw.id !== "" ? { kind: "deleteHabit", id: raw.id } : null;
    case "habitLog": {
      const date = validDateKey(raw.date);
      const updatedAt = validIso(raw.updatedAt);
      return date && typeof raw.habitId === "string" && raw.habitId !== ""
        && (typeof raw.done === "boolean" || (typeof raw.done === "number" && Number.isFinite(raw.done))) && updatedAt
        ? { kind: "habitLog", date, habitId: raw.habitId, done: raw.done, updatedAt }
        : null;
    }
    default:
      return null; // unknown kind from a newer/older build: ignore, never crash the queue
  }
}

function readOutbox(): Outbox {
  try {
    const raw = localStorage.getItem(OUTBOX_KEY);
    const p: unknown = raw ? JSON.parse(raw) : null;
    const ops = emptyOps();
    if (isRec(p) && isRec(p.ops)) {
      for (const stored of Object.values(p.ops)) {
        const op = validateOp(stored);
        // Recompute the key from the validated op — never trust the stored
        // key, and "__proto__" survives in the null-prototype map.
        if (op) ops[opKey(op)] = op;
      }
    }
    let settings: Settings | null = null;
    if (isRec(p) && isRec(p.settings)) {
      settings = {
        weekStart: typeof p.settings.weekStart === "number" && Number.isFinite(p.settings.weekStart)
          ? Math.min(6, Math.max(0, Math.trunc(p.settings.weekStart)))
          : 6,
        theme: p.settings.theme === "dark" ? "dark" : "light",
      };
    }
    return { ops, settings };
  } catch {
    return { ops: emptyOps(), settings: null };
  }
}
function writeOutbox(box: Outbox): boolean {
  try {
    if (Object.keys(box.ops).length === 0 && !box.settings) localStorage.removeItem(OUTBOX_KEY);
    else localStorage.setItem(OUTBOX_KEY, JSON.stringify(box));
    return reportStorageSuccess("sync outbox");
  } catch (err) {
    return reportStorageFailure("sync outbox", err);
  }
}
export const hasPendingSync = (): boolean => {
  const b = readOutbox();
  return Object.keys(b.ops).length > 0 || b.settings !== null;
};

async function applyOp(op: Op): Promise<void> {
  if (op.kind === "upsert") await museDbAdapter.upsertTodo(op.todo);
  else if (op.kind === "delete") await museDbAdapter.deleteTodo(op.id);
  else if (op.kind === "upsertHabit") await museDbAdapter.upsertHabit(op.habit);
  else if (op.kind === "deleteHabit") await museDbAdapter.deleteHabit(op.id);
  else if (op.kind === "restoreHabit") await museDbAdapter.restoreHabit(op.habit, op.logs);
  else await museDbAdapter.setHabitLog(op.date, op.habitId, op.done, op.updatedAt);
}

let draining: Promise<void> | null = null;
/** Ops proven poisonous (kept failing while siblings succeeded) and dropped. */
let deadLetterCount = 0;
export const outboxDeadLetterCount = (): number => deadLetterCount;
const opFailures = new Map<string, number>();
const DEAD_LETTER_AFTER = 3;

/**
 * Drain the persistent outbox once (shared lock — never two drains at once).
 * Per-op isolation: one failing op never blocks the rest of the queue.
 * A failure while NO op succeeded reads as offline — everything stays
 * queued for the next retry, nothing is dropped. A failure while siblings
 * succeeded is evidence against that op alone; after DEAD_LETTER_AFTER
 * such drains it is dead-lettered (counted above, logged) so a poison op
 * cannot wedge sync forever. Throws when failures remain queued, so the
 * caller can report "offline" honestly.
 */
export function drainOutbox(): Promise<void> {
  if (isStandaloneNative()) { writeOutbox({ ops: emptyOps(), settings: null }); return Promise.resolve(); }
  if (draining) return draining;
  draining = (async () => {
    try {
      const attempted = new Set<string>(); // key + payload already tried this drain
      let failuresRemain = 0;
      for (;;) {
        const box = readOutbox();
        const entries = Object.entries(box.ops)
          .filter(([key, op]) => !attempted.has(`${key}\n${JSON.stringify(op)}`));
        const settingsPending = box.settings !== null
          && !attempted.has(`settings\n${JSON.stringify(box.settings)}`);
        if (entries.length === 0 && !settingsPending) break;
        let successes = 0;
        const failed: { key: string; op: Op }[] = [];
        for (const [key, op] of entries) {
          attempted.add(`${key}\n${JSON.stringify(op)}`);
          try {
            await applyOp(op);
            successes++;
            opFailures.delete(key);
            // Remove only if a newer tap has not replaced this op meanwhile.
            const now = readOutbox();
            if (JSON.stringify(now.ops[key]) === JSON.stringify(op)) { delete now.ops[key]; writeOutbox(now); }
          } catch (err) {
            failed.push({ key, op });
            console.warn(`Outbox op failed (${op.kind} ${key}); continuing with the rest of the queue.`, err);
          }
        }
        if (settingsPending && box.settings) {
          attempted.add(`settings\n${JSON.stringify(box.settings)}`);
          try {
            await museDbAdapter.saveSettings(box.settings);
            successes++;
            const now = readOutbox();
            if (JSON.stringify(now.settings) === JSON.stringify(box.settings)) { now.settings = null; writeOutbox(now); }
          } catch (err) {
            console.warn("Outbox settings save failed; it stays queued.", err);
            failuresRemain++;
          }
        }
        if (failed.length > 0) {
          if (successes > 0) {
            // The network demonstrably works — these ops are the problem.
            for (const { key, op } of failed) {
              const count = (opFailures.get(key) ?? 0) + 1;
              if (count >= DEAD_LETTER_AFTER) {
                const now = readOutbox();
                if (JSON.stringify(now.ops[key]) === JSON.stringify(op)) {
                  delete now.ops[key];
                  writeOutbox(now);
                  deadLetterCount++;
                  console.warn(`Outbox op dead-lettered after ${count} failures (${op.kind} ${key}).`);
                }
                opFailures.delete(key);
              } else {
                opFailures.set(key, count);
                failuresRemain++;
              }
            }
          } else {
            failuresRemain += failed.length; // offline: keep everything, retry later
          }
        }
        if (successes === 0) break; // no progress: do not spin against a dead network
      }
      if (failuresRemain > 0) throw new Error(`outbox: ${failuresRemain} op(s) still queued`);
    } finally {
      draining = null;
    }
  })();
  return draining;
}

const emptyState = (): State => ({
  schemaVersion: SCHEMA_VERSION, todos: [], habits: [], habitLogs: {}, tombstones: [],
  settings: { weekStart: 6, theme: "light" },
});

/** Pending ticks replay first; backend next; offline, the mirror is real data. */
export async function loadState(todayKey: string): Promise<State> {
  if (isStandaloneNative()) return cache.read() ?? emptyState();
  if (hasPendingSync()) {
    try { await drainOutbox(); } catch { /* offline: keep the mirror, retry later */ }
    if (hasPendingSync()) {
      const cached = cache.read();
      if (cached) return cached; // never let a stale backend read hide a local tick
    }
  }
  try {
    const state = await museDbAdapter.load(todayKey);
    cache.write(state);
    return state;
  } catch (err) {
    const cached = cache.read();
    if (cached) return cached;
    throw err;
  }
}

/** Rare whole-store operations — immediate, not debounced; no-ops standalone. */
export const remote = {
  clearDemoData: async () => { if (!isStandaloneNative()) await museDbAdapter.clearDemoData(); return { ok: true }; },
  replaceAll: async (state: State) => {
    // Backend FIRST, outbox clear second: if the import fails, the queued
    // edits it would have superseded are still on disk, not silently lost.
    if (!isStandaloneNative()) await museDbAdapter.replaceAll(state);
    writeOutbox({ ops: emptyOps(), settings: null }); // an import supersedes queued edits
    return { ok: true };
  },
};

export class DebouncedSync implements SyncEngine {
  private timer: number | null = null;

  constructor(private onStatus: (status: SyncStatus) => void) {
    if (typeof window !== "undefined") {
      window.addEventListener("online", () => void this.flush());
      // Atomic flush points. State + outbox are already on disk
      // synchronously; these just push the network copy immediately.
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") void this.flush();
      });
      window.addEventListener("pagehide", () => void this.flush());
      window.addEventListener("beforeunload", () => void this.flush());
      if (hasPendingSync()) this.schedule();
    }
  }

  private enqueue(op: Op): void {
    if (isStandaloneNative()) { this.onStatus("synced"); return; }
    const box = readOutbox();
    box.ops[opKey(op)] = op; // latest write per entity wins, in tap order
    writeOutbox(box);
    this.schedule();
  }

  upsert(todo: Todo): void {
    // Preserve a caller/merge stamp: Drive-merged rows must keep the
    // updatedAt that won the merge, or every sync would look like an edit.
    this.enqueue({ kind: "upsert", todo: { ...todo, updatedAt: todo.updatedAt || nowIso(), deletedAt: null } });
  }
  remove(id: string): void {
    this.enqueue({ kind: "delete", id });
  }
  upsertHabit(habit: Habit): void {
    this.enqueue({ kind: "upsertHabit", habit: { ...habit, updatedAt: habit.updatedAt || nowIso(), deletedAt: null } });
  }
  removeHabit(id: string): void {
    this.enqueue({ kind: "deleteHabit", id });
  }
  restoreHabit(habit: Habit, logs: Record<string, boolean | number>): void {
    this.enqueue({ kind: "restoreHabit", habit: { ...habit, updatedAt: habit.updatedAt || nowIso(), deletedAt: null }, logs });
  }
  setHabitLog(date: string, habitId: string, done: boolean | number, stamp?: string): void {
    this.enqueue({ kind: "habitLog", date, habitId, done, updatedAt: stamp || nowIso() });
  }
  saveSettings(settings: Settings): void {
    if (isStandaloneNative()) { this.onStatus("synced"); return; }
    const box = readOutbox();
    box.settings = settings;
    writeOutbox(box);
    this.schedule();
  }

  private schedule(): void {
    this.onStatus("syncing");
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.flush(), SYNC_DEBOUNCE_MS);
  }

  async flush(): Promise<void> {
    if (this.timer !== null) { window.clearTimeout(this.timer); this.timer = null; }
    if (!hasPendingSync()) { this.onStatus("synced"); return; }
    try {
      await drainOutbox();
      this.onStatus(hasPendingSync() ? "syncing" : "synced");
      if (hasPendingSync()) this.schedule();
    } catch {
      this.onStatus("offline"); // queue stays on disk; next change/online retries
    }
  }
}
