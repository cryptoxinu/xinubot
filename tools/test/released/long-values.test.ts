import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import { scanTree } from '../../src/leaks.ts';
import { longValuesIn } from '../../src/released/long-values.ts';
import { scratchDir, scratchRepo } from '../helpers.ts';
import { packed } from './kept.ts';

/** One of ours. From its 17th letter on it looks like an account of a chat service. */
const OURS = '"run":"run_01M8QS0A1V5ZNES8T0J7VJ5WHS"';
const THEIRS = `"to":"${['C', '02ABCDEFG'].join('')}"`;
/** A page of a long value holds so much of it, and so much stands in the cell when that comes out even. */
const [PAGE, CELL] = [4092, 489];
/** Before the text of a row stand the length of its head and the kind of its one column. */
const HEAD = 4;

/** A database, and its log, with a text of three pages in a table and in an index. A page ends `from` letters into `words`. */
function cut(t: TestContext, words: string, from: number): { db: Buffer; log: Buffer } {
  const path = join(scratchDir(t), 'a.db');
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA page_size = 4096; PRAGMA journal_mode = WAL; CREATE TABLE a (text TEXT) STRICT');
    db.exec('CREATE INDEX a_text ON a (text)');
    const before = CELL + 2 * PAGE - HEAD - from;
    const text = `${'-'.repeat(before - 1)} ${words}${' '.repeat(PAGE + from - words.length)}`;
    db.prepare('INSERT INTO a VALUES (?)').run(text);
    const log = readFileSync(`${path}-wal`);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    return { log, db: readFileSync(path) };
  } finally {
    db.close();
  }
}

test('released.long_values: a word is read whole, wherever the pages of its database cut it', (t) => {
  const repo = scratchRepo(t);
  const found = (words: string): string[][] =>
    [...words].map((_, from) => {
      const { db, log } = cut(t, words, from);
      repo.write('releases/1.0.0/installation.xkeep', packed(t, { 'a.db': db, 'a.db-wal': log }));
      return scanTree(repo.dir).map((f) => `${f.rule} ${f.file.split('!')[1] ?? ''}`);
    });
  assert.deepEqual(
    [...new Set(found(OURS).flat())],
    [],
    'the end of an id of ours is taken for something else',
  );
  for (const [from, all] of found(THEIRS).entries())
    assert.deepEqual(
      [...new Set(all)].sort(),
      ['account-id a.db', 'account-id a.db-wal'],
      `it is not found when it is cut at ${from}`,
    );
});

test('released.long_values: a page that lies there alone and holds a piece of an id of ours is no find, any other is', (t) => {
  const repo = scratchRepo(t);
  const end = OURS.slice(OURS.indexOf('T0'));
  const theirs = THEIRS.slice(THEIRS.indexOf('C'));
  const foundAt = (number: number, ...pages: string[]): string[] => {
    const log = Buffer.concat([
      Buffer.from('377f0682', 'hex'),
      ...pages.flatMap((page) => [Buffer.from([0, 0, 0, number]), Buffer.from(page)]),
    ]);
    repo.write('releases/1.0.0/installation.xkeep', packed(t, { 'a.db-wal': log }));
    return scanTree(repo.dir).map((f) => f.rule);
  };
  const found = (...pages: string[]): string[] => foundAt(7, ...pages);
  assert.deepEqual(found(OURS, end), []);
  // The number of the next page ends in a sign that can be read, or in a letter that makes an account of what is left.
  assert.deepEqual(foundAt(0x3a, OURS, end), []);
  assert.deepEqual(foundAt(0x41, end.slice(1)), ['account-id'], 'nothing says that it is ours');
  assert.deepEqual(foundAt(0x41, OURS, end.slice(1)), []);
  assert.deepEqual(foundAt(0x3a, OURS, theirs), ['account-id']);
  assert.deepEqual(found(end), ['account-id'], 'nothing says that it is ours');
  assert.deepEqual(found(OURS, theirs), ['account-id']);
  // What is left of an id when both its ends were written over.
  const middle = end.slice(0, 9);
  assert.deepEqual(found(OURS, middle), []);
  assert.deepEqual(foundAt(0x41, OURS, middle.slice(1)), []);
  assert.deepEqual(found(middle), ['account-id'], 'nothing says that it is ours');
  // The last figures of a moment, behind a page whose number ends in a letter.
  const [whole, figures] = ['"at":1798324700000,', '24779539'];
  assert.deepEqual(foundAt(0x44, whole, `${figures},`), []);
  assert.deepEqual(foundAt(0x44, `${figures},`), ['account-id'], 'no moment stands there whole');
  assert.deepEqual(foundAt(0x44, '"at":1798360000000,', `${figures},`), ['account-id'], 'of another hour');
});

test('released.long_values: what belongs to no whole value stays where it is, and nothing is lost', (t) => {
  const { db } = cut(t, OURS, 9);
  const { rest, values } = longValuesIn(db);
  assert.equal(values.length, 2, 'the row, and its line in the index');
  assert.ok(values.every((v) => v.includes(OURS)));
  const letters = (b: Buffer): number => b.reduce((n, x) => n + (x === 0 ? 0 : 1), 0);
  assert.equal(letters(rest) + values.reduce((n, v) => n + letters(v), 0), letters(db));

  // Its last page is gone: the pieces that are there are read as they stand.
  const short = db.subarray(0, -4096);
  const left = longValuesIn(short);
  assert.equal(left.values.length, 1);
  assert.equal(letters(left.rest) + left.values.reduce((n, v) => n + letters(v), 0), letters(short));
  for (const other of [Buffer.alloc(0), Buffer.from('SQLite format 3\0'), Buffer.from('all is well')])
    assert.deepEqual(longValuesIn(other), { rest: other, values: [] });
});
