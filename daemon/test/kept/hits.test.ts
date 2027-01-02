import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { hitsIn, withoutTemp } from './hits.ts';

test('kept.hits: a hit is shown with what stands around it and where it lies now', () => {
  // In two pieces, so that this file has none itself.
  const [one, other] = [['U', '02ABCDEFG'].join(''), ['C', '03HJKMNPQ'].join('')];
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE people (id INTEGER, note TEXT, picture BLOB); CREATE TABLE empty (a TEXT)');
  db.prepare('INSERT INTO people VALUES (1, ?, ?)').run(`Ask ${one} for it`, Buffer.from(`\0${one}\0`));
  const texts = [
    { path: 'data/xinu.db', text: `nothing here\n${'a'.repeat(30)} ${one} ${'b'.repeat(30)}` },
    { path: 'data/xinu.db-wal', text: `was ${other}` },
  ];
  assert.deepEqual(hitsIn(texts, db), [
    {
      ...{ rule: 'account-id', file: 'data/xinu.db' },
      around: `${'a'.repeat(19)} ${one} ${'b'.repeat(19)}`,
      columns: ['people.note', 'people.picture'],
    },
    { rule: 'account-id', file: 'data/xinu.db-wal', around: `was ${other}`, columns: [] },
  ]);
  db.close();
});

test('kept.hits: the temporary folder of this run names nobody, and the one of another account is a hit', () => {
  // Put together here, so that this file has none itself.
  const folder = (id: string): string => ['', 'var', 'folders', 'x1', id].join('/');
  const [here, other] = [folder('a1'.repeat(15)), folder('b2'.repeat(15))];
  const temp = `/private${here}/T/xt-1`;
  const db = new DatabaseSync(':memory:');
  const rulesIn = (text: string): string[] =>
    hitsIn([{ path: 'data/xinu.db', text: withoutTemp(text, temp) }], db).map((h) => h.rule);
  assert.deepEqual(rulesIn(`{"path":"${temp}/papers"}`), []);
  assert.deepEqual(rulesIn(`cut off: /private${here.slice(0, -5)}`), [], 'the end of a page');
  assert.deepEqual(rulesIn(`{"path":"/private${other}/T/papers"}`), ['home-path']);
  assert.deepEqual(rulesIn(`{"path":"${temp}"} {"path":"${other}/T"}`), ['home-path']);
  db.close();
});
