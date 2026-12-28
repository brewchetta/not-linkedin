// A tiny Excel (.xlsx) writer, just big enough for the social media calendar's download: a few sheets of text, numbers
// and dates, with a bold frozen header row and set column widths.
//
// WHY HAND-WRITTEN. The same reason as pdf-doc.ts: the project keeps its dependencies to a handful, and a plain table needs
// very little of the format. An .xlsx file is a ZIP archive holding a few small XML files (the "Office Open XML" format,
// ECMA-376). A spreadsheet library would add hundreds of kilobytes and a new supply-chain risk for one button; writing the
// parts directly is about 200 lines, runs in the browser and in Node's test runner, and adds nothing to the bundle.
//
// WHAT IT WRITES
//   [Content_Types].xml          which XML part is which (Excel refuses a file without it)
//   _rels/.rels                  "the workbook is at xl/workbook.xml"
//   xl/workbook.xml              the list of sheets
//   xl/_rels/workbook.xml.rels   where each sheet and the styles live
//   xl/styles.xml                four cell styles: plain, bold header, date, wrapped text
//   xl/worksheets/sheetN.xml     one per sheet: column widths, a frozen first row, the cells
// The ZIP is "stored" (no compression). That keeps the writer tiny (no deflate code): the files are a little bigger, and
// a 90-day calendar is still only tens of kilobytes.
//
// SAFETY
//   - Every piece of text goes through `escapeXml`: `& < > " '` are escaped and characters XML 1.0 forbids (most control
//     characters, lone surrogate halves) are removed, so text can never break out of its element or corrupt the file.
//   - Text is written as an "inline string" cell (`t="inlineStr"`). Excel shows such a cell as text and never evaluates it,
//     so a caption that starts with "=" or "+" stays words: the "formula injection" problem of CSV files can't happen here.
//   - A cell longer than Excel's limit (32,767 characters) is cut, rather than writing a file Excel would call corrupt.
//
// Pure: no framework imports, no network, no clock (xlsx-writer.test.ts).

/** One cell: text, a number, a calendar date ("YYYY-MM-DD", shown as a real date Excel can sort and filter), or empty. */
export type XlsxCell = string | number | { date: string } | null;

export type XlsxColumn = {
  header: string;
  /** Width in Excel's units (roughly the number of "0" characters that fit). */
  width: number;
  /** Wrap long text onto several lines inside the cell (for captions). */
  wrap?: boolean;
};

export type XlsxSheet = { name: string; columns: readonly XlsxColumn[]; rows: readonly (readonly XlsxCell[])[] };

/** The file type to give the browser's download (a Blob of this type opens in Excel, Numbers, LibreOffice, Google Sheets). */
export const XLSX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Excel's own limit on characters in one cell. */
export const MAX_CELL_CHARS = 32_767;

// ---------- 1. CRC-32 (the checksum every ZIP entry carries) ----------

// The standard CRC-32 (the one ZIP, PNG and gzip use): polynomial 0xEDB88320, reflected. A table of 256 values is built
// once, then each byte costs one lookup.
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// ---------- 2. A "stored" ZIP archive ----------

export type ZipEntry = { name: string; data: Uint8Array };

// A fixed timestamp for every entry: 1 January 1980, 00:00 (the earliest date a ZIP can hold). The file then has no clock
// in it, so the same calendar always gives the same bytes, and the download never records when it was made.
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1; // year 1980 + 0, month 1, day 1 = 33

