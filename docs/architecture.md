# Architecture

Daily & Deadlines is one React + TypeScript app (`client/`) wrapped by
three thin shells. There is no forked "Android version" of the UI: the
web app, the Capacitor Android APK and the Tauri Windows EXE all run the
same components, the same percentage math and the same store shape.
Only two things differ per platform — how the bundle is hosted, and how
Google sign-in is performed.

```mermaid
flowchart TD
    subgraph client["client/ — the app (shared by every shell)"]
        UI["App.tsx · task.tsx · habits.tsx · calendar.tsx<br/>Today / Deadlines / Habits / Stats"]
        LIB["lib.ts — pure domain logic<br/>dates, leaf-weighted math, rollover, selectors"]
        ST["lib/storage/ — adapters + crash-safe outbox"]
        DR["lib/drive/ — auth · config · merge · engine"]
        UI --> LIB
        UI --> ST
        UI --> DR
        DR --> LIB
    end

    ST -->|"synchronous, same tick"| LS[("localStorage mirror<br/>focus-today-deadlines:v1")]
    ST -->|"hosted web only, debounced"| BE["Host backend actions<br/>(server/src/actions.ts = types only)"]
    DR -->|"pull → merge → push"| GD[("Your Google Drive<br/>Focus/focus-data.json")]

    subgraph shells["packaging/ — native shells"]
        PREP["scripts/prepare-web.mjs<br/>client/ → web-src/ (verified rewrites)"]
        VITE["Vite → dist-web/"]
        CAP["Capacitor 8 → Android APK<br/>com.nahid.focus"]
        TAU["Tauri 2 → Windows EXE<br/>Rust: loopback OAuth only"]
        PREP --> VITE --> CAP
        VITE --> TAU
    end

    client -.->|"same source"| PREP
```

## The layers, in plain words

### 1. Domain logic — `client/src/lib.ts`

Pure functions, no React, no storage. Everything a percentage or a date
means is decided here, so every shell agrees:

- **Dates are local-calendar `YYYY-MM-DD` keys**, never derived from a
  UTC instant. "Today" is computed in the `Asia/Dhaka` timezone (with a
  device-local fallback), so rollover turns over at Dhaka midnight even
  on a travelling phone.
- **Leaf-weighted progress.** A task with sub-tasks counts its leaves:
  done leaves ÷ total leaves, at any depth. 14 sections holding 60
  videos read `7/60 · 12%`, not an average of section percentages.
- **Origin-preserving rollover.** An unfinished daily task from an
  earlier day appears in Today with a `(from Tue, 22 Dec)` badge. The
  original `originDate` is never rewritten and nothing is duplicated —
  rollover is a *selector* (`rolledOverFor`), not a copy job. A task
  finished today stays visible, struck through, for the rest of the day
  and then stops rolling. Per-task opt-out: `autoRollover: false`.
- **Three separated percentage systems (Option C).** Blue Today, green
  Habits and amber Deadlines read disjoint slices of one store. Todos
  carry `scope: "daily" | "deadline"`; habits are a separate collection
  with timestamped tick logs. The selectors simply never include the
  other scopes, so contamination is impossible by construction, not by
  discipline.
- **Sub-task tree surgery** (update / move / remove / insert / toggle at
  any depth) with ancestor `completed` flags re-derived bottom-up, so a
  parent is checked exactly when all its leaves are.

### 2. UI — `client/src/*.tsx`

| File | What it owns |
| --- | --- |
| `App.tsx` | Composition of the four views, settings, import/export, undo toasts, midnight rollover timer |
| `task.tsx` | Recursive task rows — unlimited nesting, inline add/edit, descriptions |
| `habits.tsx` | Habit Today list (big Done buttons) + month grid, streaks (lazy-loaded) |
| `calendar.tsx` | Custom week-start-aware date picker (never the native date input) |
| `drive-ui.tsx` | Settings → Google Drive sync panel (lazy-loaded) |
| `ui.tsx` | Shared small components |
| `ErrorBoundary.tsx` | Safe Recover + emergency JSON backup instead of a white screen |

Editing is inline everywhere (double-click / double-tap), deletes show
an 8-second Undo toast instead of a confirm dialog, and Bangla IME
composition is guarded so the `Enter` that confirms a word never
submits half a task.

### 3. Storage — `client/src/lib/storage/`

The UI depends on interfaces (`contracts.ts`), never on a vendor:

- `StorageAdapter` — synchronous local persistence. Every change lands
  in React state **and** localStorage in the same tick, so a tick is
  durable on-device in the same frame it is tapped.
- `RemoteAdapter` — the durable backend behind the mirror (the hosted
  web backend today; the seam where SQLite/Preferences would slot in
  for native).
- `SyncEngine` (`DebouncedSync`) — a persistent **outbox**: each change
  writes its sync op to disk in the same tick, then drains debounced
  (500 ms), latest-write-wins per entity. Flush happens on
  `visibilitychange` (hidden), `pagehide` and `beforeunload`. If the
  app is killed 100 ms after a tick, the outbox replays on next launch
  **before** the backend state is read — that tick cannot be lost.
  Poison ops are dead-lettered after repeated isolated failures so one
  bad op cannot wedge sync forever; a fully offline drain keeps
  everything queued.
- `CloudSyncProvider` — the Google Drive contract (implemented in
  `lib/drive/`).
- `migrateState` — strict whitelist rebuild of any incoming store
  (old backup, hand-edited file, corrupt mirror): field-by-field type
  checks, v1 → v2 migration backfilling `updatedAt` from `createdAt`,
  duplicate ids keep the first copy, nesting capped at depth 32.

In the standalone shells (Capacitor / Tauri / `file:`) there is no host
backend to call: `isStandaloneNative()` makes the on-device store the
whole truth and the backend adapter is never touched.

### 4. Google Drive sync — `client/src/lib/drive/`

| File | Job |
| --- | --- |
| `config.ts` | OAuth client IDs pasted by the user in Settings, stored only on-device. **No credentials are baked into the repo.** |
| `auth.ts` | Sign-in per platform: web (Google Identity Services), Android (native Google Sign-In plugin), Windows (system browser + loopback redirect + PKCE). |
| `merge.ts` | The pure merge — no fetch, no React. See [sync-protocol.md](sync-protocol.md). |
| `engine.ts` | Pull → merge → apply → push against one visible Drive file, `Focus/focus-data.json`, under the narrow `drive.file` scope. Offline edits set a persistent dirty flag and retry on `online`, on visibility return, and on the next edit. |

The Drive file is **visible on purpose** (not the hidden app-data
folder): its link can be copied and shared with a specific person or
AI agent. The link alone grants nothing, and the app never sets
anyone-with-the-link permissions.

### 5. Packaging — `packaging/`

`scripts/prepare-web.mjs` copies `client/` into `packaging/web-src/`
with three mechanical, verified rewrites (host SDK imports → local
stubs, Google Sign-In plugin registration). If a pattern stops
matching, the script fails loudly instead of drifting silently. Vite
builds `dist-web/`, which is both Capacitor's `webDir` and Tauri's
`frontendDist`.

- **Android**: Capacitor 8, app id `com.nahid.focus`. The Android
  project itself is generated by the workflow, not committed.
- **Windows**: Tauri 2. The Rust side is deliberately tiny — it binds a
  loopback listener, opens the system browser for Google consent and
  hands the redirect query back to TypeScript, where PKCE happens.
  Rust never touches tokens or task data.

### 6. CI / builds — `.github/workflows/`

| Workflow | Trigger | What it does |
| --- | --- | --- |
| `ci.yml` | push to `main`, PRs | Web bundle build + strict typecheck + merge proof tests |
| `build-android.yml` | manual, push to `main` | Same checks, then APK (debug, or signed release APK + AAB when release secrets exist) as a downloadable artifact |
| `build-windows.yml` | manual, push to `main` | Same checks, then NSIS installer + portable EXE as a downloadable artifact |

## Design rules a contributor should not break

1. **Three percentage systems never mix.** If a change lets habits or
   deadlines leak into a daily percentage (or vice versa), it is wrong
   even if it looks convenient.
2. **Dates are local-calendar keys.** Never `toISOString().slice(0, 10)`
   for "today".
3. **No data-loss paths.** Deletes are tombstones, imports are
   validated, an empty store never overwrites a non-empty one, and any
   sync change ships with a merge test.
4. **No secrets in the repo.** OAuth client IDs belong in each user's
   Settings; keystores live in GitHub secrets and are never uploaded
   as artifacts.
5. **Honest UI.** Not connected means "Not set up yet", never a fake
   sync button. Zero tasks reads `0%`, never `NaN%`.

See also: [data-model.md](data-model.md) ·
[sync-protocol.md](sync-protocol.md) ·
[development.md](development.md) ·
[`../packaging/README.md`](../packaging/README.md)
