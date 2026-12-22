// Core domain logic proof (client/src/lib.ts) — run via `npm test` in
// packaging/ (Node type-transform + the test-only resolve hook; see
// resolve-hook.mjs). Plain asserts, exits non-zero on any failure.
// Fixtures use generic names only — never real user data.

import {
  activeDeadlines, activeStreak, addDays, addMonths, allDeadlines,
  countdown, countdownPill, dailyFor, dayName, daysInMonth, diffDays,
  findSubtask, fmtAmount, fmtDay, fmtFromBadge, fmtMonth, fmtPct,
  fmtRange, insertSubtask, isDone, isImeComposing, isSubDone, keyOf,
  leafStats, monthEnd, monthOf, monthStart, monthTodos, moveSubtask,
  newId, nowIso, parseKey, periodDaily, periodStats, progress,
  habitLogScore, habitStateScore, habitStates, habitStreakThreshold,
  nextHabitScore, nextTaskScore, nodeScore, removeSubtask, rolledOverFor,
  safePct, setSubtaskState, setSubtreeCompleted, setTodoState, stateColor,
  cleanStateNames, nodeStateName, renameStateName, taskStateDefsFor, taskStates,
  remapHabitLogs, remapTodoStateScores, reorderHabitStates, reorderList, reorderTaskStateDefs,
  subProgress, syncSubFlags, todayKey, toggleSubtask, toggleTodo,
  updateSubtask, visibleDaily, weekDays, weekStartOf, weekTodos,
  weeksOfMonth, withCompletion,
  type SubTask, type Todo,
} from "../../client/src/lib.ts";

let failures = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`ok   ${name}`);
  else { failures++; console.log(`FAIL ${name}`, extra ?? ""); }
}
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

const T1 = "2026-12-22T01:00:00.000Z";
const sub = (id: string, completed: boolean, subtasks: SubTask[] = []): SubTask =>
  ({ id, title: id, description: null, completed, subtasks, updatedAt: T1, deletedAt: null });
const todo = (partial: Partial<Todo> & { id: string }): Todo => ({
  scope: "daily", type: "single", title: partial.id, description: null,
  completed: false, subtasks: [], originDate: "2026-12-22",
  completedDate: null, autoRollover: true, startDate: null, endDate: null,
  isDemo: false, sortOrder: 1, createdAt: T1, updatedAt: T1, deletedAt: null,
  ...partial,
});

/* ------------------------------------------------------------------ dates */

check("keyOf pads month and day", keyOf(new Date(2026, 0, 5)) === "2026-01-05");
check("parseKey/keyOf round-trip", keyOf(parseKey("2026-12-22")) === "2026-12-22");
check("todayKey is a Dhaka YYYY-MM-DD key",
  /^\d{4}-\d{2}-\d{2}$/.test(todayKey()) &&
  todayKey() === new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }),
  todayKey());

check("addDays within month", addDays("2026-12-22", 3) === "2026-12-25");
check("addDays across month end", addDays("2026-12-31", 1) === "2027-01-01");
check("addDays backwards across year", addDays("2027-01-01", -1) === "2026-12-31");
check("addDays zero is identity", addDays("2026-12-22", 0) === "2026-12-22");
check("addDays leap February", addDays("2024-02-28", 1) === "2024-02-29" &&
  addDays("2024-02-29", 1) === "2024-03-01");
check("addDays non-leap February", addDays("2026-02-28", 1) === "2026-03-01");
check("addDays a full non-leap year", addDays("2026-01-01", 365) === "2027-01-01");
check("addDays a full leap year", addDays("2024-01-01", 366) === "2025-01-01");

check("diffDays forward", diffDays("2026-12-19", "2026-12-22") === 3);
check("diffDays backward is negative", diffDays("2026-12-22", "2026-12-19") === -3);
check("diffDays same day is zero", diffDays("2026-12-22", "2026-12-22") === 0);
check("diffDays across leap day", diffDays("2024-02-28", "2024-03-01") === 2);
check("diffDays inverts addDays", diffDays("2026-12-22", addDays("2026-12-22", 40)) === 40);

