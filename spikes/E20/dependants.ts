// Does the patch miss a dependant? The library works out the workbook, one number is changed, and the library says which
// cells changed. Each of them has to be on the patch's list. Up to 60 cells of every corpus file that has formulas.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { apply as patch } from './patch.ts';

const work = process.env['E20_WORK']!;
const { Workbook } = await import(join(process.env['E20_PACKAGES']!, 'node_modules/formualizer/dist/index.js'));
const plan = JSON.parse(readFileSync(join(work, 'corpus-plan.json'), 'utf8')) as { file: string; many?: [string, string][] }[];
const letters = (n: number): string => (n === 0 ? '' : letters(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)));
const column = (s: string) => [...s].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const total = { files: 0, edits: 0, withDependants: 0, changed: 0, listed: 0, refused: 0, missed: [] as string[] };
const half = process.argv[2]; // `0` or `1`: half of the files, so that two halves run beside each other
for (const [i, { file, many }] of plan.entries()) {
  if (many === undefined || many.length === 0 || (half !== undefined && i % 2 !== Number(half))) continue;
  const bytes = readFileSync(join(work, 'corpus/f', file));
  let wb;
  try {
    wb = Workbook.openPreserving(bytes, { profile: 'workbook' });
    wb.evaluateAll();
  } catch {
    continue;
  }
  total.files++;
  for (const [sheet, ref] of many) {
    const [, c, r] = /^([A-Z]+)(\d+)$/.exec(ref)!;
    let list;
    try {
      list = new Set(patch(bytes, [{ sheet, ref, value: { n: '8641.5' } }]).derived);
    } catch {
      total.refused++;
      continue;
    }
    wb.applyPreservingEdits([[sheet, Number(r), column(c!), 8641.5]]);
    const delta = wb.evaluateAllWithDelta() as { changed: { sheet: string; startRow: number; startColumn: number; endRow: number; endColumn: number }[]; overflowSheets: string[] };
    if (delta.overflowSheets.length > 0) throw new Error('more changes than the report holds');
    let any = false;
    for (const a of delta.changed) {
      for (let row = a.startRow; row <= a.endRow; row++) {
        for (let col = a.startColumn; col <= a.endColumn; col++) {
          const at = `${a.sheet}!${letters(col)}${row}`;
          if (at === `${sheet}!${ref}`) continue;
          any = true;
          total.changed++;
          if (!list.has(at)) total.missed.push(`${file} ${sheet}!${ref} -> ${at}`);
        }
      }
    }
    total.edits++;
    if (any) total.withDependants++;
    total.listed += list.size;
    wb.revertPreservingCell(sheet, Number(r), column(c!));
    wb.evaluateAll();
  }
  wb.closePreserving();
  wb.free();
}
writeFileSync(join(work, `dependants-${half ?? 'all'}.json`), JSON.stringify(total, null, 1));
console.log(JSON.stringify({ ...total, missed: total.missed.length, first: total.missed.slice(0, 25) }, null, 1));
