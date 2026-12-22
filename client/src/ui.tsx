// Shared Notion-style building blocks: one flat canvas, thin rows, no boxes.
// A task is a row (see task.tsx); the only raised surfaces left in the app
// are the small ⋯ / calendar popovers and the Statistics panels.

import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { countdownPill, fmtPct, isDone, isImeComposing, progress, safePct, type PeriodStats, type Todo } from "./lib";

export const FIELDS = actionFields<typeof Actions>();

/**
 * Escape closes only the TOPMOST layer. Every popover / sheet / sidebar
 * registers here while open; a single bubble-phase window listener asks
 * the last-registered layer to close, so one Escape never collapses a
 * calendar AND the menu underneath it. Bubble phase (not capture) lets an
 * inline editor inside a layer cancel itself first via stopPropagation.
 */
const escapeStack: { id: number; close: () => void }[] = [];
let escapeSeq = 0;
let escapeListening = false;
export function useEscapeLayer(active: boolean, close: () => void): void {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!active) return;
    const entry = { id: ++escapeSeq, close: () => closeRef.current() };
    escapeStack.push(entry);
    if (!escapeListening) {
      escapeListening = true;
      window.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.key !== "Escape") return;
        const top = escapeStack[escapeStack.length - 1];
        if (!top) return;
        e.preventDefault();
        e.stopPropagation();
        top.close();
      });
    }
    return () => {
      const i = escapeStack.indexOf(entry);
      if (i >= 0) escapeStack.splice(i, 1);
    };
  }, [active]);
}

/* ------------------------------------------------------------------ icons */

const PATHS: Record<string, ReactNode> = {
  menu: <><path d="M4 7h16" /><path d="M4 12h16" /><path d="M4 17h16" /></>,
  chevronLeft: <path d="m14.5 5.5-6.5 6.5 6.5 6.5" />,
  chevronRight: <path d="m9.5 5.5 6.5 6.5-6.5 6.5" />,
  chevronDown: <path d="m5.5 9.5 6.5 6.5 6.5-6.5" />,
  plus: <><path d="M12 5v14" /><path d="M5 12h14" /></>,
  x: <><path d="M6 6l12 12" /><path d="M18 6L6 18" /></>,
  dots: <><circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none" /></>,
  grip: <><circle cx="9" cy="6" r="1.5" fill="currentColor" stroke="none" /><circle cx="15" cy="6" r="1.5" fill="currentColor" stroke="none" /><circle cx="9" cy="12" r="1.5" fill="currentColor" stroke="none" /><circle cx="15" cy="12" r="1.5" fill="currentColor" stroke="none" /><circle cx="9" cy="18" r="1.5" fill="currentColor" stroke="none" /><circle cx="15" cy="18" r="1.5" fill="currentColor" stroke="none" /></>,
  pencil: <><path d="M16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1 1-4Z" /><path d="m14.5 6.5 3 3" /></>,
  note: <><path d="M6 3.5h8L18.5 8v12.5h-12.5Z" /><path d="M13.5 3.5V8.5h5M9 13h6M9 16.5h6" /></>,
  arrowUp: <><path d="M12 19V5" /><path d="m6 11 6-6 6 6" /></>,
  arrowDown: <><path d="M12 5v14" /><path d="m6 13 6 6 6-6" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>,
  calendar: <><rect x="3.5" y="5" width="17" height="16" rx="3" /><path d="M3.5 10h17M8 3v4M16 3v4" /></>,
  calendarDays: <><rect x="3.5" y="5" width="17" height="16" rx="3" /><path d="M3.5 10h17M8 3v4M16 3v4M7.5 14h.01M12 14h.01M16.5 14h.01M7.5 17.5h.01M12 17.5h.01" /></>,
  target: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1.2" fill="currentColor" /></>,
  flag: <><path d="M5 21V4" /><path d="M5 4.5c4-2 8 2 13 0v8c-5 2-9-2-13 0" /></>,
  chart: <><path d="M4 20V10" /><path d="M10 20V4" /><path d="M16 20v-7" /><path d="M21 20H3" /></>,
  download: <><path d="M12 3v12" /><path d="m7 10.5 5 5 5-5" /><path d="M4 20h16" /></>,
  upload: <><path d="M12 15V3" /><path d="m7 7.5 5-5 5 5" /><path d="M4 20h16" /></>,
  trash: <><path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13" /></>,
  moon: <path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5Z" />,
  list: <><path d="M9 6h11M9 12h11M9 18h11" /><path d="m3.5 6 1 1 2-2M3.5 12l1 1 2-2M3.5 18l1 1 2-2" /></>,
  flame: <path d="M12 21c4 0 7-2.8 7-6.8 0-3-1.8-5-3.2-6.7C14.5 5.9 13.5 4 13.5 2c-3 2-5 5-5 8 0 0-1-.7-1.7-2C6 9.5 5 11.7 5 14.2 5 18.2 8 21 12 21Z" />,
  cloud: <path d="M17.5 19a4.5 4.5 0 0 0 .4-8.97A6 6 0 0 0 6.2 11.6 4 4 0 0 0 7 19Z" />,
  link: <><path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1.7 1.7" /><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1.7-1.7" /></>,
  copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></>,
  refresh: <><path d="M20 12a8 8 0 1 1-2.3-5.6" /><path d="M20 3v4h-4" /></>,
};

export function Icon({ name, size = 20, strokeWidth = 1.8 }: { name: string; size?: number; strokeWidth?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
      {PATHS[name]}
    </svg>
  );
}

/* --------------------------------------------------------------- checkbox */