check("monthOf/monthStart", monthOf("2026-12-22") === "2026-12" &&
  monthStart("2026-12") === "2026-12-01");
check("monthEnd December", monthEnd("2026-12") === "2026-12-31");
check("monthEnd leap February", monthEnd("2024-02") === "2024-02-29");
check("monthEnd non-leap February", monthEnd("2026-02") === "2026-02-28");
check("daysInMonth", daysInMonth("2026-12") === 31 && daysInMonth("2026-04") === 30 &&
  daysInMonth("2024-02") === 29 && daysInMonth("2026-02") === 28);
check("addMonths within year", addMonths("2026-12", -1) === "2026-11");
check("addMonths across year forward", addMonths("2026-12", 1) === "2027-01");
check("addMonths across year backward", addMonths("2026-01", -1) === "2025-12");
check("addMonths +12", addMonths("2026-06", 12) === "2027-06");
check("addMonths zero", addMonths("2026-06", 0) === "2026-06");

// 2026-12-22 is a Tuesday; 2026-12-19 Saturday, 2026-12-20 Sunday.
check("dayName", dayName("2026-12-22") === "Tue" && dayName("2026-12-19") === "Sat");
check("weekStartOf Saturday start", weekStartOf("2026-12-22", 6) === "2026-12-19");
check("weekStartOf Sunday start", weekStartOf("2026-12-22", 0) === "2026-12-20");
check("weekStartOf Monday start", weekStartOf("2026-12-22", 1) === "2026-12-21");
check("weekStartOf on the start day itself", weekStartOf("2026-12-19", 6) === "2026-12-19");
check("weekDays is 7 consecutive days",
  JSON.stringify(weekDays("2026-12-19")) === JSON.stringify(
    ["2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22",
     "2026-12-23", "2026-12-24", "2026-12-25"]));
check("weeksOfMonth Dec 2026, Saturday start",
  JSON.stringify(weeksOfMonth("2026-12", 6)) === JSON.stringify(
    ["2026-11-28", "2026-12-05", "2026-12-12", "2026-12-19", "2026-12-26"]),
  weeksOfMonth("2026-12", 6));
check("weeksOfMonth covers the whole month",
  weeksOfMonth("2026-02", 0).every((w, i, a) => i === 0 || diffDays(a[i - 1]!, w) === 7));

check("fmtDay", fmtDay("2026-12-22") === "Tue, 22 Dec 2026");
check("fmtMonth", fmtMonth("2026-12") === "December 2026");
check("fmtRange same year", fmtRange("2026-12-19", "2026-12-25") === "19 Dec – 25 Dec 2026");
check("fmtRange across years",
  fmtRange("2026-12-28", "2027-01-03") === "28 Dec 2026 – 3 Jan 2027");
check("fmtFromBadge same year", fmtFromBadge("2026-12-19", "2026-12-22") === "(from Sat, 19 Dec)");
check("fmtFromBadge other year shows year",
  fmtFromBadge("2025-12-19", "2026-12-22") === "(from Fri, 19 Dec 2025)",
  fmtFromBadge("2025-12-19", "2026-12-22"));

/* ------------------------------------------------------- progress (leaves) */

check("progress single open/done",
  progress(todo({ id: "a" })) === 0 && progress(todo({ id: "a", completed: true })) === 1);
check("progress flat sub-tasks", near(
  progress(todo({ id: "a", type: "nested", subtasks: [sub("s1", true), sub("s2", true), sub("s3", false)] })),
  2 / 3));
// Leaf-weighted, not branch-weighted: a finished 3-leaf branch plus one open
// leaf is 3/4, never 1/2.
check("progress is leaf-weighted across branches", near(
  progress(todo({
    id: "a", type: "nested",
    subtasks: [sub("branch", true, [sub("l1", true), sub("l2", true), sub("l3", true)]), sub("l4", false)],
  })), 3 / 4));
check("progress deep nesting counts only leaves", near(
  progress(todo({
    id: "a", type: "nested",
    subtasks: [sub("s1", false, [sub("s2", false, [sub("leaf-a", true), sub("leaf-b", false)])])],
  })), 1 / 2));
