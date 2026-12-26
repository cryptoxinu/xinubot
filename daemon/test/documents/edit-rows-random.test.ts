import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Content } from '../fixtures/workbooks/book.ts';
import { letter, makeBook } from '../fixtures/workbooks/book.ts';
import { openBook } from './support/books.ts';
import { added, n } from './support/rows.ts';

/** The same numbers on every machine. */
function numbers(seed: number): (most: number) => number {
  let a = seed;
  return (most) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % most;
  };
}

/** Works a workbook out from its formulas alone: sums, products and places, which is all that this test writes. */
async function workedOut(bytes: Buffer): Promise<(sheet: string, ref: string) => number> {
  const book = await openBook(bytes);
  const grids = new Map(
    (await Promise.all(['Data', 'Far'].map((s) => book.sheet(s)))).map((s) => [s?.grid.name, s?.grid]),
  );
  const at = (sheet: string, row: number, column: number, depth = 0): number => {
    assert.ok(depth < 50, 'no formula hangs on itself');
    const grid = grids.get(sheet) ?? assert.fail(sheet);
    const cell = grid.find(row, column);
    const formula = grid.formulas.get(cell);
    if (formula === undefined) return Number(grid.digits(cell) ?? 0);
    const place = (all: string): [string, number, number][] => {
      const m = /^(?:(\w+)!)?\$?([A-Z])\$?(\d+)(?::\$?([A-Z])\$?(\d+))?$/.exec(all) ?? assert.fail(all);
      const [, on = sheet, a = '', top, b = a, bottom = top] = m;
      const out: [string, number, number][] = [];
      for (let r = Number(top); r <= Number(bottom); r++)
        for (let c = a.charCodeAt(0) - 64; c <= b.charCodeAt(0) - 64; c++) out.push([on, r, c]);
      return out;
    };
    const sum = (cells: [string, number, number][]): number =>
      cells.reduce((all, [s, r, c]) => all + at(s, r, c, depth + 1), 0);
    return formula
      .split('+')
      .map((term) =>
        term
          .split('*')
          .map((x) => sum(place(/^SUM\((.*)\)$/.exec(x)?.[1] ?? x)))
          .reduce((p, q) => p * q, 1),
      )
      .reduce((p, q) => p + q, 0);
  };
  return (sheet, ref) => at(sheet, Number(ref.slice(1)), ref.charCodeAt(0) - 64);
}

test('rows.random: whatever stands around the table, each formula gives what it gave, and with the new rows where it reads the whole table', async () => {
  let moved = 0;
  for (let seed = 1; seed <= 120; seed++) {
    const next = numbers(seed);
    const [from, size, gap, count] = [1 + next(4), 2 + next(6), next(7), 1 + next(4)];
    const [first, last] = [from + 1, from + size];
    const qty = Array.from({ length: size }, () => 1 + next(9));
    const price = Array.from({ length: size }, () => 1 + next(9));
    const rows: Content[][] = [['Item', 'Qty', 'Price', 'Value']];
    qty.forEach((q, i) => {
      const row = first + i;
      rows.push([`item ${i} of ${seed}`, q, price[i] ?? 0, { v: q * (price[i] ?? 0), f: `B${row}*C${row}` }]);
    });
    const start = last + 1 + gap;
    const news = Array.from({ length: count }, (_, i) => ({ q: 1 + next(9), p: 1 + next(9), i }));
    const more: Record<string, number> = {
      B: news.reduce((a, x) => a + x.q, 0),
      C: news.reduce((a, x) => a + x.p, 0),
      D: news.reduce((a, x) => a + x.q * x.p, 0),
    };
    /** What a formula adds up, and by how much that grows. `below`: the rows under the table that hold something already. */
    const piece = (sheet: 'Data' | 'Far', below: number): { text: string; grows: number } => {
      const on = sheet === 'Far' ? 'Data!' : '';
      const column = 'BCD'[next(3)] ?? 'B';
      const row = first + next(size - 1);
      const fast = next(2) === 1 ? '$' : '';
      const kinds = [
        () => ({
          text: `SUM(${on}${fast}${column}${fast}${first}:${fast}${column}${fast}${last})`,
          grows: more[column] ?? 0,
        }),
        () => ({ text: `${on}${fast}${column}${fast}${row}`, grows: 0 }),
        () => ({ text: `SUM(${on}${column}${first}:${column}${row})`, grows: 0 }),
        () => ({ text: `${on}${fast}B${fast}${start + next(below)}`, grows: 0 }),
      ];
      return (kinds[next(below > 0 ? 4 : 3)] ?? assert.fail('a kind'))();
    };
    const grows = new Map<string, number>();
    const formula = (sheet: 'Data' | 'Far', below: number, ref: string): Content => {
      const all = Array.from({ length: 1 + next(3) }, () => piece(sheet, below));
      grows.set(
        `${sheet}!${ref}`,
        all.reduce((a, x) => a + x.grows, 0),
      );
      return { v: 0, f: all.map((x) => x.text).join('+') };
    };
    for (let i = 0; i < gap; i++) rows.push([]);
    const under = 1 + next(4);
    // The cells in column B are plain numbers, so that nothing hangs on itself.
    for (let i = 0; i < under; i++)
      rows.push([`note ${i}`, 100 + next(50), null, formula('Data', i, `D${start + i}`)]);
    const far = Array.from({ length: 3 }, (_, r) =>
      ['A', 'B'].map((c) => formula('Far', under, `${c}${r + 1}`)),
    );
    const old = makeBook({
      sheets: [
        { name: 'Data', from, rows },
        { name: 'Far', rows: far },
      ],
    });

    const label = `seed ${seed}`;
    const was = await workedOut(old);
    const table = { sheet: 'Data', range: `A${from}:D${last}`, headerRows: 1 };
    const x = await added(
      old,
      table,
      news.map(({ q, p, i }) => ({ Item: `new ${i}`, Qty: n(q), Price: n(p) })),
    ).catch((e: unknown) => {
      throw new Error(label, { cause: e });
    });
    const now = await workedOut(x.bytes);
    const isMoved = gap < count + 1;
    if (isMoved) moved++;
    for (const [place, by] of grows) {
      const [sheet = '', ref = ''] = place.split('!');
      const row = Number(ref.slice(1)) + (sheet === 'Data' && isMoved ? count : 0);
      assert.equal(now(sheet, `${ref[0]}${row}`), was(sheet, ref) + by, `${label}: ${place}`);
    }
    for (const { q, p, i } of news) assert.equal(now('Data', `${letter(4)}${last + 1 + i}`), q * p, label);
  }
  assert.ok(moved > 30 && moved < 110, `${moved} of them had no room`);
});
