// migrateState proof (client/src/lib/storage/index.ts) — run via `npm test`
// in packaging/. The migration is the trust boundary for old backups and
// hand-edited files, so most checks feed it malformed input. Plain asserts,
// exits non-zero on any failure. Generic fixture names only.

import { MAX_SUBTASK_DEPTH, SCHEMA_VERSION, migrateState } from "../../client/src/lib/storage/index.ts";
import type { State } from "../../client/src/lib.ts";

let failures = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`ok   ${name}`);
  else { failures++; console.log(`FAIL ${name}`, extra ?? ""); }
}

const T1 = "2026-12-22T01:00:00.000Z";
const T2 = "2026-12-22T02:00:00.000Z";
const EPOCH = "1970-01-01T00:00:00.000Z";
const base = (partial: Record<string, unknown>): Record<string, unknown> =>
  ({ todos: [], settings: {}, ...partial });
const migrated = (raw: unknown): State => {
  const s = migrateState(raw);
  if (!s) throw new Error("expected migrateState to accept input");
  return s;
};

/* ------------------------------------------------------- rejected wholesale */

for (const [name, raw] of [
  ["null", null], ["undefined", undefined], ["string", "state"],
  ["number", 42], ["array", []], ["empty object", {}],
  ["todos missing", { settings: {} }],
  ["settings missing", { todos: [] }],
  ["todos not an array", { todos: {}, settings: {} }],
  ["settings not a record", { todos: [], settings: [] }],
  ["settings null", { todos: [], settings: null }],
] as const) {
  check(`migrateState rejects ${name}`, migrateState(raw) === null);
}

check("minimal store migrates with defaults", (() => {
  const s = migrated(base({}));
  return s.schemaVersion === SCHEMA_VERSION && s.todos.length === 0 &&
    s.habits.length === 0 && s.tombstones.length === 0 &&
    Object.keys(s.habitLogs).length === 0 &&
    s.settings.weekStart === 6 && s.settings.theme === "light";
})());
check("schemaVersion is forced to current, input value ignored",
  migrated(base({ schemaVersion: 1 })).schemaVersion === SCHEMA_VERSION &&
  migrated(base({ schemaVersion: 99 })).schemaVersion === SCHEMA_VERSION);
check("habits/habitLogs/tombstones may be absent entirely",
  migrated(base({ habits: "nope", habitLogs: 7, tombstones: null })).habits.length === 0);

/* ------------------------------------------------------------ todo coercion */

{
  // A v1 todo: no sync metadata at all.
  const s = migrated(base({
    todos: [{
      id: "task-a", title: "Task A", scope: "daily", completed: true,
      originDate: "2026-12-22", createdAt: T1,
    }],
  }));
  const t = s.todos[0]!;
  check("v1 todo backfills updatedAt from createdAt, deletedAt null",
    t.updatedAt === T1 && t.deletedAt === null && t.createdAt === T1);
  check("v1 todo defaults: autoRollover on, type single, sortOrder = index",
    t.autoRollover === true && t.type === "single" && t.sortOrder === 0 &&
    t.description === null && t.completedDate === null && t.isDemo === false);
}
{
  const s = migrated(base({
    todos: [{ id: "task-a", title: "Task A", scope: "daily" }],
  }));
  check("missing stamps fall back to epoch, never to now",
    s.todos[0]?.createdAt === EPOCH && s.todos[0]?.updatedAt === EPOCH);
}
{
  const s = migrated(base({
    todos: [{
      id: "task-a", title: "Task A", scope: "deadline", type: "bogus",
      completed: "yes", description: 42, autoRollover: false, isDemo: "yes",
      originDate: "2026-02-31", completedDate: "22-12-2026",
      startDate: "2026-12-19", endDate: "2026-12-28",
      sortOrder: Number.NaN, createdAt: "not-a-date", updatedAt: T2,
      unexpectedField: "must not survive",
    }],
  }));
  const t = s.todos[0]!;
  check("wrong-typed fields coerce to safe defaults",
    t.completed === false && t.description === null && t.isDemo === false &&
    t.autoRollover === false && t.sortOrder === 0);
  check("impossible/misformatted date keys become null, valid ones keep",
    t.originDate === null && t.completedDate === null &&
    t.startDate === "2026-12-19" && t.endDate === "2026-12-28");
  check("createdAt falls back to updatedAt when unparseable",
    t.createdAt === T2 && t.updatedAt === T2);
  check("unknown fields are stripped (whitelist rebuild)",
    !("unexpectedField" in t));
  check("bogus type re-derived from sub-tasks", t.type === "single");
}
check("type nested derived when sub-tasks exist, explicit type kept", (() => {
  const s = migrated(base({
    todos: [
      { id: "a", title: "A", scope: "daily",
        subtasks: [{ id: "s1", title: "S1" }] },
      { id: "b", title: "B", scope: "daily", type: "nested", subtasks: [] },
    ],
  }));
  return s.todos[0]?.type === "nested" && s.todos[1]?.type === "nested";
})());
check("sortOrder keeps finite values, index otherwise", (() => {
  const s = migrated(base({
    todos: [
      { id: "a", title: "A", scope: "daily", sortOrder: 5 },
      { id: "b", title: "B", scope: "daily", sortOrder: "3" },
      { id: "c", title: "C", scope: "daily", sortOrder: Number.POSITIVE_INFINITY },
    ],
  }));
  return s.todos.map((t) => t.sortOrder).join(",") === "5,1,2";
})());