check("progress ignores parent flag when sub-tasks exist",
  progress(todo({ id: "a", completed: true, type: "nested", subtasks: [sub("s1", false)] })) === 0 &&
  progress(todo({ id: "a", completed: false, type: "nested", subtasks: [sub("s1", true)] })) === 1);
check("leafStats empty", JSON.stringify(leafStats([])) === JSON.stringify({ done: 0, total: 0 }));
check("leafStats deep tree",
  JSON.stringify(leafStats([sub("b", false, [sub("x", true), sub("y", false, [sub("z", true), sub("w", false)])])])) ===
  JSON.stringify({ done: 2, total: 3 }));
check("subProgress leaf and branch",
  subProgress(sub("a", true)) === 1 && subProgress(sub("a", false)) === 0 &&
  near(subProgress(sub("b", false, [sub("x", true), sub("y", false)])), 1 / 2));
check("isSubDone needs every leaf",
  isSubDone(sub("b", true, [sub("x", true)])) &&
  !isSubDone(sub("b", true, [sub("x", true), sub("y", false)])));
check("isDone follows progress", isDone(todo({ id: "a", completed: true })) &&
  !isDone(todo({ id: "a", type: "nested", subtasks: [sub("s", false)] })));

/* ------------------------------------------------------------ tree surgery */

{
  const tree = [sub("a", false, [sub("a1", false), sub("a2", false)]), sub("b", false)];
  const ticked = syncSubFlags(updateSubtask(tree, "a1", (n) => ({ ...n, completed: true })));
  check("updateSubtask reaches depth, sibling untouched by identity",
    ticked[0]?.subtasks[0]?.completed === true && ticked[1] === tree[1]);
  check("syncSubFlags parent waits for all leaves", ticked[0]?.completed === false);
  const both = syncSubFlags(updateSubtask(ticked, "a2", (n) => ({ ...n, completed: true })));
  check("syncSubFlags checks parent when leaves done", both[0]?.completed === true);
  check("syncSubFlags identity when nothing changes", syncSubFlags(both) === both);

  const removed = removeSubtask(tree, "a1");
  check("removeSubtask at depth", removed[0]?.subtasks.length === 1 && removed[1] === tree[1]);
  check("removeSubtask unknown id keeps shape",
    JSON.stringify(removeSubtask(tree, "nope")) === JSON.stringify(tree));

  const hit = findSubtask(tree, "a2");
  check("findSubtask reports parent and index",
    hit?.node.id === "a2" && hit.parentId === "a" && hit.index === 1);
  check("findSubtask top level and missing",
    findSubtask(tree, "b")?.parentId === null && findSubtask(tree, "nope") === null);
  const restored = insertSubtask(removeSubtask(tree, "a2"), sub("a2", false), "a", 1);
  check("insertSubtask restores under old parent",
    restored[0]?.subtasks.map((s) => s.id).join(",") === "a1,a2");
  check("insertSubtask clamps index past the end",
    insertSubtask(tree, sub("c", false), null, 99).map((s) => s.id).join(",") === "a,b,c");

  check("moveSubtask swaps siblings",
    moveSubtask(tree, "b", -1).map((s) => s.id).join(",") === "b,a");
  check("moveSubtask at the edge is identity", moveSubtask(tree, "a", -1) === tree);
  check("moveSubtask nested",
    moveSubtask(tree, "a2", -1)[0]?.subtasks.map((s) => s.id).join(",") === "a2,a1");

  const allDone = setSubtreeCompleted(tree[0]!, true);
  check("setSubtreeCompleted moves every descendant",
    allDone.completed && allDone.subtasks.every((s) => s.completed));
  check("setSubtreeCompleted identity when already in state",
    setSubtreeCompleted(allDone, true) === allDone);
}

