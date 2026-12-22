"use client";

// The token EDITOR of the design tools: one row per token, showing its value in the CURRENT mode with the right
// control for its type (a colour picker plus a text box for colours, a slider plus a text box for sizes and durations,
// a small drawing of the curve plus a text box for easing curves, a text box for everything else). The motion tools
// (/resources/motion-tools) use these same rows for their motion tokens.
//
// EVERY control writes through `onEdit`, which runs the new set through the token gate (`editToken`). While what the
// person has typed is not valid (say `#12`), the row keeps their text and shows the gate's reason in words instead of
// changing the set; the preview only ever sees valid sets.
//
// A token can have its own value in a mode, inherit the base mode's, or have none ("unset"); the row says which, in
// words (never by colour alone). Typing into an inherited or unset token creates an override for this mode, and
// "Use the inherited value" removes it again.
import { useState } from "react";
import { aliasTarget, bezierPoints, durationMs, MAX_DURATION_MS, resolveValue, tokenErrorMessage, type Token, type TokenErrorCode, type TokenSet } from "@/lib/design-tokens";
import { curvePoints, round } from "@/lib/easing";
import {
  composeDimension,
  dimensionParts,
  groupTokens,
  sliderRange,
  toHex6,
  valueSource,
} from "@/lib/design-tokens-edit";

/** Applies an edit to the current mode: the new text, or null to drop the override. Returns the gate's refusal, if any. */
export type EditHandler = (tokenName: string, value: string | null) => TokenErrorCode | null;

