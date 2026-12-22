// Settings → Google Drive sync. Calm, honest states:
//   not set up yet (no client ID) · not connected · connected · syncing ·
//   offline-queued · error with the real message. No fake button anywhere:
//   Connect only appears once this platform's client ID is pasted, and
//   Copy Drive link only once the file really exists in Drive.

import { useState, useSyncExternalStore } from "react";
import {
  drivePlatform, isValidClientId, loadDriveConfig, safeDriveLink, saveDriveConfig,
  type DriveConfig,
} from "./lib/drive/config";
import { drive } from "./lib/drive/engine";
import { Icon } from "./ui";

function fmtWhen(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
  });
}

export function DriveSyncSettings({ onNotice }: { onNotice: (msg: string) => void }) {
  const status = useSyncExternalStore(drive.subscribe, drive.status);
  const platform = drivePlatform();
  const [config, setConfig] = useState<DriveConfig>(loadDriveConfig);
  const [showIds, setShowIds] = useState(false);
  const [copied, setCopied] = useState(false);

  const saveIds = () => {
    saveDriveConfig({
      webClientId: config.webClientId.trim(),
      desktopClientId: config.desktopClientId.trim(),
      desktopClientSecret: config.desktopClientSecret.trim(),
    });
    drive.configChanged();
    onNotice("Google client IDs saved on this device.");
  };

  // Never copy/open a link that is not really a Drive URL.
  const fileLink = safeDriveLink(status.fileLink);

  const copyLink = async () => {
    if (!fileLink) return;
    let ok = false;
    try {
      await navigator.clipboard.writeText(fileLink);
      ok = true;
    } catch {
      const ta = document.createElement("textarea");
      ta.value = fileLink;
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand("copy"); } catch { ok = false; }
      ta.remove();
    }
    if (!ok) {
      onNotice("Copy failed on this device — use Open in Google Drive and copy the link from there.");
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
    onNotice("Drive link copied. The file stays private until you share it in Drive.");
  };

  const connected = status.phase !== "not-configured" && status.phase !== "disconnected";
  const busy = status.phase === "connecting" || status.phase === "syncing";
  const inFrame = typeof window !== "undefined" && window.self !== window.top;

  const statusLine =
    status.phase === "not-configured"
      ? "Not set up yet — paste your free Google OAuth client ID below. Until then, everything stays on this device."
      : status.phase === "disconnected"
        ? "Not connected. Connect once and this device syncs through your Google Drive."
        : status.phase === "connecting"
          ? "Connecting to Google…"
          : status.phase === "syncing"
            ? "Syncing with Google Drive…"
            : status.phase === "offline"
              ? "Offline — changes are saved here and will sync when you are back online."
              : status.phase === "error"
                ? (status.message ?? "Drive sync hit a problem.")
                : `Connected${status.email ? ` as ${status.email}` : ""}${status.lastSyncAt ? ` · last synced ${fmtWhen(status.lastSyncAt)}` : ""}${status.dirty ? " · changes waiting to sync" : ""}`;

  const inputCls =
    "min-h-9 w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[13px] text-[var(--text)] outline-none focus:border-[var(--blue)]";
  const rowBtn =
    "hover-wash flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-[14.5px] disabled:opacity-45";

  return (
    <div className="mt-5 border-t border-[var(--divider)] pt-4">
      <p className="mb-1 flex items-center gap-2 px-2 text-[12px] font-semibold text-[var(--dim)]">
        <Icon name="cloud" size={15} /> Google Drive sync
      </p>
      <p className="px-2 text-[12.5px] leading-relaxed text-[var(--dim)]" role="status">
        {statusLine}
      </p>
      {status.phase === "error" && status.message && (
        <p className="mt-1 px-2 text-[12px] leading-relaxed text-[var(--red)]">{status.message}</p>
      )}
      <p className="mt-1.5 px-2 text-[12px] leading-relaxed text-[var(--faint)]">
        Data lives in a visible Drive file, <span className="font-medium">Focus/focus-data.json</span> —
        laptop and phone merge through it. The link alone grants no access; share the file with a
        specific account in Drive to let a person or AI agent read or edit it.
      </p>
      {inFrame && platform === "web" && (
        <p className="mt-1.5 px-2 text-[12px] leading-relaxed text-[var(--faint)]">
          Inside this Space, Google sign-in may be blocked by the frame. The APK and EXE connect
          normally — Export JSON here once, Import there, then connect.
        </p>
      )}

      <div className="mt-2">
        {!connected && status.phase !== "not-configured" && (
          <button type="button" disabled={busy} onClick={() => void drive.connect()} className={rowBtn}>
            <span className="text-[var(--dim)]"><Icon name="cloud" size={17} /></span>
            {status.phase === "connecting" ? "Connecting…" : "Connect Google"}
          </button>
        )}
        {connected && (
          <>
            {status.phase === "error" && (
              <button type="button" disabled={busy} onClick={() => void drive.connect()} className={rowBtn}>
                <span className="text-[var(--dim)]"><Icon name="cloud" size={17} /></span>
                Connect Google
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => void drive.syncNow()} className={rowBtn}>
              <span className="text-[var(--dim)]"><Icon name="refresh" size={16} /></span>
              {status.phase === "syncing" ? "Syncing…" : "Sync now"}
            </button>
            <button type="button" disabled={!fileLink} onClick={() => void copyLink()} className={rowBtn}
              aria-label={fileLink ? "Copy Drive link" : "Copy Drive link (available after first sync)"}>
              <span className="text-[var(--dim)]"><Icon name="copy" size={16} /></span>
              {copied ? "Link copied" : fileLink ? "Copy Drive link" : "Copy Drive link (after first sync)"}
            </button>
            {fileLink && (
              <a href={fileLink} target="_blank" rel="noreferrer" className={rowBtn}>
                <span className="text-[var(--dim)]"><Icon name="link" size={16} /></span>
                Open in Google Drive
              </a>
            )}
            <button type="button" disabled={busy} onClick={() => void drive.disconnect()} className={rowBtn}>
              <span className="text-[var(--dim)]"><Icon name="x" size={16} /></span>
              Disconnect Google
            </button>
          </>
        )}
      </div>

      <button type="button" onClick={() => setShowIds((v) => !v)} aria-expanded={showIds}
        className="hover-wash mt-1 flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-[13.5px] text-[var(--dim)]">
        <span className="flex-1">Google client IDs {status.phase === "not-configured" ? "(needed once)" : ""}</span>
        <Icon name="chevronDown" size={14} />
      </button>
      {(showIds || status.phase === "not-configured") && (
        <div className="flex flex-col gap-2 px-2 pb-2">
          <label className="text-[12px] text-[var(--dim)]">
            Web client ID — browser &amp; Android
            <input className={inputCls} value={config.webClientId} autoComplete="off" spellCheck={false}
              placeholder="1234567890-abc….apps.googleusercontent.com"
              aria-label="Google Web client ID"
              onChange={(e) => setConfig({ ...config, webClientId: e.target.value })} />
          </label>
          {config.webClientId.trim() !== "" && !isValidClientId(config.webClientId) && (
            <p className="text-[12px] leading-relaxed text-[var(--red)]" role="alert">
              That Web client ID does not look right — it should end in
              .apps.googleusercontent.com.
            </p>
          )}
          <label className="text-[12px] text-[var(--dim)]">
            Desktop client ID — Windows EXE
            <input className={inputCls} value={config.desktopClientId} autoComplete="off" spellCheck={false}
              placeholder="1234567890-def….apps.googleusercontent.com"
              aria-label="Google Desktop client ID"
              onChange={(e) => setConfig({ ...config, desktopClientId: e.target.value })} />
          </label>
          {config.desktopClientId.trim() !== "" && !isValidClientId(config.desktopClientId) && (
            <p className="text-[12px] leading-relaxed text-[var(--red)]" role="alert">
              That Desktop client ID does not look right — it should end in
              .apps.googleusercontent.com.
            </p>
          )}
          <label className="text-[12px] text-[var(--dim)]">
            Desktop client secret — Windows EXE
            <input className={inputCls} type="password" value={config.desktopClientSecret}
              autoComplete="off" spellCheck={false} placeholder="GOCSPX-…"
              aria-label="Google Desktop client secret"
              onChange={(e) => setConfig({ ...config, desktopClientSecret: e.target.value })} />
          </label>
          <button type="button" onClick={saveIds}
            className="min-h-9 rounded-md px-3 text-[13.5px] font-semibold text-white"
            style={{ background: "var(--blue)" }}>
            Save client IDs
          </button>
          <p className="text-[12px] leading-relaxed text-[var(--faint)]">
            Free, about 5 minutes in Google Cloud Console — exact steps are in
            packaging/GOOGLE_CLOUD_SETUP.md. IDs stay on this device only.
          </p>
        </div>
      )}
    </div>
  );
}
