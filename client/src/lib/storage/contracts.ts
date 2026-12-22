// Storage contracts — the UI depends on these interfaces, never on a vendor.
//
// Shipped today: LocalStorageAdapter (instant offline mirror + crash-safe
// outbox) and MuseDbAdapter (the Muse Space backend), driven by the
// DebouncedSync engine in ./index.ts. Google Drive sync is real since
// 2026-12-22 (../drive/): one VISIBLE document, Focus/focus-data.json,
// drive.file scope, merged entity-by-entity by `updatedAt`, honouring
// `deletedAt` tombstones (schema v2). Visible on purpose — its link can be
// copied and shared with a specific account or AI agent; the hidden
// appDataFolder has no shareable link.

import type { Habit, Settings, State, Todo } from "../../lib";

export type SyncStatus = "synced" | "syncing" | "offline";

/** Synchronous local persistence: a tick is durable on-device in the same frame. */
export interface StorageAdapter {
  read(): State | null;
  /**
   * True when the write landed, false when storage was full/blocked.
   * Callers may ignore the result (the old void contract), but a failure
   * is never silent: the adapter also reports it through the storage
   * error hook in ./index.ts (setStorageErrorListener).
   */
  write(state: State): boolean;
}

/** The durable backend behind the local mirror (Muse today; SQLite in Tauri/Capacitor). */
export interface RemoteAdapter {
  load(todayKey: string): Promise<State>;
  upsertTodo(todo: Todo): Promise<void>;
  deleteTodo(id: string): Promise<void>;
  upsertHabit(habit: Habit): Promise<void>;
  deleteHabit(id: string): Promise<void>;
  restoreHabit(habit: Habit, logs: Record<string, boolean | number>): Promise<void>;
  setHabitLog(date: string, habitId: string, done: boolean | number, updatedAt: string): Promise<void>;
  saveSettings(settings: Settings): Promise<void>;
  clearDemoData(): Promise<void>;
  replaceAll(state: State): Promise<void>;
}

/** Non-blocking, debounced, latest-write-wins push of local changes. */
export interface SyncEngine {
  upsert(todo: Todo): void;
  remove(id: string): void;
  upsertHabit(habit: Habit): void;
  removeHabit(id: string): void;
  restoreHabit(habit: Habit, logs: Record<string, boolean | number>): void;
  setHabitLog(date: string, habitId: string, done: boolean | number): void;
  saveSettings(settings: Settings): void;
  /** Best-effort immediate drain (visibilitychange / pagehide / beforeunload). */
  flush(): Promise<void>;
}

/**
 * Google Drive sync contract (implemented in ../drive/engine.ts).
 * The document is the whole schema-v2 store as a visible Drive file,
 * Focus/focus-data.json, under the drive.file scope. Merge rule, per
 * entity id: the higher `updatedAt` wins; a tombstone whose `deletedAt`
 * is newer than the entity's `updatedAt` deletes it; sub-tasks merge
 * recursively; habit ticks merge per (date, habitId) by stamp, unticks
 * included. Every sync is pull → merge → push, so no etag dance is needed
 * at this file size.
 */
export interface CloudSyncProvider {
  readonly name: "google-drive";
  isSignedIn(): Promise<boolean>;
  pull(): Promise<{ state: State; etag: string } | null>;
  push(state: State, etag: string | null): Promise<{ etag: string }>;
  merge(local: State, remote: State): State;
}