{
  const nested = todo({
    id: "a", type: "nested",
    subtasks: [sub("s1", false, [sub("l1", true), sub("l2", false)]), sub("s2", true)],
  });
  const tickedBranch = toggleSubtask(nested, "s1");
  check("toggleSubtask on a branch ticks all its leaves",
    isDone(tickedBranch) && tickedBranch.completed === true);
  const unticked = toggleSubtask(tickedBranch, "l1");
  check("toggleSubtask one leaf reopens ancestors",
    !isDone(unticked) && unticked.completed === false &&
    unticked.subtasks[0]?.completed === false);
  check("toggleSubtask unknown id is identity", toggleSubtask(nested, "nope") === nested);
  check("toggleTodo nested ticks then unticks everything",
    isDone(toggleTodo(nested)) && progress(toggleTodo(toggleTodo(nested))) === 0);
  check("toggleTodo single cycles Started → Tried → Done → none",
    progress(toggleTodo(todo({ id: "a" }))) === 0.25 &&
    progress(toggleTodo(toggleTodo(todo({ id: "a" })))) === 0.5 &&
    toggleTodo(toggleTodo(toggleTodo(todo({ id: "a" })))).completed === true &&
    progress(toggleTodo(todo({ id: "a", completed: true }))) === 0);
}

/* ----------------------------------------------------------- withCompletion */

{
  const today = "2026-12-22";
  const finished = withCompletion(todo({ id: "a", completed: true }), today);
  check("withCompletion stamps today on finish", finished.completedDate === today);
  const kept = withCompletion(
    todo({ id: "a", completed: true, completedDate: "2026-12-20" }), today);
  check("withCompletion keeps the real completion day", kept.completedDate === "2026-12-20");
  const reopened = withCompletion(
    todo({ id: "a", completed: false, completedDate: "2026-12-20" }), today);
  check("withCompletion clears stamp on reopen", reopened.completedDate === null);
  const viaLeaves = withCompletion(todo({
    id: "a", completed: false, type: "nested", subtasks: [sub("s", true)],
  }), today);
  check("withCompletion derives parent flag from leaves",
    viaLeaves.completed === true && viaLeaves.completedDate === today);
  const settled = todo({ id: "a", completed: true, state: 1, completedDate: "2026-12-20" });
  check("withCompletion identity when already consistent",
    withCompletion(settled, today) === settled);
}

/* ------------------------------------------------------ rollover & selectors */

{
  const today = "2026-12-22";
  const carried = todo({ id: "carried", originDate: "2026-12-19" });
  const doneToday = todo({
    id: "done-today", originDate: "2026-12-19", completed: true, completedDate: today,
  });
  const doneYesterday = todo({
    id: "done-yesterday", originDate: "2026-12-19", completed: true,
    completedDate: "2026-12-21",
  });
  const noRoll = todo({ id: "no-roll", originDate: "2026-12-19", autoRollover: false });
  const ownToday = todo({ id: "own", originDate: today });
  const future = todo({ id: "future", originDate: "2026-12-25" });
  const noOrigin = todo({ id: "no-origin", originDate: null });
  const deadline = todo({
    id: "deadline", scope: "deadline", originDate: "2026-12-19",
    startDate: "2026-12-19", endDate: "2026-12-28",
  });
  const partial = todo({
    id: "partial", originDate: "2026-12-20", type: "nested",
    subtasks: [sub("s1", true), sub("s2", true), sub("s3", true), sub("s4", false)],
  });
  const all = [carried, doneToday, doneYesterday, noRoll, ownToday, future,
    noOrigin, deadline, partial];
  const rolled = rolledOverFor(all, today).map((t) => t.id).sort();
  check("rolledOverFor carries unfinished + finished-today only",
    JSON.stringify(rolled) === JSON.stringify(["carried", "done-today", "partial"]), rolled);
  check("rolledOverFor preserves originDate (badge day never moves)",
    rolledOverFor(all, today).find((t) => t.id === "carried")?.originDate === "2026-12-19" &&
    carried.originDate === "2026-12-19");
  check("rolledOverFor carries partial progress intact",
    near(progress(rolledOverFor(all, today).find((t) => t.id === "partial")!), 3 / 4));
  check("dailyFor is the origin-day log, deadlines excluded",
    JSON.stringify(dailyFor(all, "2026-12-19").map((t) => t.id).sort()) ===
    JSON.stringify(["carried", "done-today", "done-yesterday", "no-roll"]));
  check("visibleDaily today = own + carried",
    JSON.stringify(visibleDaily(all, today, today).map((t) => t.id).sort()) ===
    JSON.stringify(["carried", "done-today", "own", "partial"]));
  check("visibleDaily past shows only that day's own",
    visibleDaily(all, "2026-12-19", today).length === 4);
  check("visibleDaily future is never polluted by rollover",
    JSON.stringify(visibleDaily(all, "2026-12-25", today).map((t) => t.id)) ===
    JSON.stringify(["future"]));
}