/* ------------------------------------------------------------- todo dropping */

{
  const s = migrated(base({
    todos: [
      { id: "keep", title: "Keep", scope: "daily" },
      { id: "keep", title: "Duplicate loses", scope: "daily" },
      { id: "", title: "No id", scope: "daily" },
      { id: "blank", title: "   ", scope: "daily" },
      { id: "bad-scope", title: "Bad scope", scope: "weekly" },
      { id: "tombstoned", title: "Gone", scope: "daily", deletedAt: T2 },
      { id: "bad-tombstone", title: "Stays", scope: "daily", deletedAt: "garbage" },
      "not-a-record", null, 42, [],
    ],
  }));
  check("duplicate/blank/bad-scope/tombstoned/non-record todos dropped, first wins",
    JSON.stringify(s.todos.map((t) => t.id)) ===
    JSON.stringify(["keep", "bad-tombstone"]) &&
    s.todos[0]?.title === "Keep", s.todos.map((t) => t.id));
  check("unparseable deletedAt does not delete, and is nulled",
    s.todos[1]?.deletedAt === null);
}

/* ---------------------------------------------------------------- sub-tasks */

{
  const s = migrated(base({
    todos: [{
      id: "task-a", title: "Task A", scope: "daily", createdAt: T1,
      subtasks: [
        { id: "s1", title: "S1", completed: true, subtasks: [
          { id: "s1a", title: "S1a" },
          { id: "s1", title: "Duplicate id in another branch" },
          { id: "gone", title: "Gone", deletedAt: T2 },
        ] },
        { id: "s2", title: "S2", subtasks: "not-an-array" },
        { id: "", title: "No id" },
        { title: "No id field" },
        null,
      ],
    }],
  }));
  const subs = s.todos[0]?.subtasks ?? [];
  check("sub-tasks: duplicates/tombstoned/id-less dropped at any depth",
    JSON.stringify(subs.map((x) => x.id)) === JSON.stringify(["s1", "s2"]) &&
    JSON.stringify(subs[0]?.subtasks.map((x) => x.id)) === JSON.stringify(["s1a"]));
  check("sub-task defaults: completed strict, stamp from parent, deletedAt null",
    subs[0]?.completed === true && subs[0]?.subtasks[0]?.completed === false &&
    subs[0]?.updatedAt === T1 && subs[0]?.deletedAt === null &&
    subs[1]?.subtasks.length === 0);
}
{
  // A hostile/corrupt tree deeper than the cap is truncated, not recursed.
  let node: Record<string, unknown> = { id: "leaf", title: "Leaf" };
  for (let i = 0; i < MAX_SUBTASK_DEPTH + 8; i++) {
    node = { id: `n${i}`, title: `N${i}`, subtasks: [node] };
  }
  const s = migrated(base({
    todos: [{ id: "deep", title: "Deep", scope: "daily", subtasks: [node] }],
  }));
  let depth = 0;
  let cursor = s.todos[0]?.subtasks[0];
  while (cursor) { depth++; cursor = cursor.subtasks[0]; }
  check(`sub-task nesting capped at MAX_SUBTASK_DEPTH (${MAX_SUBTASK_DEPTH})`,
    depth === MAX_SUBTASK_DEPTH, depth);
}

