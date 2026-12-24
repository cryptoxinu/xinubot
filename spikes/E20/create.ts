// Q7: the same new workbook from each library: three sheets with typed cells, formats, a header that stays in view and
// one named table each. `create.py` reads the files back with the independent checker.
//
//   E20_PACKAGES=<folder> node create.ts <folder>
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const HEAD = ['Item', 'Code', 'Qty', 'Price', 'Share', 'Date', 'Done', 'Amount'];
/** Code keeps its leading zero, and the second one is text that looks like a formula. */
const ROWS = [
  ['Lamp', '007', 4, 19.5, 0.25, [2024, 2, 29], true],
  ['Chair & <desk>', '=1+1', 2, 80.1, 0.5, [2025, 12, 31], false],
] as const;
const SHEETS = ['Spring', 'Summer', 'Autumn'];
const FORMATS = ['', '', '0', '0.00', '0.0%', 'yyyy-mm-dd', '', '0.00'];
const packages = join(process.env['E20_PACKAGES']!, 'node_modules');
const folder = process.argv[2]!;

async function xlsxwriter(): Promise<Uint8Array> {
  const x = await import(join(packages, 'wasm-xlsxwriter/nodejs/wasm_xlsxwriter.js'));
  const book = new x.Workbook();
  const formats = FORMATS.map((f) => new x.Format().setNumFormat(f === '' ? 'General' : f));
  for (const name of SHEETS) {
    const sheet = book.addWorksheet();
    sheet.setName(name).setFreezePanes(1, 0);
    for (const [i, row] of ROWS.entries()) {
      const r = i + 1;
      sheet.writeString(r, 0, row[0]).writeString(r, 1, row[1]);
      for (const c of [2, 3, 4] as const) sheet.writeNumberWithFormat(r, c, row[c], formats[c]);
      sheet.writeDateWithFormat(r, 5, x.ExcelDateTime.fromYMD(...row[5]), formats[5]);
      sheet.writeBoolean(r, 6, row[6]);
      sheet.writeFormulaWithFormat(r, 7, new x.Formula(`=C${r + 1}*D${r + 1}`).setResult(String(row[2] * row[3])), formats[7]);
    }
    const table = new x.Table().setName(`Sales${name}`).setColumns(HEAD.map((h) => new x.TableColumn().setHeader(h)));
    sheet.addTable(0, 0, ROWS.length, HEAD.length - 1, table);
  }
  return book.saveToBufferSync();
}

async function hucre(): Promise<Uint8Array> {
  const { writeXlsx } = await import(join(packages, 'hucre/dist/xlsx.mjs'));
  return writeXlsx({
    sheets: SHEETS.map((name) => ({
      name,
      freezePane: { rows: 1 },
      rows: [
        HEAD,
        ...ROWS.map((row, i) =>
          [...row.slice(0, 5), new Date(Date.UTC(row[5][0], row[5][1] - 1, row[5][2])), row[6], undefined].map((value, c) => ({
            value: c === 7 ? null : value,
            ...(c === 7 ? { formula: `C${i + 2}*D${i + 2}`, formulaResult: row[2] * row[3] } : {}),
            ...(FORMATS[c] === '' ? {} : { style: { numFmt: FORMATS[c] } }),
          })),
        ),
      ],
      tables: [{ name: `Sales${name}`, range: 'A1:H3', columns: HEAD.map((h) => ({ name: h })) }],
    })),
  });
}

for (const [name, make] of Object.entries({ xlsxwriter, hucre })) writeFileSync(join(folder, `new-${name}.xlsx`), await make());