/** Packs the entries into a ZIP archive without compression ("stored", method 0). Names must be plain ASCII paths. */
export function zipStored(entries: readonly ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const crc = crc32(entry.data);
    const size = entry.data.length;

    // Local file header (30 bytes + name), then the data itself. All numbers are little-endian.
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); // signature "PK\3\4"
    lv.setUint16(4, 20, true); // version needed to extract: 2.0
    lv.setUint16(6, 0, true); // flags
    lv.setUint16(8, 0, true); // method 0 = stored
    lv.setUint16(10, DOS_TIME, true);
    lv.setUint16(12, DOS_DATE, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true); // compressed size (= size, nothing is compressed)
    lv.setUint32(22, size, true); // uncompressed size
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true); // no extra field
    local.set(name, 30);
    locals.push(local, entry.data);

    // The matching central directory record (46 bytes + name), which says where the local header starts.
    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true); // signature "PK\1\2"
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0, true); // flags
    cv.setUint16(10, 0, true); // method
    cv.setUint16(12, DOS_TIME, true);
    cv.setUint16(14, DOS_DATE, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, name.length, true);
    // 30: extra length, 32: comment length, 34: disk number, 36: internal attributes, 38: external attributes (all 0)
    cv.setUint32(42, offset, true); // where this entry's local header starts
    central.set(name, 46);
    centrals.push(central);

    offset += local.length + size;
  }

  const centralSize = centrals.reduce((sum, c) => sum + c.length, 0);
  // End of central directory record (22 bytes): how many entries, and where the directory is.
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); // signature "PK\5\6"
  ev.setUint16(8, entries.length, true); // entries on this disk
  ev.setUint16(10, entries.length, true); // entries in total
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true); // the directory starts right after the last entry's data

  const parts = [...locals, ...centrals, end];
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// ---------- 3. Text, dates and cell addresses ----------

