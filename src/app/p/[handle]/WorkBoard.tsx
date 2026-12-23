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
//   * the keyboard picks a card up with Space on its title, moves it with the arrow keys, and
//     drops it with Space again (Escape cancels); a screen reader hears each step in plain words;
//   * the card editor has a "Column" picker, so a card can also be moved by choosing from a list.
//
// OPTIMISTIC MOVES: a dropped card moves on screen at once (`useOptimistic`), before the server answers.
// The Server Action then revalidates the page, so the next board React gets is the database's own. If the
// server refused, that real board simply replaces the guess and a message says why.
//
// LIVE UPDATES: changes made elsewhere (an AI assistant over MCP, automatic cards, another tab) appear by
// themselves: useWorkboardLive polls the board's change counter and refreshes the page, but never while a
// card is being dragged, a change is saving, or the card editor is open.
import { useId, useOptimistic, useRef, useState, useTransition, type KeyboardEventHandler, type ReactNode } from "react";
import { useWorkboardLive } from "./useWorkboardLive";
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
import Link from "next/link";
import ConfirmAction from "../../_components/ConfirmAction";
import ConfirmDialog from "../../_components/ConfirmDialog";
import {
  addWorkboardColumn,
  deleteWorkboardCard,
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
  SOURCE_LABELS,
  workboardError,
  type Priority,
  type Workboard,
  type WorkboardCard,
  type WorkboardColumn,
} from "@/lib/workboard";
import CardEditor, { type EditorMode } from "./WorkboardCardEditor";

// Each priority reuses an existing tag style, AND always shows its word, so colour is never the only signal.
const PRIORITY_TAG: Record<Priority, string> = { low: "tag tag-quiet", medium: "tag", high: "tag tag-accent" };

// The card title's look, shared by the real title button on the board and the floating copy while dragging.
// Both are <button> elements ON PURPOSE: each look styles plain buttons its own way (the worker look uses the
// heading font in capitals), and drawing the copy's title as a <p> made it switch to mixed case mid-drag.
// These utilities only strip the button's box (background, border, padding) and keep its lettering.
const TITLE_CLASS = "m-0 cursor-pointer border-0 bg-transparent p-0 text-left font-bold text-fg underline-offset-4 hover:underline";

// What the optimistic board can be told to do while a save is on its way.
type Change = { kind: "card"; cardId: string; columnId: string; index: number } | { kind: "column"; columnId: string; index: number };
function applyChange(board: Workboard, change: Change): Workboard {
  return change.kind === "card" ? moveCard(board, change.cardId, change.columnId, change.index) : moveColumn(board, change.columnId, change.index);
}

// dnd-kit ids: cards use their own uuid; a column's empty-space drop zone is "column:<uuid>".
const COLUMN_PREFIX = "column:";

// Runs a Server Action inside a transition and reports a refusal. Shared by the board and its columns.
export type Run = (call: () => Promise<WorkboardResult>, change?: Change) => void;

