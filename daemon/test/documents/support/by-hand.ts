// The files for the check by hand of E20: each workbook as it was and as the daemon changes it.
//
//   node by-hand.ts <folder> [<file.xlsx> <sheet> <cell> <number>]
//
// With no more than the folder: the fixtures of the spike, one edit each. With a file: one cell of that file.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { sha256 } from '../../../src/tools/files/hash.ts';
import type { SetCells } from '../../../src/documents/edits.ts';
import { carryOut } from '../../../src/documents/work.ts';
import { files } from '../../fixtures/workbooks/edits.ts';
import { TODAY } from './books.ts';

/** Writes and checks an edit by the two steps that the daemon takes. */
async function edited(name: string, old: Buffer, changes: SetCells[]): Promise<Buffer> {
  const change = { op: 'cells', changes, formulasAsText: false } as const;
  const input = { name, tag: sha256(old) };
  const { made, stated } = await carryOut(
    { files: { input }, today: TODAY, work: { is: 'write', change } },
    () => old,
  );
  if (made === undefined || stated === undefined) throw new Error(`${name}: nothing was made`);
  const next = { name, tag: sha256(made) };
  await carryOut({ files: { input, next }, today: TODAY, work: { is: 'check', change }, stated }, (which) =>
    which === 'next' ? made : old,
  );
  return made;
}

const [folder, file, sheet, ref, n] = process.argv.slice(2);
if (folder === undefined) throw new Error('name a folder');
const [was, now] = [join(folder, '1 before'), join(folder, '2 after')];
for (const f of [was, now]) mkdirSync(f, { recursive: true });
if (file === undefined) {
  for (const { file: name, bytes, cases } of files(false))
    for (const c of cases.filter((x) => x.refuse === undefined && ['feature', 'fixed'].includes(x.group))) {
      const changes = c.changes.map(({ sheet, ref, value }): SetCells => ({
        op: 'set',
        sheet,
        cells: [{ ref, value }],
      }));
      writeFileSync(join(was, name), bytes);
      const kind = extname(name);
      writeFileSync(
        join(now, `${basename(name, kind)} (${c.edit})${kind}`),
        await edited(name, bytes, changes),
      );
    }
} else if (sheet !== undefined && ref !== undefined && n !== undefined) {
  const old = readFileSync(file);
  writeFileSync(join(was, basename(file)), old);
  const next = await edited(basename(file), old, [{ op: 'set', sheet, cells: [{ ref, value: { n } }] }]);
  writeFileSync(join(now, basename(file)), next);
} else throw new Error('give a file, its sheet, a cell and a number');