// Characters XML 1.0 does not allow at all (everything below space except tab, line feed and carriage return; and the two
// "non-characters" U+FFFE and U+FFFF). Lone surrogate halves are dropped separately below.
const XML_FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** Text made safe to put between XML tags or inside an attribute's quotes. */
export function escapeXml(text: string): string {
  return text
    .replace(XML_FORBIDDEN, "")
    .replace(LONE_SURROGATE, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** The column letters for a 0-based index: 0 -> A, 25 -> Z, 26 -> AA, 701 -> ZZ, 702 -> AAA. */
export function columnLetters(index: number): string {
  let n = index + 1;
  let letters = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/** Excel stores a date as a number of days: 1 is 1 January 1900, and (because of a famous old Lotus bug Excel copied) the
 *  count is easiest from 30 December 1899. Returns null for anything that isn't a real "YYYY-MM-DD" date. */
export function excelDateSerial(date: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const ms = Date.UTC(y, m - 1, d);
  const check = new Date(ms);
  // Date.UTC quietly rolls 31 February over into March; a real date must come back unchanged.
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
  return Math.round((ms - Date.UTC(1899, 11, 30)) / 86_400_000);
}

// Sheet names: Excel allows at most 31 characters and none of  \ / ? * [ ] :  and refuses an empty name or two sheets with
// the same name. Ours are fixed strings, but the writer makes any name safe rather than produce a file Excel won't open.
export function safeSheetName(name: string, taken: ReadonlySet<string>): string {
  const base = Array.from(name.replace(/[\\/?*[\]:]/g, " ").trim()).slice(0, 31).join("") || "Sheet";
  let candidate = base;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) {
    const suffix = ` (${n})`;
    candidate = Array.from(base).slice(0, 31 - suffix.length).join("") + suffix;
  }
  return candidate;
}

// ---------- 4. The XML parts ----------

const MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// The cell styles, by their position in styles.xml's <cellXfs> list.
export const STYLE = { plain: 0, header: 1, date: 2, wrap: 3 } as const;

// Style 2 uses our own number format 164 ("yyyy-mm-dd": the first number free for custom formats), so a date reads the same
// in every locale. Style 3 wraps text and aligns it to the top, so a long caption stays readable in its cell.
const STYLES_XML =
  XML_HEAD +
  `<styleSheet xmlns="${MAIN_NS}">` +
  '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  // Excel requires these two fills first, even when nothing is filled.
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="4">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"><alignment vertical="top"/></xf>' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>' +
  "</cellXfs>" +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  "</styleSheet>";

// One cell's XML, or "" for an empty cell (an absent cell is simply empty in Excel).
function cellXml(ref: string, cell: XlsxCell, wrap: boolean): string {
  if (cell === null) return "";
  if (typeof cell === "number") {
    // NaN and Infinity have no spelling in a spreadsheet: leave the cell empty rather than write a broken number.
    return Number.isFinite(cell) ? `<c r="${ref}"><v>${cell}</v></c>` : "";
  }
  if (typeof cell === "object") {
    const serial = excelDateSerial(cell.date);
    return serial === null ? "" : `<c r="${ref}" s="${STYLE.date}"><v>${serial}</v></c>`;
  }
  const text = Array.from(cell).slice(0, MAX_CELL_CHARS).join("");
  if (text === "") return "";
  const style = wrap ? ` s="${STYLE.wrap}"` : "";
  // xml:space="preserve" keeps leading and trailing spaces and line breaks exactly as written.
  return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
}

/** One worksheet's XML: the frozen header row (bold), the column widths, then one <row> per data row. */
export function sheetXml(sheet: XlsxSheet): string {
  const cols = sheet.columns
    .map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.max(1, Math.min(255, c.width))}" customWidth="1"/>`)
    .join("");
  const header =
    '<row r="1">' +
    sheet.columns.map((c, i) => `<c r="${columnLetters(i)}1" t="inlineStr" s="${STYLE.header}"><is><t>${escapeXml(c.header)}</t></is></c>`).join("") +
    "</row>";
  const body = sheet.rows
    .map((row, r) => {
      const n = r + 2; // row 1 is the header
      const cells = row.map((cell, i) => cellXml(`${columnLetters(i)}${n}`, cell, sheet.columns[i]?.wrap === true)).join("");
      return `<row r="${n}">${cells}</row>`;
    })
    .join("");
  return (
    XML_HEAD +
    `<worksheet xmlns="${MAIN_NS}" xmlns:r="${REL_NS}">` +
    // The header row stays in view while scrolling ("freeze top row").
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="15"/>' +
    (cols ? `<cols>${cols}</cols>` : "") +
    `<sheetData>${header}${body}</sheetData>` +
    "</worksheet>"
  );
}

/** The whole workbook as the bytes of an .xlsx file. At least one sheet is required (Excel refuses an empty workbook). */
export function buildXlsx(sheets: readonly XlsxSheet[]): Uint8Array {
  if (sheets.length === 0) throw new Error("an .xlsx file needs at least one sheet");
  const taken = new Set<string>();
  const names = sheets.map((s) => {
    const name = safeSheetName(s.name, taken);
    taken.add(name.toLowerCase());
    return name;
  });

  const contentTypes =
    XML_HEAD +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    sheets
      .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
      .join("") +
    "</Types>";

  const rootRels =
    XML_HEAD +
    `<Relationships xmlns="${PKG_REL_NS}">` +
    `<Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/>` +
    "</Relationships>";

  const workbook =
    XML_HEAD +
    `<workbook xmlns="${MAIN_NS}" xmlns:r="${REL_NS}"><sheets>` +
    names.map((name, i) => `<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") +
    "</sheets></workbook>";

  // Sheets are rId1..rIdN; the styles part comes after them.
  const workbookRels =
    XML_HEAD +
    `<Relationships xmlns="${PKG_REL_NS}">` +
    sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL_NS}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("") +
    `<Relationship Id="rId${sheets.length + 1}" Type="${REL_NS}/styles" Target="styles.xml"/>` +
    "</Relationships>";

  const encoder = new TextEncoder();
  const entries: ZipEntry[] = [
    { name: "[Content_Types].xml", data: encoder.encode(contentTypes) },
    { name: "_rels/.rels", data: encoder.encode(rootRels) },
    { name: "xl/workbook.xml", data: encoder.encode(workbook) },
    { name: "xl/_rels/workbook.xml.rels", data: encoder.encode(workbookRels) },
    { name: "xl/styles.xml", data: encoder.encode(STYLES_XML) },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: encoder.encode(sheetXml(s)) })),
  ];
  return zipStored(entries);
}
