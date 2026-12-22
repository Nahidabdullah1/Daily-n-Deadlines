// Google sign-in per platform — one access token out, however it was got.
//
//   web (browser / Muse Space): Google Identity Services token client.
//     Access token only (~1h); reconnect is one tap, silent when possible.
//   android (Capacitor APK): the native Google Sign-In plugin
//     (@capawesome/capacitor-google-sign-in, registered by the native
//     shell — accessed through Capacitor.Plugins so this bundle needs no
//     native dependency). Access token only; the plugin refreshes it.
//   windows (Tauri EXE): system browser + loopback redirect + PKCE, via
//     two tiny Rust commands in packaging/src-tauri. This is the one flow
//     that returns a refresh token, so the EXE stays connected.
//
// Scope is drive.file only: the app can touch the one visible file it
// creates (Focus/focus-data.json) and nothing else in Drive.

import { OAUTH_SCOPES, drivePlatform, loadDriveConfig, platformClientId } from "./config";

export interface DriveTokens {
  accessToken: string;
  /** epoch ms */
  expiresAt: number;
  refreshToken: string | null;
  email: string | null;
  /** The OAuth client ID these tokens were issued to. If Settings now
   *  holds a different ID, the tokens are not this config's session. */
  clientId?: string | null;
}

const currentClientId = (): string =>
  platformClientId(loadDriveConfig(), drivePlatform());

