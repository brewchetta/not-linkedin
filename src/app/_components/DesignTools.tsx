"use client";

// The interactive part of the design tools (see /resources/design-tools).
//
// WHY A CLIENT COMPONENT. Everything here reacts to typing and dragging: change a token and the preview, the roles
// and the contrast table must all update at once, without a round trip. The whole tool is pure code in `src/lib/`
// (token model, importers, exporters, roles, contrast maths; all unit tested) and this file only holds the state and
// draws it. The ONE exception is "Import from Figma" (FigmaImport.tsx): it goes through a Server Action, because a call
// to an outside service must be budgeted and logged on the server; the token and the file are not saved there either.
// Nothing is saved yet: reloading the page starts again from the NotLinkedIn sample.
//
// THE FLOW. One `TokenSet` is the state. Every change to it (an edit, an import) passes the token gate
// (`parseTokenSet`, inside `editToken` and the importers), so the preview, the contrast table and the exports only
// ever see a valid set. A ROLE MAP says which token plays each part of the preview (it is guessed from the names when
// a set is loaded and the person can correct it); `previewVars` turns set + mode + role map into the CSS variables the
// preview stage reads, and `contrastRows` measures the pairs that matter.
import { useMemo, useState, type ChangeEvent } from "react";
import {
  PAIR_STATUS_TEXT,
  ROLES,
  contrastRows,
  guessRoleMap,
  previewRoles,
  previewVars,
  summarize,
  withSiteFonts,
  type RoleMap,
} from "@/lib/design-roles";
import { MAX_INPUT_BYTES, type TokenErrorCode, type TokenSet } from "@/lib/design-tokens";
import { editToken } from "@/lib/design-tokens-edit";
import { EXPORT_FORMATS, exportAs, exportFilename, type ExportFormat } from "@/lib/design-tokens-export";
import { figmaSkipMessage, toFigmaVariables } from "@/lib/design-tokens-figma";
import { buildTokenReport, reportFilename } from "@/lib/design-tokens-report";
import {
  importErrorMessage,
  importTokens,
  skipReasonMessage,
  type ImportErrorCode,
  type Skipped,
} from "@/lib/design-tokens-import";
import { NOTLINKEDIN_SAMPLE } from "@/lib/design-tokens-sample";
import DesignStage, { STAGE_WIDTHS, type StageWidth } from "./DesignStage";
import DesignTokenRows from "./DesignTokenRows";
import FigmaImport from "./FigmaImport";
import { showToast } from "@/app/_components/toast-store";

// A card for each section, like the cost estimator. `[&>h2:first-child]:mt-0` removes the big space the worker look
// puts above an h2 so a heading at the top of a card doesn't float. (Tailwind only sees complete class strings.)
// Phones: each contrast row becomes a small stacked block (cells one under the other, centred), and a cell says what
// it is with its `data-label` (the column headings are hidden there). From `sm` up it is the ordinary table.
const CONTRAST_STACK =
  "max-sm:[&_thead]:hidden max-sm:[&_tr]:mb-4 max-sm:[&_tr]:block max-sm:[&_tr]:border-b max-sm:[&_tr]:border-line max-sm:[&_th]:block max-sm:[&_td]:block max-sm:[&_th]:!text-center max-sm:[&_td]:!text-center max-sm:[&_th]:!border-0 max-sm:[&_td]:!border-0 max-sm:[&_td]:before:block max-sm:[&_td]:before:text-xs max-sm:[&_td]:before:uppercase max-sm:[&_td]:before:text-muted max-sm:[&_td]:before:content-[attr(data-label)]";
const SECTION = "card p-6 sm:p-8 [&>h2:first-child]:mt-0";

// The Figma export is kept apart from EXPORT_FORMATS (the text exports) because it is not ONE text: Figma's own variable
// import reads one file per mode (design-tokens-figma.ts), so it also needs a mode picker and lists what it left out.
type Format = ExportFormat | "figma";

type ImportState =
  | { kind: "error"; error: ImportErrorCode | "unreadable-file" }
  | { kind: "done"; tokens: number; modes: number; skipped: Skipped[]; more: number };

