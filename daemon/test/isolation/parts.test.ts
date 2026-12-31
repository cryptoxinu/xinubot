import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { ROUTES } from '@xinu/proto';
import { copyDatabase } from '../support/database-copy.ts';
import { tempRoot, tempStore } from '../support/temp-store.ts';
import { judged } from './support/cases.ts';
import { markedRows } from './support/database.ts';
import { changes, rowsHeld } from './support/fixed-query.ts';
import { FORMS, count, halves, newMark } from './support/marks.ts';
import { type Inventory, type Place, coverage, inventory } from './support/places.ts';
import { fill, heldIn, ifThere } from './support/seed.ts';
import { OPEN } from './support/sweep.ts';

const A = newMark('A');
const B = newMark('B');

test('isolation.marks: every form of a mark is found, in every coat it may wear, and no other mark is', () => {
  const coats: Record<string, (s: string) => string | Uint8Array> = {
    'as it is': (s) => s,
    bytes: (s) => Buffer.from(s),
    'two bytes a sign': (s) => Buffer.from(s, 'utf16le'),
    'inside JSON': (s) => JSON.stringify({ a: [{ b: s }] }),
    hex: (s) => Buffer.from(s).toString('hex'),
    ...Object.fromEntries(
      [0, 1, 2].map((n) => [
        `base64 after ${n}`,
        (s: string) => Buffer.from('x'.repeat(n) + s).toString('base64'),
      ]),
    ),
    base64url: (s) => Buffer.from(`~~~${s}`).toString('base64url'),
  };
  for (const [form, make] of Object.entries(FORMS))
    for (const [coat, wear] of Object.entries(coats)) {
      assert.ok(count(wear(make(A)), A) > 0, `${form}, ${coat}: hidden`);
      assert.equal(count(wear(make(A)), B), 0, `${form}, ${coat}: taken for the other`);
    }
  assert.ok(count(halves(A)[0], A) > 0, 'one half alone counts');
});

test('isolation.marks: none is taken for the number of an account, which the vault would take out of a file', () => {
  const all = Array.from({ length: 2000 }, () => halves(newMark('A'))).flat();
  assert.deepEqual(
    all.filter((half) => /^[a-z]{2}\d{2}/.test(half)),
    [],
  );
});

/** Gives one file another name, and its old one back, as fast as it can. */
const RENAMES = `
const { renameSync } = require('node:fs');
const [one, two] = require('node:worker_threads').workerData;
for (let i = 0; i < 20_000; i++) {
  renameSync(one, two);
  renameSync(two, one);
}`;
test('isolation.marks: a file that gets another name between the list and the look is still read', async (t) => {
  const root = tempRoot(t);
  mkdirSync(root);
  const names = [join(root, 'one'), join(root, 'two')];
  writeFileSync(names[0] ?? '', FORMS.whole(A));
  const renames = new Worker(RENAMES, { eval: true, workerData: names });
  t.after(() => renames.terminate());
  let isOver = false;
  const over = new Promise((resolve, reject) => renames.once('exit', resolve).once('error', reject)).finally(
    () => (isOver = true),
  );
  let looks = 0;
  for (; !isOver; looks++) {
    const held = [...heldIn(root).values()];
    assert.ok(
      held.some((bytes) => count(bytes, A) > 0),
      `look ${looks}`,
    );
    await setImmediate();
  }
  await over;
  assert.ok(looks > 100, `${looks} looks`);
});

test('isolation.fixed_query: one row changed, added or taken away is named, and nothing else is', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE a (id INTEGER PRIMARY KEY, text TEXT, n INTEGER); CREATE TABLE b (text TEXT)');
    const add = (text: string): unknown => db.prepare('INSERT INTO a (text, n) VALUES (?, 1)').run(text);
    add(FORMS.whole(A));
    add(FORMS.split(A));
    const first = rowsHeld(db, A);
    const now = (): string[] => changes(first, rowsHeld(db, A));
    add(FORMS.whole(B));
    db.exec("INSERT INTO b VALUES ('no mark')");
    assert.deepEqual(now(), [], 'a row of nobody');
    const all: [what: string, sql: string, named: string][] = [
      ['another column of a marked row', 'UPDATE a SET n = 2 WHERE id = 1', 'row 1 of a has another n'],
      ['the text itself', "UPDATE a SET text = text || '.' WHERE id = 2", 'row 2 of a has another text'],
      ['a row in another table', `INSERT INTO b VALUES ('${FORMS.upper(A)}')`, 'row 2 of b is new'],
      ['a row less', 'DELETE FROM a WHERE id = 1', 'row 1 of a is gone'],
    ];
    for (const [what, sql, named] of all) {
      db.exec('BEGIN');
      db.exec(sql);
      assert.deepEqual(now(), [named], what);
      db.exec('ROLLBACK');
      assert.deepEqual(now(), [], `${what}, taken back`);
    }
  } finally {
    db.close();
  }
});

