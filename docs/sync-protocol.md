# Google Drive sync protocol

Sync is optional. Until you connect a Google account the app is fully
local and says so plainly. When you do connect, your store syncs
through **one visible file in your own Drive** — there is no server of
ours in the middle, and no account with us.

> Setup (free, ~5 minutes, your own OAuth client IDs):
> [`../packaging/GOOGLE_CLOUD_SETUP.md`](../packaging/GOOGLE_CLOUD_SETUP.md).
> This document explains how the sync itself behaves once connected.

## The file

- **Location:** `Focus/focus-data.json` in your Drive.
- **Scope:** `drive.file` — the app can touch only files it created or
  you opened with it, never the rest of your Drive.
- **Visible on purpose**, not the hidden app-data folder: the file has
  a link you can copy (**Copy Drive link** in Settings) and share with
  a specific person or AI agent. The link alone grants nothing; the
  app never makes the file anyone-with-the-link. Sharing is your call,
  in Drive's own share dialog.

```jsonc
{
  "app": "focus-today-deadlines",
  "kind": "focus-drive-sync",
  "schemaVersion": 2,
  "updatedAt": "…",          // when this document was written
  "deviceId": "…",           // which device wrote it last
  "state": { /* the whole schema-v2 store — see data-model.md */ },
  "subtaskTombstones": [ /* deleted sub-task records */ ],
  "habitLogStamps": { "2026-12-22|<habitId>": { "done": true, "updatedAt": "…" } },
  "settingsUpdatedAt": "…"
}
```

The three extra registries carry what the store alone cannot express:
which sub-tasks were deleted (so another device cannot resurrect
them), the stamp of every habit tick *and untick*, and when settings
last changed.

## One sync, step by step

Every sync is **pull → merge → apply → push**
(`client/src/lib/drive/engine.ts`):

1. Download `focus-data.json` (if it exists yet).
2. Strict-validate it (`sanitizeDriveDoc`). The file is untrusted
   input — anyone you shared it with can edit it. Malformed JSON, a
   wrong shape, a file over 10 MB → sync **pauses with a clear
   message** and nothing is overwritten. Fix or delete the file in
   Drive, then tap **Sync now**.
3. Merge local + remote with the pure function in
   `client/src/lib/drive/merge.ts` (rules below).
4. Apply the merged store locally, then upload it back — but only if
   the content actually changed, so a no-op sync never rewrites the
   file.

Sync runs on app open, shortly after an edit (debounced), when the
app returns to the foreground, when the connection comes back, and on
**Sync now**. Offline edits set a persistent dirty flag and queue
safely; the merge makes every retry idempotent.

## Merge rules

The merge is deterministic and commutative: merging A into B gives
the same result as B into A, so devices converge instead of
flip-flopping.

| Situation | Result |
| --- | --- |
| Same todo/habit/sub-task edited on both devices | The version with the newer `updatedAt` wins the fields. Exact tie → canonical-content tiebreak, same winner from either direction |
| Different sub-tasks ticked on phone and laptop | **Both ticks survive** — sub-tasks merge recursively inside their todo |
| Deleted on one device | A tombstone newer than the entity deletes it everywhere |
| Deleted, then Undo | The revived entity is newer than its tombstone, so it comes back |
| Habit ticked here, unticked there | Per `(date, habitId)`, the newer stamp wins; an untick is a stamped `done: false`, never just an absence |
| Settings changed on both | Last write wins, by the settings stamp |
| Entity exists on one side only | Kept. Absence means "not seen yet" — only a tombstone means "deleted" |
| First connect from an empty device | It adopts everything from Drive and wipes nothing |
| Clock skewed into the future | Stamps >5 min ahead are clamped to now, so a bad clock wins at most once |
| Very old tombstones / habit stamps | Pruned after 180 days (ticks and unticks by the same rule) |

Completion state is re-derived after merging: if the merged leaves
are all done, the todo is done and `completedDate` is set (earliest
recorded date, else the winning stamp's day); if a merge reopens it,
`completedDate` clears.

Whole-store replace (JSON import / clear demo data) is the one
exception to gentle merging: the imported store is the truth, so it
is pushed over the Drive document — but every id it removed is
tombstoned first, so another device honours the replacement instead
of resurrecting the old store.

## Sign-in, per platform

There are **no baked-in Google credentials** in this app. You create a
free Google Cloud project and paste your own OAuth client IDs once in
Settings → Google Drive sync on each device; they are stored only on
that device.

| Platform | Flow | What you paste |
| --- | --- | --- |
| Web | Google Identity Services in the browser | Web client ID |
| Android | Native Google Sign-In plugin; app matched by package name `com.nahid.focus` + signing SHA-1 | Web client ID (as server client ID) |
| Windows | System browser + loopback redirect + PKCE (Rust only runs the loopback listener) | Desktop client ID + secret |

Honest consequences of the free "Testing" consent screen: Google
shows an "unverified app" warning once on connect (it is your own
app), and refresh tokens can expire after ~7 days, so the EXE may ask
you to tap **Connect Google** again about once a week. Data is never
lost — it waits on the device. Android token renewal re-runs sign-in,
usually silently after the first account pick.

## What sync never does

- Never uploads anything before you connect an account.
- Never touches Drive files other than its own `Focus/focus-data.json`
  (that is what the `drive.file` scope guarantees).
- Never makes the file public or anyone-with-the-link.
- Never overwrites a malformed remote file — it pauses and tells you.
- Never lets an empty store wipe a non-empty one.

## Proof tests

`packaging/tests/merge.test.ts` exercises the merge directly (plain
asserts, no framework): empty-device adoption, newer-wins, concurrent
sub-task ticks, tombstone delete/undo, stamped unticks, offline
union, idempotence, tie commutativity, and the sanitize rejections
(prototype-pollution keys, bad stamps, excess depth, …).

```bash
cd packaging && npm test
```

Any change to merge behaviour must add a case there — see
[development.md](development.md).


## Multi-state (2026-12-22)

Tasks and sub-tasks carry an optional `state` score in [0,1]
(Started .25 / Tried .5 / Done 1 by default; definitions live in
`settings.taskStates`). Habits carry optional ordered `states` names;
a habit log value is `true` (full), a number score in [0,1] (partial,
including an explicit 0 for the lowest state), or absent. Legacy
booleans read losslessly (true = 1). Drive merge stamps carry the
score (`habitLogStamps[].score`, null = absent) and sanitize rejects
out-of-range scores, so a shared-file edit cannot inject garbage.