export default function DesignTools() {
  // The set being edited, the copy it started as (for "Reset edits"), and a counter that tells the rows to drop any
  // half-typed text when a whole new set is loaded.
  const [original, setOriginal] = useState<TokenSet>(NOTLINKEDIN_SAMPLE);
  const [set, setSet] = useState<TokenSet>(NOTLINKEDIN_SAMPLE);
  const [loadId, setLoadId] = useState(0);
  const [mode, setMode] = useState(NOTLINKEDIN_SAMPLE.modes[0]);
  const [roleMap, setRoleMap] = useState<RoleMap>(() => guessRoleMap(NOTLINKEDIN_SAMPLE));
  const [width, setWidth] = useState<StageWidth>("desktop");
  const [filter, setFilter] = useState("");
  const [format, setFormat] = useState<Format>("css");
  // Which mode's Figma file is shown. Kept as an index, not a name, so loading a set with other mode names can never
  // leave it pointing at a mode that no longer exists (it is reset to 0 on every load, and clamped below anyway).
  const [figmaModeIndex, setFigmaModeIndex] = useState(0);
  const [importText, setImportText] = useState("");
  const [imported, setImported] = useState<ImportState | null>(null);
  // Counts loads that did NOT come from Figma; it is the Figma form's `key`, so loading a pasted file or the sample
  // re-mounts the form and clears its old "Imported N tokens" message.
  const [otherLoads, setOtherLoads] = useState(0);
  const [exportStatus, setExportStatus] = useState("");

  // ---------- derived ----------
  // `useMemo` recomputes only when an input changes, so typing in the filter box doesn't redo the maths.
  const vars = useMemo(() => withSiteFonts(previewVars(set, mode, roleMap)), [set, mode, roleMap]);
  const roleRows = useMemo(() => previewRoles(set, mode, roleMap), [set, mode, roleMap]);
  const pairs = useMemo(() => contrastRows(set, mode, roleMap), [set, mode, roleMap]);
  const summary = summarize(pairs);
  // Built only while the Figma format is picked (it converts every colour to numbers, so don't redo it on every edit
  // when nobody is looking at it).
  const figma = useMemo(() => (format === "figma" ? toFigmaVariables(set) : null), [set, format]);
  const figmaFile = figma === null ? null : figma.files[Math.min(figmaModeIndex, figma.files.length - 1)];
  const exportText = useMemo(() => (figmaFile !== null ? figmaFile.text : exportAs(set, format as ExportFormat)), [set, format, figmaFile]);
  const edited = set !== original;

  // ---------- loading a whole set ----------
  function load(next: TokenSet) {
    setOriginal(next);
    setSet(next);
    setMode(next.modes[0]);
    setRoleMap(guessRoleMap(next));
    setLoadId((id) => id + 1);
    setFilter("");
    setExportStatus("");
    setFigmaModeIndex(0);
  }

  function runImport() {
    const result = importTokens(importText);
    if (!result.ok) {
      setImported({ kind: "error", error: result.error });
      return;
    }
    load(result.set);
    setOtherLoads((n) => n + 1);
    setImported({ kind: "done", tokens: result.set.tokens.length, modes: result.set.modes.length, skipped: result.skipped, more: result.moreSkipped });
  }

  async function readFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = ""; // so choosing the same file again still fires
    if (!file) return;
    if (file.size > MAX_INPUT_BYTES) {
      setImported({ kind: "error", error: "too-large" });
      return;
    }
    try {
      setImportText(await file.text());
      setImported(null);
    } catch {
      setImported({ kind: "error", error: "unreadable-file" });
    }
  }

  // ---------- editing ----------
  // Passed to every token row. Returns the gate's refusal (shown in the row), or null when the edit was applied.
  function onEdit(tokenName: string, value: string | null): TokenErrorCode | null {
    const result = editToken(set, tokenName, mode, value);
    if (!result.ok) return result.error;
    setSet(result.set);
    return null;
  }

  function setRole(roleId: string, token: string) {
    setRoleMap((map) => ({ ...map, [roleId]: token === "" ? null : token }));
  }

  // ---------- exporting ----------
  // The Figma file is JSON named after its mode (`dark.json`), because Figma names the new mode after the file.
  const mime = figmaFile !== null ? "application/json" : (EXPORT_FORMATS.find((f) => f.id === format) as (typeof EXPORT_FORMATS)[number]).mime;
  const filename = figmaFile !== null ? figmaFile.filename : exportFilename(set.name, format as ExportFormat);

  async function copy() {
    try {
      await navigator.clipboard.writeText(exportText);
      // Success is a one-off result, so it pops up as a toast (Toaster.tsx); the line beside the buttons is cleared.
      // (A failure stays on that line below, next to the box the person has to copy from by hand.)
      setExportStatus("");
      showToast("notice", "Copied.");
    } catch {
      // No clipboard permission (or an insecure page): say how to do it by hand.
      setExportStatus("Couldn't copy automatically. Select the text in the box and copy it yourself.");
    }
  }

  // A download made in the browser from text we already have: nothing goes to a server. The file name is built from
  // the set's name with every character outside a-z, 0-9 and "-" removed (`exportFilename`).
  function download() {
    const url = URL.createObjectURL(new Blob([exportText], { type: `${mime};charset=utf-8` }));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
    setExportStatus(`Downloaded ${filename}.`);
  }

  // The PDF report is built only when asked for (it lays out every token, role and contrast pair on paper), from the
  // set and role map as they are right now, entirely in the browser. The bytes become a Blob and a download, like
  // the text exports above; nothing is sent anywhere.
  function downloadReport() {
    try {
      const bytes = buildTokenReport({ set, roleMap, date: new Date().toISOString().slice(0, 10) });
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = reportFilename(set.name);
      link.click();
      URL.revokeObjectURL(url);
      setExportStatus(`Downloaded ${reportFilename(set.name)}.`);
    } catch {
      setExportStatus("Couldn't make the PDF report.");
    }
  }

  return (
    // Phones (owner, Dec 18 2026): everything is centred and stacked, and every grid column is `minmax(0,1fr)` so a wide
    // child (a code box, a long token name) can no longer stretch the whole page past the screen; from `sm` up it is
    // left-aligned as before.
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8 text-center sm:text-left">
      {/* ---------- Load ---------- */}
      <section className={SECTION} aria-labelledby="dt-load">
        <h2 id="dt-load">Start from a design system</h2>
        <p>
          You are editing <strong>{set.name}</strong>: {set.tokens.length} tokens in {set.modes.length} {set.modes.length === 1 ? "mode" : "modes"}.
          Paste CSS custom properties (a <code>:root</code> block, Tailwind <code>@theme</code>, <code>.dark</code> or{" "}
          <code>[data-theme]</code> blocks) or design tokens JSON to try your own, or go back to the NotLinkedIn sample.
        </p>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
          <label htmlFor="dt-import">CSS or JSON to import</label>
          <textarea
            id="dt-import"
            rows={6}
            className="w-full text-left font-mono text-sm"
            value={importText}
            onChange={(event) => setImportText(event.target.value)}
            placeholder={":root {\n  --color-fg: #111111;\n  --color-page: #ffffff;\n}"}
            spellCheck={false}
          />
          <div className="flex flex-col items-center gap-3 sm:flex-row sm:flex-wrap">
            <button type="button" className="btn" onClick={runImport} disabled={importText.trim() === ""}>
              Import
            </button>
            {/* The input comes BEFORE its label so the CSS `input.sr-only:focus-visible + label` rule can draw the focus ring
                on the visible button (the input itself is a 1px dot). */}
            <input id="dt-file" type="file" accept=".css,.json,text/css,application/json" className="sr-only" onChange={readFile} />
            <label htmlFor="dt-file" className="btn-secondary cursor-pointer">
              Choose a file
            </label>
            <button type="button" className="btn-secondary" onClick={() => { load(NOTLINKEDIN_SAMPLE); setOtherLoads((n) => n + 1); setImported(null); }}>
              Use sample
            </button>
          </div>
          <p className="m-0 text-sm text-muted">A pasted file stays in your browser. Nothing is saved yet.</p>
          {imported?.kind === "error" ? (
            <p role="alert" className="alert m-0">
              {imported.error === "unreadable-file" ? "That file could not be read." : importErrorMessage(imported.error)}
            </p>
          ) : null}
          {imported?.kind === "done" ? (
            <div role="status" className="grid grid-cols-[minmax(0,1fr)] gap-2">
              <p className="m-0 font-bold">
                Imported {imported.tokens} {imported.tokens === 1 ? "token" : "tokens"} in {imported.modes} {imported.modes === 1 ? "mode" : "modes"}.
                {imported.skipped.length + imported.more > 0 ? ` ${imported.skipped.length + imported.more} could not be imported.` : ""}
              </p>
              {imported.skipped.length > 0 ? (
                <details>
                  <summary>What was left out, and why</summary>
                  <ul>
                    {imported.skipped.map((entry, index) => (
                      <li key={index}>
                        {entry.name !== undefined ? <code>{entry.name}</code> : "A rule"}
                        {entry.mode !== undefined ? ` (${entry.mode})` : ""}: {skipReasonMessage(entry.reason)}
                      </li>
                    ))}
                    {imported.more > 0 ? <li>…and {imported.more} more.</li> : null}
                  </ul>
                </details>
              ) : null}
            </div>
          ) : null}
          {/* A Figma import clears the pasted-file message above, for the same reason the key clears the Figma one. */}
          <FigmaImport key={otherLoads} onLoad={(next) => { load(next); setImported(null); }} />
        </div>
      </section>

      {/* ---------- Editor + preview ---------- */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-8 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <section className={SECTION} aria-labelledby="dt-tokens">
          <h2 id="dt-tokens">Tokens</h2>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
            {set.modes.length > 1 ? (
              <fieldset className="min-w-0">
                <legend>Mode you are editing</legend>
                <div className="flex flex-col items-center gap-2 sm:flex-row sm:flex-wrap">
                  {set.modes.map((name) => (
                    <button key={name} type="button" className={name === mode ? "btn" : "btn-secondary"} aria-pressed={name === mode} onClick={() => setMode(name)}>
                      {name === mode ? "✓ " : ""}
                      {name}
                      {name === set.modes[0] ? " (base)" : ""}
                    </button>
                  ))}
                </div>
                <p className="mb-0 mt-2 text-sm text-muted">
                  A token with no value of its own in a mode uses the base mode&apos;s value. Typing a value makes an override for this mode only.
                </p>
              </fieldset>
            ) : null}
            <div className="flex flex-col items-center gap-3 sm:flex-row sm:flex-wrap">
              <label htmlFor="dt-filter" className="sr-only">
                Filter tokens by name
              </label>
              <input id="dt-filter" type="text" className="w-full min-w-0 sm:flex-1" placeholder="Filter tokens by name" value={filter} onChange={(event) => setFilter(event.target.value)} />
              <button type="button" className="btn-secondary" disabled={!edited} onClick={() => load(original)}>
                Reset edits
              </button>
            </div>
            <DesignTokenRows set={set} mode={mode} filter={filter} resetKey={loadId} onEdit={onEdit} />
          </div>
        </section>

        <section className={`${SECTION} xl:sticky xl:top-4 xl:self-start`} aria-labelledby="dt-preview">
          <h2 id="dt-preview">Preview</h2>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
            <fieldset className="min-w-0">
              <legend>Width</legend>
              <div className="flex flex-col items-center gap-2 sm:flex-row sm:flex-wrap">
                {(Object.keys(STAGE_WIDTHS) as StageWidth[]).map((name) => (
                  <button key={name} type="button" className={name === width ? "btn" : "btn-secondary"} aria-pressed={name === width} onClick={() => setWidth(name)}>
                    {name === width ? "✓ " : ""}
                    {name === "phone" ? "Phone (375px)" : name === "tablet" ? "Tablet (768px)" : "Full width"}
                  </button>
                ))}
              </div>
            </fieldset>
            <div className="max-h-[75vh] overflow-auto border border-line">
              <DesignStage vars={vars} width={width} />
            </div>
            <p className="m-0 text-sm text-muted">
              Roles with no token use a neutral default. The page&apos;s own texture or glass effects can slightly change how colours look here; the contrast
              numbers below use the exact token values.
            </p>
          </div>
        </section>
      </div>

      {/* ---------- Roles ---------- */}
      <section className={SECTION} aria-labelledby="dt-roles">
        <h2 id="dt-roles">Which token plays which part</h2>
        <p>
          The preview and the contrast table are drawn from {ROLES.length} parts. The tool guessed which token plays each one from its name; change any
          that are wrong.
        </p>
        <ul className="m-0 grid list-none gap-3 p-0 md:grid-cols-2">
          {ROLES.map((role) => {
            const row = roleRows.find((r) => r.role === role.id);
            const choices = set.tokens.filter((token) => token.type === role.kind);
            return (
              <li key={role.id} className="grid grid-cols-[minmax(0,1fr)] gap-1 border border-line bg-page p-3">
                <label htmlFor={`dt-role-${role.id}`}>{role.label}</label>
                <select id={`dt-role-${role.id}`} value={roleMap[role.id] ?? ""} onChange={(event) => setRole(role.id, event.target.value)}>
                  <option value="">(none: use a neutral default)</option>
                  {choices.map((token) => (
                    <option key={token.name} value={token.name}>
                      {token.name}
                    </option>
                  ))}
                </select>
                <p className="m-0 text-sm text-muted">
                  {row?.status === "mapped" ? row.value : row?.status === "unset" ? `No value in ${mode}: default used (${row.value})` : `Default used (${row?.value})`}
                </p>
              </li>
            );
          })}
        </ul>
      </section>

      {/* ---------- Contrast ---------- */}
      <section className={SECTION} aria-labelledby="dt-contrast">
        <h2 id="dt-contrast">Contrast in {mode}</h2>
        <p>
          The rules here are NotLinkedIn&apos;s own: nothing below 4.05:1, and small text needs 4.5:1. A border counts as a mark, not text.{" "}
          <strong>
            {summary.passing} pass, {summary.failing} fail, {summary.notChecked} not checked.
          </strong>
        </p>
        {/* Focusable, named scroll region: see the matching note in CostEstimator.tsx (WCAG 2.1.1). */}
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Contrast results table">
          {/* Explicit roles below: on a phone CONTRAST_STACK makes rows and cells `display: block`, which several browsers answer by dropping the table meaning (WCAG 1.3.1). */}
          <table role="table" className={`w-full border-collapse text-left ${CONTRAST_STACK}`}>
            <caption className="sr-only">Contrast of text and marks on their backgrounds, in the {mode} mode</caption>
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader" className="border-b border-line p-2">What</th>
                <th scope="col" role="columnheader" className="border-b border-line p-2">Colour</th>
                <th scope="col" role="columnheader" className="border-b border-line p-2">On</th>
                <th scope="col" role="columnheader" className="border-b border-line p-2">Ratio</th>
                <th scope="col" role="columnheader" className="border-b border-line p-2">Result</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {pairs.map((pair) => (
                <tr role="row" key={pair.id}>
                  <th scope="row" role="rowheader" className="border-b border-line p-2 font-normal">
                    {pair.label}
                  </th>
                  <td role="cell" data-label="Colour" className="border-b border-line p-2">
                    <Swatch value={pair.textValue} />
                  </td>
                  <td role="cell" data-label="On" className="border-b border-line p-2">
                    <Swatch value={pair.backgroundValue} />
                  </td>
                  <td role="cell" data-label="Ratio" className="border-b border-line p-2 font-mono">{pair.ratio === null ? "-" : `${pair.ratio.toFixed(2)}:1`}</td>
                  <td role="cell" data-label="Result" className="border-b border-line p-2 font-bold">
                    {pair.verdict !== null ? pair.verdict.label : <span className="font-normal text-muted">{PAIR_STATUS_TEXT[pair.status]}</span>}
                    {pair.verdict !== null && pair.size === "large" ? <span className="font-normal text-muted"> (as a mark)</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* ---------- Export ---------- */}
      <section className={SECTION} aria-labelledby="dt-export">
        <h2 id="dt-export">Export</h2>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
          <fieldset className="min-w-0">
            <legend>Format</legend>
            <div className="grid grid-cols-[minmax(0,1fr)] gap-1">
              {EXPORT_FORMATS.map((f) => (
                <label key={f.id} className="flex items-center justify-center gap-2 font-normal sm:justify-start">
                  <input type="radio" name="dt-format" checked={format === f.id} onChange={() => { setFormat(f.id); setExportStatus(""); }} />
                  {f.label}
                </label>
              ))}
              <label className="flex items-center justify-center gap-2 font-normal sm:justify-start">
                <input type="radio" name="dt-format" checked={format === "figma"} onChange={() => { setFormat("figma"); setExportStatus(""); }} />
                Figma variables (one file per mode)
              </label>
            </div>
          </fieldset>
          {figma !== null ? (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
              {/* Only shown with more than one mode: a one-mode set has one file and nothing to choose. */}
              {set.modes.length > 1 ? (
                <div className="grid grid-cols-1 gap-1 sm:max-w-xs">
                  <label htmlFor="dt-figma-mode">File for mode</label>
                  <select
                    id="dt-figma-mode"
                    value={figmaModeIndex}
                    onChange={(event) => { setFigmaModeIndex(Number(event.target.value)); setExportStatus(""); }}
                  >
                    {figma.files.map((f, index) => (
                      <option key={f.mode} value={index}>
                        {f.mode} ({f.filename})
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <p className="m-0">
                In Figma, open the Variables view and make a collection, then drag in{" "}
                {set.modes.length > 1 ? `all ${set.modes.length} files (one per mode, downloaded one at a time)` : "the file"}. Figma makes a mode for each file and
                names it after the file. To update a collection you already have, right-click a mode and choose Import mode. Each file has the same{" "}
                {figma.exported} {figma.exported === 1 ? "token" : "tokens"}; rem lengths are converted to px at 16px per rem, and font stacks keep their first
                font.
              </p>
              {figma.skipped.length > 0 ? (
                <details>
                  <summary>
                    {figma.skipped.length} {figma.skipped.length === 1 ? "token" : "tokens"} left out, and why
                  </summary>
                  <ul>
                    {figma.skipped.map((entry) => (
                      <li key={entry.token}>
                        <code>{entry.token}</code>: {figmaSkipMessage(entry.reason)}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </div>
          ) : null}
          <div className="flex flex-col items-center gap-3 sm:flex-row sm:flex-wrap">
            <button type="button" className="btn-secondary" onClick={copy}>
              Copy
            </button>
            {/* Phones (owner, Dec 18 2026): the button says only the file type ("Download .CSS"); the full file name made it too wide. From `sm` up it shows the whole name, and the name is always in the accessible label and the status line. */}
            {/* No aria-label: the button's own visible text is its name ("Download .CSS" on a phone, the whole file name from `sm` up). An aria-label that did not contain the visible words broke speech-control users, who say what they see (WCAG 2.5.3). The file name is also announced by the status line after the download. */}
            <button type="button" className="btn-secondary" onClick={download}>
              <span className="sm:hidden">Download {filename.slice(filename.lastIndexOf(".")).toUpperCase()}</span>
              <span className="hidden sm:inline">Download {filename}</span>
            </button>
            <span role="status" className="text-sm text-muted">
              {exportStatus}
            </span>
          </div>
          <label htmlFor="dt-export-text" className="sr-only">
            Exported text
          </label>
          <textarea id="dt-export-text" readOnly rows={14} className="w-full text-left font-mono text-sm" value={exportText} />
          <p className="m-0 text-sm text-muted">
            JSON keeps everything (mode names and order, every type, descriptions). CSS and Tailwind keep names, values and aliases; types are worked out again
            when you import them. The Figma files are for Figma&apos;s own variable import and can&apos;t be imported back here.
          </p>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-2 border-t border-line pt-4">
            <h3 className="m-0">PDF report</h3>
            <p className="m-0">
              Every token with its value in every mode (aliases and inherited values explained), which token plays which part, and the contrast of every pair
              in every mode, as a PDF to share or keep. It shows the set as it is now, including your edits.
            </p>
            <div className="flex flex-col items-center gap-3 sm:flex-row sm:flex-wrap">
              <button type="button" className="btn max-w-full max-sm:!h-auto max-sm:!whitespace-normal max-sm:py-3" onClick={downloadReport}>
                Download PDF report ({reportFilename(set.name)})
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

// A small colour sample with its value written next to it (the value is the signal, the swatch is decoration).
// `value` is always something the token gate accepted for a colour, so it is safe to use as a CSS background.
function Swatch({ value }: { value: string | null }) {
  if (value === null) return <span className="text-muted">-</span>;
  return (
    <span className="flex items-center justify-center gap-2 sm:justify-start">
      <span aria-hidden="true" className="inline-block h-6 w-6 shrink-0 border border-line" style={{ background: value }} />
      <code className="break-all text-sm">{value}</code>
    </span>
  );
}
