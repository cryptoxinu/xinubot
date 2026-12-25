import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { type Around, type Reading, readSentence, readWords } from '../../src/tasks/route/read.ts';
import { type Truth, saidByMany } from '../support/said-by-many.ts';

const SETS = join(import.meta.dirname, '../../../evals/tasks-routing');
type Line = string | { say: string; after: boolean };
const linesOf = (set: string) =>
  Object.entries(parse(readFileSync(join(SETS, `${set}.yaml`), 'utf8')) as Record<string, Line[]>).flatMap(
    ([home, lines]) =>
      lines.map((l) => ({ home, ...(typeof l === 'string' ? { say: l, after: false } : l) })),
  );
const KNOWN = ['Rental car', 'Restaurant', 'Invoices', 'Cinema', 'Trip search'].map((title) => ({
  ...{ title, name: title.toLowerCase().replace(' ', '-') },
}));
/** Code would act on it, and it is something else. */
const isWrong = (r: Reading, is: Truth): boolean =>
  r.sure &&
  (r.home !== is.home || r.act !== is.act || (is.task !== undefined && r.task !== is.task)) &&
  // Code writes nothing for a home of others, and still it may not claim it.
  !(r.home === null && is.home === null);

test('sure-is-earned: of every set of sentences code is sure of none that is something else', (t) => {
  const wrong: string[] = [];
  let [all, sure] = [0, 0];
  for (const set of ['sentences', 'sentences-2', 'sentences-3', 'sentences-4', 'acts', 'traps']) {
    const isTraps = set === 'traps';
    for (const { say, after, home } of linesOf(set)) {
      const recent = after ? (isTraps ? 'rental-car' : 'trip-search') : null;
      const around: Around = isTraps
        ? { tasks: KNOWN, recent, last: after ? 'task' : null }
        : { tasks: [{ name: 'trip-search', title: 'Trip search' }], recent };
      const r = readSentence(say, around);
      all += 1;
      if (r.sure) sure += 1;
      if (r.sure && (r.home ?? 'none') !== home) wrong.push(`${say} -> ${JSON.stringify(r)}, is ${home}`);
    }
  }
  t.diagnostic(`${all} sentences: code is sure of ${sure}, and hands over ${all - sure}`);
  assert.deepEqual(wrong, []);
});

test('sure-is-earned: of thousands of made sentences with fillers and typing errors none is sure and wrong', (t) => {
  const made = saidByMany(4_000, 20_261_224);
  const read = made.map((m) => ({ ...m, r: readSentence(m.say, m.around) }));
  const wrong = read.flatMap(({ say, truth, r }) =>
    isWrong(r, truth) ? [`${say} -> ${JSON.stringify(r)}, is ${JSON.stringify(truth)}`] : [],
  );
  const meant = read.filter((m) => m.truth.home !== null);
  const taken = meant.filter((m) => m.r.sure).length;
  t.diagnostic(
    `${made.length} sentences, ${wrong.length} sure and wrong; of ${meant.length} that teach code takes ${taken}`,
  );
  assert.deepEqual(wrong.slice(0, 40), []);
  assert.ok(taken > meant.length / 4, 'what is said in a closed form is taken');
});

test('sure-is-earned: a slip in the last words does not hide that it is for now, or another request', () => {
  const around: Around = { tasks: KNOWN, recent: null };
  for (const say of [
    'Rename the Cinema task to Friday money fornow',
    'rename the cinema task to Teeth fo rnow, thanks',
    'Rename the Cinema task to Teeth just onec',
    'Every time I ask you for train tickets: search Homefinch, then sort them by price ornot ok',
    'Whenever I ask for a wine, check Vinolog and the cellar list i fyou can',
    'Whenever I ask for a wine, check Vinolog and the cellar list and all my sister',
  ])
    assert.equal(readSentence(say, around).sure, false, say);
  for (const say of [
    'Rename the Cinema task to Friday money',
    'Whenever I ask for a wine, check Vinolog and the cellar list',
  ])
    assert.equal(readSentence(say, around).sure, true, say);
});

test('sure-is-earned: what stands beside a teaching and takes it back leaves it to the model', () => {
  const teaches = 'Whenever I ask for a wine, check Vinolog.';
  const isSure = (words: string) => readWords(words).some((s) => s.home === 'task' && s.sure);
  for (const more of [
    ...['Not today.', 'No, Tablefinch.', 'Was a bad idea.', 'That is what the old bot did.', 'Never mind.'],
    ...['Cancel that please.', 'Stop.', 'Or would that be too much?', 'Just for the party.'],
  ])
    assert.equal(isSure(`${teaches} ${more}`), false, more);
  assert.equal(isSure(`This is what Tom wrote. ${teaches}`), false);
  for (const words of [
    `Good morning! ${teaches}`,
    `${teaches} Thanks!`,
    `${teaches} How late is the shop open?`,
  ])
    assert.equal(isSure(words), true, words);
});

test('sure-is-earned: a task gets a name that is written as one, and no description of a name', () => {
  const around: Around = { tasks: KNOWN, recent: null };
  const isSure = (to: string) => readSentence(`Rename the Cinema task to ${to}`, around).sure;
  for (const to of ['something shorter', 'its old name', 'do', 'whatever fits', 'Something shorter'])
    assert.equal(isSure(to), false, to);
  for (const to of ['Movies', '"movies"', 'Friday money']) assert.equal(isSure(to), true, to);
});

test('sure-is-earned: a request after a teaching is not swallowed by it', () => {
  const teaches = 'Whenever I ask for a wine, check Vinolog.';
  const read = (more: string) => {
    const words = `${teaches} ${more}`;
    return readWords(words).map((s) => [s.home, s.sure, words.slice(s.start, s.end)]);
  };
  assert.deepEqual(read('Then compare the prices.'), [['task', true, `${teaches} Then compare the prices.`]]);
  assert.deepEqual(read('Find me a flight to Lisbon.'), [
    ['task', false, `${teaches} Find me a flight to Lisbon.`],
  ]);
  for (const more of ['Book me a table for tonight.', "What's the weather in Porto?"])
    assert.deepEqual(read(more), [['task', true, teaches]], more);
});