/* ------------------------------------------------- period stats (no deadlines) */

{
  check("periodStats empty is 0, never NaN",
    JSON.stringify(periodStats([])) === JSON.stringify({ sum: 0, count: 0, pct: 0 }));
  const mixed = periodStats([
    todo({ id: "a", completed: true }),
    todo({ id: "b", type: "nested", subtasks: [sub("s1", true), sub("s2", false)] }),
    todo({ id: "c" }),
  ]);
  check("periodStats sums leaf-weighted progress",
    near(mixed.sum, 1.5) && mixed.count === 3 && near(mixed.pct, 50), mixed);

  // The deadline exclusion lives in the selectors: a deadline inside the
  // week/month must not enter the daily denominator at all.
  const today = "2026-12-22";
  const week = [
    todo({ id: "daily-a", originDate: "2026-12-21", completed: true, completedDate: "2026-12-21" }),
    todo({ id: "daily-b", originDate: "2026-12-22" }),
    todo({
      id: "deadline-a", scope: "deadline", originDate: null,
      startDate: "2026-12-19", endDate: "2026-12-25", completed: true,
    }),
    todo({ id: "future-daily", originDate: "2026-12-24" }),
  ];
  const inWeek = weekTodos(week, "2026-12-19", today).map((t) => t.id).sort();
  check("weekTodos excludes deadlines and future dailies",
    JSON.stringify(inWeek) === JSON.stringify(["daily-a", "daily-b"]), inWeek);
  check("week % counts dailies only",
    near(periodStats(weekTodos(week, "2026-12-19", today)).pct, 50));

  const month = [
    todo({ id: "m1", originDate: "2026-12-01", completed: true, completedDate: "2026-12-01" }),
    todo({ id: "m2", originDate: "2026-12-22" }),
    todo({ id: "m-future", originDate: "2026-12-31" }),
    todo({ id: "m-deadline", scope: "deadline", originDate: null, endDate: "2026-12-31" }),
    todo({ id: "other-month", originDate: "2026-11-30", completed: true, completedDate: "2026-11-30" }),
  ];
  check("monthTodos excludes deadlines, future and other months",
    JSON.stringify(monthTodos(month, "2026-12", today).map((t) => t.id).sort()) ===
    JSON.stringify(["m1", "m2"]));

  // A carried-over task begun last week is in this week's report, once —
  // and still once when its origin day is also inside the period.
  const carriedIn = todo({ id: "carried-in", originDate: "2026-12-18" });
  check("periodDaily includes carried-over from before the period",
    periodDaily([carriedIn], weekDays("2026-12-19"), today).length === 1);
  check("periodDaily de-duplicates origin day + today",
    periodDaily([todo({ id: "x", originDate: "2026-12-21" })],
      ["2026-12-21", "2026-12-22"], today).length === 1);
  check("periodDaily future days contribute nothing",
    periodDaily([todo({ id: "x", originDate: "2026-12-24" })],
      ["2026-12-24"], today).length === 0);
}

/* ---------------------------------------------------------------- deadlines */

