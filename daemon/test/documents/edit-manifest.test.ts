import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OneCell } from '../../src/documents/edits.ts';
import { partOfBook } from '../../src/documents/edit-book.ts';
import { DocFault, LIMITS } from '../../src/documents/limits.ts';
import { Package } from '../../src/documents/package.ts';
import { type Patched, patchWorkbook } from '../../src/documents/patch/workbook.ts';
import { packageSide, verifyBook } from '../../src/documents/verify.ts';
import { oneSheet } from '../fixtures/workbooks/book.ts';
import { files } from '../fixtures/workbooks/edits.ts';
import { writeZip } from '../fixtures/workbooks/zip.ts';
import { openBook } from './support/books.ts';

const all = [...files(false)];
const of = (name: string) => all.find((f) => f.file === name) ?? assert.fail(name);
const patch = (bytes: Buffer, cells: readonly OneCell[]): Patched =>
  patchWorkbook(bytes, cells, { formulasAsText: false });

async function partsOf(bytes: Buffer): Promise<Map<string, Buffer>> {
  const p = await Package.open(bytes);
  const out = new Map<string, Buffer>();
  for (const name of p.names) out.set(name, Buffer.concat(await Array.fromAsync(p.stream(name))));
  return out;
}
async function verified(old: Buffer, made: Patched, cells: readonly OneCell[], bytes = made.bytes) {
  const [a, b] = [await Package.open(old), await Package.open(bytes)];
  return verifyBook({
    ...{ old: await openBook(old), next: await openBook(bytes), main: partOfBook(a), cells },
    ...{
      sides: { old: packageSide(a), next: packageSide(b) },
      manifest: made.manifest,
      derived: made.derived,
    },
  });
}

test('manifest.bytes: nothing differs outside the manifest, and every dependant loses its old value and no other', async () => {
  let count = 0;
  for (const { file, bytes, cases } of all)
    for (const c of cases.filter((x) => x.refuse === undefined)) {
      count++;
      const label = `${file}: ${c.edit}`;
      const made = patch(bytes, c.changes);
      const [was, now] = [await partsOf(bytes), await partsOf(made.bytes)];
      assert.deepEqual([...now.keys()], [...was.keys()], `${label}: the parts and their order`);
      for (const [name, old] of was) {
        const next = now.get(name) ?? assert.fail(name);
        let [a, b] = [0, 0];
        for (const s of made.manifest.filter((m) => m.part === name)) {
          assert.ok(old.subarray(a, s.was[0]).equals(next.subarray(b, s.now[0])), `${label}: ${name}`);
          [a, b] = [s.was[1], s.now[1]];
        }
        assert.ok(old.subarray(a).equals(next.subarray(b)), `${label}: ${name}`);
      }
      assert.deepEqual(
        made.derived.map((d) => `${d.sheet}!${d.ref}`).sort(),
        Object.keys(c.derived).sort(),
        `${label}: what hangs on it`,
      );
      const flags = made.manifest.filter((m) => m.kind === 'calc_flag').length;
      assert.equal(flags, made.derived.length > 0 ? 1 : 0, `${label}: the flag`);
      const { diff, counts } = await verified(bytes, made, c.changes);
      assert.deepEqual(counts, { cells: c.changes.length, derived: made.derived.length }, label);
      assert.equal(diff.length, counts.cells + counts.derived, label);
    }
  assert.ok(count >= 40, `${count} edits`);
});

test('manifest.moment: midnight and a time without seconds are what was asked for, and one minute off is not', async () => {
  const day = (v: number): { v: number; z: string } => ({ v, z: 'yyyy-mm-dd hh:mm' });
  const old = oneSheet([
    ['Item', 'Start'],
    ['Tea', day(46086.5)],
    ['Bread', day(46087.25)],
  ]);
  const at = (datetime: string): OneCell[] => [{ sheet: 'Data', ref: 'B2', value: { datetime } }];
  for (const asked of ['2026-03-05T00:00', '2026-03-05T00:00:00', '2026-03-05T13:20', '2026-03-05T13:20:10'])
    await verified(old, patch(old, at(asked)), at(asked));
  await assert.rejects(
    verified(old, patch(old, at('2026-03-05T13:21')), at('2026-03-05T13:20')),
    /does not read back/,
  );
});
test('manifest.moment: a day or a time that there is not is refused, and the check takes it for none', async () => {
  const old = oneSheet([
    ['Item', 'Start'],
    ['Tea', { v: 46086.5, z: 'yyyy-mm-dd hh:mm' }],
    ['Bread', { v: 46087.25, z: 'yyyy-mm-dd hh:mm' }],
  ]);
  const at = (value: OneCell['value']): OneCell[] => [{ sheet: 'Data', ref: 'B2', value }];
  for (const value of [
    ...[{ date: '2027-02-29' }, { datetime: '2027-01-05T24:00' }, { datetime: '2027-02-29T10:00' }],
  ])
    assert.throws(() => patch(old, at(value)), /there is no such day or time/, JSON.stringify(value));
  const leap = at({ date: '2028-02-29' });
  await verified(old, patch(old, leap), leap);
  const march = patch(old, at({ date: '2027-03-01' }));
  await assert.rejects(verified(old, march, at({ date: '2027-02-29' })), /does not read back/);
});
test('manifest.bytes: a chart and a pivot table that show the old number are named, and no other', () => {
  const told = (name: string, edit: string): string[] => {
    const { bytes, cases } = of(name);
    return patch(bytes, cases.find((c) => c.edit === edit)?.changes ?? []).notUpdated;
  };
  assert.deepEqual(told('chart.xlsx', 'number'), ['the chart on "Data"']);
  assert.deepEqual(told('chart.xlsx', 'text'), ['the chart on "Data"']);
  assert.deepEqual(told('pivot.xlsx', 'number'), ['the pivot table "PivotTable1" on "Pivot"']);
  assert.deepEqual(told('names.xlsx', 'number'), []);
});

