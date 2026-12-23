"use client";
// "My board": the owner's private Trello-style board, drawn on their own profile page (see
// WorkboardSection.tsx, which only renders this for the owner). Columns left to right, cards in each.
//
// WHY A CLIENT COMPONENT: dragging cards needs the browser. Everything it SAVES goes through the Server
// Actions in workboard-actions.ts, which re-check the input and call the database functions from
// migration 0059; this file never talks to the database itself.
//
// DRAG AND DROP uses @dnd-kit. It gives three ways to move a card, so nobody is left out (WCAG 2.5.7
// "Dragging movements" asks for a way that isn't dragging, and 2.1.1 for the keyboard):
//   * a mouse or finger drags the card itself;
//   * the keyboard picks a card up with Space on its "Move" handle, moves it with the arrow keys, and
//     drops it with Space again (Escape cancels); a screen reader hears each step in plain words;
//   * the card editor has a "Column" picker, so a card can also be moved by choosing from a list.
//
// OPTIMISTIC MOVES: a dropped card moves on screen at once (`useOptimistic`), before the server answers.
// The Server Action then revalidates the page, so the next board React gets is the database's own. If the
// server refused, that real board simply replaces the guess and a message says why.
import { useId, useOptimistic, useState, useTransition, type KeyboardEventHandler, type ReactNode } from "react";
import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import ConfirmAction from "../../_components/ConfirmAction";
import {
  addWorkboardColumn,
  deleteWorkboardColumn,
  moveWorkboardCard,
  moveWorkboardColumn,
  renameWorkboardColumn,
  setupWorkboard,
  type WorkboardResult,
} from "../../workboard-actions";
import {
  dropTarget,
  findCard,
  formatDueDate,
  MAX_COLUMN_TITLE,
  MAX_COLUMNS,
  moveCard,
  moveColumn,
  PRIORITY_LABELS,
  workboardError,
  type Priority,
  type Workboard,
  type WorkboardCard,
  type WorkboardColumn,
} from "@/lib/workboard";
import CardEditor, { type EditorMode } from "./WorkboardCardEditor";

// Each priority reuses an existing tag style, AND always shows its word, so colour is never the only signal.
const PRIORITY_TAG: Record<Priority, string> = { low: "tag tag-quiet", medium: "tag", high: "tag tag-accent" };

// What the optimistic board can be told to do while a save is on its way.
type Change = { kind: "card"; cardId: string; columnId: string; index: number } | { kind: "column"; columnId: string; index: number };
function applyChange(board: Workboard, change: Change): Workboard {
  return change.kind === "card" ? moveCard(board, change.cardId, change.columnId, change.index) : moveColumn(board, change.columnId, change.index);
}

// dnd-kit ids: cards use their own uuid; a column's empty-space drop zone is "column:<uuid>".
const COLUMN_PREFIX = "column:";

// Runs a Server Action inside a transition and reports a refusal. Shared by the board and its columns.
export type Run = (call: () => Promise<WorkboardResult>, change?: Change) => void;

