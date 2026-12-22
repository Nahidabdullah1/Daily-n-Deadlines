// Type contract for the hosted (web) backend actions.
//
// This file is types only — it ships no runtime code and holds no data.
// The client imports it with `import type`, so the bundle never pulls in
// server code. In the standalone Android/Windows shells these actions are
// never called: the on-device store is the truth (see
// client/src/lib/storage/index.ts, isStandaloneNative), and
// packaging/stubs/sdk-client.ts fails loudly if one ever is.
//
// Keeping the contract in the repo makes the client fully typecheckable
// from a fresh clone: `cd packaging && npm run typecheck`. The domain
// shapes below are the schema-v2 store; client/src/lib.ts derives its
// Todo/Habit/State types from loadState's return type.

export interface SubTask {
  id: string;
  title: string;
  description: string | null;
  completed: boolean;
  /** Multi-state score 0..1 (Started .25, Tried .5, Done 1). Absent on
   *  legacy data: completed=true reads as 1, false as 0. */
  state?: number;
  /** Per-task state-name overrides, keyed by score ("0.25" → "খসড়া").
   *  Absent = the global settings.taskStates names. Additive. */
  stateNames?: Record<string, string>;
  subtasks: SubTask[];
  updatedAt: string;
  deletedAt: string | null;
}

export interface Todo {
  id: string;
  scope: "daily" | "deadline";
  type: "single" | "nested";
  title: string;
  description: string | null;
  completed: boolean;
  /** Multi-state score 0..1 for a leaf task; branches derive it from leaves. */
  state?: number;
  /** Per-task state-name overrides, keyed by score ("0.25" → "খসড়া").
   *  Absent = the global settings.taskStates names. Additive. */
  stateNames?: Record<string, string>;
  subtasks: SubTask[];
  originDate: string | null;
  completedDate: string | null;
  autoRollover: boolean;
  startDate: string | null;
  endDate: string | null;
  isDemo: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface Habit {
  id: string;
  title: string;
  /** Ordered state names, low → high. Absent = ["Done"] (legacy). */
  states?: string[];
  order: number;
  startDate: string;
  archived: boolean;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface TaskStateDef { name: string; score: number }

export interface Settings {
  weekStart: number;
  theme: "light" | "dark";
  /** Customizable task states. Absent = Started/Tried/Done defaults. */
  taskStates?: TaskStateDef[];
}

export interface Tombstone {
  kind: "todo" | "habit" | "habitLog";
  id: string;
  date: string | null;
  deletedAt: string;
  updatedAt: string;
}

export interface State {
  schemaVersion: number;
  todos: Todo[];
  habits: Habit[];
  habitLogs: Record<string, Record<string, boolean | number>>;
  tombstones: Tombstone[];
  settings: Settings;
}

export declare const Actions: {
  loadState(args: { todayKey: string }): Promise<State>;
  upsertTodo(args: { todo: Todo }): Promise<{ ok: true }>;
  deleteTodo(args: { id: string }): Promise<{ ok: true }>;
  upsertHabit(args: { habit: Habit }): Promise<{ ok: true }>;
  deleteHabit(args: { id: string }): Promise<{ ok: true }>;
  restoreHabit(args: {
    habit: Habit;
    logs: Record<string, boolean | number>;
  }): Promise<{ ok: true }>;
  setHabitLog(args: {
    date: string;
    habitId: string;
    done: boolean | number;
    updatedAt: string;
  }): Promise<{ ok: true }>;
  saveSettings(args: { settings: Settings }): Promise<{ ok: true }>;
  clearDemoData(args: Record<string, never>): Promise<{ ok: true }>;
  replaceAll(args: {
    todos: Todo[];
    settings: Settings;
    habits: Habit[];
    habitLogs: State["habitLogs"];
  }): Promise<{ ok: true }>;
};

export type Actions = typeof Actions;