/** fetch with a hard timeout — no auth call may hang forever. */
export async function fetchWithTimeout(
  url: string, init?: RequestInit, timeoutMs = 15_000,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

const TOKENS_KEY = "focus-drive:tokens-v1";

export function loadTokens(): DriveTokens | null {
  try {
    const raw = localStorage.getItem(TOKENS_KEY);
    if (!raw) return null;
    const t = JSON.parse(raw) as Partial<DriveTokens>;
    if (typeof t.accessToken !== "string" || !t.accessToken) return null;
    const clientId = typeof t.clientId === "string" ? t.clientId : null;
    // Bound to a different client ID than Settings now holds (or the ID
    // was cleared): that session is over — report disconnected. Legacy
    // tokens without a clientId are accepted once and bound on next save.
    if (clientId !== null && clientId !== currentClientId()) return null;
    return {
      accessToken: t.accessToken,
      expiresAt: typeof t.expiresAt === "number" ? t.expiresAt : 0,
      refreshToken: typeof t.refreshToken === "string" ? t.refreshToken : null,
      email: typeof t.email === "string" ? t.email : null,
      clientId,
    };
  } catch {
    return null;
  }
}

export function saveTokens(tokens: DriveTokens | null): void {
  try {
    if (tokens)
      localStorage.setItem(TOKENS_KEY, JSON.stringify({
        ...tokens,
        clientId: tokens.clientId ?? (currentClientId() || null),
      }));
    else localStorage.removeItem(TOKENS_KEY);
  } catch {
    /* storage blocked */
  }
}

const tokenFresh = (t: DriveTokens | null): t is DriveTokens =>
  !!t && t.expiresAt - Date.now() > 60_000;

async function fetchEmail(accessToken: string): Promise<string | null> {
  try {
    const res = await fetchWithTimeout("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { email?: string };
    return body.email ?? null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------- web */

interface GisTokenClient {
  requestAccessToken: (opts?: { prompt?: string }) => void;
}
interface GisGlobal {
  accounts: {
    oauth2: {
      initTokenClient: (opts: {
        client_id: string;
        scope: string;
        callback: (resp: { access_token?: string; expires_in?: number; error?: string }) => void;
        error_callback?: (err: { type?: string }) => void;
      }) => GisTokenClient;
    };
  };
}

let gisPromise: Promise<GisGlobal> | null = null;
function loadGis(): Promise<GisGlobal> {
  if (gisPromise) return gisPromise;
  gisPromise = new Promise((resolve, reject) => {
    const w = window as unknown as { google?: GisGlobal };
    if (w.google?.accounts?.oauth2) return resolve(w.google);
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = () =>
      w.google?.accounts?.oauth2 ? resolve(w.google) : reject(new Error("Google sign-in did not load."));
    script.onerror = () => reject(new Error("Google sign-in could not load — check your connection."));
    document.head.appendChild(script);
  });
  // A failed load must not poison every later attempt.
  gisPromise.catch(() => { gisPromise = null; });
  return gisPromise;
}

async function signInWeb(interactive: boolean): Promise<DriveTokens> {
  const { webClientId } = loadDriveConfig();
  if (!webClientId) throw new Error("Paste your Web client ID in Settings first.");
  const gis = await loadGis();
  const resp = await new Promise<{ access_token?: string; expires_in?: number; error?: string }>(
    (resolve, reject) => {
      const client = gis.accounts.oauth2.initTokenClient({
        client_id: webClientId,
        scope: OAUTH_SCOPES,
        callback: resolve,
        error_callback: (err) =>
          reject(new Error(
            err.type === "popup_closed"
              ? "Sign-in window was closed before finishing."
              : "Google sign-in was blocked or cancelled.",
          )),
      });
      client.requestAccessToken({ prompt: interactive ? "consent" : "" });
    },
  );
  if (!resp.access_token) throw new Error(resp.error ?? "Google did not return an access token.");
  const tokens: DriveTokens = {
    accessToken: resp.access_token,
    expiresAt: Date.now() + (resp.expires_in ?? 3600) * 1000,
    refreshToken: null,
    email: await fetchEmail(resp.access_token),
    clientId: webClientId,
  };
  saveTokens(tokens);
  return tokens;
}

/* --------------------------------------------------------------- android */

interface GoogleSignInPlugin {
  initialize: (opts: { clientId: string; scopes: string[] }) => Promise<void>;
  signIn: () => Promise<{ email?: string | null; accessToken?: string | null }>;
  signOut: () => Promise<void>;
}

function googleSignInPlugin(): GoogleSignInPlugin | null {
  const w = window as unknown as {
    Capacitor?: { Plugins?: Record<string, unknown> };
  };
  const plugin = w.Capacitor?.Plugins?.GoogleSignIn as GoogleSignInPlugin | undefined;
  return plugin && typeof plugin.signIn === "function" ? plugin : null;
}

let androidReady: Promise<GoogleSignInPlugin> | null = null;
function initAndroid(): Promise<GoogleSignInPlugin> {
  if (androidReady) return androidReady;
  androidReady = (async () => {
    const { webClientId } = loadDriveConfig();
    if (!webClientId) throw new Error("Paste your Web client ID in Settings first.");
    const plugin = googleSignInPlugin();
    if (!plugin)
      throw new Error("Google Sign-In plugin is missing from this APK build — rebuild with packaging/ (see README).");
    await plugin.initialize({
      clientId: webClientId,
      scopes: ["openid", "email", "https://www.googleapis.com/auth/drive.file"],
    });
    return plugin;
  })();
  androidReady.catch(() => { androidReady = null; });
  return androidReady;
}

async function signInAndroid(): Promise<DriveTokens> {
  const plugin = await initAndroid();
  const user = await plugin.signIn();
  const accessToken = user.accessToken ?? "";
  if (!accessToken) throw new Error("Google did not return an access token.");
  const tokens: DriveTokens = {
    accessToken,
    expiresAt: Date.now() + 50 * 60_000, // plugin tokens live ~1h; renew early
    refreshToken: null,
    email: user.email ?? (await fetchEmail(accessToken)),
    clientId: loadDriveConfig().webClientId || null,
  };
  saveTokens(tokens);
  return tokens;
}

async function refreshAndroid(_prev: DriveTokens): Promise<DriveTokens> {
  // No refresh token on Android: signing in again is usually silent once
  // the account is chosen, and is the plugin's documented renewal path.
  return signInAndroid();
}

/* --------------------------------------------------------------- windows */

function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const w = window as unknown as {
    __TAURI__?: { core?: { invoke: <R>(c: string, a?: Record<string, unknown>) => Promise<R> } };
    __TAURI_INTERNALS__?: { invoke: <R>(c: string, a?: Record<string, unknown>) => Promise<R> };
  };
  const invoke = w.__TAURI__?.core?.invoke ?? w.__TAURI_INTERNALS__?.invoke;
  if (!invoke) return Promise.reject(new Error("Tauri bridge unavailable in this build."));
  return invoke<T>(cmd, args);
}

const b64url = (bytes: Uint8Array): string => {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: b64url(new Uint8Array(digest)) };
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
  const res = await fetchWithTimeout("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  const body = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || !body.access_token)
    throw new Error(body.error_description ?? body.error ?? "Google token exchange failed.");
  return body;
}

async function signInWindows(): Promise<DriveTokens> {
  const { desktopClientId, desktopClientSecret } = loadDriveConfig();
  if (!desktopClientId) throw new Error("Paste your Desktop client ID in Settings first.");
  const { verifier, challenge } = await pkce();
  const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const port = await tauriInvoke<number>("oauth_listen");
  const redirectUri = `http://127.0.0.1:${port}/oauth2redirect`;
  const authUrl =
    "https://accounts.google.com/o/oauth2/v2/auth?" +
    new URLSearchParams({
      client_id: desktopClientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: OAUTH_SCOPES,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
      access_type: "offline",
      prompt: "consent",
    }).toString();
  await tauriInvoke("open_url", { url: authUrl });
  const query = await Promise.race([
    tauriInvoke<string>("oauth_wait"),
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error("Sign-in timed out waiting for the browser — tap Connect Google again.")),
        330_000, // 5.5 min: the JS side gives up even if the Rust wait never returns
      )),
  ]);
  const params = new URLSearchParams(query);
  if (params.get("state") !== state) throw new Error("Sign-in state mismatch — try connecting again.");
  const code = params.get("code");
  if (!code) throw new Error(params.get("error") ?? "Google did not return an authorization code.");
  const body = await tokenRequest({
    client_id: desktopClientId,
    ...(desktopClientSecret ? { client_secret: desktopClientSecret } : {}),
    code,
    code_verifier: verifier,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
  });
  const tokens: DriveTokens = {
    accessToken: body.access_token ?? "",
    expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
    refreshToken: body.refresh_token ?? null,
    email: await fetchEmail(body.access_token ?? ""),
    clientId: desktopClientId,
  };
  saveTokens(tokens);
  return tokens;
}