export default function WorkBoard({ board }: { board: Workboard }) {
  const [shown, applyOptimistic] = useOptimistic(board, applyChange);
  const [, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorMode | null>(null);
  const [dragging, setDragging] = useState<WorkboardCard | null>(null);

  const run: Run = (call, change) => {
    setProblem(null);
    startTransition(async () => {
      if (change) applyOptimistic(change);
      const result = await call();
      if (result.status === "error") setProblem(workboardError(result.error));
    });
  };

  // Pointer: a drag starts only after the pointer moves 6px, so a plain click still opens the card.
  // Touch: a short press first, so scrolling the page with a finger doesn't grab cards.
  // Keyboard: only Space picks up (Enter is left for buttons), arrows move, Space drops, Escape cancels.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space"] },
    }),
  );

  // What a screen reader hears while a card is moved, in plain words with the card's title.
  const titleOf = (id: string | number) => shown.columns.flatMap((c) => c.cards).find((c) => c.id === id)?.title ?? "the card";
  const columnOf = (id: string | number | undefined) => {
    if (id === undefined) return null;
    const text = String(id);
    const columnId = text.startsWith(COLUMN_PREFIX) ? text.slice(COLUMN_PREFIX.length) : findCard(shown, text)?.columnId;
    return shown.columns.find((c) => c.id === columnId)?.title ?? null;
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${titleOf(active.id)}.`,
    onDragOver: ({ active, over }) => (columnOf(over?.id) ? `${titleOf(active.id)} is over ${columnOf(over?.id)}.` : `${titleOf(active.id)} is not over a column.`),
    onDragEnd: ({ active, over }) => (columnOf(over?.id) ? `Dropped ${titleOf(active.id)} in ${columnOf(over?.id)}.` : `${titleOf(active.id)} was put back.`),
    onDragCancel: ({ active }) => `Moving was cancelled. ${titleOf(active.id)} was put back.`,
  };

  function onDragStart(event: DragStartEvent) {
    setDragging(shown.columns.flatMap((c) => c.cards).find((c) => c.id === event.active.id) ?? null);
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    setDragging(null);
    if (!over) return;
    const overId = String(over.id);
    const target = dropTarget(
      shown,
      String(active.id),
      overId.startsWith(COLUMN_PREFIX) ? { kind: "column", id: overId.slice(COLUMN_PREFIX.length) } : { kind: "card", id: overId },
    );
    if (!target) return;
    const cardId = String(active.id);
    run(() => moveWorkboardCard(cardId, target.columnId, target.index), { kind: "card", cardId, ...target });
  }

  const allColumns = shown.columns.map((c) => ({ id: c.id, title: c.title }));

  return (
    <div className="grid min-w-0 gap-4">
      {problem && (
        <p role="alert" className="alert m-0">
          {problem}
        </p>
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={() => setDragging(null)}
        accessibility={{
          announcements,
          screenReaderInstructions: {
            draggable:
              "To move a card, press Space on its Move button, use the arrow keys to choose a place, and press Space again to drop it. Press Escape to cancel.",
          },
        }}
      >
        {/* The columns scroll sideways INSIDE this box (the page body never scrolls sideways). `tabIndex` lets a
            keyboard user scroll it too; it is labelled so a screen reader says what it is. */}
        <div
          className="flex min-w-0 items-start gap-4 overflow-x-auto pb-3"
          role="region"
          aria-label="Board columns"
          tabIndex={0}
        >
          {shown.columns.map((column, i) => (
            <BoardColumn
              key={column.id}
              column={column}
              index={i}
              count={shown.columns.length}
              run={run}
              onOpen={(card) => setEditor({ kind: "edit", card })}
              onAdd={() => setEditor({ kind: "new", columnId: column.id })}
            />
          ))}
          <AddColumn run={run} full={shown.columns.length >= MAX_COLUMNS} />
        </div>
        {/* The floating copy that follows the pointer while dragging. */}
        <DragOverlay>{dragging ? <CardFace card={dragging} lifted /> : null}</DragOverlay>
      </DndContext>

      {editor && <CardEditor key={editor.kind === "edit" ? editor.card.id : `new-${editor.columnId}`} mode={editor} columns={allColumns} onClose={() => setEditor(null)} />}
    </div>
  );
}

function BoardColumn({
  column,
  index,
  count,
  run,
  onOpen,
  onAdd,
}: {
  column: WorkboardColumn;
  index: number;
  count: number;
  run: Run;
  onOpen: (card: WorkboardCard) => void;
  onAdd: () => void;
}) {
  // The column's own drop zone, so a card can be dropped into an empty column or below the last card.
  const { setNodeRef, isOver } = useDroppable({ id: `${COLUMN_PREFIX}${column.id}` });
  const [renaming, setRenaming] = useState(false);
  const headingId = useId();
  const cards = column.cards.length;

  return (
    <section
      ref={setNodeRef}
      aria-labelledby={headingId}
      // A dashed outline (not just a colour change) shows where a dragged card will land.
      className={`card grid w-72 shrink-0 gap-3 p-3 ${isOver ? "outline-2 outline-offset-2 outline-dashed outline-fg" : ""}`}
    >
      <header className="grid gap-2">
        {renaming ? (
          <form
            className="grid gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const title = new FormData(e.currentTarget).get("title");
              run(() => renameWorkboardColumn(column.id, title));
              setRenaming(false);
            }}
          >
            <label className="grid gap-1">
              <span className="eyebrow">Column name</span>
              <input name="title" defaultValue={column.title} maxLength={MAX_COLUMN_TITLE} required autoFocus className="w-full min-w-0" />
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="submit" className="btn-secondary">Save</button>
              <button type="button" className="btn-quiet" onClick={() => setRenaming(false)}>Cancel</button>
            </div>
          </form>
        ) : (
          <div className="flex items-baseline justify-between gap-2">
            <h3 id={headingId} className="m-0 min-w-0 break-words text-xl">{column.title}</h3>
            <span className="eyebrow shrink-0 text-muted">{cards} {cards === 1 ? "card" : "cards"}</span>
          </div>
        )}
        {!renaming && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-quiet" onClick={() => setRenaming(true)} aria-label={`Rename ${column.title}`}>Rename</button>
            {/* Columns are reordered with buttons rather than dragging: rarely needed, and a button works for everyone. */}
            <button
              type="button"
              className="btn-quiet"
              disabled={index === 0}
              aria-label={`Move ${column.title} left`}
              onClick={() => run(() => moveWorkboardColumn(column.id, index - 1), { kind: "column", columnId: column.id, index: index - 1 })}
            >
              ← Left
            </button>
            <button
              type="button"
              className="btn-quiet"
              disabled={index === count - 1}
              aria-label={`Move ${column.title} right`}
              onClick={() => run(() => moveWorkboardColumn(column.id, index + 1), { kind: "column", columnId: column.id, index: index + 1 })}
            >
              Right →
            </button>
          </div>
        )}
      </header>

      <SortableContext items={column.cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
        <ul className="m-0 grid min-h-16 list-none gap-2 p-0">
          {column.cards.map((card) => (
            <SortableCard key={card.id} card={card} onOpen={() => onOpen(card)} />
          ))}
          {cards === 0 && <li className="text-fg-soft">No cards yet.</li>}
        </ul>
      </SortableContext>

      <button type="button" className="btn-secondary w-full" onClick={onAdd} aria-label={`Add a card to ${column.title}`}>
        + Add card
      </button>
      <ConfirmAction
        action={() => run(() => deleteWorkboardColumn(column.id))}
        label="Delete column"
        className="btn-quiet"
        warning={`This deletes the column "${column.title}" and its ${cards} ${cards === 1 ? "card" : "cards"}, with all their notes. It can't be undone.`}
        confirmLabel={`Yes, delete ${column.title}`}
      />
    </section>
  );
}

