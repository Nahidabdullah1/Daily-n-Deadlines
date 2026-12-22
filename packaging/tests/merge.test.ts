// Drive merge proof — run via `npm test` (or `npm run test:merge`) in
// packaging/. No test framework: plain asserts, exits non-zero on failure.

import {
  buildDoc, emptyRegistries, isDriveDoc, mergeStores, sanitizeDriveDoc,
  stableStringify, type SyncRegistries,
} from "../../client/src/lib/drive/merge.ts";
import type { Habit, State, SubTask, Todo } from "../../client/src/lib.ts";

let failures = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`ok   ${name}`);
  else { failures++; console.log(`FAIL ${name}`, extra ?? ""); }
}

const T1 = "2026-12-22T01:00:00.000Z";
const T2 = "2026-12-22T02:00:00.000Z";
const T3 = "2026-12-22T03:00:00.000Z";
const NOW = Date.parse("2026-12-22T04:00:00.000Z");

const sub = (id: string, completed: boolean, updatedAt = T1, subtasks: SubTask[] = []): SubTask =>
  ({ id, title: id, description: null, completed, subtasks, updatedAt, deletedAt: null });

const todo = (id: string, updatedAt: string, subtasks: SubTask[] = [], title = id): Todo => ({
  id, scope: "daily", type: subtasks.length ? "nested" : "single", title,
  description: null, completed: false, subtasks, originDate: "2026-12-22",
  completedDate: null, autoRollover: true, startDate: null, endDate: null,
  isDemo: false, sortOrder: 1, createdAt: T1, updatedAt, deletedAt: null,
});

const habit = (id: string, updatedAt = T1): Habit => ({
  id, title: id, order: 0, startDate: "2026-12-22", archived: false,
  isDemo: false, createdAt: T1, updatedAt, deletedAt: null,
});

const state = (partial: Partial<State>): State => ({
  schemaVersion: 2, todos: [], habits: [], habitLogs: {}, tombstones: [],
  settings: { weekStart: 6, theme: "light" }, ...partial,
});
const docOf = (s: State, reg: SyncRegistries = emptyRegistries()) =>
  buildDoc({ state: s, registries: reg }, "device-x", T3);

