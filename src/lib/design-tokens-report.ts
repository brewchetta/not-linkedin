// The PDF REPORT of the design tools: everything about the design system on paper, for sharing or archiving.
//
// WHAT IT CONTAINS (all from the set the person is editing, in EVERY mode, not just the one on screen):
//   1. Tokens: for each type, each token's name, type, description and its value in every mode. A value says whether it
//      is the mode's own, inherited from the base mode or unset, and shows an alias as `{other}` followed by the value
//      it resolves to. Colour values get a small colour sample beside the text (the text is the signal, the sample is
//      decoration).
//   2. Roles: which token plays each part of the preview, with its value in every mode.
//   3. Contrast: for every mode, each pair's colours, ratio and verdict in words, and the pass/fail summary.
//
// It is plain code on top of `pdf-doc.ts`: lay out a table, start a new page when a row would not fit, repeat the
// header row on each page, and write "Page n of N" on every page at the end. The set goes through the token gate
// first, exactly like the exporters: a set that did not pass is refused, not drawn.
//
// Text in a PDF is Latin-1 only (see pdf-doc.ts), so a letter outside Western European alphabets prints as "?".
//
// Pure: no framework imports, no network, no clock (the date, if any, is passed in; design-tokens-report.test.ts).
import { compositeOver, parseColor } from "./color-contrast.ts";
import { PAIR_STATUS_TEXT, contrastRows, previewRoles, ROLES, summarize, type RoleMap } from "./design-roles.ts";
import { aliasTarget, parseTokenSet, resolveValue, type Token, type TokenSet } from "./design-tokens.ts";
import { groupTokens, valueSource } from "./design-tokens-edit.ts";
import { fileSlug } from "./design-tokens-export.ts";
import { PdfDocument, wrapText, type PdfColor, type PdfFont } from "./pdf-doc.ts";

// ---------- 1. Page geometry and styles ----------

const MARGIN = 40;
const FOOTER_HEIGHT = 24; // room kept at the bottom for "Page n of N"
const LINE = 11; // line height of table text, in points
const CELL_PAD = 4;
const SWATCH = 9;
const SWATCH_GAP = 5;

const BLACK: PdfColor = [0, 0, 0];
const GREY: PdfColor = [0.35, 0.35, 0.35]; // about 7:1 on white: secondary text stays readable on paper
const RULE: PdfColor = [0.7, 0.7, 0.7];

// One drawn line of a table cell.
type CellLine = { text: string; font: PdfFont; size: number; color: PdfColor };
// A table cell: its lines, and an optional colour sample drawn before the first line.
type Cell = { lines: CellLine[]; swatch?: PdfColor };
type Column = { title: string; width: number };

const label = (text: string, color: PdfColor = BLACK): CellLine => ({ text, font: "helvetica", size: 8.5, color });
const bold = (text: string): CellLine => ({ text, font: "helvetica-bold", size: 8.5, color: BLACK });
const code = (text: string, color: PdfColor = BLACK): CellLine => ({ text, font: "courier", size: 8, color });

// A value in a colour the tool can read, as the RGB of its sample (a see-through colour is laid over white, the
// paper). Anything else (a size, a font, `oklch(...)`) has no sample.
function swatchOf(value: string | undefined): PdfColor | undefined {
  if (value === undefined) return undefined;
  const color = parseColor(value);
  if (color === null) return undefined;
  const solid = compositeOver(color, { r: 255, g: 255, b: 255, a: 1 });
  return [solid.r / 255, solid.g / 255, solid.b / 255];
}

// Wraps text to a cell's inner width into lines of one style.
function wrapped(text: string, style: Omit<CellLine, "text">, width: number): CellLine[] {
  return wrapText(text, style.font, style.size, width).map((line) => ({ ...style, text: line }));
}

// ---------- 2. A small table engine ----------

class Layout {
  readonly doc = new PdfDocument();
  private y = MARGIN;

  constructor() {
    this.doc.addPage();
  }

  private get bottom(): number {
    return this.doc.height - MARGIN - FOOTER_HEIGHT;
  }

