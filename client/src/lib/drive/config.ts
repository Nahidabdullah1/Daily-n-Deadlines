// Google Drive sync configuration.
//
// There are NO baked-in Google credentials in this app, and none can be
// invented: the OAuth client IDs belong to Nahid's own (free) Google Cloud
// project. Paste them once in Settings → Google Drive sync on each device;
// they are stored only in this device's localStorage. Client IDs are not
// secrets. The desktop client *secret* is also stored locally — Google
// treats installed-app secrets as non-confidential (PKCE is the real
// protection), but treat the device as trusted anyway.
//
// Exact free setup steps: packaging/GOOGLE_CLOUD_SETUP.md
//   * Web client ID     — browser/Space sign-in, and Android (the plugin's
//                         server client ID; the Android client itself is
//                         identified by package name + signing SHA-1).
//   * Desktop client ID + secret — Windows .exe loopback sign-in.

export interface DriveConfig {
  webClientId: string;
  desktopClientId: string;
  desktopClientSecret: string;
}

/** Build-time placeholders: fill these in a private fork if you prefer not
 *  to paste IDs in Settings. Empty = not configured, said plainly in UI. */
export const BUILT_IN_CONFIG: DriveConfig = {
  webClientId: "",
  desktopClientId: "",
  desktopClientSecret: "",
};

const CONFIG_KEY = "focus-drive:config-v1";
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const OAUTH_SCOPES = `openid email ${DRIVE_SCOPE}`;
export const DRIVE_FOLDER_NAME = "Focus";
export const DRIVE_FILE_NAME = "focus-data.json";
export const APP_ID = "com.nahid.focus";

export type DrivePlatform = "web" | "android" | "windows";

export function drivePlatform(): DrivePlatform {
  if (typeof window === "undefined") return "web";
  const w = window as unknown as Record<string, unknown>;
  if (w.__TAURI__ || w.__TAURI_INTERNALS__) return "windows";
  const cap = w.Capacitor as { isNativePlatform?: () => boolean; getPlatform?: () => string } | undefined;
  if (cap && (typeof cap.isNativePlatform !== "function" || cap.isNativePlatform())) return "android";
  return "web";
}

const asTrimmed = (v: unknown, fallback: string): string =>
  typeof v === "string" ? v.trim() : fallback;

export function loadDriveConfig(): DriveConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    const saved = (parsed && typeof parsed === "object" ? parsed : {}) as Partial<DriveConfig>;
    return {
      webClientId: asTrimmed(saved.webClientId, BUILT_IN_CONFIG.webClientId),
      desktopClientId: asTrimmed(saved.desktopClientId, BUILT_IN_CONFIG.desktopClientId),
      desktopClientSecret: asTrimmed(saved.desktopClientSecret, BUILT_IN_CONFIG.desktopClientSecret),
    };
  } catch {
    return { ...BUILT_IN_CONFIG };
  }
}

/** Google OAuth client IDs always end in .apps.googleusercontent.com. */
export const CLIENT_ID_RE = /^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/;
export const isValidClientId = (id: string): boolean => CLIENT_ID_RE.test(id.trim());

/** Only ever link/copy a real Drive URL — meta/UI values are not trusted. */
export const safeDriveLink = (link: string | null | undefined): string | null =>
  typeof link === "string" && link.startsWith("https://drive.google.com/") ? link : null;

export function saveDriveConfig(config: DriveConfig): void {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify({
      webClientId: config.webClientId.trim(),
      desktopClientId: config.desktopClientId.trim(),
      desktopClientSecret: config.desktopClientSecret.trim(),
    }));
  } catch {
    /* storage blocked: config simply will not persist */
  }
}

/** The client ID this platform signs in with, or "" when not set up yet. */
export function platformClientId(config: DriveConfig, platform: DrivePlatform): string {
  return platform === "windows" ? config.desktopClientId : config.webClientId;
}