/** Notion's small square checkbox. 18px box, comfortable tap area around it. */
export function Checkbox({
  done, partial = false, partialLabel, label, onToggle, size = 18, color = "var(--blue)",
}: {
  done: boolean; partial?: boolean;
  /** e.g. "3 of 4 done" — read out while the box is in its mixed state. */
  partialLabel?: string;
  label: string; onToggle: () => void; size?: number; color?: string;
}) {
  const mixed = partial && !done;
  return (
    <button type="button" aria-label={mixed && partialLabel ? `${label} — ${partialLabel}` : label}
      aria-pressed={mixed ? "mixed" : done} onClick={onToggle}
      className="tap-expand flex h-9 w-8 shrink-0 items-center justify-center">
      <span
        className={`check-circle flex items-center justify-center ${done ? "done" : ""}`}
        style={{
          width: size, height: size, borderRadius: 3.5,
          background: done ? color : "transparent",
          border: `1.5px solid ${done || partial ? color : "var(--dim)"}`,
        }}
      >
        {partial && !done ? (
          <span style={{ width: 8, height: 2, borderRadius: 1, background: color }} />
        ) : (
          <svg width={size * 0.72} height={size * 0.72} viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path className="check-mark" d="M4.5 12.5 9.5 17.5 19.5 6.5" stroke="var(--on-blue)"
              strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </span>
    </button>
  );
}

/* --------------------------------------------------------- inline editing */

/**
 * Double-click (desktop) / double-tap (mobile) to edit — a single tap stays
 * clean and does nothing, so ▸, the doc icon and the checkbox keep their
 * own jobs. The lastTap window (~320ms) catches the second tap ourselves,
 * and `touch-action: manipulation` (see .double-edit) stops the browser
 * zooming on it. onDoubleClick is the desktop fallback for a slower
 * double-click, and the keyboard gets in with Enter / F2 on the focused text.
 */
function useDoubleActivate(activate: () => void) {
  const lastTap = useRef(0);
  return {
    onClick: () => {
      const now = Date.now();
      if (lastTap.current && now - lastTap.current < 320) {
        lastTap.current = 0;
        activate();
      } else {
        lastTap.current = now;
      }
    },
    onDoubleClick: (e: { preventDefault: () => void }) => { e.preventDefault(); activate(); },
    onKeyDown: (e: { key: string; preventDefault: () => void }) => {
      if (e.key === "Enter" || e.key === "F2") { e.preventDefault(); activate(); }
    },
  };
}

/**
 * State-picker name press (Today tasks + Habits, shared).
 *
 * HOLD the name ~450ms → rename opens on release; a quick tap picks.
 * The first pointer-timer version failed on a real phone (the sheet's
 * scroll/drag handling fires pointercancel and kills the timer), so
 * touch is driven by NON-PASSIVE touchstart/touchend listeners attached
 * directly to the name element: preventDefault + `touch-action: none`
 * (see .hold-rename) means the browser cannot scroll, zoom, long-press
 * menu or pointercancel the gesture away. While holding, `holding`
 * drives a progress bar under the name and a short buzz marks the
 * moment the hold arms. Desktop keeps mouse-hold, double-click and F2
 * rename; a mouse click waits briefly for a possible second click.
 * Enter/blur save and Escape cancels in the picker itself. A quiet ✎
 * button beside each name is the guaranteed fallback.
 */
export const HOLD_RENAME_MS = 450;
export function useStateNamePress<K extends string | number>(opts: {
  onPick: (key: K) => void;
  onRename: (key: K) => void;
}) {
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const [holding, setHolding] = useState<K | null>(null);
  const timer = useRef<number | null>(null);
  const mouseTimer = useRef<number | null>(null);
  const armed = useRef<K | null>(null); // hold completed; rename on release
  const swallow = useRef(false); // next click is a hold's tail
  const start = useRef({ x: 0, y: 0 });
  const moved = useRef(false);
  const clearTimer = () => { if (timer.current) window.clearTimeout(timer.current); timer.current = null; };
  const clearMouse = () => { if (mouseTimer.current) window.clearTimeout(mouseTimer.current); mouseTimer.current = null; };
  useEffect(() => () => { clearTimer(); clearMouse(); }, []);

  const beginHold = (key: K, x: number, y: number) => {
    clearTimer(); clearMouse();
    armed.current = null; moved.current = false;
    start.current = { x, y };
    setHolding(key);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      armed.current = key;
      try { navigator.vibrate?.(15); } catch { /* no buzz, no problem */ }
    }, HOLD_RENAME_MS);
  };
  const trackMove = (x: number, y: number) => {
    if (Math.hypot(x - start.current.x, y - start.current.y) > 12) {
      moved.current = true; clearTimer(); armed.current = null; setHolding(null);
    }
  };
  /** Release: armed hold → rename; clean quick tap → pick (touch only). */
  const endHold = (key: K, pickOnTap: boolean) => {
    clearTimer(); setHolding(null);
    if (armed.current === key) {
      armed.current = null; swallow.current = true;
      optsRef.current.onRename(key);
    } else if (pickOnTap && !moved.current) {
      swallow.current = true;
      optsRef.current.onPick(key);
    }
  };
  const cancelHold = () => { clearTimer(); armed.current = null; setHolding(null); };

  // Non-passive touch listeners, attached per element via ref. React's
  // synthetic touch handlers are passive at the root, so preventDefault
  // there cannot stop scroll/cancel — this is the root fix.
  const touchCleanups = useRef(new Map<HTMLElement, () => void>());
  const attachTouch = (key: K) => (el: HTMLElement | null) => {
    if (!el) return;
    touchCleanups.current.get(el)?.();
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      e.preventDefault();
      beginHold(key, t.clientX, t.clientY);
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (t) trackMove(t.clientX, t.clientY);
    };
    const onEnd = (e: TouchEvent) => { e.preventDefault(); endHold(key, true); };
    const onCancel = () => cancelHold();
    el.addEventListener("touchstart", onStart, { passive: false });
    el.addEventListener("touchmove", onMove, { passive: true });
    el.addEventListener("touchend", onEnd, { passive: false });
    el.addEventListener("touchcancel", onCancel);
    touchCleanups.current.set(el, () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onCancel);
    });
  };
  useEffect(() => {
    const map = touchCleanups.current;
    return () => { map.forEach((fn) => fn()); map.clear(); };
  }, []);

  return {
    holding,
    bind: (key: K) => ({
      ref: attachTouch(key),
      // Mouse only — touch never reaches pointer handlers usefully here.
      onPointerDown: (e: React.PointerEvent) => {
        if (e.pointerType !== "mouse" || e.button !== 0) return;
        beginHold(key, e.clientX, e.clientY);
      },
      onPointerMove: (e: React.PointerEvent) => {
        if (e.pointerType === "mouse") trackMove(e.clientX, e.clientY);
      },
      onPointerUp: (e: React.PointerEvent) => {
        if (e.pointerType === "mouse") endHold(key, false);
      },
      onPointerLeave: (e: React.PointerEvent) => {
        if (e.pointerType === "mouse") cancelHold();
      },
      onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); },
      onClick: (e: React.MouseEvent) => {
        if (swallow.current) { swallow.current = false; e.preventDefault(); return; }
        if (e.detail === 0) { optsRef.current.onPick(key); return; } // keyboard
        if (e.detail >= 2) { clearMouse(); optsRef.current.onRename(key); return; }
        clearMouse();
        mouseTimer.current = window.setTimeout(() => {
          mouseTimer.current = null;
          optsRef.current.onPick(key);
        }, 260);
      },
      onDoubleClick: (e: React.MouseEvent) => { e.preventDefault(); },
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === "F2") { e.preventDefault(); optsRef.current.onRename(key); }
      },
    }),
  };
}