function SortableCard({ card, onOpen }: { card: WorkboardCard; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: card.id });
  // The pointer and touch listeners go on the whole card (grab it anywhere); the KEYBOARD listener goes only on
  // the Move button, so Space on "Open" or on the link doesn't pick the card up.
  const { onKeyDown, ...pointerListeners } = listeners ?? {};
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      // The card left behind while its copy is dragged is faded, and says so with a dashed edge too.
      className={isDragging ? "opacity-40 outline-2 outline-dashed outline-fg" : undefined}
      {...pointerListeners}
    >
      <CardFace
        card={card}
        onOpen={onOpen}
        handle={
          <button
            type="button"
            ref={setActivatorNodeRef}
            className="btn-quiet cursor-grab"
            {...attributes}
            // dnd-kit types its listeners as plain `Function`s; this one is the keyboard sensor's key handler.
            onKeyDown={onKeyDown as KeyboardEventHandler<HTMLButtonElement> | undefined}
            aria-label={`Move ${card.title}`}
            aria-roledescription="draggable card"
          >
            Move
          </button>
        }
      />
    </li>
  );
}

// How a card looks, on the board and as the floating copy while dragging (`lifted`).
function CardFace({ card, onOpen, handle, lifted }: { card: WorkboardCard; onOpen?: () => void; handle?: ReactNode; lifted?: boolean }) {
  return (
    <article className={`card grid gap-2 bg-raised p-3 ${lifted ? "shadow-lg" : ""} ${lifted ? "" : "cursor-grab"}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={PRIORITY_TAG[card.priority]}>{PRIORITY_LABELS[card.priority]}</span>
        {handle}
      </div>
      {onOpen ? (
        // The title is the button that opens the editor (Enter or a click), so every card is reachable by Tab.
        <button type="button" onClick={onOpen} className="m-0 cursor-pointer border-0 bg-transparent p-0 text-left font-bold text-fg underline-offset-4 hover:underline">
          {card.title}
        </button>
      ) : (
        <p className="m-0 font-bold">{card.title}</p>
      )}
      {card.description && <p className="m-0 line-clamp-3 whitespace-pre-line break-words text-fg-soft">{card.description}</p>}
      {(card.dueDate || card.noteCount > 0) && (
        <p className="eyebrow m-0 text-muted">
          {card.dueDate && <>Due {formatDueDate(card.dueDate)}</>}
          {card.dueDate && card.noteCount > 0 && " / "}
          {card.noteCount > 0 && <>{card.noteCount} {card.noteCount === 1 ? "note" : "notes"}</>}
        </p>
      )}
      {card.link && !lifted && (
        // A checked https address (see parseLink). `nofollow` and `noreferrer`: the board is private, so the
        // site it points to learns nothing about where the click came from.
        <a href={card.link} target="_blank" rel="noopener noreferrer nofollow" className="break-all">
          {new URL(card.link).hostname}
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      )}
    </article>
  );
}

function AddColumn({ run, full }: { run: Run; full: boolean }) {
  if (full) {
    return <p className="w-60 shrink-0 text-fg-soft">A board can have at most {MAX_COLUMNS} columns.</p>;
  }
  return (
    <form
      className="card grid w-60 shrink-0 gap-2 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const title = new FormData(form).get("title");
        run(() => addWorkboardColumn(title));
        form.reset();
      }}
    >
      <label className="grid gap-1">
        <span className="eyebrow">New column</span>
        <input name="title" maxLength={MAX_COLUMN_TITLE} required className="w-full min-w-0" placeholder="e.g. Interviewing" />
      </label>
      <button type="submit" className="btn-secondary">Add column</button>
    </form>
  );
}

// "Set up my board": shown on the owner's profile until they have a board.
export function SetupWorkboardButton() {
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="grid gap-3">
      {problem && <p role="alert" className="alert m-0">{problem}</p>}
      <button
        type="button"
        className="btn w-fit"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await setupWorkboard();
            setProblem(result.status === "error" ? workboardError(result.error) : null);
          })
        }
      >
        {pending ? "Setting up…" : "Set up my board"}
      </button>
    </div>
  );
}