  private newPage(): void {
    this.doc.addPage();
    this.y = MARGIN;
  }

  /** Makes sure `height` more points fit on this page, starting a new one if not. Returns true if it did. */
  ensure(height: number): boolean {
    if (this.y + height <= this.bottom) return false;
    this.newPage();
    return true;
  }

  gap(points: number): void {
    this.y += points;
  }

  heading(text: string, size: number): void {
    this.ensure(size + 24); // a heading never sits alone at the bottom: keep room for a few rows after it
    this.doc.text(MARGIN, this.y + size, text, { font: "helvetica-bold", size });
    this.y += size + 8;
  }

  paragraph(lines: string[], color: PdfColor = GREY): void {
    for (const line of lines) {
      this.ensure(LINE);
      this.doc.text(MARGIN, this.y + 8, line, { font: "helvetica", size: 9, color });
      this.y += LINE + 1;
    }
  }

  // The cell width available for text once padding (and a colour sample, if any) are taken out.
  static inner(column: Column, hasSwatch: boolean): number {
    return column.width - 2 * CELL_PAD - (hasSwatch ? SWATCH + SWATCH_GAP : 0);
  }

  table(columns: Column[], rows: Cell[][]): void {
    const heightOf = (cells: Cell[]) => Math.max(...cells.map((cell) => cell.lines.length)) * LINE + 2 * CELL_PAD;
    const drawHeader = () => {
      const height = LINE + 2 * CELL_PAD;
      let x = MARGIN;
      for (const column of columns) {
        this.doc.text(x + CELL_PAD, this.y + CELL_PAD + 8, column.title, { font: "helvetica-bold", size: 8.5 });
        x += column.width;
      }
      this.y += height;
      this.doc.hline(MARGIN, MARGIN + columns.reduce((sum, c) => sum + c.width, 0), this.y, { lineWidth: 1 });
    };

    // Keep the column titles with at least the first row: never a header alone at the bottom of a page.
    this.ensure(heightOf(rows[0]) + LINE + 2 * CELL_PAD + 8);
    drawHeader();
    for (const cells of rows) {
      const height = heightOf(cells);
      // A row never splits across pages. On a fresh page the column titles are written again.
      if (this.ensure(height)) drawHeader();
      let x = MARGIN;
      cells.forEach((cell, i) => {
        let textX = x + CELL_PAD;
        if (cell.swatch) {
          this.doc.rect(textX, this.y + CELL_PAD, SWATCH, SWATCH, { fill: cell.swatch, stroke: GREY, lineWidth: 0.5 });
          textX += SWATCH + SWATCH_GAP;
        }
        cell.lines.forEach((line, n) => {
          this.doc.text(textX, this.y + CELL_PAD + 8 + n * LINE, line.text, { font: line.font, size: line.size, color: line.color });
        });
        x += columns[i].width;
      });
      this.y += height;
      this.doc.hline(MARGIN, MARGIN + columns.reduce((sum, c) => sum + c.width, 0), this.y, { color: RULE, lineWidth: 0.4 });
    }
    this.gap(14);
  }

  /** Writes "title · Page n of N" at the bottom of every page. Call once, when everything else is drawn. */
  footers(title: string): void {
    const total = this.doc.pageCount;
    for (let page = 0; page < total; page++) {
      this.doc.setPage(page);
      this.doc.text(MARGIN, this.doc.height - MARGIN + 6, `${title} - design tokens report`, { font: "helvetica", size: 8, color: GREY });
      const text = `Page ${page + 1} of ${total}`;
      this.doc.text(this.doc.width - MARGIN - 60, this.doc.height - MARGIN + 6, text, { font: "helvetica", size: 8, color: GREY });
    }
  }
}

// ---------- 3. The sections ----------

const BODY_WIDTH = (): number => 841.89 - 2 * MARGIN;
const NAME_WIDTH = 190;