export default function WorkBoard({ board, revision }: { board: Workboard; revision: number }) {
  const [shown, applyOptimistic] = useOptimistic(board, applyChange);
  const [saving, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorMode | null>(null);
  const [dragging, setDragging] = useState<WorkboardCard | null>(null);
  // Changes made elsewhere, held back while the owner is in the middle of something.
  const liveMessage = useWorkboardLive(revision, saving || editor !== null || dragging !== null);
  // dnd-kit names the hidden "how to drag" text with a counter (DndDescribedBy-0, -1...) that differs between
  // the server render and the browser, which React reports as a hydration mismatch. A `useId` value is the
  // same on both, so the board passes it as the DndContext id and the names line up.
  const dndId = useId();
  // The card's TITLE is both "open this card" (a click or Enter) and the keyboard handle for dragging (Space).
  // The key or click that ends a drag can land on that same title a moment later, and must not also open the
  // editor. This remembers whether a drag is happening and when the last one ended. A ref, not state: it is
  // read only inside event handlers, and changing it must not redraw the board.
  const dragGuard = useRef({ active: false, endedAt: 0 });
  const endDrag = () => {
    dragGuard.current = { active: false, endedAt: Date.now() };
    setDragging(null);
  };
  const openCard = (card: WorkboardCard) => {
    const { active, endedAt } = dragGuard.current;
    if (active || Date.now() - endedAt < 400) return;
    setEditor({ kind: "edit", card });
  };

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
    dragGuard.current = { active: true, endedAt: 0 };
    setDragging(shown.columns.flatMap((c) => c.cards).find((c) => c.id === event.active.id) ?? null);
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    endDrag();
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
    // `relative` anchors the screen-reader-only status below inside the board (see the column strip's note on `.sr-only`).
    <div className="relative grid min-w-0 gap-4">
      {/* Announces a refresh caused by a change made elsewhere; always in the page so screen readers watch it. */}
      <p role="status" className="sr-only">
        {liveMessage}
      </p>
      {problem && (
        <p role="alert" className="alert m-0">
          {problem}
        </p>
      )}
      <DndContext
        id={dndId}
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={endDrag}
        accessibility={{
          announcements,
          screenReaderInstructions: {
            draggable:
              "To move a card, press Space on its title, use the arrow keys to choose a place, and press Space again to drop it. Press Escape to cancel. Press Enter on the title to open the card.",
          },
        }}
      >
        {/* Two layouts (owner, Dec 23 2026):
            - Below 1024px (tablets and phones) the columns STACK, one under the other at full width, with no
              sideways scrollbar. Dragging a card down a long stack is awkward, so each card also has a "Move to"
              dropdown there (see SortableCard).
            - From `lg` (1024px) up they sit side by side and scroll sideways INSIDE this box (the page body never
              scrolls sideways); `items-stretch` makes every column as tall as the tallest one. `relative` makes
              this box the anchor for the absolutely placed screen-reader text inside it (`.sr-only` in the
              Left / Right buttons); without it that text in an off-screen column stretched the whole PAGE sideways.
            `tabIndex` lets a keyboard user scroll the wide row; it is labelled so a screen reader says what it is. */}
        <div
          className="relative flex min-w-0 flex-col gap-4 lg:flex-row lg:items-stretch lg:overflow-x-auto lg:pb-3"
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
              onOpen={openCard}
              onAdd={() => setEditor({ kind: "new", columnId: column.id })}
              columns={allColumns}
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
  columns,
}: {
  column: WorkboardColumn;
  index: number;
  count: number;
  run: Run;
  onOpen: (card: WorkboardCard) => void;
  onAdd: () => void;
  /** Every column, in order, for each card's "Move to" dropdown. */
  columns: { id: string; title: string }[];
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
      // `grid-rows-[auto_1fr_auto_auto]`: header, card list, "+ Add card", "Delete column". The card list takes
      // whatever height the column has to spare (columns stretch to the tallest one), so the two buttons line
      // up along the bottom of every column and the empty space under the cards is still a drop target.
      // Full width when stacked; a fixed 18rem column (`lg:w-72`) side by side.
      className={`card grid w-full grid-rows-[auto_1fr_auto_auto] gap-3 p-3 lg:w-72 lg:shrink-0 ${isOver ? "outline-2 outline-offset-2 outline-dashed outline-fg" : ""}`}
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
            {/* Columns are reordered with buttons rather than dragging: rarely needed, and a button works for everyone.
                The words follow the layout: "Up / Down" while the columns are stacked, "Left / Right" side by side.
                Only one of the two spans is displayed, so a screen reader hears the same words as the eye sees,
                plus the column's name from the `sr-only` part (a visible name inside the spoken one, WCAG 2.5.3).
                (`hidden` / `lg:inline` are on the spans, not on the `.btn-quiet` itself.) */}
            <button
              type="button"
              className="btn-quiet"
              disabled={index === 0}
              onClick={() => run(() => moveWorkboardColumn(column.id, index - 1), { kind: "column", columnId: column.id, index: index - 1 })}
            >
              <span className="lg:hidden">↑ Up</span>
              <span className="hidden lg:inline">← Left</span>
              <span className="sr-only"> {column.title}</span>
            </button>
            <button
              type="button"
              className="btn-quiet"
              disabled={index === count - 1}
              onClick={() => run(() => moveWorkboardColumn(column.id, index + 1), { kind: "column", columnId: column.id, index: index + 1 })}
            >
              <span className="lg:hidden">↓ Down</span>
              <span className="hidden lg:inline">Right →</span>
              <span className="sr-only"> {column.title}</span>
            </button>
          </div>
        )}
      </header>

      <SortableContext items={column.cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
        {/* `content-start` keeps the cards packed at the top; without it a tall list would spread them apart. */}
        <ul className="m-0 grid min-h-16 list-none content-start gap-2 p-0">
          {column.cards.map((card) => (
            <SortableCard
              key={card.id}
              card={card}
              columns={columns}
              onOpen={() => onOpen(card)}
              onDelete={() => run(() => deleteWorkboardCard(card.id))}
              // To the bottom of the chosen column (999 is "past the end"; the database and moveCard clamp it).
              onMoveTo={(to) => run(() => moveWorkboardCard(card.id, to, 999), { kind: "card", cardId: card.id, columnId: to, index: 999 })}
            />
          ))}
          {cards === 0 && <li className="text-fg-soft">No cards yet.</li>}
        </ul>
      </SortableContext>

      {/* Only as wide as its label (`w-fit`) and centred under the cards (`justify-self-center`, since a grid
          would otherwise stretch it), so it reads as an action rather than another card. No `display`
          utility here: `.btn-secondary` sets its own `inline-flex`. */}
      <button type="button" className="btn-secondary w-fit justify-self-center" onClick={onAdd} aria-label={`Add a card to ${column.title}`}>
        + Add card
      </button>
      {/* Centred under the cards like "+ Add card" (`justify-self-center` on the <details> that wraps it). */}
      <ConfirmAction
        action={() => run(() => deleteWorkboardColumn(column.id))}
        label="Delete column"
        className="btn-quiet"
        wrapperClassName="justify-self-center"
        warning={`This deletes the column "${column.title}" and its ${cards} ${cards === 1 ? "card" : "cards"}, with all their notes. It can't be undone.`}
        confirmLabel={`Yes, delete ${column.title}`}
      />
    </section>
  );
}