test('isolation.seeder: absent import and wiki files have valid names that identify their installation', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE imports (source_blob TEXT) STRICT;
      CREATE TABLE wiki_sources (kind TEXT NOT NULL, text TEXT, blob TEXT) STRICT`);
    const content = { type: 'text', mark: 'content' } as const;
    fill(db, A, {
      tables: {
        imports: { source_blob: { ...content, optional: true } },
        wiki_sources: { kind: { ...content, values: ['said'] }, text: content, blob: content },
      },
      mirrors: {},
      paths: {},
      routes: [],
    });
    const source = String(db.prepare('SELECT source_blob FROM imports').get()?.['source_blob']);
    const wiki = String(db.prepare("SELECT blob FROM wiki_sources WHERE kind = 'added'").get()?.['blob']);
    assert.notEqual(source, wiki);
    for (const name of [source, wiki]) {
      assert.match(name, /^[0-9a-f]{64}$/);
      assert.ok(count(name, A) > 0);
      assert.equal(count(name, B), 0);
    }
  } finally {
    db.close();
  }
});

test('isolation.seeder: tracker mail, trips and figures carry only their own marks after migration', (t) => {
  tempStore(t).raw((db) => {
    fill(db, A, inventory());
    const mail = db.prepare('SELECT * FROM extracted_items WHERE state = ?');
    const waiting = mail.get('open');
    const read = mail.get('done');
    const contact = db.prepare('SELECT address FROM contact_times').get();
    assert.equal(contact?.['address'], `${A.text}@example.com`);
    assert.equal(waiting?.['content'], '');
    assert.deepEqual(JSON.parse(String(waiting?.['pending_handles'])), [contact?.['address']]);
    assert.deepEqual(JSON.parse(String(waiting?.['previous_firings'])), []);
    assert.deepEqual(JSON.parse(String(read?.['pending_handles'])), []);
    const digest = String(read?.['content']);
    assert.match(digest, /^[0-9a-f]{64}$/);
    const trip = db.prepare("SELECT data ->> 'trip' AS name FROM records WHERE collection = 'trips'").get();
    const figure = db
      .prepare("SELECT data ->> 'metric' AS name FROM records WHERE collection = 'company-metrics'")
      .get();
    for (const value of [digest, trip?.['name'], figure?.['name']]) {
      assert.ok(count(String(value), A) > 0);
      assert.equal(count(String(value), B), 0);
    }
  });
});

test('isolation.seeder: a new table with a key of two columns, a key to a number or a column of bytes is filled', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE versions (item TEXT NOT NULL, version INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY (item, version)) STRICT;
      CREATE TABLE takes (item TEXT NOT NULL, version INTEGER NOT NULL, said TEXT NOT NULL,
        FOREIGN KEY (item, version) REFERENCES versions) STRICT;
      CREATE TABLE changes (n INTEGER PRIMARY KEY) STRICT;
      CREATE TABLE paths (n INTEGER NOT NULL REFERENCES changes, path TEXT NOT NULL, v BLOB NOT NULL) STRICT;
      CREATE TABLE wiki_sources (kind TEXT NOT NULL, text TEXT, blob TEXT) STRICT`);
    const content = { type: 'text', mark: 'content' } as const;
    const number = { type: 'integer', mark: 'metadata' } as const;
    const word = { type: 'text', mark: 'metadata' } as const;
    fill(db, A, {
      tables: {
        takes: { item: word, version: number, said: content },
        versions: { item: word, version: number, text: content },
        paths: { n: number, path: content, v: { type: 'blob', mark: 'content' } },
        changes: { n: number },
        wiki_sources: {
          kind: { ...word, values: ['said'] },
          text: content,
          blob: { ...content, optional: true },
        },
      },
      mirrors: {},
      paths: {},
      routes: [],
    });
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const marked = markedRows(db, A).map((r) => [r.table, Object.keys(r.in)]);
    assert.deepEqual(marked.slice(0, 3), [
      ['paths', ['path', 'v']],
      ['takes', ['said']],
      ['versions', ['text']],
    ]);
  } finally {
    db.close();
  }
});

