<div align="center">

<img src="client/icon.svg" width="96" height="96" alt="Daily & Deadlines logo" />

# Daily & Deadlines

**A calm todo, habits and deadlines app — one codebase for web, Android and Windows,
with optional Google Drive sync through your own Drive.**

[![CI](https://github.com/Nahidabdullah1/Daily-n-Deadlines/actions/workflows/ci.yml/badge.svg)](https://github.com/Nahidabdullah1/Daily-n-Deadlines/actions/workflows/ci.yml)
[![Build Android APK](https://github.com/Nahidabdullah1/Daily-n-Deadlines/actions/workflows/build-android.yml/badge.svg)](https://github.com/Nahidabdullah1/Daily-n-Deadlines/actions/workflows/build-android.yml)
[![Build Windows EXE](https://github.com/Nahidabdullah1/Daily-n-Deadlines/actions/workflows/build-windows.yml/badge.svg)](https://github.com/Nahidabdullah1/Daily-n-Deadlines/actions/workflows/build-windows.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

</div>

> **Status, honestly:** the web app is the daily driver. The Android APK
> (Capacitor) and Windows EXE (Tauri) are built by GitHub Actions from
> this repo — they are personal sideload builds, not Play Store /
> signed releases, and each new build should be treated as fresh until
> its Actions run is green. Google Drive sync works, but it needs
> **your own** free OAuth client IDs (about 5 minutes, once) — there
> are no baked-in credentials. Until you connect, the app is fully
> local and says so.

<!--
  Screenshots / demo GIF go here once real ones exist.
  Suggested: docs/screenshots/today.png, docs/screenshots/habits.png,
  docs/screenshots/stats.png, docs/screenshots/deadlines.png
  (light + dark, no personal data), then reference them as e.g.
  <img src="docs/screenshots/today.png" width="280" alt="Today view" />
  The hero logo above is client/icon.svg — a real file in this repo,
  so it never renders broken. Do not add placeholder/fake images.
-->

## Contents

- [Why another todo app?](#why-another-todo-app)
- [Features](#features)
- [Google Drive sync setup (summary)](#google-drive-sync-setup-summary)
- [Get the app](#get-the-app)
- [Quick start (developers)](#quick-start-developers)
- [Architecture](#architecture) · [Docs](docs/architecture.md)
- [FAQ](#faq)
- [Roadmap](#roadmap)
- [Contributing](#contributing) · [License](#license)

---

## Why another todo app?

Most todo apps punish you for yesterday: overdue items pile up in red,
habits contaminate your task percentage, and a 60-video course becomes
60 separate rows. Daily & Deadlines is built around three ideas instead:

1. **Unfinished work carries itself over — honestly.** A task you miss
   reappears today with a quiet `(from Tue, 22 Dec)` badge. The original
   date is never rewritten, nothing is duplicated, and when you finally
   tick it, it stays visible (struck through) for that day and stops
   rolling. No guilt-red, no silent rescheduling.
2. **Three systems, three percentages, zero mixing.** Blue **Today**
   tasks, green **Habits**, amber **Deadlines** — each with its own math.
   Ticking a habit never inflates your task score; a deadline never
   pollutes your 7-day chart. If a number is on screen, you know exactly
   what it counts.
3. **Work nests as deep as reality does.** Sub-tasks can have sub-tasks,
   unlimited depth, each with its own description. Progress is
   leaf-weighted: finish 7 of 60 videos in a course deadline and it reads
   `7/60 · 12%`, whether those videos sit in 2 sections or 14.

## Features

### 🔵 Today
- Inline quick-add everywhere: type, `Enter`, next line is ready.
  `Backspace` on an empty line deletes it; delete shows an 8-second
  **Undo** toast instead of a confirm dialog.
- Origin-preserving auto-rollover with `(from …)` badges (per-task opt-out
  for recurring items).
- Unlimited recursive sub-tasks with fractional progress (`3/4 · 75%`),
  optional descriptions behind a quiet 📄 toggle at every level.
- **Multi-state tasks:** tap the one left box to cycle
  Started (25%) → Tried (50%) → Done (100%). A parent set to a state
  moves every sub-task with it; mixed leaves average leaf-weighted
  (Started + Tried + Done = 58%). States are customizable in the ⋯
  picker (add / double-click rename); only 100% stops rollover.
- Double-click / double-tap any title or description to edit it in place.
  Bangla IME composition is guarded, so `Enter` confirming a word never
  submits half a task.
- Custom calendar picker (never the native date input): week-start aware
  (Sat–Fri default), month/year jump, todo dots, keyboard friendly.
- Optimistic UI: every tick is instant, sync is debounced and
  non-blocking, with a tiny Synced/Offline indicator.

### 🟢 Habits
- Two views, one data set: a calm **Today list** with big Done buttons
  (the default), and a **Month grid** with sticky names, today-column
  highlight, daily-progress row, rising bars, a monthly donut, and
  current/best streaks per habit.
- **Multi-state habits:** each habit starts with one Done state;
  swipe-hold (or hover) reveals **+** to add states — e.g. prayer:
  পড়ি নাই → কাজা → ওয়াক্ত → জামাত. Names double-click to rename
  (including from Today views), colors run red → green, credit is
  partial (`index/(count-1)`), streaks count from the second state,
  and the Month grid reads as a gradient.
- Habits never roll over and never enter task/deadline percentages.
  Days before a habit's start date are not counted as missed.

### 🟠 Deadlines
- Start → end date chips, countdown pills, and the same unlimited nesting
  (a 7-day course mission = 1 deadline → 14 sections → 60 videos).
- A collapsed "Active deadlines" bar at the bottom of Today keeps them
  visible without touching Today's percentage.

### 📊 Stats
- Overview cards for Today / 7-Day / 30-Day (blue), Deadlines (amber)
  and Habits (green) — strictly separated.
- Daily bars, a 7-day chart with pixel-aligned 50%/80% guides, and a
  calm 30-day heatmap. Zero tasks reads `0%`, never `NaN%`.

### ☁️ Google Drive sync (optional)
- Connect your own Google account; your store syncs through **one
  visible file in your Drive**, `Focus/focus-data.json`, using the
  narrow `drive.file` scope. No server of ours, no account with us.
- Pull → merge → push on open, on edit, and on **Sync now**. Per entity
  the newer `updatedAt` wins; deletions are tombstones; sub-tasks merge
  recursively, so ticking different videos on phone and laptop keeps
  both; habit ticks merge by timestamp; offline edits queue safely.
- **Copy Drive link** for sharing the data file with a specific person
  or AI agent. The link alone grants nothing — sharing stays your call,
  and the app never makes the file anyone-with-the-link.
- Not connected? The app is fully local and says so plainly. There is no
  fake sync button. Setup is free: see
  [`packaging/GOOGLE_CLOUD_SETUP.md`](packaging/GOOGLE_CLOUD_SETUP.md).

### 🛡️ Data safety
- Schema v2 with `updatedAt` + soft-delete tombstones on every entity.
- Crash-safe outbox: flush on `visibilitychange` / `pagehide` /
  `beforeunload`; a kill 100 ms after a tick loses nothing.
- Import validates JSON and rejects empty files with a clear notice;
  export any time. An error boundary offers Safe Recover and an
  emergency JSON backup instead of a white screen.
- Local dates are always local-calendar `YYYY-MM-DD` keys — never derived
  from a UTC instant, so "today" is correct at 2 AM in Dhaka.

## Google Drive sync setup (summary)

Sync is optional and free, but it runs on **your** Google Cloud
project — this repo ships no credentials, so nobody can sync through
someone else's quota or account. The one-time setup, in short:

1. Create a free Google Cloud project and enable the **Drive API**.
2. Configure the OAuth consent screen (External, Testing status is
   fine for personal use) with only the narrow `drive.file` scope,
   and add yourself as a test user.
3. Create three OAuth clients: **Web** (browser + Android sign-in),
   **Android** (package `com.nahid.focus` + your APK's signing SHA-1),
   and **Desktop** (Windows EXE).
4. Paste the client IDs once in **Settings → Google Drive sync** on
   each device, then tap **Connect Google**. First connect creates
   the visible file `Focus/focus-data.json`; a second device connects
   the same way and merges — an empty device adopts, never wipes.

Two honest consequences of the free Testing consent screen: Google
shows an "unverified app" warning once (it is your own app), and
refresh tokens can expire after ~7 days, so the EXE may ask you to
reconnect about weekly. Data waits safely on the device meanwhile.

Exact click-by-click steps:
[`packaging/GOOGLE_CLOUD_SETUP.md`](packaging/GOOGLE_CLOUD_SETUP.md) ·
how merging works: [`docs/sync-protocol.md`](docs/sync-protocol.md).

## Download

Ready-to-install builds are published on the
[**Releases page**](https://github.com/Nahidabdullah1/Daily-n-Deadlines/releases)
— no account or login needed:

| Platform | File |
| --- | --- |
| **Android** | `Daily-and-Deadlines-vX.Y.Z.apk` — install it (allow "install unknown apps" once) |
| **Windows** | `Daily-and-Deadlines-vX.Y.Z-setup.exe` installer, or the portable EXE (SmartScreen → *More info → Run anyway*; unsigned personal build) |
| **Web** | Build the bundle yourself (below) or host the same `client/` code anywhere static |

Every version tag (`v1.0.0`, `v1.1.0`, …) automatically builds the
APK + EXE and publishes them as a new release
(`.github/workflows/release.yml`). Between releases, the newest
unreleased builds are in the Actions tab as run artifacts.

Full instructions, including the one-time signing-keystore setup that
keeps Google sign-in registered across builds:
[`packaging/README.md`](packaging/README.md).

## Quick start (developers)

```bash
git clone https://github.com/Nahidabdullah1/Daily-n-Deadlines.git
cd Daily-n-Deadlines/packaging
npm ci
npm run build:web     # client/ -> dist-web/ (the bundle every shell runs)
npm run typecheck     # strict TypeScript, no emit
npm test    # Drive merge proof tests
```

Android (JDK 21 + Android SDK) and Windows (Rust stable) local builds are
documented in [`packaging/README.md`](packaging/README.md). CI runs the
typecheck + merge tests on every push and PR; the Android/Windows
workflows run them again before compiling.

## Architecture

One codebase, three shells. The web app, the APK and the EXE run the
identical `client/` code; only the host and the Google sign-in flow
differ.

```mermaid
flowchart TD
    subgraph client["client/ — the app"]
        UI["Today · Deadlines · Habits · Stats<br/>(React + TypeScript)"]
        LIB["lib.ts — dates, leaf-weighted math,<br/>rollover, three separated percentages"]
        ST["lib/storage/ — local mirror + crash-safe outbox"]
        DR["lib/drive/ — auth · merge · engine"]
        UI --> LIB
        UI --> ST
        UI --> DR
    end
    ST --> LS[("On-device store<br/>(localStorage, same-tick writes)")]
    DR -->|"pull → merge → push"| GD[("Your Drive<br/>Focus/focus-data.json")]
    client -.->|"prepare-web + Vite"| BUNDLE["dist-web/ bundle"]
    BUNDLE --> CAP["Capacitor → Android APK"]
    BUNDLE --> TAU["Tauri → Windows EXE"]
```

```
client/                     the app — React + TypeScript, shared by every shell
  src/App.tsx               Today / Deadlines / Habits / Stats composition
  src/task.tsx              recursive task rows (unlimited nesting)
  src/habits.tsx            habit Today list + month grid + streaks
  src/calendar.tsx          custom week-start-aware date picker
  src/lib.ts                store model, percentage math, rollover rules
  src/lib/storage/          storage adapters (local / backend / cloud seams)
  src/lib/drive/            Google Drive sync: auth, config, merge, engine
packaging/                  native shells around the same client/
  scripts/prepare-web.mjs   client/ -> web-src/ with verified rewrites
  scripts/make-icons.mjs    approved logo -> Android/Windows icon sets
  capacitor.config.ts       Android shell
  src-tauri/                Windows shell (Tauri 2; Rust only does loopback OAuth)
  tests/merge.test.ts       merge logic proof (plain asserts, no framework)
.github/workflows/          ci.yml · build-android.yml · build-windows.yml
```

Design notes worth knowing:

- **One store, three scopes.** Todos carry `scope: daily | deadline`;
  habits are a separate collection with timestamped tick logs. The
  percentage systems read disjoint slices, so they cannot contaminate
  each other even by accident.
- **Merge is a pure function** (`client/src/lib/drive/merge.ts`) with
  proof tests: empty-device adoption, newer-wins, concurrent sub-task
  ticks, tombstone delete/undo, stamped unticks, offline union,
  idempotence.
- **The shells are thin.** Capacitor and Tauri wrap the identical web
  bundle; Rust touches no tokens — it binds a loopback listener, opens
  the system browser for Google consent, and hands the redirect query
  back to TypeScript, where PKCE happens.
- **No secrets in this repo.** OAuth client IDs are entered by each user
  in Settings and stored only on their device. Keystores live in GitHub
  secrets and are never uploaded as artifacts.

Deeper reading, written for new contributors:

- [`docs/architecture.md`](docs/architecture.md) — layers, shells, CI, house rules
- [`docs/data-model.md`](docs/data-model.md) — the schema-v2 store, field by field
- [`docs/sync-protocol.md`](docs/sync-protocol.md) — the Drive file and merge rules
- [`docs/development.md`](docs/development.md) — setup, repo map, "where do I change…?"

## FAQ

**Is my data sent anywhere?**
Not unless you connect Google Drive sync — and then only to your own
Drive, as one visible file (`Focus/focus-data.json`) under the narrow
`drive.file` scope. There is no server of ours and no analytics.

**Why do I need my own OAuth client ID? Why isn't sync just built in?**
Because baked-in credentials would mean every user's data flowing
through one person's Google project. Your own free project keeps your
data yours; setup takes about 5 minutes, once
([`packaging/GOOGLE_CLOUD_SETUP.md`](packaging/GOOGLE_CLOUD_SETUP.md)).

**What happens if I edit on phone and laptop while both are offline?**
Both keep working locally. On reconnect, each sync pulls, merges and
pushes: per entity the newer `updatedAt` wins, different sub-task
ticks on each device both survive, deletions travel as tombstones,
and habit unticks are stamped so they cannot be resurrected.

**A task I missed yesterday — did it get rescheduled or duplicated?**
Neither. It carries into Today labelled with its original date, e.g.
`(from Tue, 22 Dec)`. The original date is never rewritten, and once
finished it stays visible for that day, then stops rolling.

**Why don't habits count toward my Today percentage?**
By design (Option C): blue Today, green Habits and amber Deadlines
are three separate systems with three separate percentages. A number
on screen always counts exactly one thing.

**Can I get my data out?**
Yes — Settings → **Export JSON** any time; import validates the file
and rejects empty/invalid ones instead of wiping your store. The
Drive sync file is the same store shape, readable as plain JSON.

**Why does Windows warn me / why isn't the APK on the Play Store?**
These are personal, unsigned sideload builds from GitHub Actions.
Code-signing and a Play Store listing are on the roadmap; neither is
needed to use the app.

## Roadmap

- [ ] First green Actions builds verified on a real phone + laptop,
      then tagged release downloads instead of raw artifacts
- [ ] SQLite/Preferences-backed native store (WebView localStorage can be
      evicted under storage pressure on Android)
- [ ] Signed release builds + Play Store listing
- [ ] Windows code-signing (removes the SmartScreen warning)
- [ ] Screenshots + demo GIF in this README (real captures, no mockups)
- [ ] Published OAuth consent screen, so refresh tokens stop expiring
      weekly for anyone who wants it

## Contributing

Issues and PRs are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md)
and [`docs/development.md`](docs/development.md) for setup and the
repo map. Please keep the three percentage systems separated, keep
dates local-calendar based, and add a merge test for any sync change.

## License

[MIT](LICENSE) © Abdullah Bin Kamal Nahid
