# Focus — Packaging Notes (Capacitor / Tauri / Google Drive Sync)

> **Implemented 2026-12-22.** Drive sync is live in Settings
> (`client/src/lib/drive/`), and `packaging/` holds the Capacitor Android
> + Tauri Windows shells with free GitHub Actions workflows. Start at
> `packaging/README.md`; Google setup in `packaging/GOOGLE_CLOUD_SETUP.md`.
> The notes below remain the design record; where they say "future /
> appDataFolder", the shipped choice is a **visible**
> `Focus/focus-data.json` (drive.file) so its link can be copied/shared.

The UI (`client/src`), the math (`client/src/lib.ts`) and the storage contracts
(`client/src/lib/storage/contracts.ts`) are platform-free. Only the remote
adapter changes per shell; no view or percentage code is touched.

## What is already done in this codebase

- **Standalone detection** — `isStandaloneNative()` in
  `client/src/lib/storage/index.ts` (`window.__TAURI__` / `__TAURI_INTERNALS__`,
  `Capacitor.isNativePlatform()`, `file:` / `tauri:`). Standalone, no Muse
  endpoint is ever called: the on-device store is the truth, 100% offline,
  status reads "Synced".
- **Durable local store** — synchronous localStorage mirror + persistent
  outbox; flush on `visibilitychange` / `pagehide` / `beforeunload`; the
  outbox replays before any backend read, so a kill 100ms after a tick loses
  nothing. (For a store release, swap the mirror for Capacitor Preferences /
  SQLite or Tauri SQL behind the same `StorageAdapter` — WebView localStorage
  can be evicted under storage pressure on Android.)
- **Schema v2** — `schemaVersion: 2`, `updatedAt` (strictly increasing ISO
  instant) + `deletedAt` tombstones on todos, sub-tasks and habits;
  timestamped habit ticks (untick = tombstone); tombstones pruned after 30
  days. Local dates are always `YYYY-MM-DD` keys from local calendar getters
  (Asia/Dhaka for "today") — never derived from a UTC instant.
- **WebView polish** — `viewport-fit=cover`, safe-area utilities on header /
  sidebar / toasts, `overscroll-behavior-y: contain`, transparent tap
  highlight, `touch-action: manipulation`, 44px habit cells and expanded
  coarse-pointer hit areas, no `backdrop-filter`, transform/opacity-only
  animation, Bangla IME composition guards, ErrorBoundary with emergency
  JSON backup.
- **PWA metadata** — `client/manifest.json` (`display: standalone`) +
  `client/icon.svg` (blue/green/amber Option C mark). Rasterize the SVG to
  192/512 PNG + adaptive-icon foreground at packaging time.

## Android — Capacitor (.apk / Play Store .aab)

1. Build the client to a static `dist` (the same bundle; entry `index.html`).
2. `npm i @capacitor/core @capacitor/android && npx cap init Focus com.nahid.focus --web-dir=dist && npx cap add android`
3. Copy `manifest.json` + icons into the web dir; generate launcher icons
   from `icon.svg` (`@capacitor/assets`).
4. Optional but recommended before store release: implement `StorageAdapter`
   over `@capacitor-community/sqlite` (or Preferences for this data size) and
   keep the outbox semantics.
5. `npx cap sync android`, open Android Studio, set `versionCode/Name`,
   target the current Play API level, sign with an upload keystore,
   **Build → Generate Signed Bundle (.aab)** for Play; `.apk` for sideloading.
6. No permissions are needed offline. Drive sync later adds only INTERNET +
   Google Sign-In.

## Windows — Tauri + Rust (.exe)

1. `npm i -D @tauri-apps/cli && npx tauri init` — `frontendDist` = the client
   `dist`, `devUrl` = your dev server if any.
2. `src-tauri/tauri.conf.json`: product name "Focus", identifier
   `com.nahid.focus`, one window (~1100×760, min 380×600), icons generated
   from `icon.svg` (`npx tauri icon`).
3. Recommended: `tauri-plugin-sql` (SQLite) behind `StorageAdapter`, or keep
   WebView2 localStorage for a first build — detection already keeps it offline.
4. `npx tauri build` → NSIS/MSI installer + standalone `.exe` under
   `src-tauri/target/release/`. Code-sign before public distribution to avoid
   SmartScreen warnings.

## Google Drive Sync — the `CloudSyncProvider` contract

Typed in `client/src/lib/storage/contracts.ts`. Implementation sketch:

- OAuth scope `drive.file` only; one VISIBLE file `Focus/focus-data.json`
  (shipped choice — copyable/shareable link; hidden appDataFolder has none).
- `pull()` returns `{ state, etag }`; `push(state, etag)` uses the revision
  for optimistic concurrency — on mismatch, re-pull, merge, push again.
- `merge(local, remote)`, per entity id: higher `updatedAt` wins; a
  tombstone whose `deletedAt` is newer than the entity's `updatedAt` deletes
  it (and vice versa for an Undo); sub-tasks merge inside their todo the same
  way; habit ticks merge per `(date, habitId)` by timestamp, unticks included;
  settings are last-write-wins. Prune tombstones older than 30 days after a
  successful merge.
- Trigger: on launch, on `visibilitychange` to visible, and debounced after
  the outbox drains. No Drive UI ships until sign-in is real.

## Honest limits today

- Capacitor/Tauri shells now live in `packaging/`; the Android project is
  generated by CI (`cap add android`) rather than committed. The sandbox
  has no Android SDK/Rust/Windows, so the first GitHub Actions run is the
  first real native compile — see packaging/README.md honest limits.
- localStorage is the standalone store until the SQLite adapter is added.
- Frame rate was not measured on a physical Android device; the rendering
  work (memoized rows/cells, O(1) maps, GPU-only animation, no blur) is what
  makes 60fps achievable, and a device pass should confirm it before release.