function SortableCard({
  card,
  columns,
  onOpen,
  onDelete,
  onMoveTo,
}: {
  card: WorkboardCard;
  columns: { id: string; title: string }[];
  onOpen: () => void;
  onDelete: () => void;
  onMoveTo: (columnId: string) => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: card.id });
  // The pointer and touch listeners go on the whole card (grab it anywhere). The KEYBOARD listener goes only on
  // the title button, which dnd-kit treats as the card's handle: it starts a keyboard drag only when Space is
  // pressed on that exact element, so Space on the X or on the link never picks the card up.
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
        title={
          // Enter or a click opens the card; Space picks it up to move it (see the DndContext instructions).
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            // dnd-kit types its listeners as plain `Function`s; this one is the keyboard sensor's key handler.
            onKeyDown={onKeyDown as KeyboardEventHandler<HTMLButtonElement> | undefined}
            onClick={onOpen}
            aria-roledescription="draggable card"
            className={TITLE_CLASS}
          >
            {card.title}
          </button>
        }
        corner={
          // Deleting can't be undone, so the X opens an "Are you sure?" pop-up window first (ConfirmDialog). A
          // modal rather than ConfirmAction's in-place box, which pushed the card's layout around. The "×" is
          // only a symbol, so it gets a spoken name with the title.
          // `no-underline` / `hover:no-underline`: `.btn-quiet` underlines its words (worker, and corporate on
          // hover), which on a lone symbol just looks like a stray line.
          // Placement: `self-start` lifts it to the top of the row, and the negative margins pull it into the
          // card's padding so it sits in the upper right corner. Its 44px tap area is unchanged, only nearer the
          // edge.
          <ConfirmDialog
            label="×"
            ariaLabel={`Delete ${card.title}`}
            // `min-w-8`: the worker look gives quiet buttons no side padding, so a lone "×" was only 17px wide.
            // 32px wide (and 44px tall) is a comfortable target, above WCAG 2.2's 24px minimum.
            className="btn-quiet -mr-2 -mt-3 min-w-8 self-start text-2xl leading-none no-underline hover:no-underline"
            title="Delete this card?"
            warning={`This deletes "${card.title}" and its notes. It can't be undone.`}
            confirmLabel="Yes, delete this card"
            onConfirm={onDelete}
          />
        }
        footer={
          // "Move to": shown only while the columns are stacked (below `lg`), where dragging a card past several
          // full-width columns is awkward. Choosing a column moves the card to its bottom straight away (no Save
          // button: the change shows at once and can be undone by choosing the old column again).
          // The pointer and touch events stop here, so pressing the dropdown never starts dragging the card.
          <label
            className="grid grid-cols-1 gap-1 lg:hidden"
            onPointerDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
          >
            {/* The <label> wraps the dropdown, which names it "Move to" for screen readers. */}
            <span className="eyebrow">Move to</span>
            <select
              value={card.columnId}
              onChange={(e) => {
                if (e.target.value !== card.columnId) onMoveTo(e.target.value);
              }}
              className="w-full min-w-0"
            >
              {columns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </label>
        }
      />
    </li>
  );
}

