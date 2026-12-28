// Tests for src/lib/xlsx-writer.ts: the checksum, the ZIP container, text escaping, dates and the workbook's XML parts.
//
// Expected values are worked out by hand or are published reference values (the CRC-32 "check" value), never produced by
// the code under test. The ZIP is read back with a small, separate reader written here from the ZIP specification, so a
// mistake in the writer can't be "agreed with" by the same mistake in the test.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_CELL_CHARS,
  STYLE,
  XLSX_MIME_TYPE,
  buildXlsx,
  columnLetters,
  crc32,
  escapeXml,
  excelDateSerial,
  safeSheetName,
  sheetXml,
  zipStored,
} from "./xlsx-writer.ts";

const ascii = (text: string) => new TextEncoder().encode(text);
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

// A minimal ZIP reader, from the specification: find the end record, walk the central directory, and for each entry read
// the local header and the stored bytes. It checks every signature it meets and that the stored CRC matches the data.
function readZip(zip: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const endAt = zip.length - 22; // we write no archive comment, so the end record is the last 22 bytes
  assert.equal(view.getUint32(endAt, true), 0x06054b50, "end of central directory signature");
  const count = view.getUint16(endAt + 10, true);
  let at = view.getUint32(endAt + 16, true);
  const files = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    assert.equal(view.getUint32(at, true), 0x02014b50, "central directory signature");
    assert.equal(view.getUint16(at + 10, true), 0, "stored, not compressed");
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const localAt = view.getUint32(at + 42, true);
    const name = text(zip.subarray(at + 46, at + 46 + nameLength));
    assert.equal(view.getUint32(localAt, true), 0x04034b50, `local header signature for ${name}`);
    const localNameLength = view.getUint16(localAt + 26, true);
    const extra = view.getUint16(localAt + 28, true);
    const dataAt = localAt + 30 + localNameLength + extra;
    const data = zip.subarray(dataAt, dataAt + size);
    assert.equal(crc32(data), crc, `crc of ${name}`);
    files.set(name, data);
    at += 46 + nameLength;
  }
  return files;
}

describe("crc32", () => {
  it("matches the published CRC-32 check value and other known values", () => {
    // "123456789" -> 0xCBF43926 is the standard check value every CRC-32 implementation is tested against.
    assert.equal(crc32(ascii("123456789")), 0xcbf43926);
    assert.equal(crc32(new Uint8Array(0)), 0);
    assert.equal(crc32(ascii("a")), 0xe8b7be43);
  });
});

describe("zipStored", () => {
  it("writes the exact header bytes for one small entry", () => {
    const zip = zipStored([{ name: "a.txt", data: ascii("hi") }]);
    // 30 + 5 (local header + name) + 2 (data) + 46 + 5 (central record + name) + 22 (end record) = 110 bytes.
    assert.equal(zip.length, 110);
    const v = new DataView(zip.buffer);
    assert.deepEqual(Array.from(zip.subarray(0, 4)), [0x50, 0x4b, 0x03, 0x04], "starts with PK\\3\\4");
    assert.equal(v.getUint16(8, true), 0, "method 0 (stored)");
    assert.equal(v.getUint16(12, true), 33, "date field = 1 January 1980 (month 1 << 5 | day 1)");
    assert.equal(v.getUint32(18, true), 2, "compressed size");
    assert.equal(v.getUint32(22, true), 2, "uncompressed size");
    assert.equal(v.getUint16(26, true), 5, "name length");
    assert.equal(text(zip.subarray(30, 35)), "a.txt");
    assert.equal(text(zip.subarray(35, 37)), "hi");
    // The central directory starts right after the data, at byte 37, and is 51 bytes long.
    assert.equal(v.getUint32(37, true), 0x02014b50);
    assert.equal(v.getUint32(37 + 42, true), 0, "points back at the local header at byte 0");
    assert.equal(v.getUint32(110 - 22, true), 0x06054b50);
    assert.equal(v.getUint16(110 - 22 + 10, true), 1, "one entry");
    assert.equal(v.getUint32(110 - 22 + 12, true), 51, "central directory size");
    assert.equal(v.getUint32(110 - 22 + 16, true), 37, "central directory offset");
  });

  it("round-trips several entries through an independent reader, offsets and checksums included", () => {
    const zip = zipStored([
      { name: "one.txt", data: ascii("first") },
      { name: "dir/two.txt", data: ascii("second file") },
      { name: "empty", data: new Uint8Array(0) },
    ]);
    const files = readZip(zip);
    assert.deepEqual([...files.keys()], ["one.txt", "dir/two.txt", "empty"]);
    assert.equal(text(files.get("dir/two.txt")!), "second file");
    assert.equal(files.get("empty")!.length, 0);
  });

  it("is deterministic: no clock in the file", () => {
    const entries = [{ name: "x", data: ascii("same") }];
    assert.deepEqual(zipStored(entries), zipStored(entries));
  });
});