// 1. First connect, empty phone + full Drive: adopt, never wipe.
{
  const remote = docOf(state({ todos: [todo("gis", T1)], habits: [habit("fajr")] }));
  const merged = mergeStores(state({}), emptyRegistries(), remote, NOW);
  check("empty local adopts remote", merged.state.todos.length === 1 && merged.state.habits.length === 1);
}
// 2. First connect, full local + no file: local unchanged.
{
  const merged = mergeStores(state({ todos: [todo("a", T1)] }), emptyRegistries(), null, NOW);
  check("no remote keeps local", merged.state.todos.length === 1);
}
// 3. Newer edit wins; older device does not clobber.
{
  const local = state({ todos: [todo("a", T2, [], "new title")] });
  const remote = docOf(state({ todos: [todo("a", T1, [], "old title")] }));
  const merged = mergeStores(local, emptyRegistries(), remote, NOW);
  check("newer updatedAt wins", merged.state.todos[0]?.title === "new title");
}
// 4. Concurrent sub-task ticks on both devices both survive.
{
  const local = state({ todos: [todo("gis", T2, [sub("v1", true, T2), sub("v2", false, T1)])] });
  const remote = docOf(state({ todos: [todo("gis", T3, [sub("v1", false, T1), sub("v2", true, T3)])] }));
  const merged = mergeStores(local, emptyRegistries(), remote, NOW);
  const subs = merged.state.todos[0]?.subtasks ?? [];
  check("both video ticks survive", subs.every((s: SubTask) => s.completed), subs);
  check("parent auto-completed", merged.state.todos[0]?.completed === true);
}
// 5. Deleted todo (tombstone newer) stays deleted; Undo (newer live) revives.
{
  const local = state({
    tombstones: [{ kind: "todo", id: "a", date: null, deletedAt: T2, updatedAt: T2 }],
  });
  const remote = docOf(state({ todos: [todo("a", T1)] }));
  check("tombstone deletes", mergeStores(local, emptyRegistries(), remote, NOW).state.todos.length === 0);
  const undone = state({ todos: [todo("a", T3)] });
  const remoteTomb = docOf(state({
    tombstones: [{ kind: "todo", id: "a", date: null, deletedAt: T2, updatedAt: T2 }],
  }));
  check("undo revives", mergeStores(undone, emptyRegistries(), remoteTomb, NOW).state.todos.length === 1);
}
// 6. Deleted sub-task does not resurrect from the other device.
{
  const local = state({ todos: [todo("gis", T2, [sub("v1", false)])] });
  const reg: SyncRegistries = {
    ...emptyRegistries(),
    subtaskTombstones: [{ todoId: "gis", id: "v2", deletedAt: T2 }],
  };
  const remote = docOf(state({ todos: [todo("gis", T1, [sub("v1", false), sub("v2", false)])] }));
  const merged = mergeStores(local, reg, remote, NOW);
  check("subtask tombstone honoured", merged.state.todos[0]?.subtasks.length === 1);
}
// 7. Habit untick (stamped) beats older tick; newer tick beats untick.
{
  const local = state({ habits: [habit("fajr")] });
  const reg: SyncRegistries = {
    ...emptyRegistries(),
    habitLogStamps: { "2026-12-22|fajr": { done: false, updatedAt: T2 } },
  };
  const remote = docOf(state({
    habits: [habit("fajr")], habitLogs: { "2026-12-22": { fajr: true } },
  }));
  const merged = mergeStores(local, reg, remote, NOW);
  check("stamped untick wins", !merged.state.habitLogs["2026-12-22"]?.fajr);
  const reg2: SyncRegistries = {
    ...emptyRegistries(),
    habitLogStamps: { "2026-12-22|fajr": { done: true, updatedAt: T3 } },
  };
  const merged2 = mergeStores(
    state({ habits: [habit("fajr")], habitLogs: { "2026-12-22": { fajr: true } } }),
    reg2, remote, NOW,
  );
  check("newer tick wins", merged2.state.habitLogs["2026-12-22"]?.fajr === true);
}
// 8. Settings last-write-wins by stamp.
{
  const local = state({ settings: { weekStart: 6, theme: "dark" } });
  const reg: SyncRegistries = { ...emptyRegistries(), settingsUpdatedAt: T1 };
  const remote = docOf(
    state({ settings: { weekStart: 1, theme: "light" } }),
    { ...emptyRegistries(), settingsUpdatedAt: T2 },
  );
  const merged = mergeStores(local, reg, remote, NOW);
  check("newer settings win", merged.state.settings.weekStart === 1 && merged.state.settings.theme === "light");
}
// 9. Union: different tasks created offline on each device both arrive.
{
  const local = state({ todos: [todo("phone-task", T2)] });
  const remote = docOf(state({ todos: [todo("laptop-task", T2)] }));
  const merged = mergeStores(local, emptyRegistries(), remote, NOW);
  check("offline union", merged.state.todos.length === 2);
}
// 10. Idempotent: merging the merged result with itself changes nothing.
{
  const local = state({ todos: [todo("a", T2, [sub("v1", true, T2)])], habits: [habit("fajr")] });
  const remote = docOf(state({ todos: [todo("b", T1)] }));
  const once = mergeStores(local, emptyRegistries(), remote, NOW);
  const twice = mergeStores(once.state, once.registries, buildDoc(once, "d", T3), NOW);
  check("idempotent", JSON.stringify(once.state) === JSON.stringify(twice.state));
}


// 11. Commutativity + tiebreak: equal stamps, different content — the same
// winner from both directions, for todos, habits, settings, habit stamps.
{
  const a = state({
    todos: [todo("x", T2, [sub("v1", true, T2), sub("v2", false, T1)], "alpha")],
    habits: [{ ...habit("fajr", T2), title: "Fajr A" }],
    settings: { weekStart: 6, theme: "dark" },
    habitLogs: { "2026-12-22": { fajr: true } },
  });
  const b = state({
    todos: [todo("x", T2, [sub("v2", true, T2), sub("v1", false, T1)], "beta")],
    habits: [{ ...habit("fajr", T2), title: "Fajr B" }],
    settings: { weekStart: 1, theme: "light" },
    habitLogs: {},
  });
  const regA: SyncRegistries = {
    ...emptyRegistries(), settingsUpdatedAt: T2,
    habitLogStamps: { "2026-12-22|fajr": { done: true, updatedAt: T2 } },
  };
  const regB: SyncRegistries = {
    ...emptyRegistries(), settingsUpdatedAt: T2,
    habitLogStamps: { "2026-12-22|fajr": { done: false, updatedAt: T2 } },
  };
  const ab = mergeStores(a, regA, docOf(b, regB), NOW);
  const ba = mergeStores(b, regB, docOf(a, regA), NOW);
  check("merge is commutative on ties",
    stableStringify(ab.state) === stableStringify(ba.state) &&
    stableStringify(ab.registries) === stableStringify(ba.registries),
    { ab: ab.state, ba: ba.state });
  check("tie winner is content-based, not side-based",
    ab.state.todos[0]?.title === ba.state.todos[0]?.title);
}