/* ------------------------------------------------------------------- habits */

{
  const s = migrated(base({
    habits: [
      { id: "habit-a", title: "Habit A", startDate: "2026-12-22", createdAt: T1 },
      { id: "habit-a", title: "Duplicate loses", startDate: "2026-12-22" },
      { id: "no-start", title: "No start" },
      { id: "bad-start", title: "Bad start", startDate: "2026-13-01" },
      { id: "gone", title: "Gone", startDate: "2026-12-22", deletedAt: T2 },
      { id: "archived", title: "Archived", startDate: "2026-12-01",
        archived: true, order: 7, updatedAt: T2 },
      "junk",
    ],
  }));
  check("habits: duplicate/no-start/bad-start/tombstoned dropped",
    JSON.stringify(s.habits.map((h) => h.id)) ===
    JSON.stringify(["habit-a", "archived"]), s.habits.map((h) => h.id));
  check("habit defaults and coercion",
    s.habits[0]?.order === 0 && s.habits[0]?.archived === false &&
    s.habits[0]?.updatedAt === T1 && s.habits[0]?.deletedAt === null &&
    s.habits[1]?.archived === true && s.habits[1]?.order === 7 &&
    s.habits[1]?.createdAt === T2);
}

/* --------------------------------------------------------------- habit logs */

{
  const s = migrated(base({
    habitLogs: {
      "2026-12-22": { "habit-a": true, "habit-b": false, "habit-c": "yes", "habit-d": 1 },
      "2026-12-21": { "habit-a": false },
      "not-a-date": { "habit-a": true },
      "2026-02-31": { "habit-a": true },
      "2026-12-20": "not-a-record",
    },
  }));
  check("habitLogs keep true + numeric scores on real dates only",
    JSON.stringify(Object.keys(s.habitLogs)) === JSON.stringify(["2026-12-22"]) &&
    JSON.stringify(Object.keys(s.habitLogs["2026-12-22"] ?? {})) ===
    JSON.stringify(["habit-a", "habit-d"]) &&
    s.habitLogs["2026-12-22"]?.["habit-d"] === 1, s.habitLogs);
  check("habitLogs maps are null-prototype",
    Object.getPrototypeOf(s.habitLogs) === null &&
    Object.getPrototypeOf(s.habitLogs["2026-12-22"]) === null);
}
{
  // A habit literally id'd "__proto__" must survive as data, not pollute.
  const raw = JSON.parse(
    '{"todos":[],"settings":{},"habitLogs":{"2026-12-22":{"__proto__":true}}}',
  ) as unknown;
  const s = migrated(raw);
  check("__proto__ habit id survives as an own key, no pollution",
    s.habitLogs["2026-12-22"]?.["__proto__"] === true &&
    ({} as Record<string, unknown>)["polluted"] === undefined);
}

/* --------------------------------------------------------------- tombstones */

{
  const s = migrated(base({
    tombstones: [
      { kind: "todo", id: "task-a", date: "2026-12-22", deletedAt: T1 },
      { kind: "todo", id: "task-a", deletedAt: T2 },
      { kind: "habit", id: "habit-a", deletedAt: T1, updatedAt: T2 },
      { kind: "habitLog", id: "habit-a", date: "2026-12-22", deletedAt: T1 },
      { kind: "habitLog", id: "habit-b", deletedAt: T1 },
      { kind: "bogus", id: "x", deletedAt: T1 },
      { kind: "todo", id: "", deletedAt: T1 },
      { kind: "todo", id: "task-b", deletedAt: "garbage" },
      "junk",
    ],
  }));
  const byKind = (k: string) => s.tombstones.filter((t) => t.kind === k);
  check("tombstones dedupe by kind+id+date, latest deletedAt wins",
    byKind("todo").length === 1 && byKind("todo")[0]?.deletedAt === T2);
  check("todo/habit tombstone date forced null, updatedAt falls back",
    byKind("todo")[0]?.date === null && byKind("todo")[0]?.updatedAt === T2 &&
    byKind("habit")[0]?.updatedAt === T2);
  check("habitLog tombstone needs a date; bogus kinds/ids/stamps dropped",
    byKind("habitLog").length === 1 &&
    byKind("habitLog")[0]?.date === "2026-12-22" &&
    s.tombstones.length === 3, s.tombstones);
}