describe("escapeXml", () => {
  it("escapes the five XML special characters", () => {
    assert.equal(escapeXml(`<a href="x">Tom & Jerry's</a>`), "&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&apos;s&lt;/a&gt;");
  });
  it("removes characters XML forbids but keeps tab, line feed and carriage return", () => {
    assert.equal(escapeXml("a\u0000b\u0008c\u000bd\u001fe￿"), "abcde");
    assert.equal(escapeXml("a\tb\nc\rd"), "a\tb\nc\rd");
  });
  it("drops a lone surrogate half but keeps a real emoji (a complete pair)", () => {
    assert.equal(escapeXml("x\ud83dy"), "xy");
    assert.equal(escapeXml("x\ude00y"), "xy");
    assert.equal(escapeXml("x😀y"), "x😀y");
  });
});

describe("columnLetters", () => {
  it("counts like Excel's column headers", () => {
    assert.equal(columnLetters(0), "A");
    assert.equal(columnLetters(25), "Z");
    assert.equal(columnLetters(26), "AA");
    assert.equal(columnLetters(51), "AZ");
    assert.equal(columnLetters(52), "BA");
    assert.equal(columnLetters(701), "ZZ");
    assert.equal(columnLetters(702), "AAA");
  });
});

describe("excelDateSerial", () => {
  it("gives Excel's day numbers for known dates", () => {
    // 1900-01-01 shows as serial 2 when counted from 1899-12-30 (Excel calls it 1 only because of its fake 29 Feb 1900;
    // every date from 1 March 1900 on agrees with this count).
    assert.equal(excelDateSerial("1900-03-01"), 61);
    assert.equal(excelDateSerial("2000-01-01"), 36526);
    // 2000-01-01 + 27 years of 365 days + 7 leap days (2000, 04, 08, 12, 16, 20, 24) = 36526 + 9862.
    assert.equal(excelDateSerial("2027-01-01"), 46388);
    assert.equal(excelDateSerial("2027-03-31"), 46477);
  });
  it("refuses anything that isn't a real YYYY-MM-DD date", () => {
    for (const bad of ["2027-02-29", "2027-13-01", "2027-00-10", "2027-1-1", "27-01-01", "2027-01-01T00:00", ""]) {
      assert.equal(excelDateSerial(bad), null, bad);
    }
    assert.equal(excelDateSerial("2028-02-29"), 46812, "a real leap day passes");
  });
});

describe("safeSheetName", () => {
  it("keeps a good name as it is", () => {
    assert.equal(safeSheetName("Buyer's journey", new Set()), "Buyer's journey");
  });
  it("replaces forbidden characters, cuts to 31 characters and never returns an empty name", () => {
    assert.equal(safeSheetName("a/b\\c?d*e[f]g:h", new Set()), "a b c d e f g h");
    assert.equal(safeSheetName("x".repeat(32), new Set()), "x".repeat(31));
    assert.equal(safeSheetName("x".repeat(31), new Set()), "x".repeat(31));
    assert.equal(safeSheetName(" :: ", new Set()), "Sheet");
  });
  it("makes a duplicate unique, ignoring case, and still fits 31 characters", () => {
    assert.equal(safeSheetName("Calendar", new Set(["calendar"])), "Calendar (2)");
    assert.equal(safeSheetName("Calendar", new Set(["calendar", "calendar (2)"])), "Calendar (3)");
    assert.equal(safeSheetName("y".repeat(31), new Set(["y".repeat(31)])), "y".repeat(27) + " (2)");
  });
});

