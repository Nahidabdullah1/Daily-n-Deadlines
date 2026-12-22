# Development

A new contributor should be able to clone, check, and understand the
repo in a few minutes. The short version: **the app is `client/`,
everything in `packaging/` only builds shells around it.**

## Prerequisites

- **Node 22+** (the only requirement for the web bundle, typecheck and
  tests).
- Android local builds: JDK 21 + Android SDK (or Android Studio).
- Windows local builds: Rust stable, on Windows.
- No Google account or OAuth client ID is needed to develop — Drive
  sync simply stays "Not set up yet" until you paste your own IDs.

## First commands

```bash
git clone https://github.com/Nahidabdullah1/Daily-n-Deadlines.git
cd Daily-n-Deadlines/packaging
npm ci
npm run build:web     # client/ -> dist-web/ (the bundle every shell runs)
npm run typecheck     # strict TypeScript, no emit
npm test    # Drive merge proof tests
```

These three are exactly what CI runs on every push and PR
(`.github/workflows/ci.yml`), and the Android/Windows workflows run
them again before compiling. If they pass locally, CI should too.

> `build:web` first runs `scripts/prepare-web.mjs`, which regenerates
> `packaging/web-src/` from `../client` with verified rewrites.
> **Never edit `web-src/` or `dist-web/` by hand** — they are build
> output and will be overwritten. Edit `client/` instead.

## Repo map

```
client/                     the app — React + TypeScript, shared by every shell
  icon.svg                  the logo (also the source for native icon sets)
  src/App.tsx               Today / Deadlines / Habits / Stats composition
  src/task.tsx              recursive task rows (unlimited nesting)
  src/habits.tsx            habit Today list + month grid + streaks
  src/calendar.tsx          custom week-start-aware date picker
  src/drive-ui.tsx          Settings → Google Drive sync panel
  src/lib.ts                pure domain logic: dates, math, rollover, selectors
  src/lib/storage/          storage contracts, adapters, outbox, migration
  src/lib/drive/            Drive sync: config, auth, merge (pure), engine
server/src/actions.ts       backend type contract only — no runtime code
packaging/                  native shells around the same client/
  scripts/prepare-web.mjs   client/ -> web-src/ (fails loudly on drift)
  scripts/make-icons.mjs    logo -> Android/Windows icon sets
  scripts/patch-android.mjs generated Android project patches (fail-loud)
  capacitor.config.ts       Android shell (com.nahid.focus)
  src-tauri/                Windows shell (Tauri 2; Rust = loopback OAuth)
  stubs/                    host SDK stand-ins for standalone builds
  tests/merge.test.ts       merge proof tests (plain asserts)
  GOOGLE_CLOUD_SETUP.md     free OAuth setup, exact steps
docs/                       you are here
.github/workflows/          ci.yml · build-android.yml · build-windows.yml
```

Start reading at `client/src/lib.ts` (the rules), then
[architecture.md](architecture.md), [data-model.md](data-model.md)
and [sync-protocol.md](sync-protocol.md).

## Where do I change…?

| I want to change… | Touch |
| --- | --- |
| A percentage, rollover rule, date handling | `client/src/lib.ts` only — views just render its selectors |
| Task row behaviour / nesting UI | `client/src/task.tsx` |
| Habit views or streaks | `client/src/habits.tsx` |
| Where data is stored | `client/src/lib/storage/` (keep the contracts) |
| Merge behaviour | `client/src/lib/drive/merge.ts` **+ a test case** in `packaging/tests/merge.test.ts` |
| Sync timing / Drive file handling | `client/src/lib/drive/engine.ts` |
| Sign-in flow | `client/src/lib/drive/auth.ts` (+ Rust loopback in `packaging/src-tauri/` for Windows) |
| Android/Windows shell config | `packaging/capacitor.config.ts` / `packaging/src-tauri/tauri.conf.json` |
| Store shape | `server/src/actions.ts` types, `migrateState`, and `sanitizeDriveDoc` — all three, plus [data-model.md](data-model.md) |

## Building the native apps

The easiest path needs no local toolchain: GitHub → **Actions** →
**Build Android APK** / **Build Windows EXE** → download the artifact
from the finished run. Signing-keystore setup (so Google sign-in
stays registered across builds), release signing, and full local
build commands are in [`../packaging/README.md`](../packaging/README.md).

Honest status: the web bundle, typecheck and merge tests are verified
locally and in CI; the native compiles run on GitHub Actions runners.
The APK is sideloaded (not on the Play Store) and the EXE is unsigned
(SmartScreen → *More info → Run anyway*).

## House rules

These are the app's core invariants — a PR that breaks one will not
merge, however nice the feature:

1. **Three percentage systems never mix.** Blue Today, green Habits,
   amber Deadlines read disjoint slices of the store.
2. **Dates are local-calendar `YYYY-MM-DD` keys**, built from local
   getters — never `toISOString().slice(0, 10)`.
3. **No data-loss paths.** Deletes are tombstones, imports are
   validated, empty stores never overwrite non-empty ones, sync
   changes ship with a merge test.
4. **No secrets, ever.** OAuth client IDs belong in each user's
   Settings; keystores live in GitHub secrets; never commit personal
   data, `app.db`, or build output.
5. **Calm, honest UI.** Borderless rows, soft pills, no loud red,
   44px touch targets, dark mode checked. Not-connected states say so
   plainly — no fake buttons.
6. **One logical change per PR**, with what + why in the description.

See [../CONTRIBUTING.md](../CONTRIBUTING.md) for the short version.
