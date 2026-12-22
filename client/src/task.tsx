// One task, Notion-style: a thin flat row on a clean canvas.
//
// ▸ toggle (only when there are sub-tasks) · small square checkbox · title
// you can click and edit in place · muted "3/4 · 75%" · a quiet ⋯ at the
// right. Everything optional — description, date/scope, add sub-task,
// delete — lives in the small ⋯ popover, and the date there is always the
// custom calendar, never a native date input. Sub-tasks are one flat line
// each, full title always visible, with reorder/note/delete behind their
// own ⋯. The math is untouched: every change goes through the same store
// and the same lib.ts rules as before.

import { memo, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { CalendarPicker } from "./calendar";
import {
addDays, countdown, countdownPill, diffDays, findSubtask, fmtAmount, fmtDay, fmtFromBadge, fmtPct, fmtShort, fmtSpan,
insertSubtask, isImeComposing, isSubDone, leafStats, monthOf, moveSubtask, newId, nowIso, progress,
nodeStateName, removeSubtask, renameStateName, stateColor, subProgress, syncSubFlags, taskStateDefsFor, updateSubtask,
type Scope, type StateNames, type SubTask, type TaskStateDef, type Todo,
} from "./lib";
import { Checkbox, FIELDS, HoldProgress, Icon, InlineDescription, InlineText, QuickAdd, SoftPill, useDragReorder, useEscapeLayer, useStateNamePress, type QuickAddExtras } from "./ui";

/** A save may be a whole todo (creation) or an updater applied to the
 *  CURRENT stored todo — editors use the updater form so a stale row
 *  snapshot can never revert fields that changed underneath it. */
export type TodoSave = Todo | { id: string; update: (current: Todo) => Todo };

export interface TodoHandlers {
  onToggle: (todo: Todo) => void;
  onToggleSub: (todo: Todo, subtaskId: string) => void;
  onSetState: (todo: Todo, score: number) => void;
  onSetSubState: (todo: Todo, subtaskId: string, score: number) => void;
  onSave: (save: TodoSave) => void;
  onDelete: (todo: Todo) => void;
}

/** Deepest sub-task nesting the UI will create (depth 0 = first level).
 *  Existing deeper data still renders; it just cannot grow. */
export const MAX_SUBTASK_DEPTH = 16;

/**
 * What a row needs to open the real calendar. The store arrives as a REF,
 * not an array, so its identity never changes — that is what lets
 * React.memo skip every row except the one that actually changed.
 */
export interface TaskEnv {
  today: string;
  weekStart: number;
  todosRef: RefObject<Todo[]>;
  taskStateDefs: TaskStateDef[];
  onSaveTaskStates: (defs: TaskStateDef[]) => void;
  /** Slide-reorder state defs; stored task scores keep state identity. */
  onReorderTaskStates: (from: number, to: number) => void;
}

/** Escape closes any open popover — topmost layer only (see ui.tsx). */
function useEscape(open: boolean, close: () => void) {
  useEscapeLayer(open, close);
}

function TodoRowInner({
  todo, handlers, env, defaultOpenSubs = false, showDeadline = false, viewDate,
}: {
  todo: Todo;
  handlers: TodoHandlers;
  env: TaskEnv;
  defaultOpenSubs?: boolean;
  /** Deadline view: one minimal collapsed row; ▸ opens span, description and sub-tasks. */
  showDeadline?: boolean;
  /**
   * The day this row is being looked at from. The "(from Sat, 19 Dec)" badge
   * belongs to Today alone: on its own original day the task is simply that
   * day's task, with nothing to explain.
   */
  viewDate?: string;
}) {
  const [descOpen, setDescOpen] = useState(false);
  // Only a task that actually has sub-tasks can start expanded — a plain
  // task is one thin line, its "Add sub-task" lives in the ⋯ popover.
  const [subsOpen, setSubsOpen] = useState(defaultOpenSubs && todo.subtasks.length > 0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [subSignal, setSubSignal] = useState(0);
  // Deadlines page: every goal starts COLLAPSED, however nested it is.
  const [deadlineOpen, setDeadlineOpen] = useState(false);
  const hasSubs = todo.subtasks.length > 0;
  // One tree walk per row: leaf count and fraction derive from it.
  // Leaf-weighted count: a deadline of 14 sections / 60 videos reads 7/60.
  const leaves = leafStats(todo.subtasks);
  const p = hasSubs ? (leaves.total === 0 ? 0 : leaves.done / leaves.total) : progress(todo);
  const done = p === 1;
  const [deletedSub, setDeletedSub] = useState<{ node: SubTask; parentId: string | null; index: number } | null>(null);
  useEffect(() => {
    if (!deletedSub) return;
    const t = setTimeout(() => setDeletedSub(null), 8000);
    return () => clearTimeout(t);
  }, [deletedSub]);
  const isDeadlineRow = showDeadline && todo.scope === "deadline";
  const cd = isDeadlineRow ? countdown(todo, env.today) : null;
  const pill = isDeadlineRow ? countdownPill(todo, env.today) : null;
  const expanded = isDeadlineRow ? deadlineOpen : subsOpen;
  const fromBadge =
    todo.scope === "daily" && todo.originDate !== null && viewDate === env.today && todo.originDate < env.today
      ? fmtFromBadge(todo.originDate, env.today)
      : null;

  const todoRef = useRef(todo);
  todoRef.current = todo;
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const addTopSub = (node: SubTask) => {
    handlers.onSave({ id: todo.id, update: (current: Todo) => {
      const subtasks = syncSubFlags([...current.subtasks, node]);
      return {
        ...current, type: "nested" as const, subtasks,
        completed: subtasks.every((x) => isSubDone(x)),
      };
    } });
  };

  /**
   * Stable dispatchers (identity never changes; they read the latest todo
   * from a ref) — that is what lets memoized sub-task rows skip re-rendering
   * when a sibling is ticked.
   */
  const subActions = useMemo(() => {
    const save = (raw: SubTask[]) => {
      const subtasks = syncSubFlags(raw);
      handlersRef.current.onSave({ id: todoRef.current.id, update: (current: Todo) => ({
        ...current, type: subtasks.length > 0 ? "nested" : current.type, subtasks,
        completed: subtasks.length > 0 ? subtasks.every((x) => isSubDone(x)) : current.completed,
      }) });
    };
    const makeNode = (title: string, extras: QuickAddExtras): SubTask => ({
      id: newId(), title, description: extras.description, completed: false,
      subtasks: extras.subtasks.filter((s) => s.title.trim()).map((s) => ({
        id: newId(), title: s.title.trim(), description: s.description, completed: false,
        subtasks: [], updatedAt: nowIso(), deletedAt: null,
      })),
      updatedAt: nowIso(), deletedAt: null,
    });
    return {
      toggle: (id: string) => handlersRef.current.onToggleSub(todoRef.current, id),
      setState: (id: string, score: number) => handlersRef.current.onSetSubState(todoRef.current, id, score),
      // Patch the CURRENT node, never a whole stale snapshot of it.
      save: (id: string, patch: (node: SubTask) => SubTask) =>
        save(updateSubtask(todoRef.current.subtasks, id, (node) => ({ ...patch(node), updatedAt: nowIso() }))),
      move: (id: string, dir: -1 | 1) => save(moveSubtask(todoRef.current.subtasks, id, dir)),
      remove: (id: string) => {
        const hit = findSubtask(todoRef.current.subtasks, id);
        if (hit) setDeletedSub(hit);
        save(removeSubtask(todoRef.current.subtasks, id));
      },
      addChild: (parentId: string, title: string, extras: QuickAddExtras) => {
        // Depth cap: refuse to grow past MAX_SUBTASK_DEPTH levels even if
        // a stale menu somehow offers it.
        const depthOf = (nodes: SubTask[], depth: number): number => {
          for (const n of nodes) {
            if (n.id === parentId) return depth;
            const hit = depthOf(n.subtasks ?? [], depth + 1);
            if (hit >= 0) return hit;
          }
          return -1;
        };
        const parentDepth = depthOf(todoRef.current.subtasks, 0);
        if (parentDepth < 0 || parentDepth + 1 >= MAX_SUBTASK_DEPTH) return;
        save(updateSubtask(todoRef.current.subtasks, parentId, (parent) => ({
          ...parent, completed: false,
          subtasks: [...(parent.subtasks ?? []), makeNode(title, extras)],
          updatedAt: nowIso(),
        })));
      },
      makeNode,
      restore: (node: SubTask, parentId: string | null, index: number) =>
        save(insertSubtask(todoRef.current.subtasks, node, parentId, index)),
    };
  }, []);

  return (
    /* Borderless, like Daily Habits: no divider line, just a soft rounded
       wash on hover/focus and a few pixels of air between tasks. */
    <div>
      <div className="notion-row relative -mx-2 flex items-start rounded-[10px] px-2 py-0.5">
        {hasSubs || isDeadlineRow ? (
          <button type="button"
            onClick={() => (isDeadlineRow ? setDeadlineOpen((v) => !v) : setSubsOpen((v) => !v))}
            aria-expanded={expanded}
            aria-label={isDeadlineRow
              ? `${expanded ? "Collapse" : "Expand"} deadline ${todo.title}`
              : `${expanded ? "Collapse" : "Expand"} sub-tasks of ${todo.title}`}
            style={{ minWidth: 20 }}
            className="flex h-9 w-5 shrink-0 items-center justify-center text-[var(--dim)]">
            <span style={{ transform: expanded ? "rotate(90deg)" : "none", transition: "transform .18s var(--spring)", display: "inline-flex" }}>
              <Icon name="chevronRight" size={13} strokeWidth={2.6} />
            </span>
          </button>
        ) : (
          <span className="w-5 shrink-0" aria-hidden="true" />
        )}

        <Checkbox
          done={done}
          partial={p > 0 && p < 1}
          partialLabel={hasSubs ? `${leaves.done} of ${leaves.total} done` : undefined}
          label={`${done ? "Uncheck" : "Check"} ${todo.title}`}
          onToggle={() => handlers.onToggle(todo)}
        />

        <div className="min-w-0 flex-1">
          {/* Title keeps the full width and wraps its own text; the badge
              follows it — never a narrow squeezed column on a phone. */}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
            <InlineText value={todo.title} done={done}
              onDeleteEmpty={() => handlers.onDelete(todo)}
              onSave={(title) => handlers.onSave({ id: todo.id, update: (current: Todo) => ({ ...current, title }) })} />
            {pill && (
              <span className="shrink-0">
                <SoftPill tone={pill.state === "done" ? "done" : pill.state === "overdue" ? "target" : "deadline"}>
                  {pill.label}
                </SoftPill>
              </span>
            )}
            {hasSubs && (isDeadlineRow ? (
              /* A deadline already wears its amber countdown pill, so its
                 leaf count stays plain muted text — never two pills. */
              <span className="shrink-0 text-[12.5px] tabular-nums text-[var(--dim)]">
                {fmtAmount(leaves.done)}/{leaves.total}
              </span>
            ) : (
              /* Ice-blue, exactly the sage-green Habits pill's blue twin. */
              <span className="shrink-0">
                <SoftPill tone="blue">{fmtAmount(leaves.done)}/{leaves.total} · {fmtPct(p * 100)}</SoftPill>
              </span>
            ))}
            {!hasSubs && p > 0 && p < 1 && (
              <span className="shrink-0 rounded-full px-2 py-[2px] text-[11.5px] font-medium leading-[1.35] tabular-nums"
                style={{ background: stateColor(p), color: "#fff" }}>
                {nodeStateName(p, todo.stateNames, env.taskStateDefs) ?? "Partial"} · {fmtPct(p * 100)}
              </span>
            )}
            {fromBadge && (
              <span className="shrink-0 rounded-full px-2 py-[2px] text-[11.5px] font-medium leading-[1.35] tabular-nums"
                style={{ background: "var(--slate-bg)", color: "var(--slate-fg)" }}
                aria-label={`Carried over ${fromBadge.replace(/[()]/g, "")}`}>
                {fromBadge}
              </span>
            )}
          </div>

          {isDeadlineRow && (
            <div className="pb-2.5 pr-1 pt-1" aria-hidden="true">
              <span className="block h-[2px] w-full overflow-hidden rounded-full bg-[var(--track)]">
                <span className="progress-fill block h-full w-full rounded-full"
                  style={{ transform: `scaleX(${p})`, background: p >= 1 ? "var(--green)" : "var(--amber)" }} />
              </span>
            </div>
          )}
        </div>

        {todo.description && !isDeadlineRow && (
          <button type="button" onClick={() => setDescOpen((v) => !v)} aria-expanded={descOpen}
            aria-label={`${descOpen ? "Hide" : "Show"} description of ${todo.title}`}
            className="hover-wash flex h-9 w-8 shrink-0 items-center justify-center rounded-md"
            style={{ color: descOpen ? "var(--text)" : "var(--faint)" }}>
            <Icon name="note" size={16} />
          </button>
        )}
        <button type="button" onClick={() => setMenuOpen((v) => !v)} aria-expanded={menuOpen}
          aria-label={`Task options: ${todo.title}`}
          className="quiet-dots hover-wash flex h-9 w-8 shrink-0 items-center justify-center rounded-md text-[var(--dim)]">
          <Icon name="dots" size={18} />
        </button>

        {menuOpen && (
          <TaskDetails
            todo={todo}
            env={env}
            onSave={handlers.onSave}
            onSetState={(score) => handlers.onSetState(todo, score)}
            onDelete={(t) => { setMenuOpen(false); handlers.onDelete(t); }}
            onAddSubtask={() => {
              setMenuOpen(false); setSubsOpen(true); setDeadlineOpen(true);
              // Bump after the composer mounts: QuickAdd only auto-opens
              // on a signal increase it actually witnesses.
              window.setTimeout(() => setSubSignal((n) => n + 1), 0);
            }}
            onClose={() => setMenuOpen(false)}
          />
        )}
      </div>

      {isDeadlineRow && deadlineOpen && cd && todo.startDate && todo.endDate && (
        <div className="calendar-grid-in pb-1 pl-[52px] pr-2">
          <p className="flex flex-wrap items-baseline gap-x-2 text-[12.5px]">
            <span className="tabular-nums text-[var(--dim)]">{fmtSpan(todo.startDate, todo.endDate)}</span>
            <span className="font-medium tabular-nums"
              style={{ color: cd.state === "overdue" ? "var(--red)" : cd.state === "done" ? "var(--green)" : "var(--amber)" }}>
              {cd.label}
            </span>
            <span className="tabular-nums text-[var(--dim)]">· {fmtPct(p * 100)}</span>
          </p>
        </div>
      )}

      {todo.description && (isDeadlineRow ? deadlineOpen : descOpen) && (
        <div className="calendar-grid-in pb-2.5 pl-[52px] pr-2">
          <InlineDescription value={todo.description}
            ariaLabel={`Description of ${todo.title}`}
            onSave={(description) => handlers.onSave({ id: todo.id, update: (current: Todo) => ({ ...current, description }) })} />
        </div>
      )}

      {expanded && (
        <div className="calendar-grid-in pb-1.5">
          <div className="relative">
            {/* Linear/Notion thread: one 1.5px soft line dropped from the
                centre of the parent checkbox (20px chevron + 16px), blue
                for a daily task and amber for a deadline. Only beside real
                sub-tasks — it never runs past "+ New sub-task". */}
            {hasSubs && (
              <span aria-hidden="true" className="absolute bottom-2 top-1 rounded-full"
                style={{
                  left: 35.25, width: 1.5,
                  background: todo.scope === "deadline" ? "var(--thread-amber)" : "var(--thread-blue)",
                }} />
            )}
            <div className="flex flex-col gap-[2px] pl-11">
              {todo.subtasks.map((s: SubTask, i: number) => (
                <SubtaskRow
                  key={s.id}
                  subtask={s}
                  first={i === 0}
                  last={i === todo.subtasks.length - 1}
                  actions={subActions}
                  env={env}
                  depth={0}
                  scope={todo.scope}
                />
              ))}
            </div>
          </div>
          <div className="pl-11">
            <QuickAdd
              label="New sub-task"
              placeholder="Sub-task title"
              kind="subtask"
              openSignal={subSignal}
              onAdd={(title, extras) => addTopSub(subActions.makeNode(title, extras))}
            />
          </div>
        </div>
      )}

      {deletedSub && (
        <div role="status" className="popover fixed left-1/2 top-safe-offset-16 z-[80] flex -translate-x-1/2 items-center gap-3 py-2 pl-4 pr-2 text-[13.5px]">
          <span className="max-w-[220px] truncate text-[var(--dim)]">Deleted {deletedSub.node.title}</span>
          <button type="button"
            onClick={() => {
              const { node, parentId, index } = deletedSub;
              setDeletedSub(null);
              subActions.restore(node, parentId, index);
            }}
            className="hover-wash min-h-8 rounded-md px-2.5 font-semibold text-[var(--blue)]">
            Undo
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Memoized row: unchanged todos keep their object identity in the store and
 * handlers/env are stable, so ticking one task re-renders that row and the
 * percentages — not the whole page.
 */
export const TodoRow = memo(TodoRowInner);

/* -------------------------------------------------------------- sub-task */

/**
 * One thin flat line, at any depth. Full title, always — a branch wears
 * the same chevron + leaf-count pill as a parent task, and its children
 * render below it with the same thread line, inline add, 📄 description,
 * ⋯ menu and delete+Undo. Unlimited nesting, one component.
 */
type SubActions = {
  toggle: (id: string) => void;
  setState: (id: string, score: number) => void;
  save: (id: string, patch: (node: SubTask) => SubTask) => void;
  move: (id: string, dir: -1 | 1) => void;
  remove: (id: string) => void;
  addChild: (parentId: string, title: string, extras: QuickAddExtras) => void;
  makeNode: (title: string, extras: QuickAddExtras) => SubTask;
  restore: (node: SubTask, parentId: string | null, index: number) => void;
};

/** Memoized: ticking one leaf re-renders its branch, not its siblings. */
const SubtaskRow = memo(function SubtaskRow({
  subtask, first, last, actions, env, depth, scope,
}: {
  subtask: SubTask;
  first: boolean;
  last: boolean;
  actions: SubActions;
  env: TaskEnv;
  depth: number;
  scope: Scope;
}) {
  const onToggle = () => actions.toggle(subtask.id);
  const onSave = actions.save;
  const onMove = (dir: -1 | 1) => actions.move(subtask.id, dir);
  const onDelete = () => actions.remove(subtask.id);
  const [menuOpen, setMenuOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteEditing, setNoteEditing] = useState(false);
  const [noteDraft, setNoteDraft] = useState(subtask.description ?? "");
  const noteBase = useRef(subtask.description ?? "");
  const [subsOpen, setSubsOpen] = useState(true);
  const [addSignal, setAddSignal] = useState(0);
  const noteCancelled = useRef(false);
  useEscape(menuOpen, () => setMenuOpen(false));
  const kids = subtask.subtasks ?? [];
  const hasKids = kids.length > 0;
  // One tree walk per row: fraction derives from the leaf count.
  const leaves = leafStats(kids);
  const p = hasKids ? (leaves.total === 0 ? 0 : leaves.done / leaves.total) : subProgress(subtask);
  const done = p === 1;
  // Indent shrinks with depth and stops growing at depth 4
  // (Math.min(depth, 4) levels of indent), so a phone never squeezes
  // titles away however deep the tree goes.
  const childIndent = depth === 0 ? 40 : depth < 4 ? 28 : 0;
  const canAddChild = depth + 1 < MAX_SUBTASK_DEPTH;
  // The child being typed may itself be born nested only if ITS children
  // would still be inside the cap.
  const childMayNest = depth + 2 < MAX_SUBTASK_DEPTH;

  return (
    <div>
      <div className="notion-row relative -mx-2 flex items-start rounded-[10px] px-2">
        {hasKids ? (
          <button type="button" onClick={() => setSubsOpen((v) => !v)} aria-expanded={subsOpen}
            aria-label={`${subsOpen ? "Collapse" : "Expand"} sub-tasks of ${subtask.title}`}
            style={{ minWidth: 20 }}
            className="flex h-9 w-5 shrink-0 items-center justify-center text-[var(--dim)]">
            <span style={{ transform: subsOpen ? "rotate(90deg)" : "none", transition: "transform .18s var(--spring)", display: "inline-flex" }}>
              <Icon name="chevronRight" size={13} strokeWidth={2.6} />
            </span>
          </button>
        ) : (
          <span className="w-5 shrink-0" aria-hidden="true" />
        )}
        <Checkbox done={done} partial={p > 0 && p < 1}
          partialLabel={hasKids ? `${leaves.done} of ${leaves.total} done` : undefined}
          color={scope === "deadline" ? "var(--amber)" : "var(--blue)"}
          label={`${done ? "Uncheck" : "Check"} sub-task ${subtask.title}`}
          onToggle={onToggle} />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <InlineText value={subtask.title} done={done} kind="subtask"
            onDeleteEmpty={onDelete}
            className={hasKids ? "text-[15px] font-medium leading-[1.45]" : "text-[15px] leading-[1.45]"}
            onSave={(title) => onSave(subtask.id, (node) => ({ ...node, title }))} />
          {!hasKids && p > 0 && p < 1 && (
            <span className="shrink-0 rounded-full px-2 py-[2px] text-[11.5px] font-medium leading-[1.35] tabular-nums"
              style={{ background: stateColor(p), color: "#fff" }}>
              {nodeStateName(p, subtask.stateNames, env.taskStateDefs) ?? "Partial"} · {fmtPct(p * 100)}
            </span>
          )}
          {hasKids && (scope === "deadline" ? (
            <span className="shrink-0 text-[12.5px] tabular-nums text-[var(--dim)]">
              {fmtAmount(leaves.done)}/{leaves.total} · {fmtPct(p * 100)}
            </span>
          ) : (
            <span className="shrink-0">
              <SoftPill tone="blue">{fmtAmount(leaves.done)}/{leaves.total} · {fmtPct(p * 100)}</SoftPill>
            </span>
          ))}
        </div>
        {subtask.description && (
          <button type="button" onClick={() => setNoteOpen((v) => !v)} aria-expanded={noteOpen}
            aria-label={`${noteOpen ? "Hide" : "Show"} description of sub-task ${subtask.title}`}
            className="hover-wash flex h-9 w-8 shrink-0 items-center justify-center rounded-md"
            style={{ color: noteOpen ? "var(--text)" : "var(--faint)" }}>
            <Icon name="note" size={15} />
          </button>
        )}
        <button type="button" onClick={() => setMenuOpen((v) => !v)} aria-expanded={menuOpen}
          aria-label={`Sub-task options: ${subtask.title}`}
          className="quiet-dots hover-wash flex h-9 w-8 shrink-0 items-center justify-center rounded-md text-[var(--dim)]">
          <Icon name="dots" size={17} />
        </button>

        {menuOpen && (
          <>
            <button type="button" aria-label="Close sub-task options" onClick={() => setMenuOpen(false)}
              className="fixed inset-0 z-20 cursor-default bg-black/30 sm:bg-transparent" />
            <div role="menu" aria-label={`Options for ${subtask.title}`}
              className="popover fixed inset-x-3 bottom-safe-offset-4 z-30 p-1.5 sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-0 sm:top-full sm:w-[220px]">
              <MenuItem icon="plus" disabled={!canAddChild}
                onClick={() => {
                  setMenuOpen(false); setSubsOpen(true);
                  window.setTimeout(() => setAddSignal((n) => n + 1), 0);
                }}>
                {canAddChild ? "Add sub-task" : `Add sub-task (max depth ${MAX_SUBTASK_DEPTH})`}
              </MenuItem>
              {!first && (
                <MenuItem icon="arrowUp" onClick={() => { onMove(-1); setMenuOpen(false); }}>Move up</MenuItem>
              )}
              {!last && (
                <MenuItem icon="arrowDown" onClick={() => { onMove(1); setMenuOpen(false); }}>Move down</MenuItem>
              )}
              <MenuItem icon="note" onClick={() => {
                noteCancelled.current = false;
                noteBase.current = subtask.description ?? "";
                setNoteDraft(subtask.description ?? "");
                setMenuOpen(false);
                setNoteOpen(true);
                setNoteEditing(true);
              }}>
                {subtask.description ? "Edit description" : "Add description"}
              </MenuItem>
              <StatePicker defs={env.taskStateDefs} names={subtask.stateNames} current={p}
                onPick={(score) => actions.setState(subtask.id, score)}
                onRename={(score, name) => actions.save(subtask.id,
                  (node) => ({ ...node, stateNames: renameStateName(node.stateNames, score, name) }))}
                onSaveDefs={env.onSaveTaskStates} onReorderDefs={env.onReorderTaskStates} />
              <MenuItem icon="trash" danger onClick={() => { setMenuOpen(false); onDelete(); }}>
                Delete sub-task
              </MenuItem>
            </div>
          </>
        )}
      </div>

      {(noteOpen && (subtask.description || noteEditing)) && (
        <div className="pb-2 pl-[52px] pr-2">
          {noteEditing ? (
            <textarea
              autoFocus
              aria-label={`Description of sub-task ${subtask.title}`}
              className="min-h-[56px] w-full resize-y rounded-md bg-[var(--hover)] px-2.5 py-2 text-[16px] leading-relaxed outline-none placeholder:text-[var(--faint)] sm:text-[13.5px]"
              placeholder="Description…"
              value={noteDraft}
              {...FIELDS.upsertTodo.todo.subtasks.description}
              onChange={(e) => setNoteDraft(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.blur(); }
                if (e.key === "Escape") { e.stopPropagation(); noteCancelled.current = true; setNoteEditing(false); if (!subtask.description) setNoteOpen(false); }
              }}
              onBlur={() => {
                setNoteEditing(false);
                // Untouched editor never saves — a stale draft must not
                // revert a description that changed underneath it.
                if (noteCancelled.current || noteDraft === noteBase.current) return;
                const next = noteDraft.trim() || null;
                if (next !== subtask.description) onSave(subtask.id, (node) => ({ ...node, description: next }));
                if (!next) setNoteOpen(false);
              }}
            />
          ) : subtask.description ? (
            <InlineDescription value={subtask.description} kind="subtask"
              ariaLabel={`Description of sub-task ${subtask.title}`}
              className="text-[13.5px] leading-relaxed text-[var(--dim)]"
              onSave={(description) => { onSave(subtask.id, (node) => ({ ...node, description })); if (!description) setNoteOpen(false); }} />
          ) : null}
        </div>
      )}

      {subsOpen && (hasKids || addSignal > 0) && (
        <div className="calendar-grid-in pb-1">
          <div className="relative">
            {hasKids && (
              <span aria-hidden="true" className="absolute bottom-2 top-1 rounded-full"
                style={{
                  left: 35.25, width: 1.5,
                  background: scope === "deadline" ? "var(--thread-amber)" : "var(--thread-blue)",
                }} />
            )}
            <div className="flex flex-col gap-[2px]" style={{ paddingLeft: childIndent }}>
              {kids.map((s: SubTask, i: number) => (
                <SubtaskRow
                  key={s.id}
                  subtask={s}
                  first={i === 0}
                  last={i === kids.length - 1}
                  actions={actions}
                  env={env}
                  depth={depth + 1}
                  scope={scope}
                />
              ))}
            </div>
          </div>
          <div style={{ paddingLeft: childIndent }}>
            {canAddChild ? (
              <QuickAdd
                label="New sub-task"
                placeholder="Sub-task title"
                kind="subtask"
                openSignal={addSignal}
                allowSubtasks={childMayNest}
                onAdd={(title, extras) => actions.addChild(subtask.id, title, extras)}
              />
            ) : (
              <p className="py-1 text-[12.5px] text-[var(--faint)]">
                Maximum nesting depth ({MAX_SUBTASK_DEPTH}) reached.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
});


/** ⋯ state picker: rows like the Habits sheet. Single tap picks;
 *  holding a name ~450ms renames that state FOR THIS TASK ONLY
 *  (stateNames override) and the release never picks; ✎ is the quiet
 *  fallback. Slide the ⠿ handle up/down to reorder — score slots stay,
 *  names move, stored tasks keep their state identity. Desktop
 *  double-click / F2 also rename. Enter/blur saves, Escape cancels.
 *  New states slot in below Done at the midpoint score. */
function StatePicker({ defs, names, current, onPick, onRename, onSaveDefs, onReorderDefs }: {
  defs: TaskStateDef[]; names?: StateNames; current: number;
  onPick: (score: number) => void;
  onRename: (score: number, name: string) => void;
  onSaveDefs: (defs: TaskStateDef[]) => void;
  onReorderDefs: (from: number, to: number) => void;
}) {
  const shown = taskStateDefsFor(names, defs);
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const cancelled = useRef(false);
  const startRename = (score: number) => {
    const d = shown.find((x) => x.score === score);
    if (!d) return;
    cancelled.current = false; setDraft(d.name); setEditing(score);
  };
  const press = useStateNamePress<number>({ onPick, onRename: startRename });
  const drag = useDragReorder(onReorderDefs);
  const commitName = (score: number) => {
    setEditing(null);
    if (!cancelled.current) onRename(score, draft);
  };
  const addState = () => {
    if (defs.length >= 12) return;
    const below = defs.filter((d) => d.score < 1).map((d) => d.score);
    const score = below.length ? (Math.max(...below) + 1) / 2 : 0.5;
    onSaveDefs([...defs, { name: `State ${defs.length + 1}`, score }]
      .sort((a, b) => a.score - b.score));
  };
  const row = "hover-wash flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[14px]";
  return (
    <div className="mt-3 border-t border-[var(--hairline)] pt-2">
      <p className="mb-1 px-0.5 text-[12px] text-[var(--dim)]">State</p>
      <button type="button" onClick={() => onPick(0)} aria-pressed={current === 0}
        className={row} style={current === 0 ? { background: "var(--hover-strong)" } : undefined}>
        <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full bg-[var(--faint)]" />
        <span className="min-w-0 flex-1">Untouched</span>
      </button>
      <div ref={(el) => { drag.containerRef.current = el; }}>
        {shown.map((d, i) => editing === d.score ? (
          <div key={d.score} data-reorder-row className={row}>
            <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: stateColor(d.score) }} />
            <input autoFocus value={draft} maxLength={60}
              aria-label={`Rename state ${d.name} for this task`}
              className="inline-input min-w-0 flex-1 text-[14px]"
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => commitName(d.score)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === "Enter") commitName(d.score);
                if (e.key === "Escape") { cancelled.current = true; setEditing(null); }
              }} />
            <span className="shrink-0 tabular-nums text-[var(--dim)]">{fmtPct(d.score * 100)}</span>
          </div>
        ) : (
          <div key={d.score} data-reorder-row className="flex items-center"
            style={drag.rowStyle(i)}>
            {shown.length > 1 && (
              <button type="button" {...drag.bindHandle(i)}
                aria-label={`Drag to reorder state ${d.name}, or use arrow keys`}
                title="Slide up/down to reorder"
                className="drag-handle flex h-10 w-9 shrink-0 items-center justify-center rounded-md text-[var(--faint)]">
                <Icon name="grip" size={15} />
              </button>
            )}
            <button type="button" {...press.bind(d.score)}
              aria-pressed={Math.abs(current - d.score) < 1e-9}
              aria-label={`Set state ${d.name}, ${fmtPct(d.score * 100)}. Hold to rename for this task`}
              title="Tap to pick · hold to rename for this task"
              className={`${row} hold-rename min-w-0 flex-1`}
              style={Math.abs(current - d.score) < 1e-9 ? { background: "var(--hover-strong)" } : undefined}>
              <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: stateColor(d.score) }} />
              <span className="min-w-0 flex-1 truncate">{d.name}</span>
              <span className="shrink-0 tabular-nums text-[var(--dim)]">{fmtPct(d.score * 100)}</span>
              {press.holding === d.score && <HoldProgress />}
            </button>
            <button type="button" aria-label={`Rename state ${d.name} for this task`}
              title="Rename this state"
              onClick={() => startRename(d.score)}
              className="hover-wash flex h-9 w-8 shrink-0 items-center justify-center rounded-md text-[var(--faint)]">
              <Icon name="pencil" size={13} />
            </button>
          </div>
        ))}
      </div>
      <button type="button" onClick={addState} aria-label="Add a task state"
        className={`${row} font-medium`} style={{ color: "var(--accent, #2563eb)" }}>
        <Icon name="plus" size={15} strokeWidth={2.4} /> Add state
      </button>
      <p className="mt-1 px-0.5 text-[11.5px] text-[var(--faint)]">
        Tap to pick · hold a name to rename it for this task · slide ⠿ to reorder
      </p>
    </div>
  );
}

function MenuItem({
  icon, danger = false, disabled = false, onClick, children,
}: {
  icon: string; danger?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode;
}) {
  return (
    <button type="button" role="menuitem" disabled={disabled} onClick={onClick}
      className="hover-wash flex min-h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[14px] disabled:cursor-not-allowed disabled:opacity-45"
      style={danger ? { color: "var(--red)" } : undefined}>
      <span style={{ color: danger ? "var(--red)" : "var(--dim)" }}><Icon name={icon} size={16} /></span>
      {children}
    </button>
  );
}

/* ------------------------------------------------------ ⋯ details popover */

/**
 * The only popup a task ever opens, and only for the optional fields:
 * description, date/scope through the custom calendar, add sub-task, delete.
 * Everything saves the moment you change it — there is no Save button.
 */
function TaskDetails({
  todo, env, onSave, onSetState, onDelete, onAddSubtask, onClose,
}: {
  todo: Todo;
  env: TaskEnv;
  onSave: (save: TodoSave) => void;
  onSetState: (score: number) => void;
  onDelete: (todo: Todo) => void;
  onAddSubtask: () => void;
  onClose: () => void;
}) {
  const [description, setDescription] = useState(todo.description ?? "");
  // Dirty-flag: blur saves only what the user actually typed. While the
  // field is untouched it follows the stored description, so a sync
  // landing under an open popover is never reverted by a stale draft.
  const descBase = useRef(todo.description ?? "");
  const descDirty = description !== descBase.current;
  useEffect(() => {
    if (!descDirty) { setDescription(todo.description ?? ""); descBase.current = todo.description ?? ""; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [todo.description]);
  const [picker, setPicker] = useState<"date" | "start" | "end" | null>(null);
  const [error, setError] = useState("");
  const { today, weekStart } = env;
  useEscape(true, onClose);

  const changeScope = (scope: Scope) => {
    if (scope === todo.scope) return;
    setPicker(null);
    setError("");
    onSave({ id: todo.id, update: (current: Todo) => {
      const base = current.originDate ?? current.startDate ?? today;
      const start = current.startDate ?? today;
      return {
        ...current,
        scope,
        originDate: scope === "daily" ? base : null,
        startDate: scope === "deadline" ? start : null,
        endDate: scope === "deadline" ? (current.endDate && current.endDate > start ? current.endDate : addDays(start, 29)) : null,
      };
    } });
  };

  const setSpan = (startDate: string, endDate: string) => {
    if (endDate <= startDate) {
      setError("The end date needs to be after the start date.");
      return;
    }
    setError("");
    onSave({ id: todo.id, update: (current: Todo) => ({ ...current, startDate, endDate }) });
  };

  const chip = (label: string, aria: string, which: "date" | "start" | "end") => (
    <button type="button" aria-label={aria} aria-expanded={picker === which}
      onClick={() => setPicker((p) => (p === which ? null : which))}
      className="hover-wash flex min-h-8 items-center gap-1.5 rounded-md bg-[var(--hover)] px-2.5 text-[13.5px] font-medium tabular-nums">
      <span className="text-[var(--dim)]"><Icon name="calendar" size={14} /></span>
      {label}
    </button>
  );

  const calendar = (selectedKey: string, onPick: (key: string) => void, extra?: {
    range?: { from: string; to: string };
    onPickMonth?: (month: string) => void;
  }) => (
    <CalendarPicker
      today={today} weekStart={weekStart} todos={env.todosRef.current ?? []} align="right"
      initialMonth={monthOf(selectedKey)} selectedKey={selectedKey}
      range={extra?.range} onPickMonth={extra?.onPickMonth}
      onPick={onPick} onClose={() => setPicker(null)}
    />
  );

  return (
    <>
      <button type="button" aria-label="Close task options" onClick={onClose}
        className="fixed inset-0 z-20 cursor-default bg-black/30 sm:bg-transparent" />
      <div role="dialog" aria-label={`Details: ${todo.title}`}
        className="popover fixed inset-x-3 bottom-safe-offset-4 z-30 max-h-[86dvh] overflow-y-auto p-3 sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-0 sm:top-full sm:max-h-none sm:w-[324px] sm:overflow-visible">
        <label className="mb-1 block text-[12px] text-[var(--dim)]" htmlFor={`desc-${todo.id}`}>Description</label>
        <textarea
          id={`desc-${todo.id}`}
          className="min-h-[60px] w-full resize-y rounded-md bg-[var(--hover)] px-2.5 py-2 text-[16px] leading-relaxed outline-none placeholder:text-[var(--faint)] sm:text-[14px]"
          placeholder="Empty"
          value={description}
          {...FIELDS.upsertTodo.todo.description}
          onChange={(e) => setDescription(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setDescription(descBase.current);
            }
          }}
          onBlur={() => {
            if (!descDirty) return;
            const next = description.trim() || null;
            descBase.current = description;
            if (next !== todo.description) onSave({ id: todo.id, update: (current: Todo) => ({ ...current, description: next }) });
          }}
        />

        <p className="mb-1 mt-3 text-[12px] text-[var(--dim)]">Scope</p>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Scope">
          {([["daily", "Daily task"], ["deadline", "Deadline"]] as [Scope, string][]).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={todo.scope === id} onClick={() => changeScope(id)}
              className={`hover-wash min-h-8 rounded-md px-2.5 text-[13.5px] ${todo.scope === id ? "font-semibold" : "text-[var(--dim)]"}`}
              style={todo.scope === id ? { background: "var(--hover-strong)" } : undefined}>
              {label}
            </button>
          ))}
        </div>

        <div className="relative mt-3">
          {todo.scope === "daily" && todo.originDate && (
            <>
              <p className="mb-1 text-[12px] text-[var(--dim)]">Original date</p>
              {chip(fmtDay(todo.originDate), `Original date ${fmtDay(todo.originDate)} — open calendar`, "date")}
              {todo.originDate < today && todo.autoRollover && (
                <p className="mt-1.5 text-[12.5px] text-[var(--dim)]">
                  Carries into Today as {fmtFromBadge(todo.originDate, today)} until it is done.
                </p>
              )}
              {picker === "date" && calendar(todo.originDate, (key) => onSave({ id: todo.id, update: (current: Todo) => ({ ...current, originDate: key }) }))}

              <button type="button" role="switch" aria-checked={todo.autoRollover}
                aria-label={`Auto-rollover ${todo.autoRollover ? "on" : "off"} for ${todo.title}`}
                onClick={() => onSave({ id: todo.id, update: (current: Todo) => ({ ...current, autoRollover: !current.autoRollover }) })}
                className="hover-wash -mx-2 mt-3 flex min-h-10 w-[calc(100%+16px)] items-center gap-3 rounded-md px-2 text-left">
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px]">Auto-rollover</span>
                  <span className="block text-[12px] leading-snug text-[var(--dim)]">
                    {todo.autoRollover
                      ? "On — if it stays unfinished, it appears in Today tomorrow."
                      : "Off — a daily habit; a missed day never stacks up."}
                  </span>
                </span>
                <span aria-hidden="true" className="relative h-[18px] w-[32px] shrink-0 rounded-full"
                  style={{ background: todo.autoRollover ? "var(--blue)" : "var(--track)", transition: "background .2s ease" }}>
                  <span className="absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white shadow"
                    style={{ left: 2, transform: todo.autoRollover ? "translateX(14px)" : "none", transition: "transform .3s var(--spring)" }} />
                </span>
              </button>
            </>
          )}
          {todo.scope === "deadline" && todo.startDate && todo.endDate && (
            <>
              <div className="flex items-center gap-2">
                <span className="w-10 shrink-0 text-[12px] text-[var(--dim)]">Start</span>
                {chip(fmtDay(todo.startDate), `Start date ${fmtDay(todo.startDate)} — open calendar`, "start")}
              </div>
              <div className="mt-1.5 flex items-center gap-2">
                <span className="w-10 shrink-0 text-[12px] text-[var(--dim)]">End</span>
                {chip(fmtDay(todo.endDate), `End date ${fmtDay(todo.endDate)} — open calendar`, "end")}
                <span className="text-[12.5px] tabular-nums text-[var(--dim)]">
                  {diffDays(todo.startDate, todo.endDate) + 1} days
                </span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1 pl-12">
                {[30, 90, 365, 1095, 1825].map((n) => (
                  <button key={n} type="button"
                    onClick={() => todo.startDate && setSpan(todo.startDate, addDays(todo.startDate, n - 1))}
                    className="hover-wash min-h-8 rounded-md px-2 text-[12.5px] tabular-nums text-[var(--dim)]">
                    {n < 365 ? `${n} days` : n === 365 ? "1 year" : `${Math.round(n / 365)} years`}
                  </button>
                ))}
              </div>
              {picker === "start" && calendar(todo.startDate, (key) => todo.endDate && setSpan(key, todo.endDate))}
              {picker === "end" && calendar(todo.endDate, (key) => todo.startDate && setSpan(todo.startDate, key))}
            </>
          )}
        </div>
        {error && <p role="alert" className="mt-2 text-[12.5px]" style={{ color: "var(--red)" }}>{error}</p>}

        <StatePicker defs={env.taskStateDefs} names={todo.stateNames} current={progress(todo)}
          onPick={onSetState}
          onRename={(score, name) => onSave({ id: todo.id, update: (current: Todo) => ({
            ...current, stateNames: renameStateName(current.stateNames, score, name),
          }) })}
          onSaveDefs={env.onSaveTaskStates} onReorderDefs={env.onReorderTaskStates} />
        <div className="mt-3 border-t border-[var(--hairline)] pt-1.5">
          <MenuItem icon="plus" onClick={onAddSubtask}>Add sub-task</MenuItem>
          <MenuItem icon="trash" danger onClick={() => onDelete(todo)}>Delete</MenuItem>
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------- deadline quick add */

/**
 * The Deadline view's "+ New deadline": the very same inline composer as
 * every other view (sub-tasks and description included), plus quiet
 * Start / End chips that open the custom calendar — never a native date
 * input. Defaults to today → 30 days; the chips only show while typing.
 */
export function DeadlineQuickAdd({
  env, onAdd,
}: {
  env: TaskEnv;
  onAdd: (title: string, extras: QuickAddExtras, startDate: string, endDate: string) => void;
}) {
  const [start, setStart] = useState(env.today);
  const [end, setEnd] = useState(addDays(env.today, 29));
  const [picker, setPicker] = useState<"start" | "end" | null>(null);
  const [error, setError] = useState("");

  const setSpan = (nextStart: string, nextEnd: string) => {
    if (nextEnd <= nextStart) {
      setError("The end date needs to be after the start date.");
      return;
    }
    setError("");
    setStart(nextStart);
    setEnd(nextEnd);
  };

  const chip = (word: string, key: string, which: "start" | "end") => (
    <button type="button" aria-expanded={picker === which}
      aria-label={`${word} date ${fmtDay(key)} — open calendar`}
      onClick={() => setPicker((p) => (p === which ? null : which))}
      className="hover-wash flex min-h-8 items-center gap-1 rounded-md bg-[var(--hover)] px-2 text-[12.5px] tabular-nums">
      <span className="text-[var(--dim)]"><Icon name="calendar" size={13} /></span>
      <span className="text-[var(--dim)]">{word}</span>
      <span className="font-medium">{fmtShort(key)} ’{key.slice(2, 4)}</span>
    </button>
  );

  return (
    <QuickAdd
      label="New deadline"
      placeholder="Goal title"
      onAdd={(title, extras) => {
        onAdd(title, extras, start, end);
        setStart(env.today);
        setEnd(addDays(env.today, 29));
        setError("");
      }}
      footer={(refocusTitle) => (
        <div className="pb-1.5 pt-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {chip("Start", start, "start")}
            <span aria-hidden="true" className="text-[var(--faint)]">→</span>
            {chip("End", end, "end")}
            <span className="text-[12.5px] tabular-nums text-[var(--dim)]">{diffDays(start, end) + 1} days</span>
          </div>
          {error && <p role="alert" className="mt-1.5 text-[12.5px]" style={{ color: "var(--red)" }}>{error}</p>}
          {picker && (
            <CalendarPicker
              today={env.today} weekStart={env.weekStart} todos={env.todosRef.current ?? []}
              initialMonth={monthOf(picker === "start" ? start : end)}
              selectedKey={picker === "start" ? start : end}
              onPick={(key) => (picker === "start" ? setSpan(key, end) : setSpan(start, key))}
              onClose={() => { setPicker(null); refocusTitle(); }}
            />
          )}
        </div>
      )}
    />
  );
}
