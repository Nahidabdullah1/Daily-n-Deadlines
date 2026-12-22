// Patch the generated Capacitor Android project (packaging/android).
// Run after `npx cap add android` / `npx cap sync android`, before Gradle.
//
//   * INTERNET permission (Drive sync; Capacitor's template has it, this
//     keeps it guaranteed).
//   * versionCode/versionName from env (CI sets them; defaults 1 / 1.0.0).
//   * Release signing ONLY when FOCUS_KEYSTORE_PATH + passwords are in env
//     (GitHub secrets). Without them the build is a debug-signed APK —
//     installable on your own phone, not Play-Store material.
//
// Fails loudly if a pattern stops matching the Capacitor template.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const android = join(here, "..", "android");
const manifestPath = join(android, "app", "src", "main", "AndroidManifest.xml");
const gradlePath = join(android, "app", "build.gradle");

for (const p of [manifestPath, gradlePath]) {
  if (!existsSync(p)) {
    console.error(`patch-android: ${p} not found — run "npx cap add android" first.`);
    process.exit(1);
  }
}

let manifest = readFileSync(manifestPath, "utf8");
if (!manifest.includes("android.permission.INTERNET")) {
  manifest = manifest.replace(
    /(<manifest[^>]*>)/,
    '$1\n    <uses-permission android:name="android.permission.INTERNET" />',
  );
  writeFileSync(manifestPath, manifest);
  console.log("patch-android: INTERNET permission added.");
}

let gradle = readFileSync(gradlePath, "utf8");
const versionCode = process.env.FOCUS_VERSION_CODE || "1";
const versionName = process.env.FOCUS_VERSION_NAME || "1.0.0";
// Fail loudly if the Capacitor template changed shape — a silent no-op
// here would ship versionCode 1 forever and break updates.
for (const [label, pattern] of [
  ["versionCode", /versionCode\s+\d+/],
  ["versionName", /versionName\s+"[^"]*"/],
]) {
  if (!pattern.test(gradle)) {
    console.error(`patch-android: ${label} pattern not found in build.gradle — Capacitor template changed, update this script.`);
    process.exit(1);
  }
}
gradle = gradle
  .replace(/versionCode\s+\d+/, `versionCode ${versionCode}`)
  .replace(/versionName\s+"[^"]*"/, `versionName "${versionName}"`);

const keystore = process.env.FOCUS_KEYSTORE_PATH;
if (keystore) {
  if (!gradle.includes("focusRelease")) {
    const signing = `
    signingConfigs {
        focusRelease {
            storeFile file(System.getenv("FOCUS_KEYSTORE_PATH"))
            storePassword System.getenv("FOCUS_KEYSTORE_PASSWORD")
            keyAlias System.getenv("FOCUS_KEY_ALIAS")
            keyPassword System.getenv("FOCUS_KEY_PASSWORD")
        }
    }
`;
    if (!/android\s*\{/.test(gradle)) {
      console.error("patch-android: android { } block not found in build.gradle.");
      process.exit(1);
    }
    gradle = gradle.replace(/android\s*\{/, `android {${signing}`);
    // Point the release build type at it (template: buildTypes { release { ... } }).
    if (!/(buildTypes\s*\{\s*release\s*\{)/.test(gradle)) {
      console.error("patch-android: buildTypes.release block not found — Capacitor template changed, update this script.");
      process.exit(1);
    }
    gradle = gradle.replace(
      /(buildTypes\s*\{\s*release\s*\{)/,
      "$1\n            signingConfig signingConfigs.focusRelease",
    );
    console.log("patch-android: release signing wired from env secrets.");
  }
} else {
  console.log("patch-android: no release keystore in env — debug-signed APK (personal install).");
}

writeFileSync(gradlePath, gradle);
console.log(`patch-android: version ${versionName} (${versionCode}) set.`);
