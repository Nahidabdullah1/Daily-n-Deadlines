// Google Drive sync engine — pull → merge → apply → push, against one
// VISIBLE file: Focus/focus-data.json (drive.file scope).
//
// Why visible, not the hidden appDataFolder: Nahid wants to copy the
// file's link and hand it to an AI agent with Drive access. A hidden
// app-folder file has no shareable link; this one does (webViewLink).
// The link alone grants nothing — the file stays private until he shares
// it with a specific account in Drive. This app never sets
// anyone-with-the-link permissions.
//
// Offline: local edits set a persistent dirty flag and schedule a sync;
// a failed sync keeps the flag and retries on `online`, on visibility
// return, and on the next edit. The merge makes retries idempotent.

import type { Habit, State, SubTask, Todo } from "../../lib";
import { newId, nowIso } from "../../lib";
import {
  connectGoogle, disconnectGoogle, fetchWithTimeout, freshAccessToken, loadTokens,
  resetAuthCaches,
} from "./auth";
import {
  DRIVE_FILE_NAME, DRIVE_FOLDER_NAME, drivePlatform, loadDriveConfig, platformClientId,
  safeDriveLink,
} from "./config";
import {
  buildDoc, docContentKey, emptyRegistries, mergeStores, sanitizeDriveDoc,
  sanitizeRegistries,
  type DriveDoc, type MergedStore, type SyncRegistries,
} from "./merge";

export type DrivePhase =
  | "not-configured" // no client ID pasted yet — said plainly, no fake button
  | "disconnected"
  | "connecting"
  | "syncing"
  | "synced"
  | "offline" // edits queued on this device, will sync when back online
  | "error";

export interface DriveStatus {
  phase: DrivePhase;
  email: string | null;
  fileLink: string | null;
  fileId: string | null;
  lastSyncAt: string | null;
  message: string | null;
  dirty: boolean;
}

const REG_KEY = "focus-drive:registries-v1";
const META_KEY = "focus-drive:meta-v1";

interface DriveMeta {
  fileId: string | null;
  fileLink: string | null;
  folderId: string | null;
  lastSyncAt: string | null;
  dirty: boolean;
  deviceId: string;
}