// 12. Malformed remote docs are rejected whole (sync pauses, no overwrite):
// proto pollution, bad settings, bad stamps, wrong types, excess depth.
{
  const good = docOf(state({ todos: [todo("a", T1)], habits: [habit("fajr")] }));
  check("well-formed doc passes sanitize", sanitizeDriveDoc(good, NOW) !== null);
  const asJson = (v: unknown) => JSON.parse(JSON.stringify(v)) as Record<string, unknown>;

  const proto = asJson(good);
  (proto.state as Record<string, unknown>).habitLogs =
    JSON.parse('{"2026-12-22":{"__proto__":{"polluted":true}}}');
  check("__proto__ key rejected", sanitizeDriveDoc(proto, NOW) === null);
  check("no prototype pollution", ({} as Record<string, unknown>).polluted === undefined);

  const ctor = asJson(good);
  ((ctor.state as Record<string, unknown>).todos as Record<string, unknown>[])[0] =
    JSON.parse('{"id":"a","constructor":{"x":1}}');
  check("constructor key rejected", sanitizeDriveDoc(ctor, NOW) === null);

  const badSettings = asJson(good);
  (badSettings.state as Record<string, unknown>).settings = { weekStart: 9, theme: "light" };
  check("weekStart out of range rejected", !isDriveDoc(badSettings));
  const badTheme = asJson(good);
  (badTheme.state as Record<string, unknown>).settings = { weekStart: 6, theme: "blue" };
  check("unknown theme rejected", sanitizeDriveDoc(badTheme, NOW) === null);

  const badStamp = asJson(good);
  ((badStamp.state as Record<string, unknown>).todos as Record<string, unknown>[])[0]!.updatedAt = "yesterday-ish";
  check("invalid stamp rejected", sanitizeDriveDoc(badStamp, NOW) === null);

  const badType = asJson(good);
  ((badType.state as Record<string, unknown>).todos as Record<string, unknown>[])[0]!.completed = "yes";
  check("wrong field type rejected", sanitizeDriveDoc(badType, NOW) === null);

  const badLogs = asJson(good);
  (badLogs.state as Record<string, unknown>).habitLogs = [];
  check("habitLogs array rejected", sanitizeDriveDoc(badLogs, NOW) === null);

  const badReg = asJson(good);
  badReg.habitLogStamps = { "2026-12-22|fajr": { done: "true", updatedAt: T1 } };
  check("malformed registry rejected", sanitizeDriveDoc(badReg, NOW) === null);

  // Nesting deeper than the cap (32) is rejected, not recursed into.
  let deep: SubTask = sub("leaf", false);
  for (let i = 0; i < 40; i++) deep = sub(`n${i}`, false, T1, [deep]);
  const deepDoc = docOf(state({ todos: [todo("d", T1, [deep])] }));
  check("excess nesting depth rejected", sanitizeDriveDoc(asJson(deepDoc), NOW) === null);

  const clean = sanitizeDriveDoc(asJson(docOf(state({
    habitLogs: { "2026-12-22": { fajr: true } },
  }))), NOW);
  check("sanitized habitLogs are null-prototype",
    clean !== null && Object.getPrototypeOf(clean.state.habitLogs) === null &&
    Object.getPrototypeOf(clean.habitLogStamps) === null);
}

// 13. Future stamp is clamped: a year-2999 clock cannot win forever; it
// ties with a genuine "now" edit and the content tiebreak decides.
{
  const local = state({ todos: [todo("a", "2026-12-22T04:00:00.000Z", [], "zzz local")] });
  const remote = docOf(state({ todos: [todo("a", "2999-01-01T00:00:00.000Z", [], "aaa future")] }));
  const merged = mergeStores(local, emptyRegistries(), remote, NOW);
  check("future stamp clamped to now (tiebreak decides)",
    merged.state.todos[0]?.title === "zzz local", merged.state.todos[0]);
  const sanitized = sanitizeDriveDoc(JSON.parse(JSON.stringify(remote)), NOW);
  check("sanitize clamps future stamp",
    sanitized !== null && Date.parse(sanitized.state.todos[0]!.updatedAt) <= NOW);
}