test('isolation.gone: what went between the list and the look is told as gone, and any other fault as one', (t) => {
  const folder = tempRoot(t);
  mkdirSync(folder, { recursive: true });
  const [stays, goes] = [join(folder, 'stays.json'), join(folder, 'goes.json')];
  for (const path of [stays, goes]) writeFileSync(path, 'held');
  rmSync(goes);
  assert.deepEqual(
    [stays, goes].map((path) => ifThere(() => String(readFileSync(path)))),
    ['held', null],
  );
  // A file where the list had a folder is no file that is gone.
  assert.throws(() => ifThere(() => readFileSync(join(stays, 'below'))), { code: 'ENOTDIR' });
});

test('isolation.copy: a copy has every row, also when the log goes into the database while it is taken', (t) => {
  const root = tempRoot(t);
  mkdirSync(root, { recursive: true });
  const [there, copied] = [join(root, 'there.db'), join(root, 'copied.db')];
  const db = new DatabaseSync(there);
  t.after(() => db.close());
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE said (text TEXT); PRAGMA wal_checkpoint (TRUNCATE)');
  for (const how of ['TRUNCATE', 'RESTART']) {
    db.prepare('INSERT INTO said VALUES (?)').run(how);
    const was = db.prepare('SELECT text FROM said').all();
    let copies = 0;
    copyDatabase(there, copied, (from, to) => {
      copyFileSync(from, to);
      if (++copies > 1) return;
      db.exec(`PRAGMA wal_checkpoint (${how})`);
      // The next change begins the log anew.
      if (how === 'RESTART') db.exec('CREATE TABLE other (n INTEGER)');
    });
    assert.ok(copies > 2, 'it was taken again');
    const copy = new DatabaseSync(copied);
    assert.deepEqual(copy.prepare('SELECT text FROM said').all(), was);
    copy.close();
  }
});

test('isolation.coverage: a place that was left out of the seeder or the sweeper is named', () => {
  const inv = inventory();
  const all = (i: Inventory): Place[] => [
    ...[...Object.keys(i.tables), ...Object.keys(i.mirrors)].map((name) => ({ kind: 'table', name })),
    ...Object.entries(i.tables).flatMap(([t, c]) =>
      Object.keys(c).map((name) => ({ kind: 'table', name: `${t}.${name}` })),
    ),
    ...Object.keys(i.paths).map((name) => ({ kind: 'file', name })),
    ...i.routes.map((name) => ({ kind: 'route', name })),
  ];
  const full = all(inv);
  assert.deepEqual(coverage(inv, full, full), { unseeded: [], unswept: [] });
  const without = (kind: string, name: string): Place[] =>
    full.filter((p) => p.kind !== kind || p.name !== name);
  assert.deepEqual(coverage(inv, without('table', 'messages_fts'), full).unseeded, ['table messages_fts']);
  assert.deepEqual(coverage(inv, without('file', 'blobs/'), full).unseeded, ['file blobs/']);
  assert.deepEqual(coverage(inv, full, without('route', 'GET /inbox')).unswept, ['route GET /inbox']);

  // What a lane adds: a table, a column, a folder and a route. The suite is red until each is seeded and swept.
  const { messages = {} } = inv.tables;
  const text = { type: 'text', mark: 'content' } as const;
  const grown: Inventory = {
    ...inv,
    tables: { ...inv.tables, messages: { ...messages, second_text: text }, letters: { text } },
    paths: { ...inv.paths, 'letters/': 'content' },
    routes: [...inv.routes, 'GET /letters'],
  };
  assert.deepEqual(coverage(grown, full, full), {
    unseeded: ['table messages.second_text', 'table letters.text', 'file letters/'],
    unswept: ['table letters', 'file letters/', 'route GET /letters'],
  });
});

test('isolation.coverage: what bears no mark is the salt and numbers, and each open route has been judged', () => {
  const left = Object.entries(inventory().tables).flatMap(([t, columns]) =>
    Object.keys(columns).flatMap((c) => (judged.tables[t]?.[c] === undefined ? [`${t}.${c}`] : [])),
  );
  assert.deepEqual(left, [
    'audit_log.salt',
    'task_offers.points',
    ...['quantity', 'limit_micro', 'fill_micro', 'cost_micro'].map((c) => `system_orders.${c}`),
    'system_marks.micro',
    ...['house.lat_tenths', 'house.lon_tenths', 'house_days.meter_sum'],
    'health_days.value',
  ]);
  const open = Object.entries(ROUTES).flatMap(([id, r]) => (r.auth === 'none' ? [id] : []));
  assert.deepEqual(open.sort(), Object.keys(OPEN).sort());
});