{
  const today = "2026-12-22";
  const list = [
    todo({ id: "later", scope: "deadline", originDate: null, startDate: "2026-12-01", endDate: "2027-01-10" }),
    todo({ id: "sooner", scope: "deadline", originDate: null, startDate: "2026-12-20", endDate: "2026-12-25" }),
    todo({ id: "no-end", scope: "deadline", originDate: null, startDate: "2026-12-01", endDate: null }),
    todo({ id: "daily", originDate: today }),
  ];
  check("allDeadlines sorted by end date, no-end last, dailies out",
    JSON.stringify(allDeadlines(list).map((t) => t.id)) ===
    JSON.stringify(["sooner", "later", "no-end"]));
  check("allDeadlines does not mutate input order",
    list[0]?.id === "later");
  const active = [
    todo({ id: "running", scope: "deadline", originDate: null, startDate: "2026-12-20", endDate: "2026-12-25" }),
    todo({ id: "not-started", scope: "deadline", originDate: null, startDate: "2026-12-24", endDate: "2026-12-28" }),
    todo({ id: "finished", scope: "deadline", originDate: null, startDate: "2026-12-01", endDate: "2026-12-25", completed: true }),
    todo({ id: "no-start", scope: "deadline", originDate: null, startDate: null, endDate: "2026-12-25" }),
  ];
  check("activeDeadlines = started and unfinished only",
    JSON.stringify(activeDeadlines(active, today).map((t) => t.id)) ===
    JSON.stringify(["running"]));

  const span = (startDate: string, endDate: string, completed = false) =>
    todo({ id: "d", scope: "deadline", originDate: null, startDate, endDate, completed });
  check("countdown null without both dates",
    countdown(todo({ id: "d", scope: "deadline", originDate: null }), today) === null &&
    countdownPill(todo({ id: "d", scope: "deadline", originDate: null }), today) === null);
  const running = countdown(span("2026-12-19", "2026-12-25"), today);
  check("countdown active: inclusive total, plain days left",
    running?.total === 7 && running.state === "active" &&
    running.label === "3 days left of 7 total days" && near(running.elapsed, 3 / 7), running);
  check("countdown ends today", countdown(span("2026-12-19", today), today)?.label ===
    "Ends today · 4 total days");
  check("countdown upcoming", countdown(span("2026-12-24", "2026-12-28"), today)?.label ===
    "Starts in 2 days · 5 total days");
  check("countdown overdue singular/plural",
    countdown(span("2026-12-01", "2026-12-21"), today)?.label === "1 day overdue · 21 total days" &&
    countdown(span("2026-12-01", "2026-12-19"), today)?.label === "3 days overdue · 19 total days");
  check("countdown done wins over overdue",
    countdown(span("2026-12-01", "2026-12-19", true), today)?.state === "done");
  check("countdown same-day span is 1 total day, not already elapsed",
    countdown(span(today, today), today)?.total === 1 &&
    countdown(span(today, today), today)?.elapsed === 0);
  check("countdownPill labels",
    countdownPill(span("2026-12-19", "2026-12-25"), today)?.label === "3d left" &&
    countdownPill(span("2026-12-19", today), today)?.label === "Ends today" &&
    countdownPill(span("2026-12-24", "2026-12-28"), today)?.label === "In 2d" &&
    countdownPill(span("2026-12-01", "2026-12-19"), today)?.label === "3d overdue" &&
    countdownPill(span("2026-12-01", "2026-12-19", true), today)?.label === "Done");
}

/* ------------------------------------------------------------------- streak */
// lib.ts carries the daily-task streak; the per-habit streak lives in
// habits.tsx (JSX, not importable under plain Node) — see test report.

{
  const today = "2026-12-22";
  const doneOn = (id: string, originDate: string) =>
    todo({ id, originDate, completed: true, completedDate: originDate });
  check("activeStreak counts back from today",
    activeStreak([doneOn("a", today), doneOn("b", "2026-12-21"), doneOn("c", "2026-12-20")], today) === 3);
  check("activeStreak untouched today keeps yesterday's streak",
    activeStreak([doneOn("b", "2026-12-21"), doneOn("c", "2026-12-20")], today) === 2);
  check("activeStreak gap breaks the run",
    activeStreak([doneOn("a", today), doneOn("c", "2026-12-20")], today) === 1);
  check("activeStreak partial progress counts",
    activeStreak([todo({
      id: "p", originDate: today, type: "nested",
      subtasks: [sub("s1", true), sub("s2", false)],
    })], today) === 1);
  check("activeStreak ignores deadlines and empty store",
    activeStreak([todo({
      id: "d", scope: "deadline", originDate: today, completed: true,
    })], today) === 0 && activeStreak([], today) === 0);
}


/* ---------------------------------------------------------- multi-state */