function loadMeta(): DriveMeta {
  try {
    const raw = localStorage.getItem(META_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    const m = (parsed && typeof parsed === "object" ? parsed : {}) as Partial<DriveMeta>;
    const strOrNull = (v: unknown): string | null =>
      typeof v === "string" && v ? v : null;
    return {
      fileId: strOrNull(m.fileId),
      fileLink: safeDriveLink(strOrNull(m.fileLink)),
      folderId: strOrNull(m.folderId),
      lastSyncAt: strOrNull(m.lastSyncAt),
      dirty: m.dirty === true,
      deviceId: typeof m.deviceId === "string" && m.deviceId ? m.deviceId : newId(),
    };
  } catch {
    return { fileId: null, fileLink: null, folderId: null, lastSyncAt: null, dirty: false, deviceId: newId() };
  }
}

export function loadRegistries(): SyncRegistries {
  try {
    const raw = localStorage.getItem(REG_KEY);
    if (!raw) return emptyRegistries();
    // Same strict sanitize as the remote doc: local storage is not trusted
    // either (another script/extension could have written it).
    return sanitizeRegistries(JSON.parse(raw)) ?? emptyRegistries();
  } catch {
    return emptyRegistries();
  }
}

function saveRegistries(reg: SyncRegistries): void {
  try { localStorage.setItem(REG_KEY, JSON.stringify(reg)); } catch { /* blocked */ }
}

/* ------------------------------------------------------- local recording */
/* Called by App handlers so deletions/ticks carry stamps the merge can use. */

export function recordSubtaskDeletions(todoId: string, removedIds: string[]): void {
  if (removedIds.length === 0) return;
  const reg = loadRegistries();
  const stamp = nowIso();
  const known = new Set(reg.subtaskTombstones.map((t) => `${t.todoId}|${t.id}`));
  for (const id of removedIds)
    if (!known.has(`${todoId}|${id}`)) reg.subtaskTombstones.push({ todoId, id, deletedAt: stamp });
  saveRegistries(reg);
}

export function clearSubtaskTombstones(todoId: string, liveIds: Set<string>): void {
  const reg = loadRegistries();
  const next = reg.subtaskTombstones.filter((t) => !(t.todoId === todoId && liveIds.has(t.id)));
  if (next.length !== reg.subtaskTombstones.length) {
    reg.subtaskTombstones = next;
    saveRegistries(reg);
  }
}

export function recordHabitStamp(date: string, habitId: string, done: boolean | number, stamp: string): void {
  const reg = loadRegistries();
  const score = done === true ? 1 : done === false ? null : Math.min(1, Math.max(0, done));
  reg.habitLogStamps[`${date}|${habitId}`] = { done: score !== null && score > 0, score, updatedAt: stamp };
  saveRegistries(reg);
}

export function recordSettingsStamp(): void {
  const reg = loadRegistries();
  reg.settingsUpdatedAt = nowIso();
  saveRegistries(reg);
}

/* ---------------------------------------------------------------- engine */

export interface DriveHost {
  getState: () => State | null;
  /** Apply a merged store locally (React state + cache + backend diff). */
  applyMerged: (merged: MergedStore) => void;
}

class DriveEngine {
  private host: DriveHost | null = null;
  private meta: DriveMeta = loadMeta();
  private listeners = new Set<() => void>();
  private timer: number | null = null;
  private running: Promise<void> | null = null;
  /** Bumped on every local edit; a sync only clears `dirty` when the
   *  generation it started with is still current at the end. */
  private editGeneration = 0;
  private rerunRequested = false;
  /** Serializes doSync and replaceRemote — they must never interleave. */
  private lockChain: Promise<void> = Promise.resolve();
  private currentToken: string | null = null;
  private phase: DrivePhase = "disconnected";
  private message: string | null = null;
  private snapshot: DriveStatus | null = null;

  constructor() {
    if (typeof window !== "undefined") {
      window.addEventListener("online", () => { if (this.meta.dirty) void this.syncNow(); });
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && this.isConnected()) void this.syncNow();
      });
    }
    this.refreshPhase();
  }

  attach(host: DriveHost): void {
    this.host = host;
    if (this.isConnected()) void this.syncNow();
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private emit(): void {
    this.snapshot = null; // useSyncExternalStore needs a stable snapshot
    for (const fn of this.listeners) fn();
  }

  private saveMeta(): void {
    try { localStorage.setItem(META_KEY, JSON.stringify(this.meta)); } catch { /* blocked */ }
  }

  isConfigured(): boolean {
    return platformClientId(loadDriveConfig(), drivePlatform()) !== "";
  }

  isConnected(): boolean {
    return loadTokens() !== null;
  }

  private refreshPhase(): void {
    if (this.phase === "connecting" || this.phase === "syncing") return;
    if (!this.isConfigured()) this.phase = "not-configured";
    else if (!this.isConnected()) this.phase = "disconnected";
    else if (this.meta.dirty && typeof navigator !== "undefined" && !navigator.onLine) this.phase = "offline";
    else if (this.phase === "not-configured" || this.phase === "disconnected") this.phase = "synced";
  }

  status = (): DriveStatus => {
    if (!this.snapshot) {
      this.refreshPhase();
      this.snapshot = {
        phase: this.phase,
        email: loadTokens()?.email ?? null,
        fileLink: this.meta.fileLink,
        fileId: this.meta.fileId,
        lastSyncAt: this.meta.lastSyncAt,
        message: this.message,
        dirty: this.meta.dirty,
      };
    }
    return this.snapshot;
  };

  /** Config pasted/cleared in Settings. The old file/folder ids belong to
   *  the old account/config — forget them; tokens bound to a different
   *  client ID already read as disconnected (see auth.loadTokens). */
  configChanged(): void {
    resetAuthCaches();
    this.resetMeta();
    this.phase = "disconnected";
    this.message = null;
    this.refreshPhase();
    this.emit();
  }

  private resetMeta(): void {
    this.meta.fileId = null;
    this.meta.fileLink = null;
    this.meta.folderId = null;
    this.meta.lastSyncAt = null;
    this.currentToken = null;
    this.saveMeta();
  }

  async connect(): Promise<void> {
    this.phase = "connecting";
    this.message = null;
    this.emit();
    try {
      await connectGoogle();
      this.phase = "synced";
      this.emit();
      await this.syncNow();
    } catch (err) {
      this.phase = this.isConnected() ? "error" : "disconnected";
      this.message = err instanceof Error ? err.message : "Google connect failed.";
      this.refreshPhase();
      this.emit();
    }
  }

  async disconnect(): Promise<void> {
    await disconnectGoogle();
    this.resetMeta(); // file/folder ids belong to the disconnected account
    this.phase = "disconnected";
    this.message = null;
    this.refreshPhase();
    this.emit();
  }

  /** A local edit happened: queue + debounce. No-op until connected. */
  schedule(): void {
    this.editGeneration++;
    if (!this.isConnected()) return;
    this.meta.dirty = true;
    this.saveMeta();
    if (this.running) {
      // Edit landed mid-sync: the running sync must not clear dirty over
      // it, and another pass is queued the moment it finishes.
      this.rerunRequested = true;
    } else {
      if (this.timer !== null) window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => void this.syncNow(), 2500);
    }
    this.emit();
  }

  syncNow(): Promise<void> {
    if (this.running) {
      this.rerunRequested = true;
      return this.running;
    }
    if (!this.isConnected() || !this.host) return Promise.resolve();
    if (this.timer !== null) { window.clearTimeout(this.timer); this.timer = null; }
    this.running = this.withLock(() => this.doSync())
      .catch(() => undefined)
      .finally(() => {
        this.running = null;
        if (this.rerunRequested) {
          this.rerunRequested = false;
          void this.syncNow();
        }
      });
    return this.running;
  }

  /** One Drive writer at a time: doSync and replaceRemote share this. */
  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lockChain.then(fn, fn);
    this.lockChain = run.then(() => undefined, () => undefined);
    return run;
  }

  /**
   * Whole-store replace (JSON import / clear demo): the imported store is
   * the truth, so push it over the Drive doc — but tombstone every id it
   * removed, so another device merging later honours the replacement
   * instead of resurrecting the old store.
   */
  async replaceRemote(next: State, previous: State): Promise<void> {
    this.editGeneration++;
    const generation = this.editGeneration;
    const stamp = nowIso();
    const nextTodoIds = new Set(next.todos.map((t: Todo) => t.id));
    const nextHabitIds = new Set(next.habits.map((h: Habit) => h.id));
    const tombstones = [...next.tombstones];
    for (const t of previous.todos)
      if (!nextTodoIds.has(t.id))
        tombstones.push({ kind: "todo", id: t.id, date: null, deletedAt: stamp, updatedAt: stamp });
    for (const h of previous.habits)
      if (!nextHabitIds.has(h.id))
        tombstones.push({ kind: "habit", id: h.id, date: null, deletedAt: stamp, updatedAt: stamp });
    // Registries reset to the imported truth: subtask tombstones from the
    // old store must not delete imported sub-tasks, and habit stamps are
    // rebuilt from the imported logs at the replace stamp.
    const habitLogStamps: SyncRegistries["habitLogStamps"] = Object.create(null);
    for (const [date, byHabit] of Object.entries(next.habitLogs ?? {}))
      for (const [habitId, done] of Object.entries(byHabit as Record<string, unknown>))
        if (done === true) habitLogStamps[`${date}|${habitId}`] = { done: true, score: 1, updatedAt: stamp };
        else if (typeof done === "number" && Number.isFinite(done)) {
          const score = Math.min(1, Math.max(0, done));
          habitLogStamps[`${date}|${habitId}`] = { done: score > 0, score, updatedAt: stamp };
        }
    const registries: SyncRegistries = {
      subtaskTombstones: [],
      habitLogStamps,
      settingsUpdatedAt: stamp,
    };
    saveRegistries(registries);
    // Every entity carries the replace stamp, so a device still holding
    // the old store cannot win any field back on its next merge.
    const bumpSubs = (subs: State["todos"][number]["subtasks"]): State["todos"][number]["subtasks"] =>
      subs.map((n: SubTask) => ({ ...n, updatedAt: stamp, subtasks: bumpSubs(n.subtasks ?? []) }));
    const replaced: State = {
      ...next,
      tombstones,
      todos: next.todos.map((t: Todo) => ({ ...t, updatedAt: stamp, subtasks: bumpSubs(t.subtasks ?? []) })),
      habits: next.habits.map((h: Habit) => ({ ...h, updatedAt: stamp })),
    };
    const merged: MergedStore = { state: replaced, registries };
    if (!this.isConnected()) return;
    // Same lock as doSync: a replace must never interleave with a sync
    // that is mid-download/upload of the pre-replace store.
    await this.withLock(async () => {
      const token = await freshAccessToken();
      if (!token) { this.meta.dirty = true; this.saveMeta(); this.schedule(); return; }
      try {
        const file = await this.ensureFile(token);
        await this.upload(token, file.id, buildDoc(merged, this.meta.deviceId, stamp));
        // Only clear dirty if no edit landed while we were uploading.
        if (this.editGeneration === generation) this.meta.dirty = false;
        else { this.meta.dirty = true; this.rerunRequested = true; }
        this.meta.lastSyncAt = stamp;
        this.saveMeta();
        this.phase = "synced";
        this.message = null;
      } catch {
        this.meta.dirty = true;
        this.saveMeta();
      }
      this.emit();
    });
    if (this.rerunRequested && !this.running) {
      this.rerunRequested = false;
      void this.syncNow();
    }
  }

  /* ---------------------------------------------------------- Drive REST */

  /** Authenticated Drive fetch: 15s timeout, and on 401 exactly one
   *  forced token refresh + retry (the cached token may be dead even
   *  when its expiry clock says otherwise). */
  private async authedFetch(token: string, url: string, init?: RequestInit): Promise<Response> {
    const attempt = (tok: string) =>
      fetchWithTimeout(url, {
        ...init,
        headers: { Authorization: `Bearer ${tok}`, ...(init?.headers ?? {}) },
      });
    let res = await attempt(this.currentToken ?? token);
    if (res.status === 401) {
      const refreshed = await freshAccessToken(true);
      if (refreshed && refreshed !== (this.currentToken ?? token)) {
        this.currentToken = refreshed;
        res = await attempt(refreshed);
      }
    }
    return res;
  }

  private async api<T>(token: string, path: string, init?: RequestInit): Promise<T> {
    const res = await this.authedFetch(token, `https://www.googleapis.com${path}`, init);
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      const err = new Error(
        `Drive request failed (${res.status}). ${detail.slice(0, 160)}`,
      ) as Error & { status: number };
      err.status = res.status;
      throw err;
    }
    return (await res.json()) as T;
  }

  private async findFolder(token: string): Promise<string> {
    if (this.meta.folderId) return this.meta.folderId;
    const q = encodeURIComponent(
      `name='${DRIVE_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`,
    );
    const found = await this.api<{ files?: { id: string }[] }>(
      token, `/drive/v3/files?q=${q}&spaces=drive&fields=files(id,name)`,
    );
    let id = found.files?.[0]?.id;
    if (!id) {
      const created = await this.api<{ id: string }>(token, "/drive/v3/files?fields=id", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: DRIVE_FOLDER_NAME, mimeType: "application/vnd.google-apps.folder" }),
      });
      id = created.id;
    }
    this.meta.folderId = id;
    this.saveMeta();
    return id;
  }

  private async ensureFile(token: string): Promise<{ id: string; webViewLink: string | null }> {
    if (this.meta.fileId) {
      try {
        const meta = await this.api<{ id: string; webViewLink?: string; trashed?: boolean }>(
          token, `/drive/v3/files/${this.meta.fileId}?fields=id,webViewLink,trashed`,
        );
        if (!meta.trashed) {
          this.meta.fileLink = safeDriveLink(meta.webViewLink) ?? this.meta.fileLink;
          this.saveMeta();
          return { id: meta.id, webViewLink: this.meta.fileLink };
        }
        // Trashed in Drive: fall through and recreate.
      } catch (err) {
        // Only a real 404 means "gone". A 403/429/5xx/network failure must
        // NOT silently create a second file and orphan the first.
        if ((err as { status?: number }).status !== 404) throw err;
      }
      this.meta.fileId = null;
      this.meta.fileLink = null;
    }
    const folderId = await this.findFolder(token);
    const q = encodeURIComponent(
      `name='${DRIVE_FILE_NAME}' and '${folderId}' in parents and trashed=false`,
    );
    const found = await this.api<{ files?: { id: string; webViewLink?: string; modifiedTime?: string }[] }>(
      token, `/drive/v3/files?q=${q}&spaces=drive&fields=files(id,name,webViewLink,modifiedTime)&orderBy=modifiedTime desc`,
    );
    const existing = found.files?.[0];
    if (existing) {
      this.meta.fileId = existing.id;
      this.meta.fileLink = safeDriveLink(existing.webViewLink);
      this.saveMeta();
      return { id: existing.id, webViewLink: this.meta.fileLink };
    }
    // First connect anywhere: create the visible file with an empty doc;
    // doSync immediately merges local data in and uploads the real store.
    const empty = buildDoc(
      { state: { schemaVersion: 2, todos: [], habits: [], habitLogs: {}, tombstones: [], settings: { weekStart: 6, theme: "light" } }, registries: emptyRegistries() },
      this.meta.deviceId, nowIso(),
    );
    const boundary = `focus-${newId()}`;
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify({ name: DRIVE_FILE_NAME, parents: [folderId], mimeType: "application/json" })}\r\n` +
      `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(empty, null, 2)}\r\n--${boundary}--`;
    const created = await this.api<{ id: string; webViewLink?: string }>(
      token, "/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink",
      { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body },
    );
    this.meta.fileId = created.id;
    this.meta.fileLink = safeDriveLink(created.webViewLink);
    this.saveMeta();
    return { id: created.id, webViewLink: this.meta.fileLink };
  }

  private async download(token: string, fileId: string): Promise<DriveDoc | null> {
    const res = await this.authedFetch(
      token, `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
    );
    if (!res.ok) {
      const err = new Error(`Drive download failed (${res.status}).`) as Error & { status: number };
      err.status = res.status;
      throw err;
    }
    const MAX_BYTES = 10_000_000;
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > MAX_BYTES)
      throw new Error("focus-data.json is over 10 MB — sync paused so nothing is overwritten.");
    const text = await res.text();
    if (new TextEncoder().encode(text).length > MAX_BYTES)
      throw new Error("focus-data.json is over 10 MB — sync paused so nothing is overwritten.");
    if (!text.trim()) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("focus-data.json is not valid JSON — sync paused so nothing is overwritten. Fix or delete the file in Drive, then Sync now.");
    }
    // Strict sanitize (field types, stamps, dangerous keys, caps). A
    // malformed doc pauses sync — it is never merged and never overwritten.
    const doc = sanitizeDriveDoc(parsed);
    if (!doc)
      throw new Error("focus-data.json does not look like a Focus sync file — sync paused so nothing is overwritten. Fix or delete the file in Drive, then Sync now.");
    return doc;
  }

  private async upload(token: string, fileId: string, doc: DriveDoc): Promise<void> {
    const res = await this.authedFetch(
      token,
      `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media&fields=id,webViewLink,modifiedTime`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(doc, null, 2),
      },
    );
    if (!res.ok) {
      const err = new Error(`Drive upload failed (${res.status}).`) as Error & { status: number };
      err.status = res.status;
      throw err;
    }
    const meta = (await res.json().catch(() => ({}))) as { webViewLink?: string };
    const link = safeDriveLink(meta.webViewLink);
    if (link) this.meta.fileLink = link;
  }

  private async doSync(): Promise<void> {
    const host = this.host;
    if (!host) return;
    if (!host.getState()) return;
    const token = await freshAccessToken();
    if (!token) {
      this.phase = "error";
      this.message = "Google session expired — tap Connect Google again. Your data on this device is safe.";
      this.emit();
      return;
    }
    this.currentToken = token;
    this.phase = "syncing";
    this.message = null;
    this.emit();
    try {
      // Re-merge loop: an edit that lands after our snapshot (during
      // download or upload) bumps editGeneration. We merge against the
      // NEWEST local state after download, and if the generation moved
      // again during upload we go around once more — an edit is never
      // overwritten by applyMerged nor cleared out of `dirty` unsynced.
      const MAX_PASSES = 5;
      for (let pass = 0; pass < MAX_PASSES; pass++) {
        const generation = this.editGeneration;
        const file = await this.ensureFile(this.currentToken ?? token);
        const remote = await this.download(this.currentToken ?? token, file.id);
        const local = host.getState();
        if (!local) return;
        const merged = mergeStores(local, loadRegistries(), remote);
        saveRegistries(merged.registries);
        host.applyMerged(merged);
        const doc = buildDoc(merged, this.meta.deviceId, nowIso());
        if (!remote || docContentKey(doc) !== docContentKey(remote)) {
          await this.upload(this.currentToken ?? token, file.id, doc);
        }
        if (this.editGeneration === generation) {
          this.meta.dirty = false;
          this.meta.lastSyncAt = nowIso();
          this.saveMeta();
          this.phase = "synced";
          this.message = null;
          this.emit();
          return;
        }
        // Edited mid-pass: dirty stays set; loop with the fresh state.
        this.meta.dirty = true;
        this.saveMeta();
      }
      // Still changing after the cap: stay dirty and queue another sync
      // instead of spinning here forever.
      this.rerunRequested = true;
      this.phase = "synced";
      this.message = null;
    } catch (err) {
      const offline = typeof navigator !== "undefined" && !navigator.onLine;
      this.meta.dirty = true;
      this.saveMeta();
      this.phase = offline ? "offline" : "error";
      this.message = offline
        ? "Offline — changes are saved on this device and will sync when you are back online."
        : err instanceof Error ? err.message : "Drive sync failed.";
    }
    this.emit();
  }
}

export const drive = new DriveEngine();