// How a card looks, on the board and as the floating copy while dragging (`lifted`). `title` and `corner` are
// the interactive parts the board passes in; the floating copy has neither, so it shows the title as text.
function CardFace({
  card,
  title,
  corner,
  footer,
  lifted,
}: {
  card: WorkboardCard;
  title?: ReactNode;
  corner?: ReactNode;
  footer?: ReactNode;
  lifted?: boolean;
}) {
  return (
    // `.board-card` (globals.css) gives each card its own surface and edge, so it stands out from its column.
    <article className={`board-card grid gap-2 p-3 ${lifted ? "shadow-lg" : "cursor-grab"}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={PRIORITY_TAG[card.priority]}>{PRIORITY_LABELS[card.priority]}</span>
        {corner}
      </div>
      {/* The floating copy has no real title button, so it draws a look-alike that is `inert`: it can't be
          focused, clicked or read out twice (the screen reader hears the drag announcements instead). */}
      {title ?? (
        <button type="button" inert className={TITLE_CLASS}>
          {card.title}
        </button>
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
      {card.source && (
        // A card the site added (migration 0060): where it came from, and a link back to it. The path was
        // re-checked against the allowlist in workboardFromRows; it is null when the thing is gone or hidden.
        <p className="m-0 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="eyebrow text-muted">{SOURCE_LABELS[card.source.kind].from}</span>
          {card.source.path && !lifted && (
            <Link href={card.source.path}>
              {SOURCE_LABELS[card.source.kind].open}
              <span className="sr-only">: {card.title}</span>
            </Link>
          )}
        </p>
      )}
      {footer}
    </article>
  );
}

function AddColumn({ run, full }: { run: Run; full: boolean }) {
  if (full) {
    return <p className="shrink-0 self-start text-fg-soft lg:w-60">A board can have at most {MAX_COLUMNS} columns.</p>;
  }
  return (
    <form
      // Full width when stacked. Side by side it is 15rem wide, and `lg:self-start` keeps its own height instead
      // of stretching like the columns.
      className="card grid w-full gap-2 p-3 lg:w-60 lg:shrink-0 lg:self-start"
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