/**
 * Slide up/down reorder for state rows: drag the ⠿ handle and the row
 * follows the finger, neighbours slide aside to open the gap, and the
 * reorder commits once on release (onReorder(from, to) — the lib remaps
 * handle multi-step moves identity-safely).
 *
 * Touch is driven by NON-PASSIVE touchstart/move/end listeners attached
 * directly to the handle, same root fix as hold-rename: the previous
 * pointer-capture version died on a real phone because
 * `.app-shell button { touch-action: manipulation }` out-specified
 * `.drag-handle { touch-action: none }`, so the sheet claimed the
 * gesture as a scroll and pointercancel killed the drag. The CSS now
 * wins specificity AND preventDefault here stops scroll outright.
 * Mouse drag uses window pointermove/up; keyboard: focus the handle,
 * ArrowUp/ArrowDown moves the row immediately.
 * Rows must carry data-reorder-row inside the container ref, and take
 * rowStyle(i) so the dragged row tracks the finger.
 */
export function useDragReorder(onReorder: (from: number, to: number) => void) {
  const cbRef = useRef(onReorder);
  cbRef.current = onReorder;
  const containerRef = useRef<HTMLElement | null>(null);
  const drag = useRef<{ from: number; to: number; startY: number; rowH: number; count: number } | null>(null);
  const [view, setView] = useState<{ from: number; to: number; dy: number; rowH: number } | null>(null);

  const begin = (index: number, clientY: number) => {
    const rows = containerRef.current?.querySelectorAll<HTMLElement>("[data-reorder-row]");
    const rowH = rows?.[index]?.offsetHeight || 44;
    drag.current = { from: index, to: index, startY: clientY, rowH, count: rows?.length ?? 0 };
    setView({ from: index, to: index, dy: 0, rowH });
  };
  const move = (clientY: number) => {
    const d = drag.current;
    if (!d) return;
    const dy = Math.min((d.count - 1 - d.from) * d.rowH, Math.max(-d.from * d.rowH, clientY - d.startY));
    const to = Math.min(d.count - 1, Math.max(0, d.from + Math.round(dy / d.rowH)));
    d.to = to;
    setView({ from: d.from, to, dy, rowH: d.rowH });
  };
  const end = (commit: boolean) => {
    const d = drag.current;
    drag.current = null;
    setView(null);
    if (commit && d && d.to !== d.from) cbRef.current(d.from, d.to);
  };

  // Non-passive touch listeners per handle element (see header note).
  const touchCleanups = useRef(new Map<HTMLElement, () => void>());
  const attachTouch = (index: number) => (el: HTMLElement | null) => {
    if (!el) return;
    touchCleanups.current.get(el)?.();
    let touchId: number | null = null;
    const find = (list: TouchList) => {
      for (let i = 0; i < list.length; i++) if (list[i]?.identifier === touchId) return list[i];
      return undefined;
    };
    const onStart = (e: TouchEvent) => {
      const t = e.changedTouches[0];
      if (!t || touchId !== null) return;
      e.preventDefault();
      touchId = t.identifier;
      begin(index, t.clientY);
    };
    const onMove = (e: TouchEvent) => {
      const t = find(e.changedTouches);
      if (!t) return;
      e.preventDefault();
      move(t.clientY);
    };
    const onEnd = (e: TouchEvent) => {
      if (!find(e.changedTouches)) return;
      e.preventDefault();
      touchId = null;
      end(true);
    };
    const onCancel = (e: TouchEvent) => {
      if (!find(e.changedTouches)) return;
      touchId = null;
      end(false);
    };
    el.addEventListener("touchstart", onStart, { passive: false });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd, { passive: false });
    el.addEventListener("touchcancel", onCancel);
    touchCleanups.current.set(el, () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onCancel);
    });
  };
  useEffect(() => {
    const map = touchCleanups.current;
    return () => { map.forEach((fn) => fn()); map.clear(); };
  }, []);

  return {
    containerRef,
    dragIndex: view?.from ?? null,
    /** Finger-tracking transform for row i while a drag is live. */
    rowStyle: (index: number): React.CSSProperties | undefined => {
      if (!view) return undefined;
      if (index === view.from) {
        return {
          transform: `translateY(${view.dy}px)`,
          transition: "none",
          position: "relative",
          zIndex: 2,
          background: "var(--hover-strong)",
          borderRadius: 10,
          boxShadow: "0 6px 18px rgb(0 0 0 / 0.18)",
        };
      }
      const shift = view.from < index && index <= view.to ? -view.rowH
        : view.to <= index && index < view.from ? view.rowH : 0;
      return shift ? { transform: `translateY(${shift}px)`, transition: "transform 0.15s ease" } : undefined;
    },
    bindHandle: (index: number) => ({
      ref: attachTouch(index),
      // Mouse only — touch runs on the native listeners above.
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        if (e.pointerType !== "mouse" || e.button !== 0) return;
        e.preventDefault();
        begin(index, e.clientY);
        const onMove = (ev: PointerEvent) => move(ev.clientY);
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onCancel);
          end(true);
        };
        const onCancel = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onCancel);
          end(false);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onCancel);
      },
      onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); },
      onKeyDown: (e: React.KeyboardEvent) => {
        const count = containerRef.current?.querySelectorAll("[data-reorder-row]").length ?? 0;
        if (e.key === "ArrowUp" && index > 0) { e.preventDefault(); cbRef.current(index, index - 1); }
        if (e.key === "ArrowDown" && index < count - 1) { e.preventDefault(); cbRef.current(index, index + 1); }
      },
    }),
  };
}