/* ----------------------------------------------------------------- settings */

check("settings weekStart clamps and truncates", (() => {
  const ws = (v: unknown) => migrated(base({ settings: { weekStart: v } })).settings.weekStart;
  return ws(9) === 6 && ws(-3) === 0 && ws(2.9) === 2 && ws(0) === 0 && ws(6) === 6;
})());
check("settings weekStart wrong type/NaN defaults to 6", (() => {
  const ws = (v: unknown) => migrated(base({ settings: { weekStart: v } })).settings.weekStart;
  return ws("1") === 6 && ws(Number.NaN) === 6 && ws(undefined) === 6;
})());
check("settings theme: dark kept, anything else light", (() => {
  const th = (v: unknown) => migrated(base({ settings: { theme: v } })).settings.theme;
  return th("dark") === "dark" && th("blue") === "light" && th(undefined) === "light";
})());

/* -------------------------------------------------------------- round-trip */

{
  const once = migrated(base({
    todos: [{
      id: "task-a", title: "Task A", scope: "daily", createdAt: T1,
      subtasks: [{ id: "s1", title: "S1", completed: true }],
    }],
    habits: [{ id: "habit-a", title: "Habit A", startDate: "2026-12-22", createdAt: T1 }],
    habitLogs: { "2026-12-22": { "habit-a": true } },
    tombstones: [{ kind: "todo", id: "old-task", deletedAt: T1 }],
    settings: { weekStart: 1, theme: "dark" },
  }));
  const twice = migrated(JSON.parse(JSON.stringify(once)) as unknown);
  check("migrateState is idempotent over a JSON round-trip",
    JSON.stringify(twice) === JSON.stringify(once));
}


/* ---------------------------------------------------------- multi-state */

{
  const s = migrated(base({
    todos: [{ id: "t", scope: "daily", title: "T", state: 0.5, completed: false,
      stateNames: { "0.5": "অর্ধেক", "9": "bad", "0.25": "" },
      subtasks: [{ id: "s1", title: "S", state: 0.25, completed: false, stateNames: { "0.25": "খসড়া" }, subtasks: [] },
                 { id: "s2", title: "S2", state: 9, completed: true, subtasks: [] }] }],
    habits: [{ id: "h", title: "H", startDate: "2026-12-22",
      states: ["পড়ি নাই", "কাজা", "জামাত", "", 42] }],
    habitLogs: { "2026-12-22": { h: 0, x: 2 } },
    settings: { weekStart: 6, theme: "light",
      taskStates: [{ name: "Tried", score: 0.5 }, { name: "Bad", score: 3 }] },
  }));
  check("migration keeps clamped task/subtask scores",
    s.todos[0]?.state === 0.5 && s.todos[0]?.subtasks[0]?.state === 0.25 &&
    s.todos[0]?.subtasks[1]?.state === 1 && s.todos[0]?.subtasks[1]?.completed === true);
  check("migration keeps habit states, drops garbage entries",
    JSON.stringify(s.habits[0]?.states) === JSON.stringify(["পড়ি নাই", "কাজা", "জামাত"]));
  check("migration keeps explicit 0 log, clamps scores",
    s.habitLogs["2026-12-22"]?.h === 0 && s.habitLogs["2026-12-22"]?.x === 1);
  check("migration keeps per-task stateNames, drops garbage entries",
    JSON.stringify(s.todos[0]?.stateNames) === JSON.stringify({ "0.5": "অর্ধেক" }) &&
    JSON.stringify(s.todos[0]?.subtasks[0]?.stateNames) === JSON.stringify({ "0.25": "খসড়া" }));
  check("migration keeps valid taskStates only",
    JSON.stringify(s.settings.taskStates) === JSON.stringify([{ name: "Tried", score: 0.5 }]));
}

console.log(failures === 0 ? "\nAll storage checks passed." : `\n${failures} storage check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
