// Root safety net: a render crash must never be a white screen, and must
// never cost data. The store is already on disk (synchronous localStorage
// mirror + outbox), so recovery is a reload — and the emergency backup
// downloads that on-device store exactly as it sits, importable later.

import { Component, type ReactNode } from "react";
import { emergencyBackupJson } from "./lib/storage";

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    // Kept in the console for debugging; the user sees calm words only.
    console.error("Focus render error", error);
  }

  private exportEmergency = (): void => {
    const blob = new Blob([emergencyBackupJson()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "focus-emergency-backup.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="app-shell flex min-h-dvh flex-col items-center justify-center gap-3 bg-[var(--bg)] px-6 text-center text-[var(--text)]">
        <p className="text-[18px] font-semibold">Something hiccuped — your data is safe</p>
        <p className="max-w-[340px] text-[14px] leading-relaxed text-[var(--dim)]">
          Every task and habit tick is already saved on this device. Recover to
          pick up exactly where you were, or take an emergency backup first.
        </p>
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          <button type="button" onClick={() => window.location.reload()}
            className="min-h-11 rounded-md px-4 text-[14.5px] font-medium text-white" style={{ background: "var(--blue)" }}>
            Safe Recover
          </button>
          <button type="button" onClick={this.exportEmergency}
            className="hover-wash min-h-11 rounded-md px-4 text-[14.5px] font-medium">
            Export Emergency JSON Backup
          </button>
        </div>
      </div>
    );
  }
}
