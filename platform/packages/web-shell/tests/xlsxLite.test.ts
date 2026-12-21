import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  autoMapColumns,
  excelSerialToIsoDate,
  parseSpreadsheetFile,
  parseXlsxBuffer,
  serializeMappedRowsToJsonl,
} from "../src/utils/xlsxLite.js";

function buildMinimalZip(
  files: Array<{ name: string; content: string | Uint8Array; method?: 0 | 8; flags?: number; fakeUncompressed?: number }>,
): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const raw = typeof f.content === "string" ? enc.encode(f.content) : f.content;
    const method = f.method ?? 0;
    const comp = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;
    const flags = f.flags ?? 0;
    const uncompSize = f.fakeUncompressed ?? raw.byteLength;

    const lfh = new Uint8Array(30 + nameBytes.byteLength);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, comp.byteLength, true);
    lv.setUint32(22, uncompSize, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lfh.set(nameBytes, 30);

    const cd = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, comp.byteLength, true);
    cv.setUint32(24, uncompSize, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);

    localParts.push(lfh, comp);
    cdParts.push(cd);
    offset += lfh.byteLength + comp.byteLength;
  }

  const cdSize = cdParts.reduce((a, b) => a + b.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + cdSize + 22;
  const out = new Uint8Array(total);
  let p = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, p);
    p += part.byteLength;
  }
  return out;
}

describe("xlsxLite zero-dependency spreadsheet parser", () => {
  it("parses stored and deflated .xlsx workbooks with sharedStrings, inlineStr, booleans, skipped cells, and dates", async () => {
    const xlsx = buildMinimalZip([
      {
        name: "xl/workbook.xml",
        method: 8,
        content: `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Assay" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        method: 0,
        content: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      },
      {
        name: "xl/sharedStrings.xml",
        method: 8,
        content: `<?xml version="1.0"?><sst><si><t>Sample ID</t></si><si><t>Conc</t></si><si><t>Passed</t></si><si><t>Run Date</t></si><si><t>S-01</t></si></sst>`,
      },
      {
        name: "xl/styles.xml",
        method: 0,
        content: `<?xml version="1.0"?><styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        method: 8,
        content: `<?xml version="1.0"?><worksheet><sheetData>
          <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>
          <row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2"><v>42.5</v></c><c r="C2" t="b"><v>1</v></c><c r="D2" s="1"><v>45658</v></c></row>
          <row r="3"><c r="A3" t="inlineStr"><is><t>S-02</t></is></c><c r="C3" t="b"><v>0</v></c></row>
        </sheetData></worksheet>`,
      },
    ]);

    const wb = await parseXlsxBuffer(xlsx, "assay.xlsx");
    expect(wb.kind).toBe("xlsx");
    expect(wb.sheets).toHaveLength(1);
    const sheet = wb.sheets[0]!;
    expect(sheet.name).toBe("Assay");
    expect(sheet.headers).toEqual(["Sample ID", "Conc", "Passed", "Run Date"]);
    expect(sheet.rows).toEqual([
      { "Sample ID": "S-01", Conc: "42.5", Passed: "true", "Run Date": excelSerialToIsoDate(45658) },
      { "Sample ID": "S-02", Conc: "", Passed: "false", "Run Date": "" },
    ]);
    expect(excelSerialToIsoDate(45658)).toBe("2025-01-01");
  });

  it("rejects encrypted entries, path traversal, and oversized zip bombs fail-closed", async () => {
    const encrypted = buildMinimalZip([{ name: "xl/workbook.xml", content: "<workbook/>", flags: 0x0001 }]);
    await expect(parseXlsxBuffer(encrypted)).rejects.toThrow(/Encrypted/i);

    const traversal = buildMinimalZip([{ name: "../evil.xml", content: "<x/>" }]);
    await expect(parseXlsxBuffer(traversal)).rejects.toThrow(/Unsafe archive entry path/i);

    const declaredBomb = buildMinimalZip([
      { name: "xl/workbook.xml", content: "x", fakeUncompressed: 32 * 1024 * 1024 },
    ]);
    await expect(parseXlsxBuffer(declaredBomb)).rejects.toThrow(/16 MB/i);

    await expect(parseXlsxBuffer(new Uint8Array([1, 2, 3]))).rejects.toThrow(/too small/i);
  });

  it("parses CSV/TSV files, auto-maps headers, and serializes typed JSONL with performed_at", async () => {
    const tsvFile = new File(["Sample\tConc (ng/uL)\tDate\nA1\t12.5\t1854-04-04\n"], "run.tsv", {
      type: "text/tab-separated-values",
    });
    const wb = await parseSpreadsheetFile(tsvFile);
    expect(wb.kind).toBe("tsv");
    const mapping = autoMapColumns(wb.sheets[0]!.headers, [
      { key: "data.sample_id", label: "Sample ID", aliases: ["sample"] },
      { key: "data.conc_ng_ul", label: "Concentration", aliases: ["conc"] },
      { key: "performed_at", label: "Event Date", aliases: ["date", "performed_at"] },
    ]);
    expect(mapping).toEqual({
      Sample: "data.sample_id",
      "Conc (ng/uL)": "data.conc_ng_ul",
      Date: "performed_at",
    });
    const jsonl = serializeMappedRowsToJsonl(wb.sheets[0]!.rows, mapping, {
      sample_id: "airalogy.core/string",
      conc_ng_ul: "airalogy.core/decimal",
    });
    expect(JSON.parse(jsonl)).toEqual({
      data: { sample_id: "A1", conc_ng_ul: 12.5 },
      steps: {},
      checks: {},
      capture_mode: "batch_import",
      performed_at: "1854-04-04",
    });
  });
});
