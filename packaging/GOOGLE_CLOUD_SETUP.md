# Google Cloud setup — free, about 5 minutes, once

Focus syncs through **your own** Google Drive, using **your own** free
Google Cloud project. Nobody else's server is involved, and there is no
bill: Drive API + OAuth for personal use are free, and the data file is a
few KB of your Drive quota.

You will create **three OAuth clients** in one project:

| Client | Used by | What you paste into Focus Settings |
|---|---|---|
| Web application | Browser/Space + Android sign-in | Web client ID |
| Android | The APK (identified by package + SHA-1) | nothing — but it must exist |
| Desktop app | Windows EXE | Desktop client ID + secret |

## 1. Create the project + enable Drive API

1. Go to <https://console.cloud.google.com/> and sign in with the Google
   account whose Drive should hold the data.
2. Top bar → project picker → **New Project** → name it `Focus` → Create.
   Make sure the new project is selected afterwards.
3. Left menu → **APIs & Services → Library** → search **Google Drive API**
   → **Enable**.

## 2. OAuth consent screen (one time)

1. **APIs & Services → OAuth consent screen**.
2. User type: **External** → Create.
3. App name: `Focus`. User support email: your email. Developer contact:
   your email. Save and continue.
4. Scopes page: **Add or remove scopes** → tick
   `.../auth/drive.file` ("See, edit, create, and delete only the specific
   Google Drive files you use with this app") → Update → Save and continue.
   - `drive.file` is the narrow scope: Focus can touch **only** the one
     file it creates (`Focus/focus-data.json`), never the rest of Drive.
5. Test users: **Add users** → add your own Gmail address (and anyone else
   who will use your build). Save.
6. Leave the app in **Testing** status. That is free forever for personal
   use (up to 100 test users). Two honest consequences:
   - On connect, Google shows an "unverified app" warning once:
     **Advanced → Go to Focus (unsafe)**. It is your own app; this is
     expected.
   - In Testing mode, refresh tokens can expire after ~7 days, so the
     EXE may ask you to tap **Connect Google** again about once a week.
     Data is never lost — it just waits on the device. (Publishing the
     consent screen removes the 7-day limit but Google may ask for
     verification because of the Drive scope; not needed for personal use.)

## 3. Web client (browser + Android)

1. **APIs & Services → Credentials → Create credentials → OAuth client ID**.
2. Application type: **Web application**. Name: `Focus Web`.
3. **Authorized JavaScript origins** — add the origin(s) where the web app
   runs, if you want browser sign-in:
   - Local testing: `http://localhost:5173` (Vite dev) etc.
   - The Muse Space: Google sign-in inside the Space frame may be blocked
     regardless; the APK/EXE are the reliable path. You do not need a web
     origin for Android — the Web client ID is still required there as the
     "server client ID".
4. Create → copy the **Client ID** (`…apps.googleusercontent.com`).
   Paste it in Focus → Settings → Google Drive sync → **Web client ID**
   (on the phone, and in the browser if you use it there).

## 4. Android client (the APK)

1. Credentials → Create credentials → OAuth client ID → **Android**.
2. Name: `Focus Android`. Package name: **`com.nahid.focus`** (exact).
3. SHA-1 certificate fingerprint: the fingerprint of the key that signs
   your APK.
   - GitHub Actions build: the workflow prints it in the run **Summary**
     ("Signing certificate SHA-1"). Run the workflow once, copy it here.
   - Local Android Studio debug build: run
     `keytool -list -v -keystore ~/.android/debug.keystore -storepass android -alias androiddebugkey`
     and copy the `SHA1:` line.
   - If you later sign with a release keystore, add **another** Android
     client (or edit this one) with that key's SHA-1.
4. Create. You never paste this client ID anywhere — Android matches the
   app by package name + SHA-1 automatically. If sign-in fails with a
   developer/configuration error, this SHA-1 is almost always the cause.

## 5. Desktop client (the Windows EXE)

1. Credentials → Create credentials → OAuth client ID → **Desktop app**.
2. Name: `Focus Windows`. Create.
3. Copy the **Client ID** and **Client secret**.
4. Paste both in Focus (EXE) → Settings → Google Drive sync →
   **Desktop client ID** + **Desktop client secret**.
   - Google treats installed-app secrets as non-confidential (PKCE is the
     real protection); still, they are stored only on your device and
     never committed to the repo.

## 6. Connect

1. In the APK and/or EXE: Settings → Google Drive sync → paste the IDs →
   **Save client IDs** → **Connect Google** → pick your account → allow.
2. First connect creates the visible file **`Focus/focus-data.json`** in
   your Drive and uploads/merges your store. Connect the second device
   the same way — it merges, it never wipes. An empty new device simply
   adopts everything from Drive.
3. **Copy Drive link** (Settings) copies the file's link. The link alone
   grants **no** access. To let a person or an AI agent read/edit it:
   open the file in Drive → Share → add that specific account (Editor if
   they should change things). Never switch it to "Anyone with the link
   can edit" unless you truly mean anyone.
   - An agent editing the JSON must keep the same shape
     (`kind: "focus-drive-sync"`, schema v2, `updatedAt` stamps bumped on
     changed rows). If the file is ever invalid JSON or the wrong shape,
     Focus pauses sync and says so instead of overwriting it.

## Costs, honestly

- Google Cloud project, Drive API, OAuth: **free** for this use.
- APK on your own phone: **free**. Play Store publishing: one-time $25
  developer fee — only if you ever want it listed; not needed.
- EXE: **free**, but unsigned, so SmartScreen warns once
  ("More info → Run anyway"). A code-signing certificate costs money and
  is not needed for personal use.
- GitHub Actions builds: free minutes on a private repo (2,000/month on
  the free plan — each build uses a few).