test('manifest.bytes: a writer that does more than it says is caught', async () => {
  const { bytes, cases } = of('formats.xlsx');
  const cells = cases[0]?.changes ?? [];
  const made = patch(bytes, cells);
  const change = async (part: string, from: string | RegExp, to: string): Promise<Buffer> => {
    const parts = await partsOf(made.bytes);
    const text = (parts.get(part) ?? assert.fail(part)).toString('utf8');
    assert.notEqual(text.replace(from, to), text, `${part} holds it`);
    parts.set(part, Buffer.from(text.replace(from, to)));
    return writeZip([...parts]);
  };
  const sheet = 'xl/worksheets/sheet1.xml';
  const faults: [string, Buffer, RegExp][] = [
    [
      'a dropped rule for colours',
      await change(sheet, /<conditionalFormatting[^]*?<\/conditionalFormatting>/, ''),
      /sheet1\.xml differs/,
    ],
    [
      'a changed shared text',
      await change('xl/sharedStrings.xml', 'Lamp', 'Lump'),
      /sharedStrings\.xml differs/,
    ],
    ['a changed style', await change('xl/styles.xml', 'yyyy', 'yy'), /styles\.xml differs/],
    ['a neighbour', await change(sheet, '<c r="B4"><v>1</v>', '<c r="B4"><v>2</v>'), /sheet1\.xml differs/],
  ];
  for (const [what, spoilt, words] of faults)
    await assert.rejects(verified(bytes, made, cells, spoilt), words, what);

  // The same bytes with a manifest that hides something, and a value that nobody asked for.
  const lie = (o: Partial<Patched>): Promise<unknown> => verified(bytes, { ...made, ...o }, cells);
  await assert.rejects(lie({ derived: made.derived.slice(1) }), /D3 differs, and nobody asked/);
  await assert.rejects(lie({ manifest: made.manifest.slice(1) }), /differs/);
  await assert.rejects(
    verified(bytes, made, [{ sheet: 'Data', ref: 'B3', value: { n: '7.6' } }]),
    /B3 does not read back/,
  );
  // A dependant that the writer has forgotten, with a manifest that says so in good faith.
  const other = of('chart.xlsx');
  const old = await partsOf(other.bytes);
  const text = (old.get(sheet) ?? assert.fail()).toString('latin1');
  const at = text.indexOf('<c r="B3"><v>2</v></c>');
  const now = '<c r="B3"><v>7.5</v></c>';
  old.set(sheet, Buffer.from(text.replace('<c r="B3"><v>2</v></c>', now), 'latin1'));
  const forgot: Patched = {
    ...{ bytes: writeZip([...old]), derived: [], notUpdated: [], asText: [], sends: [], notes: [] },
    ...{ emptied: [], takenOut: [], isUnsure: false },
    manifest: [{ part: sheet, was: [at, at + 22], now: [at, at + now.length], kind: 'cell' }],
  };
  await assert.rejects(verified(other.bytes, forgot, cells), /would show a sum that is old/);
});

test('manifest.refuse: what only the app can do is refused with a reason, and nothing is made', () => {
  let count = 0;
  for (const { file, bytes, cases } of all)
    for (const c of cases.filter((x) => x.refuse !== undefined)) {
      count++;
      assert.throws(
        () => patch(bytes, c.changes),
        (e) =>
          e instanceof DocFault &&
          e.code === (c.refuse === 'signed package' ? 'conflict' : 'needs_app') &&
          e.message.length > 20,
        `${file}: ${c.refuse}`,
      );
    }
  assert.ok(count >= 18, `${count} refusals`);
  const wide = writeZip([['a.xml', 'x']], { claims: () => LIMITS.editBytes + 1 });
  assert.throws(() => patch(wide, []), /too large to be changed/);
});
