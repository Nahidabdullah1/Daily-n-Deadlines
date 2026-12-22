# Daily & Deadlines — APK + EXE + Google Drive sync

One codebase, three shells. The web app, the Android APK and the Windows
EXE all run the **same** `client/` code — same Today / Deadlines /
Habits / Stats, same three separated percentage systems, same schema v2
store. Only the shell and the sign-in flow differ.

```
client/                 the app (web + APK + EXE share this)
packaging/
  scripts/prepare-web.mjs   client/ -> web-src/ (verified rewrites)
  scripts/make-icons.mjs    approved logo -> Android/Windows icons
  scripts/patch-android.mjs generated Android project patches (fail-loud)
  vite.config.ts            web-src/ -> dist-web/
  capacitor.config.ts       Android shell (com.nahid.focus)
  src-tauri/                Windows shell (Tauri 2, loopback OAuth)
  stubs/                    host SDK stand-ins for standalone builds
  tests/merge.test.ts       Drive merge proof (npm run test:merge)
  GOOGLE_CLOUD_SETUP.md     free OAuth setup, exact steps
.github/workflows/
  ci.yml                    typecheck + merge tests on every push/PR
  build-android.yml         free APK build on GitHub Actions
  build-windows.yml         free EXE build on GitHub Actions
```

## Drive sync, in one paragraph

Settings → **Google Drive sync** → paste your free OAuth client IDs once
(see `GOOGLE_CLOUD_SETUP.md`) → **Connect Google**. Your store syncs
through one **visible** Drive file, `Focus/focus-data.json`
(`drive.file` scope — the app can touch only files it created or you
opened with it). Every sync is pull → merge → push: per entity the newer
`updatedAt` wins, deletions are tombstones, sub-tasks merge recursively
(tick one video on the phone and another on the laptop, both survive),
habit ticks merge by stamp, offline edits queue and sync when you are
back. **Copy Drive link** copies the file's link for sharing with a
specific person or AI agent — the link alone grants nothing, and the app
never makes it anyone-with-the-link.

Until you connect, the app is fully local/offline and says so plainly.
No client ID pasted = "Not set up yet", never a fake sync button.

## Get the APK + EXE (free, no local toolchain)

1. Fork or clone this repo. `.gitignore` excludes live data, keystores
   and build output — keep it that way; never commit a keystore.
2. **One-time signing setup (important for Google sign-in):** Android
   sign-in checks the APK's signing SHA-1, so every build must use the
   same keystore. Generate one locally once:

   ```bash
   keytool -genkeypair -v -keystore debug.keystore \
     -storepass android -alias androiddebugkey -keypass android \
     -keyalg RSA -keysize 2048 -validity 10000 \
     -dname "CN=Android Debug,O=Android,C=US"
   base64 -w0 debug.keystore   # paste this as the repo secret below
   ```

   GitHub → repo **Settings → Secrets and variables → Actions** → new
   secret `DEBUG_KEYSTORE_BASE64` with that base64 value. Keep the
   keystore file itself somewhere safe and private — it is your app's
   signing identity and is **never** uploaded as a build artifact.
   (Skip this and builds still work, but each run signs with a throwaway
   keystore and Google sign-in registration will not stick.)
3. GitHub → **Actions** tab → **Build Android APK** → Run workflow.
   Same for **Build Windows EXE**. (Pushes to `main` also trigger them.)
4. When green, open the run → **Artifacts** → download
   `daily-deadlines-android-<run>` (APK) and
   `daily-deadlines-windows-<run>` (installer + portable EXE).
   The run Summary prints the signing **SHA-1** — register it in Google
   Cloud (setup doc step 4).
5. Phone: install the APK (allow "install unknown apps" for your
   browser/file manager once). Laptop: run the installer; SmartScreen →
   **More info → Run anyway** (unsigned, personal build).

Release signing (optional): set `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`,
`KEY_ALIAS`, `KEY_PASSWORD` secrets and the Android workflow produces a
signed release APK + AAB instead of the debug build.

## First data transfer (web → APK/EXE)

- **Export/Import (simplest):** web app → Settings → **Export JSON** →
  in the APK or EXE → Settings → **Import JSON** → then Connect Google.
  The other device connects and adopts everything from Drive.
- **Connect on the web first** (with your Web client ID): it uploads to
  Drive; APK/EXE connect and adopt.

After that, tick anywhere; the other device merges on open / Sync now /
next edit. There is no server of ours in the middle — only your Drive.

## Build locally instead (optional)

Android (Android Studio + JDK 21 + Node 22):

```bash
cd packaging
npm ci
npm run build:web
npx cap add android        # first time only
npx cap sync android
node scripts/make-icons.mjs
npx capacitor-assets generate --android
node scripts/patch-android.mjs
# open packaging/android in Android Studio, or:
cd android && ./gradlew assembleDebug
# APK: android/app/build/outputs/apk/debug/app-debug.apk
```

Windows (Rust stable + Node 22, on Windows):

```powershell
cd packaging
npm ci
npm run build:web
node scripts/make-icons.mjs
npx tauri build
# Installer: src-tauri/target/release/bundle/nsis/Daily & Deadlines_1.0.0_x64-setup.exe
# Portable:  src-tauri/target/release/focus.exe
```

Checks (same as CI):

```bash
cd packaging
npm run build:web && npm run typecheck && npm run test:merge
```

## Honest limits

- The shells are merge-tested and the web bundle is verified locally;
  the native compiles run on GitHub Actions (Android SDK / Rust /
  Windows runners). If a step fails, the log names it.
- Android token renewal re-runs sign-in (usually silent after the first
  account pick); Windows keeps a refresh token (Testing-mode consent can
  expire it ~weekly — tap Connect again, data waits safely).
- Standalone store is WebView localStorage + a crash-safe outbox. For a
  Play Store release, swap in Capacitor Preferences/SQLite behind the
  existing storage adapter (see `../PACKAGING_NOTES.md`).
- Release signing / Play Store ($25) / EXE code-signing are optional
  extras. Personal sideload needs none of them.
