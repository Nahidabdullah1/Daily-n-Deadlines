# Data model

Everything the app knows lives in **one store** (schema v2). The same
shape is used in localStorage, in JSON export/import, and inside the
Google Drive sync file — there is no second format to translate.

The TypeScript definitions live in `server/src/actions.ts` (types only;
the client derives its `Todo` / `Habit` / `State` types from them).
Validation and migration live in `client/src/lib/storage/index.ts`
(`migrateState`) and, for the Drive document, in
`client/src/lib/drive/merge.ts` (`sanitizeDriveDoc`).

## The store

```jsonc
{
  "schemaVersion": 2,
  "todos": [ /* Todo[] — daily tasks AND deadlines, told apart by scope */ ],
  "habits": [ /* Habit[] */ ],
  "habitLogs": { "2026-12-22": { "<habitId>": true } },
  "tombstones": [ /* Tombstone[] — deletion records for sync */ ],
  "settings": { "weekStart": 6, "theme": "light" }
}
```

### Todo

One type serves both blue Today tasks and amber Deadlines; `scope`
decides which system counts it.

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Unique id (UUID where available) |
| `scope` | `"daily"` \| `"deadline"` | Which percentage system owns it |
| `type` | `"single"` \| `"nested"` | Derived: `"nested"` exactly when `subtasks` is non-empty |
| `title` | string | |
| `description` | string \| null | Optional, shown behind a 📄 toggle |
| `completed` | boolean | For nested tasks, derived: true exactly when all leaves are done |
| `subtasks` | SubTask[] | Recursive — sub-tasks can have sub-tasks, unlimited depth in the UI (import/sync validation caps depth at 32 as a safety net) |
| `originDate` | `YYYY-MM-DD` \| null | Daily tasks: the day the task belongs to. **Never rewritten by rollover** — the `(from …)` badge reads this |
| `completedDate` | `YYYY-MM-DD` \| null | Set exactly while the task is fully done; cleared if reopened |
| `autoRollover` | boolean | Daily tasks: carry into Today while unfinished (default true) |
| `startDate` / `endDate` | `YYYY-MM-DD` \| null | Deadlines: the span the countdown pill reads |
| `isDemo` | boolean | Demo/seed data, removable in one tap |
| `sortOrder` | number | Manual ordering |
| `createdAt` / `updatedAt` | ISO timestamp | `updatedAt` is the sync merge key — strictly increasing per device |
| `deletedAt` | ISO timestamp \| null | Soft-delete stamp; null while alive |

### SubTask

```jsonc
{
  "id": "…",
  "title": "Section 3",
  "description": null,
  "completed": false,          // branch: derived from its leaves
  "subtasks": [ /* SubTask[] — same shape, recursively */ ],
  "updatedAt": "2026-12-22T…Z",
  "deletedAt": null
}
```

Progress is **leaf-weighted**: only leaves (nodes with no children)
count. A deadline of 14 sections × 60 videos with 7 videos ticked is
`7/60 · 12%`, regardless of how the videos are grouped. Ticking a
branch ticks all its leaves; ancestor flags are re-derived bottom-up
after every change.

### Habit + habitLogs

Habits are a separate collection — they never enter task or deadline
percentages, and they never roll over.

| Field | Type | Meaning |
| --- | --- | --- |
| `id` / `title` | string | |
| `order` | number | Display order |
| `startDate` | `YYYY-MM-DD` | Days before this are not counted as missed |
| `archived` | boolean | Hidden without deleting history |
| `isDemo` | boolean | |
| `createdAt` / `updatedAt` / `deletedAt` | ISO / null | Same sync stamps as todos |

Ticks live in `habitLogs`: `dateKey → habitId → true`. Only `true` is
stored in the log itself; an *untick* is remembered for sync as a
stamped `done: false` record (see [sync-protocol.md](sync-protocol.md)),
never as a mere absence — otherwise another device could resurrect the
tick.

### Tombstone

A deletion that must travel to other devices:

```jsonc
{ "kind": "todo" | "habit" | "habitLog",
  "id": "<entity id>",
  "date": "2026-12-22" | null,   // habitLog only
  "deletedAt": "…", "updatedAt": "…" }
```

Rule of thumb for the whole model: **absence means "not seen yet",
only a tombstone means "deleted".** That is what makes first connect
safe — an empty new device adopts everything and wipes nothing.
Tombstones older than 180 days are pruned during merge.

### Settings

| Field | Values | Meaning |
| --- | --- | --- |
| `weekStart` | 0–6 (default 6 = Saturday) | First day of the week in calendar, week view and stats |
| `theme` | `"light"` \| `"dark"` | |

## Dates vs timestamps — two different things

- **Calendar dates** (`originDate`, `startDate`, habit log keys…) are
  local `YYYY-MM-DD` strings. They are never derived from a UTC
  instant, so "today" is correct at 2 AM in Dhaka. The app's "today"
  is computed in the `Asia/Dhaka` timezone.
- **Sync stamps** (`createdAt`, `updatedAt`, `deletedAt`) are ISO
  instants, compared with `Date.parse`, never lexicographically.
  `nowIso()` guarantees strictly increasing stamps on a device, so
  rapid-fire ticks still have a decidable order. A stamp more than
  5 minutes in the future is clamped to now during merge, so a skewed
  clock cannot win forever.

## Where the store lives

| Place | Key / file | Notes |
| --- | --- | --- |
| On device | localStorage `focus-today-deadlines:v1` | Synchronous mirror; written in the same tick as every change |
| On device | localStorage `focus-today-deadlines:outbox-v2` | Pending backend ops (hosted web only) |
| On device | localStorage `focus-drive:*` | Drive config (your OAuth client IDs), tokens, meta, sync registries |
| Google Drive | `Focus/focus-data.json` | The whole store + sync registries, visible file, `drive.file` scope |
| Export | JSON file you save | Same store shape; import validates and rejects empty/invalid files |

## Migration & validation

Any store entering the app from outside (old backup, hand-edited JSON,
corrupt mirror) passes through `migrateState`: a strict whitelist
rebuild, field by field. V1 stores (pre-sync) migrate losslessly —
`updatedAt` backfills from `createdAt`, `deletedAt` starts null.
Duplicate ids keep the first copy; invalid dates/stamps are dropped or
floored, never guessed as "now" (a corrupt stamp must lose every
merge, not win one).

The Drive document is validated even more strictly
(`sanitizeDriveDoc`), because anyone the file is shared with can edit
it: unknown/dangerous keys (`__proto__`, `constructor`, …), oversized
arrays/strings, excess nesting or a wrong field type anywhere makes
the whole document malformed → sync pauses and nothing is overwritten.


## Multi-state (2026-12-22)

Tasks and sub-tasks carry an optional `state` score in [0,1]
(Started .25 / Tried .5 / Done 1 by default; definitions live in
`settings.taskStates`). Habits carry optional ordered `states` names;
a habit log value is `true` (full), a number score in [0,1] (partial,
including an explicit 0 for the lowest state), or absent. Legacy
booleans read losslessly (true = 1). Drive merge stamps carry the
score (`habitLogStamps[].score`, null = absent) and sanitize rejects
out-of-range scores, so a shared-file edit cannot inject garbage.
