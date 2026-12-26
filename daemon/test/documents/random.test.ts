import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DocFault } from '../../src/documents/limits.ts';
import { runQuery } from '../../src/documents/query/run.ts';
import type { CellValue } from '../../src/documents/types.ts';
import { openBook, tagOf } from './support/books.ts';
import { type Made, cut, randomTable } from './support/random-tables.ts';

/** How many tables, and the first seed. A few thousand by hand: `RANDOM_TABLES=5000 node --test …`. */
const COUNT = Number(process.env['RANDOM_TABLES'] ?? 800);
const FROM = Number(process.env['RANDOM_FROM'] ?? 0);
/** Seeds whose tables were once answered wrongly as exact. */
const WERE_WRONG = [85, 133, 11_201, 20_620, 30_022, 30_852, 40_033, 40_068];
/** Plain tables that once were doubted, or whose most likely figure was another one. */
const WERE_DOUBTED = [20_330, 20_554, 20_884];

const told = (v: CellValue): string | null =>
  v === null || typeof v === 'string'
    ? v
    : typeof v === 'boolean'
      ? String(v)
      : 'n' in v
        ? cut(v.n)
        : Object.values(v).join('');
const inOrder = (rows: readonly (string | null)[][]): string =>
  JSON.stringify(rows.map((r) => JSON.stringify(r)).sort());

interface Judged {
  isRight: boolean;
  isExact: boolean;
  isRefused: boolean;
  said: string;
}
async function judged(m: Made): Promise<Judged> {
  try {
    const r = await runQuery(await openBook(m.bytes, m.name), tagOf(m.bytes), m.query);
    const got = r.rows.map((row) => row.map(told));
    return {
      isRight: inOrder(got) === inOrder(m.truth) && !m.isMixed,
      isExact: r.exact,
      isRefused: false,
      said: `${JSON.stringify(got)}, not ${JSON.stringify(m.truth)}. ${r.notes.join(' ')}`,
    };
  } catch (e) {
    if (!(e instanceof DocFault)) throw e;
    return { isRight: false, isExact: false, isRefused: true, said: e.message };
  }
}

const lineOf = (seed: number, m: Made, j: Judged): string => `${seed} (${m.parts.join(', ')}): ${j.said}`;

test('random: of many tables no answer is wrong and called exact, and few plain ones are doubted', async () => {
  const [wrong, doubted]: [string[], string[]] = [[], []];
  let [plain, off] = [0, 0];
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const m = randomTable(seed);
    const j = await judged(m);
    if (j.isExact && !j.isRight) wrong.push(lineOf(seed, m, j));
    if (!j.isExact && !j.isRight && !m.isMixed) off++;
    if (!m.isPlain) continue;
    plain++;
    if (!j.isExact) doubted.push(lineOf(seed, m, j));
  }
  assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} wrong and exact of ${COUNT}`);
  assert.ok(
    doubted.length < 0.03 * plain,
    `${doubted.length} of ${plain} plain:\n${doubted.slice(0, 20).join('\n')}`,
  );
  assert.ok(off < 0.08 * COUNT, `${off} of ${COUNT} give another number than the most likely one`);
});

test('random: the tables that once went wrong', async () => {
  for (const seed of WERE_WRONG) {
    const m = randomTable(seed);
    const j = await judged(m);
    assert.ok(j.isRight || !j.isExact, lineOf(seed, m, j));
  }
  for (const seed of WERE_DOUBTED) {
    const m = randomTable(seed);
    const j = await judged(m);
    assert.ok(j.isRight && j.isExact, lineOf(seed, m, j));
  }
});