// 14. Prune symmetry: stamped done:true and done:false expire by the same
// 180-day rule; a 100-day-old stamp of either kind survives.
{
  const old = "2026-01-01T00:00:00.000Z"; // >180 days before NOW
  const recent = "2026-09-13T04:00:00.000Z"; // 100 days before NOW
  const local = state({
    habits: [habit("fajr"), habit("isha")],
    habitLogs: { "2026-01-01": { fajr: true }, "2026-09-13": { isha: true } },
  });
  const reg: SyncRegistries = {
    ...emptyRegistries(),
    habitLogStamps: {
      "2026-01-01|fajr": { done: true, updatedAt: old },
      "2026-01-01|isha": { done: false, updatedAt: old },
      "2026-09-13|isha": { done: true, updatedAt: recent },
      "2026-09-13|fajr": { done: false, updatedAt: recent },
    },
  };
  const merged = mergeStores(local, reg, null, NOW);
  check("old done:true stamp pruned like done:false",
    !("2026-01-01|fajr" in merged.registries.habitLogStamps) &&
    !("2026-01-01|isha" in merged.registries.habitLogStamps) &&
    !merged.state.habitLogs["2026-01-01"]?.fajr);
  check("100-day stamps of both kinds kept (180-day window)",
    "2026-09-13|isha" in merged.registries.habitLogStamps &&
    "2026-09-13|fajr" in merged.registries.habitLogStamps);
}

// 15. completedDate is set when completion arrives via merge, and type is
// re-derived from the merged sub-task list.
{
  const local = state({ todos: [todo("gis", T2, [sub("v1", true, T2), sub("v2", false, T1)])] });
  const remote = docOf(state({ todos: [todo("gis", T3, [sub("v1", true, T2), sub("v2", true, T3)])] }));
  const merged = mergeStores(local, emptyRegistries(), remote, NOW);
  check("completedDate set on merged completion",
    merged.state.todos[0]?.completed === true &&
    merged.state.todos[0]?.completedDate === "2026-12-22",
    merged.state.todos[0]);
  const single = mergeStores(
    state({ todos: [{ ...todo("s", T2), completed: true, type: "nested" as const }] }),
    emptyRegistries(), null, NOW,
  );
  check("single completed todo gets completedDate + type re-derived",
    single.state.todos[0]?.completedDate === "2026-12-22" &&
    single.state.todos[0]?.type === "single", single.state.todos[0]);
  const reopened = mergeStores(
    state({ todos: [{ ...todo("s", T3), completed: false, completedDate: "2026-12-20" }] }),
    emptyRegistries(),
    docOf(state({ todos: [{ ...todo("s", T2), completed: true, completedDate: "2026-12-20" }] })),
    NOW,
  );
  check("reopened todo clears completedDate", reopened.state.todos[0]?.completedDate === null);
}

