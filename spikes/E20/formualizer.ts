// Candidate 1: Formualizer's preserving path. The package is found through E20_PACKAGES, never through the workspace.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Edit, Value } from '../../daemon/test/fixtures/workbooks/edits.ts';

const column = (letters: string) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const plain = (v: Value) => (v !== null && typeof v === 'object' ? Number(v.n) : v);

/** `complete` asks for a refusal when a function is not known; `raised` lifts its limits to those of L45 rule 2. */
export async function apply(
  bytes: Buffer,
  changes: readonly Edit[],
  options: { complete: boolean; raised: boolean },
): Promise<{ bytes: Uint8Array; report: unknown }> {
  const { Workbook } = await import(join(process.env['E20_PACKAGES']!, 'node_modules/formualizer/dist/index.js'));
  const mb = 1024 * 1024;
  const wb = Workbook.openPreserving(bytes, {
    profile: 'workbook',
    requireComplete: options.complete,
    ...(options.raised ? { limits: { maxInputBytes: 100 * mb, maxExpandedBytes: 400 * mb, maxWorksheetBytes: 400 * mb, maxOutputBytes: 100 * mb, maxFormulaCells: 1_000_000 } } : {}),
  });
  try {
    wb.applyPreservingEdits(
      changes.map((c) => {
        const [, letters, row] = /^([A-Z]+)(\d+)$/.exec(c.ref)!;
        const value = plain(c.value);
        if (typeof value === 'string' && value.startsWith('=')) return { sheet: c.sheet, row: Number(row), column: column(letters!), formula: value };
        return [c.sheet, Number(row), column(letters!), value];
      }),
    );
    wb.evaluateAll();
    const { bytes: out, ...report } = wb.toPreservedXlsxBytes();
    return { bytes: out, report };
  } finally {
    wb.closePreserving();
    wb.free();
  }
}

if (import.meta.main) {
  const [input, output, changes, mode] = process.argv.slice(2);
  try {
    const result = await apply(readFileSync(input!), JSON.parse(changes!) as Edit[], {
      complete: mode !== 'partial',
      raised: true,
    });
    writeFileSync(output!, result.bytes, { flag: 'wx' });
    console.log(JSON.stringify({ ok: true }));
  } catch (error) {
    console.log(JSON.stringify({ ok: false, why: String((error as Error).message ?? error).slice(0, 300) }));
  }
}