// Columns for "a name, then one column per mode", sharing the remaining width evenly.
function modeColumns(first: string, modes: readonly string[], firstWidth = NAME_WIDTH, extra: Column[] = []): Column[] {
  const used = firstWidth + extra.reduce((sum, c) => sum + c.width, 0);
  const each = (BODY_WIDTH() - used) / modes.length;
  return [{ title: first, width: firstWidth }, ...extra, ...modes.map((mode, i) => ({ title: `${mode}${i === 0 ? " (base)" : ""}`, width: each }))];
}

// What a token shows in one mode.
function valueCell(set: TokenSet, token: Token, mode: string, width: number): Cell {
  const source = valueSource(token, set, mode);
  if (source === "unset") return { lines: [label("(no value)", GREY)] };
  const resolved = resolveValue(set, token.name, mode);
  const swatch = token.type === "color" ? swatchOf(resolved) : undefined;
  const inner = Layout.inner({ title: "", width }, swatch !== undefined);
  // What is written for this token in this mode: its own value, or (inherited) the base mode's. An alias is shown as
  // the alias, then the value it gives here, so the reader sees both what it points at and what it means.
  const written = source === "own" ? token.values[mode] : token.values[set.modes[0]];
  const lines: CellLine[] = [];
  if (source === "inherited") lines.push(label("(inherited)", GREY));
  if (aliasTarget(written) !== null) {
    lines.push(...wrapped(written, { font: "courier", size: 8, color: BLACK }, inner));
    lines.push(...wrapped(`= ${resolved ?? "(no value)"}`, { font: "courier", size: 8, color: GREY }, inner));
  } else {
    // (For a literal, what is written IS the value: its own, or the base mode's that it inherits.)
    lines.push(...wrapped(written, { font: "courier", size: 8, color: BLACK }, inner));
  }
  return { lines, ...(swatch !== undefined && { swatch }) };
}

function tokenSection(layout: Layout, set: TokenSet): void {
  layout.heading("Tokens", 14);
  const columns = modeColumns("Token", set.modes);
  for (const group of groupTokens(set)) {
    layout.heading(`${group.label} (${group.tokens.length})`, 11);
    const rows = group.tokens.map((token): Cell[] => {
      const name: CellLine[] = [
        ...wrapped(token.name, { font: "helvetica-bold", size: 8.5, color: BLACK }, Layout.inner(columns[0], false)),
        label(token.type, GREY),
        ...(token.description !== undefined ? wrapped(token.description, { font: "helvetica", size: 8.5, color: GREY }, Layout.inner(columns[0], false)) : []),
      ];
      return [{ lines: name }, ...set.modes.map((mode, i) => valueCell(set, token, mode, columns[i + 1].width))];
    });
    layout.table(columns, rows);
  }
}

function roleSection(layout: Layout, set: TokenSet, roleMap: RoleMap): void {
  layout.heading("Which token plays which part", 14);
  layout.paragraph([
    "The preview and the contrast tables are drawn from these parts. A part with no token, or whose token has no value in a mode,",
    "uses a neutral default there (shown as \"default: ...\").",
  ]);
  layout.gap(6);
  const columns = modeColumns("Part", set.modes, 170, [{ title: "Token", width: 120 }]);
  const perMode = set.modes.map((mode) => previewRoles(set, mode, roleMap));
  const rows = ROLES.map((role, index): Cell[] => {
    const token = perMode[0][index].token;
    return [
      { lines: [bold(role.label), label(role.id, GREY)] },
      { lines: token === null ? [label("(none)", GREY)] : wrapped(token, { font: "courier", size: 8, color: BLACK }, Layout.inner(columns[1], false)) },
      ...set.modes.map((mode, m): Cell => {
        const row = perMode[m][index];
        const inner = Layout.inner(columns[2 + m], role.kind === "color");
        const swatch = role.kind === "color" ? swatchOf(row.value) : undefined;
        const text = row.status === "mapped" ? row.value : `default: ${row.value}`;
        const lines: CellLine[] = [];
        if (row.status === "unset") lines.push(label("(no value in this mode)", GREY));
        lines.push(...wrapped(text, { font: "courier", size: 8, color: row.status === "mapped" ? BLACK : GREY }, inner));
        return { lines, ...(swatch !== undefined && { swatch }) };
      }),
    ];
  });
  layout.table(columns, rows);
}