// 16. Deep nesting: ticks at the bottom of a 5-level tree merge, ancestor
// flags re-derive, a tombstone deep in the tree is honoured, leftover
// sub-task order is deterministic, duplicate ids on one side fold.
{
  const deepTree = (doneA: boolean, stampA: string, doneB: boolean, stampB: string): SubTask[] => [
    sub("section", false, T1, [
      sub("group", false, T1, [
        sub("item", false, T1, [
          sub("step", false, T1, [
            sub("leaf-a", doneA, stampA),
            sub("leaf-b", doneB, stampB),
          ]),
        ]),
      ]),
    ]),
  ];
  const local = state({ todos: [todo("task-a", T2, deepTree(true, T2, false, T1))] });
  const remote = docOf(state({ todos: [todo("task-a", T3, deepTree(false, T1, true, T3))] }));
  const merged = mergeStores(local, emptyRegistries(), remote, NOW);
  const step = merged.state.todos[0]?.subtasks[0]?.subtasks[0]?.subtasks[0]?.subtasks[0];
  check("deep leaf ticks from both devices survive",
    step?.subtasks.every((s: SubTask) => s.completed) === true, step);
  check("deep ancestors auto-complete up to the todo",
    step?.completed === true && merged.state.todos[0]?.completed === true &&
    merged.state.todos[0]?.completedDate === "2026-12-22");

  const reg: SyncRegistries = {
    ...emptyRegistries(),
    subtaskTombstones: [{ todoId: "task-a", id: "step", deletedAt: T2 }],
  };
  const pruned = mergeStores(
    state({ todos: [todo("task-a", T2, deepTree(false, T1, false, T1))] }),
    reg,
    docOf(state({ todos: [todo("task-a", T1, deepTree(false, T1, false, T1))] })),
    NOW,
  );
  const item = pruned.state.todos[0]?.subtasks[0]?.subtasks[0]?.subtasks[0];
  check("deep sub-task tombstone removes the whole subtree",
    item?.id === "item" && item.subtasks.length === 0, item);

  const ordered = mergeStores(
    state({ todos: [todo("task-a", T2, [sub("sub-b", false, T2)])] }),
    emptyRegistries(),
    docOf(state({ todos: [todo("task-a", T1, [sub("sub-a", false), sub("sub-c", false)])] })),
    NOW,
  );
  check("sub-task order: winner's order first, leftovers sorted",
    JSON.stringify(ordered.state.todos[0]?.subtasks.map((s: SubTask) => s.id)) ===
    JSON.stringify(["sub-b", "sub-a", "sub-c"]),
    ordered.state.todos[0]?.subtasks.map((s: SubTask) => s.id));

  const folded = mergeStores(
    state({ todos: [todo("task-a", T1, [], "old copy"), todo("task-a", T2, [], "new copy")] }),
    emptyRegistries(), null, NOW,
  );
  check("duplicate ids on one side fold to the newest",
    folded.state.todos.length === 1 && folded.state.todos[0]?.title === "new copy");
}

// 17. Same-timestamp ties: content decides, identically from both sides;
// a tombstone stamped exactly when the entity was last edited does NOT
// delete it (deletion must be strictly newer).
{
  const a = state({ todos: [todo("task-a", T2, [sub("sub-a", true, T2)])] });
  const b = state({ todos: [todo("task-a", T2, [sub("sub-a", false, T2)])] });
  const ab = mergeStores(a, emptyRegistries(), docOf(b), NOW);
  const ba = mergeStores(b, emptyRegistries(), docOf(a), NOW);
  check("sub-task tie: same winner both directions",
    ab.state.todos[0]?.subtasks[0]?.completed === ba.state.todos[0]?.subtasks[0]?.completed &&
    stableStringify(ab.state) === stableStringify(ba.state));
  check("sub-task tie: completed version wins the content tiebreak",
    ab.state.todos[0]?.subtasks[0]?.completed === true);

  const tomb = state({
    tombstones: [{ kind: "todo", id: "task-a", date: null, deletedAt: T2, updatedAt: T2 }],
  });
  const live = state({ todos: [todo("task-a", T2)] });
  const tieA = mergeStores(tomb, emptyRegistries(), docOf(live), NOW);
  const tieB = mergeStores(live, emptyRegistries(), docOf(tomb), NOW);
  check("tombstone tied with last edit does not delete (both directions)",
    tieA.state.todos.length === 1 && tieB.state.todos.length === 1);
  check("losing tied tombstone is dropped from the output",
    tieA.state.tombstones.length === 0 && tieB.state.tombstones.length === 0);

  const reg: SyncRegistries = {
    ...emptyRegistries(),
    subtaskTombstones: [{ todoId: "task-a", id: "sub-a", deletedAt: T2 }],
  };
  const subTie = mergeStores(
    state({ todos: [todo("task-a", T2, [sub("sub-a", false, T2)])] }),
    reg, null, NOW,
  );
  check("sub-task tombstone tied with last edit does not delete",
    subTie.state.todos[0]?.subtasks.length === 1);

  const stampTie = (localDone: boolean, remoteDone: boolean) => mergeStores(
    state({
      habits: [habit("habit-a")],
      habitLogs: localDone ? { "2026-12-22": { "habit-a": true } } : {},
    }),
    { ...emptyRegistries(),
      habitLogStamps: { "2026-12-22|habit-a": { done: localDone, updatedAt: T2 } } },
    docOf(
      state({
        habits: [habit("habit-a")],
        habitLogs: remoteDone ? { "2026-12-22": { "habit-a": true } } : {},
      }),
      { ...emptyRegistries(),
        habitLogStamps: { "2026-12-22|habit-a": { done: remoteDone, updatedAt: T2 } } },
    ),
    NOW,
  );
  check("habit stamp tie: done:true wins from either side",
    stampTie(true, false).state.habitLogs["2026-12-22"]?.["habit-a"] === true &&
    stampTie(false, true).state.habitLogs["2026-12-22"]?.["habit-a"] === true);

  // Both settings unstamped (legacy): deterministic content tiebreak, so
  // merge direction cannot change the outcome.
  const unstampedAB = mergeStores(
    state({ settings: { weekStart: 6, theme: "dark" } }), emptyRegistries(),
    docOf(state({ settings: { weekStart: 1, theme: "light" } })), NOW,
  );
  const unstampedBA = mergeStores(
    state({ settings: { weekStart: 1, theme: "light" } }), emptyRegistries(),
    docOf(state({ settings: { weekStart: 6, theme: "dark" } })), NOW,
  );
  check("unstamped settings tie breaks deterministically by content",
    unstampedAB.state.settings.theme === unstampedBA.state.settings.theme &&
    unstampedAB.state.settings.weekStart === unstampedBA.state.settings.weekStart);
}

