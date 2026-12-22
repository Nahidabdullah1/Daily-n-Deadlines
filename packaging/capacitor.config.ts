// Capacitor (Android APK) shell config.
// appId is the package name Google's Android OAuth client must match
// (with the signing certificate's SHA-1). Keep it stable forever —
// changing it makes Android treat the APK as a different app.

import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.nahid.focus",
  appName: "Daily & Deadlines",
  webDir: "dist-web",
  android: {
    // The app is fully offline-capable; Drive sync is the only network use.
    allowMixedContent: false,
  },
  plugins: {
    GoogleSignIn: {
      // No client ID here on purpose: the Web client ID is pasted once in
      // Settings → Google Drive sync and passed to initialize() at runtime,
      // so no credential is ever committed to the repo.
    },
  },
};

export default config;