function contrastSection(layout: Layout, set: TokenSet, roleMap: RoleMap): void {
  layout.heading("Contrast", 14);
  layout.paragraph([
    "NotLinkedIn's rules: nothing below 4.05:1, small text needs 4.5:1, and a border counts as a mark, not text.",
    "Pairs with no token, no value in the mode, or a colour this tool cannot measure are not checked.",
  ]);
  layout.gap(6);
  const columns: Column[] = [
    { title: "What", width: 250 },
    { title: "Colour", width: 150 },
    { title: "On", width: 150 },
    { title: "Ratio", width: 60 },
    { title: "Result", width: BODY_WIDTH() - 610 },
  ];
  for (const mode of set.modes) {
    const rows = contrastRows(set, mode, roleMap);
    const summary = summarize(rows);
    layout.heading(`${mode}: ${summary.passing} pass, ${summary.failing} fail, ${summary.notChecked} not checked`, 11);
    layout.table(
      columns,
      rows.map((row): Cell[] => {
        const side = (value: string | null, column: Column): Cell => {
          const swatch = swatchOf(value ?? undefined);
          const inner = Layout.inner(column, swatch !== undefined);
          return value === null ? { lines: [label("-", GREY)] } : { lines: wrapped(value, { font: "courier", size: 8, color: BLACK }, inner), ...(swatch !== undefined && { swatch }) };
        };
        const result =
          row.verdict !== null
            ? [bold(row.verdict.label + (row.size === "large" ? " (as a mark)" : ""))]
            : wrapped(PAIR_STATUS_TEXT[row.status], { font: "helvetica", size: 8.5, color: GREY }, Layout.inner(columns[4], false));
        return [
          { lines: wrapped(row.label, { font: "helvetica", size: 8.5, color: BLACK }, Layout.inner(columns[0], false)) },
          side(row.textValue, columns[1]),
          side(row.backgroundValue, columns[2]),
          { lines: [code(row.ratio === null ? "-" : `${row.ratio.toFixed(2)}:1`)] },
          { lines: result },
        ];
      }),
    );
  }
}

// ---------- 4. Entry points ----------

/**
  The report as PDF bytes. `set` is refused (RangeError) unless it passes the token gate; `roleMap` is cleaned by the
  role code; `date` (like "2026-12-17") is shown under the title only when it has exactly that shape.
*/
export function buildTokenReport(input: { set: TokenSet; roleMap: RoleMap; date?: string }): Uint8Array {
  const parsed = parseTokenSet(input.set);
  if (!parsed.ok) throw new RangeError(`not a valid token set (${parsed.error}): refusing to write a report of it`);
  const set = parsed.set;

  const layout = new Layout();
  layout.doc.text(MARGIN, MARGIN + 20, set.name, { font: "helvetica-bold", size: 24 });
  const stamp = input.date !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? ` - ${input.date}` : "";
  layout.gap(34);
  layout.paragraph(
    [
      `Design tokens report${stamp}`,
      `${set.tokens.length} ${set.tokens.length === 1 ? "token" : "tokens"} in ${set.modes.length} ${set.modes.length === 1 ? "mode" : "modes"}: ${set.modes.join(", ")} (the first is the base).`,
      "Each mode column shows the token's value in that mode. (inherited) means the mode has no value of its own and uses the base mode's;",
      "(no value) means the token is not set there. An alias shows the token it points at, then the value that gives.",
    ],
    BLACK,
  );
  layout.gap(10);

  tokenSection(layout, set);
  roleSection(layout, set, input.roleMap);
  contrastSection(layout, set, input.roleMap);
  layout.footers(set.name);
  return layout.doc.toBytes({ title: `${set.name} - design tokens report` });
}

/** A safe file name for the report: the set's name in kebab-case plus `-report.pdf`. */
export function reportFilename(setName: string): string {
  return `${fileSlug(setName)}-report.pdf`;
}