// 18. Tombstone versus newer edit: the edit revives, whichever entity kind;
// an entity carrying its own newer deletedAt drops even with no tombstone
// record; a tombstone older than the 180-day window no longer deletes.
{
  const habitRevived = mergeStores(
    state({ tombstones: [{ kind: "habit", id: "habit-a", date: null, deletedAt: T1, updatedAt: T1 }] }),
    emptyRegistries(),
    docOf(state({ habits: [habit("habit-a", T2)] })),
    NOW,
  );
  check("habit edit newer than its tombstone revives it",
    habitRevived.state.habits.length === 1 && habitRevived.state.tombstones.length === 0);

  const todoRevived = mergeStores(
    state({
      todos: [todo("task-a", T3, [], "edited after delete")],
      tombstones: [{ kind: "todo", id: "task-a", date: null, deletedAt: T2, updatedAt: T2 }],
    }),
    emptyRegistries(),
    docOf(state({ todos: [todo("task-a", T1, [], "stale copy")] })),
    NOW,
  );
  check("todo edit newer than tombstone wins over stale copy too",
    todoRevived.state.todos.length === 1 &&
    todoRevived.state.todos[0]?.title === "edited after delete");

  const selfDeleted = mergeStores(
    state({
      todos: [{ ...todo("task-a", T1), deletedAt: T2 }],
      habits: [{ ...habit("habit-a", T1), deletedAt: T2 }],
    }),
    emptyRegistries(), null, NOW,
  );
  check("entity deletedAt newer than updatedAt drops without a tombstone record",
    selfDeleted.state.todos.length === 0 && selfDeleted.state.habits.length === 0);

  const subSelfDeleted = mergeStores(
    state({ todos: [todo("task-a", T2, [
      sub("sub-a", false, T2),
      { ...sub("sub-b", false, T1), deletedAt: T2 },
    ])] }),
    emptyRegistries(), null, NOW,
  );
  check("sub-task deletedAt newer than its updatedAt drops",
    JSON.stringify(subSelfDeleted.state.todos[0]?.subtasks.map((s: SubTask) => s.id)) ===
    JSON.stringify(["sub-a"]));

  const ancient = "2026-01-01T00:00:00.000Z"; // >180 days before NOW
  const expired = mergeStores(
    state({ tombstones: [{ kind: "todo", id: "task-a", date: null, deletedAt: ancient, updatedAt: ancient }] }),
    emptyRegistries(),
    docOf(state({ todos: [todo("task-a", T1)] })),
    NOW,
  );
  check("tombstone past the 180-day window no longer deletes, and is pruned",
    expired.state.todos.length === 1 && expired.state.tombstones.length === 0);

  const earliest = mergeStores(
    state({ todos: [{ ...todo("task-a", T2), completed: true, completedDate: "2026-12-21" }] }),
    emptyRegistries(),
    docOf(state({ todos: [{ ...todo("task-a", T3), completed: true, completedDate: "2026-12-20" }] })),
    NOW,
  );
  check("completedDate keeps the earliest recorded completion day",
    earliest.state.todos[0]?.completedDate === "2026-12-20");
}