{
  const mixed = todo({ id: "m", type: "nested", subtasks: [
    { ...sub("a", false), state: 0.25 },
    { ...sub("b", false), state: 0.5 },
    { ...sub("c", true), state: 1 },
  ] });
  check("leaf-weighted partial average (Started+Tried+Done = 58%)",
    near(progress(mixed), 1.75 / 3) && near(leafStats(mixed.subtasks).done, 1.75));
  const started = setTodoState(mixed, 0.25);
  check("parent state moves every sub-task",
    started.subtasks.every((x) => x.state === 0.25) && near(progress(started), 0.25));
  const one = setSubtaskState(mixed, "a", 1);
  check("sub-task state rolls up fractionally",
    near(progress(one), 2.5 / 3) && one.completed === false);
  check("legacy boolean reads as score", nodeScore(sub("x", true)) === 1 && nodeScore(sub("y", false)) === 0);
  check("nextTaskScore cycles and jumps over mixed progress",
    nextTaskScore(0) === 0.25 && nextTaskScore(0.58) === 1 && nextTaskScore(1) === 0);
  check("custom task states validated + sorted",
    taskStates({ weekStart: 6, theme: "light", taskStates: [
      { name: "Done", score: 1 }, { name: "Bad", score: 2 }, { name: "Half", score: 0.5 },
    ] }).map((d) => d.name).join(",") === "Half,Done");
  check("partial task rolls over, done task does not",
    rolledOverFor([todo({ id: "p", originDate: "2026-12-20", state: 0.5 })], "2026-12-22").length === 1 &&
    rolledOverFor([todo({ id: "d", originDate: "2026-12-20", completed: true, completedDate: "2026-12-20" })], "2026-12-22").length === 0);
}
{
  const prayer = { states: ["পড়ি নাই", "কাজা", "ওয়াক্ত", "জামাত"] } as never;
  check("habit states default to [Done]", habitStates({} as never).join() === "Done");
  check("habit partial credit index/(count-1)",
    near(habitStateScore(1, 4), 1 / 3) && near(habitStateScore(2, 4), 2 / 3) &&
    habitStateScore(3, 4) === 1 && habitStateScore(0, 1) === 1);
  check("habit tap cycle absent → lowest → … → top → absent",
    nextHabitScore(null, 4) === 0 && near(nextHabitScore(0, 4) ?? -1, 1 / 3) &&
    nextHabitScore(1, 4) === null && nextHabitScore(null, 1) === 1);
  check("streak threshold is the second state", near(habitStreakThreshold(4), 1 / 3));
  check("habit log score: legacy true, explicit 0, absent",
    habitLogScore({ "2026-12-22": { a: true, b: 0, c: 0.5 } }, "2026-12-22", "a") === 1 &&
    habitLogScore({ "2026-12-22": { b: 0 } }, "2026-12-22", "b") === 0 &&
    habitLogScore({}, "2026-12-22", "a") === null);
  check("state color runs red to green",
    stateColor(0).startsWith("rgb(220") && stateColor(1).startsWith("rgb(22"));
  void prayer;
}

/* -------------------------------------------------------------- misc helpers */

check("fmtAmount trims to 2dp", fmtAmount(2.75) === "2.75" && fmtAmount(2) === "2" &&
  fmtAmount(8 / 3) === "2.67");
check("safePct clamps and sanitises",
  safePct(150) === 100 && safePct(-5) === 0 && safePct(Number.NaN) === 0 &&
  safePct(Number.POSITIVE_INFINITY) === 0 && safePct(42.5) === 42.5);
check("fmtPct never rounds up to a false 100%",
  fmtPct(99.6) === "99%" && fmtPct(100) === "100%" && fmtPct(0) === "0%" &&
  fmtPct(Number.NaN) === "0%");
check("nowIso is strictly increasing",
  (() => { const a = nowIso(); const b = nowIso(); return b > a; })());
check("newId unique", new Set(Array.from({ length: 100 }, () => newId())).size === 100);
check("isImeComposing",
  isImeComposing({ nativeEvent: { isComposing: true } }) &&
  isImeComposing({ keyCode: 229 }) &&
  !isImeComposing({ keyCode: 13 }) && !isImeComposing({}));