describe("sheetXml", () => {
  const sheet = {
    name: "S",
    columns: [
      { header: "Date", width: 12 },
      { header: "Count", width: 8 },
      { header: "Caption", width: 60, wrap: true },
    ],
    rows: [
      [{ date: "2027-01-01" }, 3, "=HYPERLINK(\"x\") & more"],
      [null, Number.NaN, ""],
      [{ date: "not a date" }, Infinity, "plain"],
    ],
  };
  const xml = sheetXml(sheet);

  it("writes a bold, frozen header row and the column widths", () => {
    assert.ok(xml.includes('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'));
    assert.ok(xml.includes(`<c r="A1" t="inlineStr" s="${STYLE.header}"><is><t>Date</t></is></c>`));
    assert.ok(xml.includes('<col min="3" max="3" width="60" customWidth="1"/>'));
  });
  it("writes a date as a styled serial number and a number as a value", () => {
    assert.ok(xml.includes(`<c r="A2" s="${STYLE.date}"><v>46388</v></c>`));
    assert.ok(xml.includes('<c r="B2"><v>3</v></c>'));
  });
  it("writes text as an escaped inline string (never a formula), wrapped where the column asks", () => {
    assert.ok(xml.includes(`<c r="C2" t="inlineStr" s="${STYLE.wrap}"><is><t xml:space="preserve">=HYPERLINK(&quot;x&quot;) &amp; more</t></is></c>`));
    assert.ok(!xml.includes("<f>"), "no formula element anywhere");
  });
  it("leaves empty, non-finite and invalid-date cells out", () => {
    assert.ok(xml.includes('<row r="3"></row>'));
    assert.ok(xml.includes('<row r="4"><c r="C4" t="inlineStr" s="3"><is><t xml:space="preserve">plain</t></is></c></row>'));
  });
  it("cuts a cell at Excel's 32,767-character limit", () => {
    const long = sheetXml({ name: "L", columns: [{ header: "T", width: 10 }], rows: [["a".repeat(MAX_CELL_CHARS + 5)]] });
    assert.ok(long.includes(`>${"a".repeat(MAX_CELL_CHARS)}</t>`));
    assert.ok(!long.includes("a".repeat(MAX_CELL_CHARS + 1)));
  });
  it("keeps column widths inside Excel's 1 to 255 range", () => {
    const xml2 = sheetXml({ name: "W", columns: [{ header: "a", width: 0 }, { header: "b", width: 999 }], rows: [] });
    assert.ok(xml2.includes('<col min="1" max="1" width="1" customWidth="1"/>'));
    assert.ok(xml2.includes('<col min="2" max="2" width="255" customWidth="1"/>'));
  });
});

describe("buildXlsx", () => {
  it("packs every required part, with matching content types and relationships", () => {
    const files = readZip(
      buildXlsx([
        { name: "Calendar", columns: [{ header: "A", width: 10 }], rows: [["x"]] },
        { name: "Calendar", columns: [{ header: "B", width: 10 }], rows: [] },
      ]),
    );
    assert.deepEqual([...files.keys()], [
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/workbook.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/worksheets/sheet1.xml",
      "xl/worksheets/sheet2.xml",
    ]);
    const types = text(files.get("[Content_Types].xml")!);
    assert.ok(types.includes('PartName="/xl/worksheets/sheet2.xml"'));
    assert.ok(types.includes('PartName="/xl/styles.xml"'));
    const workbook = text(files.get("xl/workbook.xml")!);
    // The duplicate name was made unique (Excel refuses two sheets with one name).
    assert.ok(workbook.includes('<sheet name="Calendar" sheetId="1" r:id="rId1"/>'));
    assert.ok(workbook.includes('<sheet name="Calendar (2)" sheetId="2" r:id="rId2"/>'));
    const rels = text(files.get("xl/_rels/workbook.xml.rels")!);
    assert.ok(rels.includes('Id="rId3"') && rels.includes('Target="styles.xml"'), "styles come after the two sheets");
    assert.ok(text(files.get("_rels/.rels")!).includes('Target="xl/workbook.xml"'));
    assert.ok(text(files.get("xl/styles.xml")!).includes('formatCode="yyyy-mm-dd"'));
  });
  it("refuses an empty workbook (Excel won't open one)", () => {
    assert.throws(() => buildXlsx([]), /at least one sheet/);
  });
  it("names the Excel file type for the download", () => {
    assert.equal(XLSX_MIME_TYPE, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  });
});