// 19. Habit log stamps: stamped tick/untick versus habitLog tombstones,
// invalid stamps, unknown habits, future stamps, per-key independence.
{
  const tickBeatsTomb = mergeStores(
    state({
      habits: [habit("habit-a")],
      habitLogs: { "2026-12-22": { "habit-a": true } },
      tombstones: [{ kind: "habitLog", id: "habit-a", date: "2026-12-22", deletedAt: T2, updatedAt: T2 }],
    }),
    { ...emptyRegistries(),
      habitLogStamps: { "2026-12-22|habit-a": { done: true, updatedAt: T3 } } },
    null, NOW,
  );
  check("stamped tick newer than habitLog tombstone wins, tombstone not regenerated",
    tickBeatsTomb.state.habitLogs["2026-12-22"]?.["habit-a"] === true &&
    !tickBeatsTomb.state.tombstones.some((t) => t.kind === "habitLog"));

  const untickBeatsTick = mergeStores(
    state({ habits: [habit("habit-a")] }),
    { ...emptyRegistries(),
      habitLogStamps: { "2026-12-22|habit-a": { done: false, updatedAt: T3 } } },
    docOf(state({
      habits: [habit("habit-a")],
      habitLogs: { "2026-12-22": { "habit-a": true } },
    })),
    NOW,
  );
  check("stamped untick beats unstamped remote tick, tombstone regenerated",
    !untickBeatsTick.state.habitLogs["2026-12-22"]?.["habit-a"] &&
    untickBeatsTick.state.tombstones.some(
      (t) => t.kind === "habitLog" && t.id === "habit-a" &&
        t.date === "2026-12-22" && t.deletedAt === T3));

  const invalidStamp = mergeStores(
    state({
      habits: [habit("habit-a")],
      habitLogs: { "2026-12-22": { "habit-a": true } },
    }),
    { ...emptyRegistries(),
      habitLogStamps: { "2026-12-22|habit-a": { done: false, updatedAt: "not-a-stamp" } } },
    null, NOW,
  );
  check("invalid habit stamp ignored, unstamped tick still counts",
    invalidStamp.state.habitLogs["2026-12-22"]?.["habit-a"] === true);

  // Characterisation: a stamp/log for a habit that no longer exists is
  // retained (absence is not deletion), ready if the habit is restored.
  const orphan = mergeStores(
    state({ habitLogs: { "2026-12-22": { "habit-gone": true } } }),
    { ...emptyRegistries(),
      habitLogStamps: { "2026-12-22|habit-gone": { done: true, updatedAt: T2 } } },
    null, NOW,
  );
  check("log for unknown habit is retained, not dropped",
    orphan.state.habitLogs["2026-12-22"]?.["habit-gone"] === true);

  const futureUntick = mergeStores(
    state({
      habits: [habit("habit-a")],
      habitLogs: { "2026-12-22": { "habit-a": true } },
    }),
    { ...emptyRegistries(),
      habitLogStamps: { "2026-12-22|habit-a": { done: true, updatedAt: T3 } } },
    docOf(
      state({ habits: [habit("habit-a")] }),
      { ...emptyRegistries(),
        habitLogStamps: {
          "2026-12-22|habit-a": { done: false, updatedAt: "2999-01-01T00:00:00.000Z" },
        } },
    ),
    NOW,
  );
  check("future habit stamp is clamped to now for comparison (still beats older tick)",
    !futureUntick.state.habitLogs["2026-12-22"]?.["habit-a"]);
  check("future habit stamp is stored clamped, not raw year-2999",
    (futureUntick.registries.habitLogStamps["2026-12-22|habit-a"]?.updatedAt ?? "") < "2999");

  const independent = mergeStores(
    state({
      habits: [habit("habit-a"), habit("habit-b")],
      habitLogs: { "2026-12-21": { "habit-a": true }, "2026-12-22": { "habit-b": true } },
    }),
    { ...emptyRegistries(), habitLogStamps: {
      "2026-12-21|habit-a": { done: true, updatedAt: T2 },
      "2026-12-22|habit-a": { done: false, updatedAt: T2 },
      "2026-12-22|habit-b": { done: true, updatedAt: T2 },
    } },
    null, NOW,
  );
  check("habit stamps are independent per date and habit",
    independent.state.habitLogs["2026-12-21"]?.["habit-a"] === true &&
    !independent.state.habitLogs["2026-12-22"]?.["habit-a"] &&
    independent.state.habitLogs["2026-12-22"]?.["habit-b"] === true);
}