async function refreshWindows(prev: DriveTokens): Promise<DriveTokens> {
  const { desktopClientId, desktopClientSecret } = loadDriveConfig();
  if (!prev.refreshToken || !desktopClientId) throw new Error("Google session expired — connect again.");
  const body = await tokenRequest({
    client_id: desktopClientId,
    ...(desktopClientSecret ? { client_secret: desktopClientSecret } : {}),
    refresh_token: prev.refreshToken,
    grant_type: "refresh_token",
  });
  const tokens: DriveTokens = {
    ...prev,
    accessToken: body.access_token ?? "",
    expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
    refreshToken: body.refresh_token ?? prev.refreshToken,
    clientId: desktopClientId,
  };
  saveTokens(tokens);
  return tokens;
}

/* ----------------------------------------------------------------- facade */

/** Interactive connect (user tapped Connect). */
export async function connectGoogle(): Promise<DriveTokens> {
  const platform = drivePlatform();
  if (platform === "android") return signInAndroid();
  if (platform === "windows") return signInWindows();
  return signInWeb(true);
}

/** Settings changed the client IDs: cached GIS/plugin init is stale. */
export function resetAuthCaches(): void {
  gisPromise = null;
  androidReady = null;
}

let tokenFlight: Promise<string | null> | null = null;
let queuedForceFlight: Promise<string | null> | null = null;

/**
 * A usable access token without bothering the user, or null when they need
 * to tap Connect. `force` bypasses the freshness check (a 401 means the
 * cached token is dead even if its clock says otherwise) and, on web,
 * tries the silent GIS flow. Single-flight: concurrent callers share one
 * refresh instead of racing several.
 */
export function freshAccessToken(force = false): Promise<string | null> {
  if (tokenFlight) {
    if (!force) return tokenFlight;
    // A forced refresh must not join a non-forced flight that may hand
    // back the very token that just 401'd — wait, then run its own.
    queuedForceFlight ??= tokenFlight.then(() => {
      queuedForceFlight = null;
      return freshAccessToken(true);
    });
    return queuedForceFlight;
  }
  tokenFlight = (async (): Promise<string | null> => {
    const tokens = loadTokens();
    if (!force && tokenFresh(tokens)) return tokens.accessToken;
    if (!tokens && !force) return null;
    const platform = drivePlatform();
    try {
      if (platform === "windows") {
        if (!tokens) return null;
        return (await refreshWindows(tokens)).accessToken;
      }
      if (platform === "android") return (await refreshAndroid(tokens as DriveTokens)).accessToken;
      // web: expired token normally needs a tap (popup rules); a forced
      // refresh still tries the silent flow once before giving up.
      if (force) return (await signInWeb(false)).accessToken;
      return null;
    } catch {
      return null;
    }
  })().finally(() => { tokenFlight = null; });
  return tokenFlight;
}

export async function disconnectGoogle(): Promise<void> {
  const tokens = loadTokens();
  saveTokens(null);
  if (drivePlatform() === "android") {
    try { await (await initAndroid()).signOut(); } catch { /* already out */ }
  }
  if (tokens?.accessToken) {
    // Best-effort revoke; local disconnect stands either way.
    void fetchWithTimeout("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: tokens.refreshToken ?? tokens.accessToken }).toString(),
    }).catch(() => undefined);
  }
}