function TokenRow({ token, set, mode, onEdit }: { token: Token; set: TokenSet; mode: string; onEdit: EditHandler }) {
  // What the person has typed that is not yet valid (null = nothing pending: show the real value).
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<TokenErrorCode | null>(null);

  const source = valueSource(token, set, mode);
  const own = source === "own" ? token.values[mode] : "";
  const resolved = resolveValue(set, token.name, mode);
  const isBase = mode === set.modes[0];
  const alias = aliasTarget(own);

  function commit(text: string) {
    const refusal = onEdit(token.name, text);
    setDraft(refusal === null ? null : text);
    setError(refusal);
  }

  function onText(text: string) {
    // An empty box is "not decided yet": keep it empty and don't complain.
    if (text.trim() === "") {
      setDraft(text);
      setError(null);
      return;
    }
    commit(text);
  }

  const hex = token.type === "color" && resolved !== undefined ? toHex6(resolved) : null;
  const parts = token.type === "dimension" && resolved !== undefined ? dimensionParts(resolved) : null;
  const range = parts ? sliderRange(parts.unit) : null;
  // Motion tokens: a duration gets a millisecond slider; a curve gets a small drawing of its shape (decoration: the
  // numbers in the text box are the real value).
  const ms = token.type === "duration" && resolved !== undefined ? durationMs(resolved) : null;
  const curve = token.type === "cubicBezier" && resolved !== undefined ? bezierPoints(resolved) : null;
  const hint =
    source === "inherited"
      ? `Inherited: ${resolved}`
      : source === "unset"
        ? "No value in this mode"
        : alias !== null
          ? `Alias of ${alias}`
          : "";

  return (
    <li className="grid grid-cols-[minmax(0,1fr)] gap-2 border border-line bg-page p-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)] sm:items-start">
      <div className="min-w-0">
        <code className="break-all text-sm font-bold">{token.name}</code>
        {token.description !== undefined ? <p className="m-0 text-sm text-muted">{token.description}</p> : null}
        {source !== "own" ? <p className="m-0 text-sm text-muted">{source === "inherited" ? "Inherited from the base mode" : "No value in this mode"}</p> : null}
        {alias !== null ? <p className="m-0 text-sm text-muted">An alias of {alias}</p> : null}
      </div>
      <div className="grid min-w-0 gap-2">
        <div className="flex flex-col items-center gap-2 sm:flex-row sm:flex-wrap">
          {token.type === "color" && hex !== null ? (
            <input
              type="color"
              aria-label={`${token.name}: colour picker`}
              className="h-11 w-14 shrink-0 p-0"
              value={hex}
              onChange={(event) => commit(event.target.value)}
            />
          ) : null}
          {token.type === "color" && hex === null && resolved !== undefined ? (
            // A colour the picker can't show (see-through, or a modern colour function): a plain swatch.
            <span aria-hidden="true" className="inline-block h-11 w-14 shrink-0 border border-line" style={{ background: resolved }} />
          ) : null}
          <input
            type="text"
            aria-label={`${token.name}: value in ${mode}`}
            aria-invalid={error !== null}
            className="w-full min-w-0 text-left font-mono text-sm sm:flex-1"
            value={draft ?? own}
            placeholder={hint}
            onChange={(event) => onText(event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        {curve !== null ? (
          <svg aria-hidden="true" viewBox="0 0 64 64" className="h-16 w-16 justify-self-center border border-line sm:justify-self-start">
            <polyline points={curvePoints({ kind: "bezier", points: curve }, 64, 12)} fill="none" stroke="currentColor" strokeWidth="2" />
          </svg>
        ) : null}
        {ms !== null ? (
          <input
            type="range"
            aria-label={`${token.name}: slider, milliseconds`}
            min={0}
            max={MAX_DURATION_MS}
            step={10}
            value={ms}
            // Written back in the unit the token already uses, so a "0.25s" token stays in seconds.
            onChange={(event) => commit(resolved?.endsWith("ms") ? `${event.target.value}ms` : `${round(Number(event.target.value) / 1000, 3)}s`)}
          />
        ) : null}
        {parts !== null && range !== null ? (
          <input
            type="range"
            aria-label={`${token.name}: slider`}
            min={range.min}
            max={range.max}
            step={range.step}
            value={Math.min(range.max, Math.max(range.min, parts.amount))}
            onChange={(event) => commit(composeDimension(Number(event.target.value), parts.unit))}
          />
        ) : null}
        {error !== null ? (
          <p role="alert" className="m-0 text-sm font-bold text-danger">
            {tokenErrorMessage(error)}
          </p>
        ) : null}
        {!isBase && source === "own" ? (
          <button
            type="button"
            className="btn-quiet w-fit justify-self-center sm:justify-self-start"
            onClick={() => {
              setDraft(null);
              setError(null);
              const refusal = onEdit(token.name, null);
              if (refusal !== null) setError(refusal);
            }}
          >
            Use the inherited value
          </button>
        ) : null}
      </div>
    </li>
  );
}

/**
  All the tokens of a set that match `filter` (a case-insensitive part of a name), grouped by type. `resetKey`
  changes when a whole new set is loaded, so rows drop any half-typed text.
*/
export default function DesignTokenRows({
  set,
  mode,
  filter,
  resetKey,
  onEdit,
}: {
  set: TokenSet;
  mode: string;
  filter: string;
  resetKey: number;
  onEdit: EditHandler;
}) {
  const needle = filter.trim().toLowerCase();
  const groups = groupTokens(set)
    .map((group) => ({ ...group, tokens: group.tokens.filter((token) => token.name.includes(needle)) }))
    .filter((group) => group.tokens.length > 0);

  if (groups.length === 0) return <p className="m-0 text-muted">No token has that in its name.</p>;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      {groups.map((group) => (
        <section key={group.type} aria-label={group.label}>
          <h3 className="m-0 mb-2">
            {group.label} <span className="text-sm text-muted">({group.tokens.length})</span>
          </h3>
          <ul className="m-0 grid list-none grid-cols-[minmax(0,1fr)] gap-2 p-0">
            {group.tokens.map((token) => (
              <TokenRow key={`${resetKey}:${mode}:${token.name}`} token={token} set={set} mode={mode} onEdit={onEdit} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