// 20. Merge never mutates its inputs.
{
  const local = state({
    todos: [todo("task-a", T2, [sub("sub-a", true, T2)])],
    habits: [habit("habit-a")],
    habitLogs: { "2026-12-22": { "habit-a": true } },
  });
  const remote = docOf(state({ todos: [todo("task-b", T1)] }));
  const beforeLocal = JSON.stringify(local);
  const beforeRemote = JSON.stringify(remote);
  mergeStores(local, emptyRegistries(), remote, NOW);
  check("mergeStores leaves local and remote inputs untouched",
    JSON.stringify(local) === beforeLocal && JSON.stringify(remote) === beforeRemote);
}


// Multi-state: scores, habit states and task states survive sanitize+merge.
{
  const local = state({
    habits: [{ ...habit("fajr", T2), states: ["পড়ি নাই", "কাজা", "ওয়াক্ত", "জামাত"] }],
    habitLogs: { "2026-12-22": { fajr: 1 / 3 } },
    todos: [{ ...todo("t", T2), state: 0.5, stateNames: { "0.25": "খসড়া" } }],
    settings: { weekStart: 6, theme: "light", taskStates: [{ name: "Tried", score: 0.5 }, { name: "Done", score: 1 }] },
  });
  const reg: SyncRegistries = { subtaskTombstones: [], settingsUpdatedAt: T2,
    habitLogStamps: { "2026-12-22|fajr": { done: true, score: 1 / 3, updatedAt: T2 } } };
  const clean = sanitizeDriveDoc(JSON.parse(JSON.stringify(docOf(local, reg))));
  check("sanitize keeps multi-state data",
    clean !== null && clean.state.habits[0]?.states?.length === 4 &&
    clean.state.habitLogs["2026-12-22"]?.fajr === 1 / 3 &&
    clean.state.todos[0]?.state === 0.5 &&
    clean.state.todos[0]?.stateNames?.["0.25"] === "খসড়া" &&
    clean.state.settings.taskStates?.length === 2);
  const merged = mergeStores(state({}), emptyRegistries(), clean, NOW);
  check("merge adopts multi-state scores",
    merged.state.habitLogs["2026-12-22"]?.fajr === 1 / 3 &&
    merged.state.todos[0]?.state === 0.5);
  // Newer explicit lowest state (0) beats older top state; absent is distinct.
  const newer: SyncRegistries = { subtaskTombstones: [], settingsUpdatedAt: "",
    habitLogStamps: { "2026-12-22|fajr": { done: false, score: 0, updatedAt: T3 } } };
  const m2 = mergeStores(local, reg, docOf(state({}), newer), NOW);
  check("explicit 0 state wins by stamp and stays recorded",
    m2.state.habitLogs["2026-12-22"]?.fajr === 0);
  const bad = JSON.parse(JSON.stringify(docOf(local, reg)));
  bad.state.todos[0].state = 7;
  check("sanitize rejects out-of-range state score", sanitizeDriveDoc(bad) === null);
  const badLog = JSON.parse(JSON.stringify(docOf(local, reg)));
  badLog.state.habitLogs["2026-12-22"].fajr = "yes";
  check("sanitize rejects garbage habit log value", sanitizeDriveDoc(badLog) === null);
  // A newer per-task rename wins the merge; garbage names are dropped.
  const renamed = state({ todos: [{ ...todo("t", T3), state: 0.5, stateNames: { "0.25": "শুরু", "7": "bad" } }] });
  const m3 = mergeStores(local, reg, docOf(renamed, emptyRegistries()), NOW);
  check("merge carries the newer per-task state name",
    m3.state.todos[0]?.stateNames?.["0.25"] === "শুরু");
  const cleanBad = sanitizeDriveDoc(JSON.parse(JSON.stringify(docOf(renamed, emptyRegistries()))));
  check("sanitize drops garbage stateNames entries, keeps valid",
    JSON.stringify(cleanBad?.state.todos[0]?.stateNames) === JSON.stringify({ "0.25": "শুরু" }));
}

console.log(failures === 0 ? "\nAll merge checks passed." : `\n${failures} merge check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