/** Thin progress bar under a state name while it is being held. */
export function HoldProgress() {
  return (
    <span aria-hidden="true" className="hold-progress">
      <span className="hold-progress-fill" style={{ animationDuration: `${HOLD_RENAME_MS}ms` }} />
    </span>
  );
}

/**
 * Double-click / double-tap the text, edit it right there — borderless,
 * exactly like Notion. Enter or tapping away saves, Escape cancels, an
 * emptied title reverts. The full title always wraps; nothing is truncated.
 * One component for main titles and sub-task titles in every view, and it
 * always saves through the one store, so a synced row edits the real task.
 */
export function InlineText({
  value, onSave, onDeleteEmpty, done = false, kind = "title", className = "text-[16px] leading-[1.45]",
}: {
  value: string;
  onSave: (next: string) => void;
  /** Backspace on an emptied line deletes the task (Notion/Things style). */
  onDeleteEmpty?: () => void;
  done?: boolean;
  kind?: "title" | "subtask";
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const cancelled = useRef(false);
  // Dirty = the user actually changed the text since editing began. A
  // blur with no edit must never save: the snapshot it would write could
  // revert a newer value that arrived by sync while the editor sat open.
  const baseRef = useRef(value);
  const dirty = draft !== baseRef.current;

  // Prop changed underneath us (sync / another view): follow it while the
  // user has not typed; never clobber text they are in the middle of.
  useEffect(() => {
    if (!editing || !dirty) { setDraft(value); baseRef.current = value; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, editing]);

  useEffect(() => {
    const el = areaRef.current;
    if (!editing || !el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [editing, draft]);

  const doubleEdit = useDoubleActivate(() => { setDraft(value); baseRef.current = value; cancelled.current = false; setEditing(true); });

  if (!editing) {
    return (
      <span className="min-w-0 max-w-full">
        <button type="button" aria-label={`Edit: ${value}`} title="Double-click or double-tap to edit"
          {...doubleEdit}
          className={`todo-title double-edit flex min-h-8 max-w-full cursor-text items-center text-left ${className} ${done ? "done" : ""}`}>
          {value}
        </button>
      </span>
    );
  }

  const commit = () => {
    setEditing(false);
    if (cancelled.current || !dirty) return;
    const next = draft.trim();
    if (next && next !== value) onSave(next);
  };

  return (
    <span className="min-w-[160px] flex-1">
      <textarea
        ref={areaRef}
        rows={1}
        autoFocus
        aria-label={`Edit: ${value}`}
        className={`inline-input block ${className}`}
        value={draft}
        {...(kind === "subtask" ? FIELDS.upsertTodo.todo.subtasks.title : FIELDS.upsertTodo.todo.title)}
        onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
        onChange={(e) => setDraft(e.target.value.replace(/\n/g, " "))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return; // Bangla IME: Enter confirms the word, never submits
          if (e.key === "Enter") { e.preventDefault(); commit(); }
          if (e.key === "Escape") { e.stopPropagation(); cancelled.current = true; setEditing(false); }
          if (e.key === "Backspace" && draft === "" && onDeleteEmpty) {
            e.preventDefault();
            cancelled.current = true;
            setEditing(false);
            onDeleteEmpty();
          }
        }}
      />
    </span>
  );
}

/**
 * A description / note you can double-click or double-tap and edit right
 * where it sits — borderless, cursor already in it. Enter (or tapping
 * away) saves, Shift+Enter starts a new line, Escape cancels, and emptying
 * it removes the description entirely. The ⋯ menu still works as before.
 */
export function InlineDescription({
  value, onSave, ariaLabel, kind = "title",
  className = "text-[14px] leading-relaxed text-[var(--dim)]",
}: {
  value: string;
  onSave: (next: string | null) => void;
  ariaLabel: string;
  kind?: "title" | "subtask";
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const cancelled = useRef(false);
  const baseRef = useRef(value);
  const dirty = draft !== baseRef.current;
  useEffect(() => {
    if (!editing || !dirty) { setDraft(value); baseRef.current = value; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, editing]);
  const doubleEdit = useDoubleActivate(() => { setDraft(value); baseRef.current = value; cancelled.current = false; setEditing(true); });

  useEffect(() => {
    const el = areaRef.current;
    if (!editing || !el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [editing, draft]);

  if (!editing) {
    return (
      <button type="button" aria-label={ariaLabel} title="Double-click or double-tap to edit"
        {...doubleEdit}
        className={`double-edit block w-full cursor-text whitespace-pre-wrap text-left ${className}`}>
        {value}
      </button>
    );
  }

  const commit = () => {
    setEditing(false);
    if (cancelled.current || !dirty) return;
    const next = draft.trim() || null;
    if (next !== value) onSave(next);
  };

  return (
    <textarea
      ref={areaRef}
      rows={1}
      autoFocus
      aria-label={ariaLabel}
      className={`inline-input block ${className}`}
      value={draft}
      {...(kind === "subtask" ? FIELDS.upsertTodo.todo.subtasks.description : FIELDS.upsertTodo.todo.description)}
      onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
          if (isImeComposing(e)) return; // Bangla IME: Enter confirms the word, never submits
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); commit(); }
        if (e.key === "Escape") { e.stopPropagation(); cancelled.current = true; setEditing(false); }
      }}
    />
  );
}

/** What the two quiet inline buttons can attach to a task being typed. */
export interface QuickAddExtras {
  description: string | null;
  /** Sub-tasks carry their own optional description, exactly like the parent. */
  subtasks: { title: string; description: string | null }[];
}

/**
 * "+ New task" under a list. Tap it and the cursor lands right there, with
 * two small, light Notion-style buttons under the line: "+ Add sub-task"
 * opens an inline sub-task input right there (Enter chains the next one, so
 * the task is born nested — no dropdown, no pop-up), and "+ Add description"
 * opens a borderless description field. Touch neither and it is exactly the
 * old flow: type the title, Enter, a plain Single Todo is saved and a fresh
 * empty line waits. Tapping away saves whatever is there; Escape cancels.
 * The same component serves Daily, Weekly, Monthly and Deadline (which
 * passes its Start/End chips in as the footer), so the views cannot drift.
 */
export function QuickAdd({
  label, placeholder, onAdd, openSignal = 0, kind = "title", footer, allowSubtasks = true,
}: {
  label: string;
  placeholder: string;
  onAdd: (title: string, extras: QuickAddExtras) => void;
  /** Bump to open the input from elsewhere (e.g. the ⋯ menu's Add sub-task). */
  openSignal?: number;
  kind?: "title" | "subtask";
  /** False at the nesting cap: the child being typed may not be born nested. */
  allowSubtasks?: boolean;
  /** Deadline's Start/End chips. Gets a refocus callback for after the calendar closes. */
  footer?: (refocusTitle: () => void) => ReactNode;
}) {
  const [active, setActive] = useState(false);
  const [draft, setDraft] = useState("");
  const [subFields, setSubFields] = useState<{ id: string; value: string; description: string; descOpen: boolean }[]>([]);
  const [descOpen, setDescOpen] = useState(false);
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const cancelled = useRef(false);
  const seq = useRef(0);
  const fieldRefs = useRef(new Map<string, HTMLElement>());
  // Every level gets the same composer: a sub-task being typed can itself
  // be born with sub-tasks (unlimited depth, same inline flow everywhere).
  const quickActions = allowSubtasks;
  void kind;

  // Only a signal that INCREASES while mounted opens the composer. A
  // remount (collapse → expand, view switch) with an old signal value
  // must stay closed — lastSeen starts at whatever we mounted with.
  const lastSeenSignal = useRef(openSignal);
  useEffect(() => {
    if (openSignal > lastSeenSignal.current) { cancelled.current = false; setActive(true); }
    lastSeenSignal.current = openSignal;
  }, [openSignal]);

  useEffect(() => {
    if (!focusKey) return;
    fieldRefs.current.get(focusKey)?.focus();
    setFocusKey(null);
  }, [focusKey, subFields, descOpen, active]);

  if (!active) {
    return (
      <button type="button" onClick={() => { cancelled.current = false; setActive(true); }}
        className="hover-wash -ml-2 flex min-h-9 items-center gap-1.5 rounded-md px-2 text-[14.5px] text-[var(--dim)]">
        <Icon name="plus" size={15} strokeWidth={2} /> {label}
      </button>
    );
  }

  const register = (key: string) => (el: HTMLElement | null) => {
    if (el) fieldRefs.current.set(key, el);
    else fieldRefs.current.delete(key);
  };
  const hasContent = subFields.some((f) => f.value.trim() || f.description.trim()) || description.trim() !== "";
  const reset = () => {
    setDraft("");
    setSubFields([]);
    setDescOpen(false);
    setDescription("");
    setError("");
  };

  /** Save the whole draft at once — single, or nested with its description. */
  const commit = (closeAfter: boolean): boolean => {
    const title = draft.trim();
    if (!title) {
      if (hasContent) {
        setError("Give the task a title first — nothing here is lost.");
        setFocusKey("title");
      } else if (closeAfter) { reset(); setActive(false); }
      return false;
    }
    onAdd(title, {
      description: description.trim() || null,
      subtasks: subFields.filter((f) => f.value.trim())
        .map((f) => ({ title: f.value.trim(), description: f.description.trim() || null })),
    });
    reset();
    if (closeAfter) setActive(false);
    else setFocusKey("title");
    return true;
  };

  const cancel = () => { cancelled.current = true; reset(); setActive(false); };

  const addSubField = () => {
    const last = subFields[subFields.length - 1];
    if (last && !last.value.trim()) { setFocusKey(last.id); return; }
    const id = `sub-${++seq.current}`;
    setSubFields((f) => [...f, { id, value: "", description: "", descOpen: false }]);
    setFocusKey(id);
  };

  const smallButton = "hover-wash flex min-h-8 items-center gap-1 rounded-md px-2 text-[13px] text-[var(--dim)]";

  return (
    <div
      className="py-0.5"
      onBlur={(e) => {
        // Only leaving the whole composer counts — moving between the title,
        // a sub-task, the description, the buttons or the date calendar
        // never saves or closes anything.
        if (e.currentTarget.contains(e.relatedTarget as Node | null) || cancelled.current) return;
        if (draft.trim()) commit(true);
        else if (hasContent) setError("Give the task a title first — nothing here is lost.");
        else { reset(); setActive(false); }
      }}
    >
      <div className="flex items-center gap-1">
        <span className="flex h-9 w-8 shrink-0 items-center justify-center" aria-hidden="true">
          <span style={{ width: 18, height: 18, borderRadius: 3.5, border: "1.5px solid var(--faint)" }} />
        </span>
        <input
          ref={register("title")}
          autoFocus
          aria-label={label}
          className="inline-input min-w-0 flex-1 text-[16px] leading-[1.45]"
          value={draft}
          placeholder={placeholder}
          {...(kind === "subtask" ? FIELDS.upsertTodo.todo.subtasks.title : FIELDS.upsertTodo.todo.title)}
          onChange={(e) => { setDraft(e.target.value); if (error) setError(""); }}
          onKeyDown={(e) => {
          if (isImeComposing(e)) return; // Bangla IME: Enter confirms the word, never submits
            if (e.key === "Enter") {
              e.preventDefault();
              // Plain title + Enter = the old instant Single Todo. With
              // sub-tasks or a description attached, the whole task saves.
              if (!commit(false) && !hasContent) { reset(); setActive(false); }
            }
            if (e.key === "Escape") { e.stopPropagation(); cancel(); }
            // Backspace on the empty line removes the line itself.
            if (e.key === "Backspace" && draft === "" && !hasContent && subFields.length === 0 && !descOpen) cancel();
          }}
        />
      </div>

      {descOpen && (
        <div className="calendar-grid-in pl-9 pr-1">
          <textarea
            ref={register("description")}
            rows={2}
            aria-label={kind === "subtask" ? "Description of the new sub-task (optional)" : "Description of the new task (optional)"}
            className="inline-input block text-[16px] leading-relaxed text-[var(--dim)] sm:text-[14px]"
            value={description}
            placeholder="Description (optional)"
            {...FIELDS.upsertTodo.todo.description}
            onChange={(e) => setDescription(e.target.value)}
            onKeyDown={(e) => {
          if (isImeComposing(e)) return; // Bangla IME: Enter confirms the word, never submits
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commit(false); }
              if (e.key === "Escape") { e.stopPropagation(); cancel(); }
            }}
          />
        </div>
      )}

      {quickActions && subFields.map((field, i) => (
       <div key={field.id} className="calendar-grid-in">
        <div className="flex items-center gap-1 pl-9">
          <span className="flex h-9 w-7 shrink-0 items-center justify-center" aria-hidden="true">
            <span style={{ width: 16, height: 16, borderRadius: 3.5, border: "1.5px solid var(--faint)" }} />
          </span>
          <input
            ref={register(field.id)}
            aria-label={`Sub-task ${i + 1} of the new task`}
            className="inline-input min-w-0 flex-1 text-[16px] leading-[1.45] sm:text-[15px]"
            value={field.value}
            placeholder="Sub-task title"
            {...FIELDS.upsertTodo.todo.subtasks.title}
            onChange={(e) => setSubFields((f) => f.map((x) => (x.id === field.id ? { ...x, value: e.target.value } : x)))}
            onKeyDown={(e) => {
          if (isImeComposing(e)) return; // Bangla IME: Enter confirms the word, never submits
              if (e.key === "Enter") {
                e.preventDefault();
                if (!field.value.trim()) commit(false);
                else if (i === subFields.length - 1) addSubField();
                else setFocusKey(subFields[i + 1]?.id ?? "title");
              }
              if (e.key === "Escape") { e.stopPropagation(); cancel(); }
              if (e.key === "Backspace" && field.value === "") {
                e.preventDefault();
                setSubFields((f) => f.filter((x) => x.id !== field.id));
                setFocusKey(subFields[i - 1]?.id ?? "title");
              }
            }}
          />
          <button type="button" aria-label={`Remove sub-task ${i + 1}`}
            onClick={() => {
              setSubFields((f) => f.filter((x) => x.id !== field.id));
              setFocusKey("title");
            }}
            className="hover-wash flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--faint)]">
            <Icon name="x" size={14} />
          </button>
        </div>
        {field.descOpen ? (
          <div className="calendar-grid-in pl-[72px] pr-1">
            <textarea rows={2}
              ref={register(`${field.id}-desc`)}
              aria-label={`Description of sub-task ${i + 1} (optional)`}
              className="inline-input block text-[16px] leading-relaxed text-[var(--dim)] sm:text-[13.5px]"
              value={field.description} placeholder="Description (optional)"
              {...FIELDS.upsertTodo.todo.subtasks.description}
              onChange={(e) => setSubFields((f) => f.map((x) => (x.id === field.id ? { ...x, description: e.target.value } : x)))}
              onKeyDown={(e) => {
          if (isImeComposing(e)) return; // Bangla IME: Enter confirms the word, never submits
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commit(false); }
                if (e.key === "Escape") { e.stopPropagation(); cancel(); }
              }} />
          </div>
        ) : (
          <div className="pl-16">
            <button type="button" aria-label={`Add description to sub-task ${i + 1}`}
              onClick={() => {
                setSubFields((f) => f.map((x) => (x.id === field.id ? { ...x, descOpen: true } : x)));
                setFocusKey(`${field.id}-desc`);
              }}
              className={smallButton}>
              <Icon name="plus" size={13} strokeWidth={2} /> Add description
            </button>
          </div>
        )}
       </div>
      ))}

      {(quickActions || !descOpen) && (
        <div className="flex flex-wrap items-center gap-0.5 pl-7">
          {quickActions && (
            <button type="button" onClick={addSubField} className={smallButton}>
              <Icon name="plus" size={13} strokeWidth={2} /> Add sub-task
            </button>
          )}
          {!descOpen && (
            <button type="button" onClick={() => { setDescOpen(true); setFocusKey("description"); }} className={smallButton}>
              <Icon name="plus" size={13} strokeWidth={2} /> Add description
            </button>
          )}
        </div>
      )}

      {footer && <div className="relative pl-9">{footer(() => setFocusKey("title"))}</div>}
      {error && <p role="alert" className="pb-1 pl-9 text-[12.5px]" style={{ color: "var(--red)" }}>{error}</p>}
    </div>
  );
}

/* --------------------------------------------------------- deadline strip */

/** A soft muted badge — never a loud coloured dot. "blue" is the ice-blue
 *  nested-todo pill, matching the sage-green Habits pill ("done") and the
 *  amber Deadline pill, so the three systems read at a glance. */
export function SoftPill({ tone, children }: { tone: "deadline" | "target" | "done" | "blue"; children: ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center rounded-full px-2 py-[2px] text-[11px] font-semibold leading-[1.35] tabular-nums"
      style={{ color: `var(--${tone}-fg)`, background: `var(--${tone}-bg)` }}>
      {children}
    </span>
  );
}

/**
 * Flat countdown row under Today — visible, never counted. The
 * "not in %" note lives once on the section header, never repeated here.
 */
export function DeadlineStrip({ todo, today, onOpen }: {
  todo: Todo; today: string; onOpen: () => void;
}) {
  const pill = countdownPill(todo, today);
  const p = progress(todo);
  return (
    <button type="button" onClick={onOpen} aria-label={`Open deadline ${todo.title}`}
      className="notion-row -mx-2 block w-[calc(100%+16px)] rounded-[10px] px-2 py-2.5 text-left">
      <span className="flex items-center gap-2">
        <span className={`todo-title min-w-0 flex-1 text-[15px] font-medium leading-snug ${isDone(todo) ? "done" : ""}`}>
          {todo.title}
        </span>
        {pill && <SoftPill tone={pill.state === "done" ? "done" : pill.state === "overdue" ? "target" : "deadline"}>{pill.label}</SoftPill>}
        <span className="shrink-0 text-[12.5px] tabular-nums text-[var(--dim)]">{fmtPct(p * 100)}</span>
      </span>
      <span className="mt-2 flex"><ProgressBar pct={p * 100} color="var(--amber)" thin /></span>
    </button>
  );
}

/* ------------------------------------------------------- collapsible bits */

/**
 * One calm ▸ / ▾ toggle for every major section. What you left open or closed is
 * remembered in localStorage, per section (and per date for day rows), so
 * the page reopens exactly the way you left it. Children only render while
 * open, which also keeps a long month cheap to scroll.
 */
export function CollapsibleSection({
  id, title, summary, right, tag, defaultOpen = false, compact = false, titleColor, children,
}: {
  /** Stable storage id, e.g. "today-deadlines". */
  id: string;
  title: string;
  /** Quiet one-line summary after the title, e.g. "3 active · not in %". */
  summary?: string;
  right?: ReactNode;
  tag?: { label: string; tone: "deadline" | "target" | "done" };
  defaultOpen?: boolean;
  /** Thin one-line dropdown instead of a major section heading. */
  compact?: boolean;
  titleColor?: string;
  children: ReactNode;
}) {
  const storageKey = `focus-todo.section.${id}`;
  const [open, setOpen] = useState(() => {
    try {
      const saved = window.localStorage.getItem(storageKey);
      return saved === null ? defaultOpen : saved === "1";
    } catch {
      return defaultOpen;
    }
  });
  const toggle = () => {
    setOpen((v) => {
      try { window.localStorage.setItem(storageKey, v ? "0" : "1"); } catch { /* private mode: still toggles */ }
      return !v;
    });
  };
  return (
    <section aria-label={title} className={compact ? "border-b border-[var(--divider)]" : "mt-6 first:mt-0"}>
      <div className="flex items-center justify-between gap-2">
        <button type="button" onClick={toggle} aria-expanded={open}
          aria-label={`${open ? "Collapse" : "Expand"} ${title}${summary ? `, ${summary}` : ""}`}
          className={`hover-wash -ml-2 flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md px-2 text-left ${compact ? "min-h-10 py-1" : "min-h-9 py-0.5"}`}>
          <span className="shrink-0 text-[var(--dim)]"
            style={{ transform: open ? "rotate(90deg)" : "none", transition: "transform .18s var(--spring)", display: "inline-flex" }}>
            <Icon name="chevronRight" size={13} strokeWidth={2.6} />
          </span>
          <span className={compact ? "text-[14px] font-semibold tabular-nums" : "text-[16px] font-semibold tracking-[-0.01em]"}
            style={titleColor ? { color: titleColor } : undefined}>
            {title}
          </span>
          {tag && <SoftPill tone={tag.tone}>{tag.label}</SoftPill>}
          {summary && <span className="text-[12.5px] tabular-nums text-[var(--dim)]">· {summary}</span>}
        </button>
        {right}
      </div>
      {open && <div className={compact ? "calendar-grid-in pb-2 pl-3" : "calendar-grid-in"}>{children}</div>}
    </section>
  );
}

/* ------------------------------------------------------------------ atoms */

export const ProgressBar = memo(function ProgressBar({ pct, color = "var(--blue)", thin = false, label = "Progress" }: { pct: number; color?: string; thin?: boolean; label?: string }) {
  return (
    <span role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={Math.round(safePct(pct))} aria-valuetext={fmtPct(pct)}
      className={`block flex-1 overflow-hidden rounded-full bg-[var(--track)] ${thin ? "h-1" : "h-[5px]"}`}>
      <span className="progress-fill block h-full w-full rounded-full"
        style={{ transform: `scaleX(${safePct(pct) / 100})`, background: safePct(pct) >= 100 ? "var(--green)" : color }} />
    </span>
  );
});

/** Muted plain text — "2.75 / 4 · 69%". No pill, no badge. */
export function StatsText({ stats }: { stats: PeriodStats }) {
  if (stats.count === 0) return <span className="text-[12.5px] text-[var(--faint)]">No tasks yet</span>;
  return (
    <span className="shrink-0 text-[12.5px] tabular-nums text-[var(--dim)]">
      {Math.round(stats.sum * 100) / 100} / {stats.count} · {fmtPct(stats.pct)}
    </span>
  );
}

export function SectionHeader({ title, right }: { title: string; right?: ReactNode }) {
  return (
    <div className="mb-1 mt-6 flex items-baseline justify-between gap-3 first:mt-0">
      <h2 className="text-[16px] font-semibold tracking-[-0.01em]">{title}</h2>
      {right}
    </div>
  );
}

export function EmptyState({ title, hint }: { icon?: string; title: string; hint?: string }) {
  return (
    <p className="py-1.5 text-[14.5px] text-[var(--dim)]">
      {title}
      {hint && <span className="text-[var(--faint)]"> — {hint}</span>}
    </p>
  );
}

/** Flat text tabs with a quiet sliding wash — Notion, not iOS chrome.
 *  A radiogroup: one Tab stop, arrow keys move and select. */
export function Segmented<T extends string>({
  options, value, onChange, label, small = false,
}: {
  options: { id: T; label: string; aria?: string }[];
  value: T;
  onChange: (id: T) => void;
  label: string;
  small?: boolean;
}) {
  const index = Math.max(0, options.findIndex((o) => o.id === value));
  const active = options.some((o) => o.id === value);
  const btnRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (to: number) => {
    const next = options[(to + options.length) % options.length];
    if (!next) return;
    onChange(next.id);
    btnRefs.current[(to + options.length) % options.length]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className="relative flex"
      onKeyDown={(e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); move(index + 1); }
        else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); move(index - 1); }
        else if (e.key === "Home") { e.preventDefault(); move(0); }
        else if (e.key === "End") { e.preventDefault(); move(options.length - 1); }
      }}>
      <span aria-hidden="true" className="segment-thumb absolute bottom-0 top-0 rounded-md"
        style={{
          width: `${100 / options.length}%`,
          left: 0,
          transform: `translateX(${index * 100}%)`,
          background: "var(--segment-active)",
          opacity: active ? 1 : 0,
        }} />
      {options.map((o, i) => (
        <button key={o.id} type="button" role="radio" aria-checked={o.id === value}
          ref={(el) => { btnRefs.current[i] = el; }}
          tabIndex={o.id === value || (!active && i === 0) ? 0 : -1}
          aria-label={o.aria ?? o.label} onClick={() => onChange(o.id)}
          className={`relative z-10 flex-1 whitespace-nowrap rounded-md tabular-nums ${small ? "min-h-8 px-1 text-[13px]" : "min-h-8 px-2 text-[14px]"} ${o.id === value ? "font-semibold" : "font-medium"}`}
          style={{ color: o.id === value ? "var(--text)" : "var(--dim)", transition: "color .2s ease" }}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export const Donut = memo(function Donut({
  pct, size = 190, stroke = 17, color = "var(--blue)", children,
}: {
  pct: number; size?: number; stroke?: number; color?: string; children?: ReactNode;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const clamped = safePct(pct);
  return (
    <div role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={Math.round(clamped)} aria-valuetext={fmtPct(pct)}
      className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--track)" strokeWidth={stroke} />
        <circle className="donut-arc" cx={size / 2} cy={size / 2} r={r} fill="none"
          stroke={clamped >= 100 ? "var(--green)" : color} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - clamped / 100)} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{children}</div>
    </div>
  );
});

/** Tiny completion ring inside a day circle. */
export function MiniRing({ pct, size = 42, color = "var(--blue)", children }: {
  pct: number; size?: number; color?: string; children?: ReactNode;
}) {
  const stroke = 2.5;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--track)" strokeWidth={stroke} />
        <circle className="ring-arc" cx={size / 2} cy={size / 2} r={r} fill="none"
          stroke={pct >= 100 ? "var(--green)" : color} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - safePct(pct) / 100)} />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center">{children}</span>
    </span>
  );
}

export function NavArrow({ dir, label, onClick }: { dir: "left" | "right"; label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} onClick={onClick}
      className="tap-expand hover-wash flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--dim)]">
      <Icon name={dir === "left" ? "chevronLeft" : "chevronRight"} size={17} strokeWidth={2.2} />
    </button>
  );
}

/** Clean mobile scroll-lock while a sidebar / bottom-sheet popover is open. */
export function useScrollLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, [active]);
}