/* --------------------------------------- per-task state-name overrides */
{
  const defs = taskStates(null);
  const names = renameStateName(undefined, 0.25, " খসড়া ");
  check("rename creates a per-task override, trimmed",
    names?.["0.25"] === "খসড়া" && nodeStateName(0.25, names, defs) === "খসড়া");
  check("override is task-wise: global defs and other tasks unchanged",
    defs[0]?.name === "Started" && nodeStateName(0.25, undefined, defs) === "Started" &&
    taskStateDefsFor(names, defs)[0]?.name === "খসড়া" &&
    taskStateDefsFor(undefined, defs)[0]?.name === "Started");
  check("blank rename clears the override",
    renameStateName(names, 0.25, "  ") === undefined);
  check("cleanStateNames drops garbage keys/values, keeps valid",
    JSON.stringify(cleanStateNames({ "0.5": " অর্ধেক ", "2": "x", "0": "y", "0.25": 42, "__proto__": "z" }))
      === JSON.stringify({ "0.5": "অর্ধেক" }) &&
    cleanStateNames("nope") === undefined && cleanStateNames({}) === undefined);
}

/* --------------------------------------- state slide-reorder (identity) */
{
  check("reorderList moves and clamps",
    reorderList(["a", "b", "c"], 2, 0).join() === "c,a,b" &&
    reorderList(["a", "b"], 5, 0).join() === "a,b");
  // Task defs: Done slides above Tried — slots stay, names move.
  const { defs, remap } = reorderTaskStateDefs(taskStates(null), 2, 1);
  check("task reorder keeps score slots, moves names",
    defs.map((d) => `${d.name}:${d.score}`).join() === "Started:0.25,Done:0.5,Tried:1");
  check("task reorder remap carries identity scores",
    remap.get(1) === 0.5 && remap.get(0.5) === 1 && !remap.has(0.25));
  const todo = {
    id: "t1", title: "T", state: 1, completed: true, stateNames: { "1": "শেষ" },
    subtasks: [
      { id: "s1", title: "A", state: 0.5, completed: false, subtasks: [] },
      { id: "s2", title: "B", state: 0.25, completed: false, subtasks: [] },
    ],
  } as unknown as Todo;
  const moved = remapTodoStateScores(todo, remap);
  check("stored task keeps state identity at new slot (Done 1→0.5, Tried 0.5→1)",
    moved.state === 0.5 && moved.completed === false &&
    moved.subtasks[0]?.state === 1 && moved.subtasks[0]?.completed === true &&
    moved.subtasks[1]?.state === 0.25);
  check("per-task name override follows its state",
    moved.stateNames?.["0.5"] === "শেষ" && moved.stateNames?.["1"] === undefined);
  check("unchanged todo returns same object (save skipped)",
    remapTodoStateScores(todo, new Map()) === todo);
  // Habit states: জামাত slides to second — logs keep identity.
  const hs = reorderHabitStates(["পড়ি নাই", "কাজা", "ওয়াক্ত", "জামাত"], 3, 1);
  check("habit reorder moves names, scores follow position",
    hs.states.join() === "পড়ি নাই,জামাত,কাজা,ওয়াক্ত" &&
    near(hs.remap.get(1) ?? -1, 1 / 3) && near(hs.remap.get(1 / 3) ?? -1, 2 / 3) &&
    near(hs.remap.get(2 / 3) ?? -1, 1) && !hs.remap.has(0));
  const logs = {
    "2026-12-20": { h1: true, h2: 0.5 },
    "2026-12-21": { h1: 1 / 3 },
    "2026-12-22": { h1: 0 },
  };
  const rl = remapHabitLogs(logs, "h1", hs.remap);
  check("habit logs keep identity (legacy true = top state → new slot)",
    near(rl.logs["2026-12-20"]?.h1 as number, 1 / 3) &&
    near(rl.logs["2026-12-21"]?.h1 as number, 2 / 3) &&
    rl.logs["2026-12-22"]?.h1 === 0 && rl.logs["2026-12-20"]?.h2 === 0.5 &&
    rl.changed.length === 2);
  check("no-op habit remap returns same logs",
    remapHabitLogs(logs, "h1", new Map()).logs === logs);
}

console.log(failures === 0 ? "\nAll lib checks passed." : `\n${failures} lib check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
