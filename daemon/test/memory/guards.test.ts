import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { holdsSecret, masked } from '../../src/memory/secrets.ts';
import { tempStore } from '../support/temp-store.ts';

const id = (prefix: string, n: number | string): string => `${prefix}_${String(n).padStart(26, '0')}`;
type Row = Record<string, string | number | null>;

function put(db: DatabaseSync, n: number, more: Row = {}, how = 'INSERT'): void {
  const row: Row = {
    ...{ id: id('fct', n), kind: 'fact', scope: 'space:work', space: 'work', subject: 'Ilse Brandt' },
    ...{ predicate: 'role', value: `value ${n}`, valid_from: n, valid_to: null, superseded_by: null },
    ...{ origin: 'owner', labels: '{}', sensitivity: 'normal', known_to: null, known_by: 'rule', unsure: 0 },
    ...{ confidence: 1, search_terms: 'job title', created_at: n, ...more },
  };
  const names = Object.keys(row);
  db.prepare(`${how} INTO facts (${names.join()}) VALUES (${names.map(() => '?').join()})`).run(
    ...Object.values(row),
  );
}

test('facts.guard_sql: raw SQL cannot close, edit, delete or shadow a fact of the owner', (t) => {
  const s = tempStore(t);
  s.raw((db) => {
    db.exec('PRAGMA recursive_triggers = ON');
    put(db, 1);
    const rows = (): unknown[] => db.prepare('SELECT * FROM facts ORDER BY n').all();
    const before = rows();
    for (const origin of ['agent', 'untrusted', 'imported', 'system']) {
      const of = { origin };
      assert.throws(() => put(db, 2, of), /UNIQUE|owner is in force/, origin);
      assert.throws(() => put(db, 2, { ...of, subject: 'ILSE BRANDT' }), /UNIQUE|owner is in force/);
      assert.throws(() => put(db, 2, { ...of, predicate: 'Role' }), /UNIQUE|owner is in force/);
      for (const scope of ['bot:one@work', 'thread:thr_1'])
        assert.throws(() => put(db, 2, { ...of, scope }), /owner is in force/, `${origin} in ${scope}`);
      assert.throws(() => put(db, 2, of, 'INSERT OR REPLACE'), /goes only with a purge|owner is in force/);
      assert.throws(() => put(db, 1, of, 'INSERT OR REPLACE'), /goes only with a purge|owner is in force/);
      // A closed row beside it is history that somebody claims, and it closes nothing.
      put(db, 3, { ...of, valid_to: 3 });
      assert.throws(
        () =>
          db.exec(`UPDATE facts SET valid_to = 9, superseded_by = '${id('fct', 3)}' WHERE value = 'value 1'`),
        /only the owner replaces/,
      );
      assert.throws(
        () => db.exec("UPDATE facts SET valid_to = NULL WHERE value = 'value 3'"),
        /force|UNIQUE/,
      );
      db.exec(
        `INSERT INTO tombstones VALUES ('${id('tmb', origin.toUpperCase())}', 'purge', '{"refs":["${id('fct', 3)}"]}', '', 'purge', NULL, 1);
         DELETE FROM facts WHERE value = 'value 3'; DELETE FROM tombstones`,
      );
    }
    assert.throws(() => db.exec('UPDATE facts SET valid_to = 9'), /only the owner replaces/);
    // Nor does one of the owner about something else, or of another space, end it.
    for (const [n, other] of [
      [4, { predicate: 'vet' }],
      [5, { scope: 'space:personal', space: 'personal' }],
    ] as const) {
      put(db, n, other);
      const by = id('fct', n);
      assert.throws(
        () => db.exec(`UPDATE facts SET valid_to = 9, superseded_by = '${by}' WHERE value = 'value 1'`),
        /only the owner replaces/,
      );
      db.exec(
        `INSERT INTO tombstones VALUES ('${id('tmb', 'X')}', 'purge', '{"refs":["${by}"]}', '', 'purge', NULL, 1);
         DELETE FROM facts WHERE id = '${by}'; DELETE FROM tombstones`,
      );
    }
    for (const c of ['value', 'subject', 'predicate', 'scope', 'space', 'origin', 'labels', 'sensitivity'])
      assert.throws(() => db.exec(`UPDATE facts SET ${c} = ${c}`), /replaced and never changed/, c);
    for (const c of ['n', 'id', 'kind', 'reason', 'due', 'valid_from', 'unsure', 'vault_ref', 'source_msg'])
      assert.throws(() => db.exec(`UPDATE facts SET ${c} = ${c}`), /replaced and never changed/, c);
    for (const c of ['rowid', 'oid', '_rowid_'])
      assert.throws(() => db.exec(`UPDATE facts SET ${c} = 7`), /replaced and never changed/, c);
    assert.throws(() => db.exec('DELETE FROM facts'), /goes only with a purge/);
    assert.deepEqual(rows(), before);
    db.exec("UPDATE facts SET confidence = 0.5, search_terms = 'other words'");
  });
});

test('facts.replaced: one transaction closes the old row and opens the new, and history stays', (t) => {
  tempStore(t).raw((db) => {
    db.exec('PRAGMA recursive_triggers = ON');
    put(db, 1);
    put(db, 2, { valid_to: 2 });
    db.exec(`UPDATE facts SET valid_to = 2, superseded_by = '${id('fct', 2)}' WHERE value = 'value 1';
      UPDATE facts SET valid_to = NULL WHERE value = 'value 2'`);
    const open = db.prepare('SELECT value FROM facts WHERE valid_to IS NULL').all();
    assert.deepEqual(
      open.map((r) => r['value']),
      ['value 2'],
    );
    for (const set of ['valid_to = NULL', 'valid_to = 7', 'superseded_by = NULL'])
      assert.throws(() => db.exec(`UPDATE facts SET ${set} WHERE value = 'value 1'`), /stays as it was/, set);
    assert.throws(() => put(db, 3), /UNIQUE/, 'two in force');
  });
});

test('facts.constraints: scope, sensitivity and audience keep together', (t) => {
  tempStore(t).raw((db) => {
    assert.throws(() => put(db, 1, { scope: 'owner', space: null, sensitivity: 'sensitive' }), /CHECK/);
    assert.throws(() => put(db, 1, { space: null }), /CHECK/);
    assert.throws(() => put(db, 1, { scope: 'bot:one@work', known_to: '["one"]' }), /CHECK/);
    assert.throws(() => put(db, 1, { scope: 'space:personal', known_to: '["one"]' }), /CHECK/);
    assert.throws(() => put(db, 1, { kind: 'promise' }), /CHECK/);
    put(db, 1, { kind: 'promise', open: 1, known_to: '["one"]' });
  });
});

test('audience.one_writer: raw SQL cannot change who knows a fact without the row that says so', (t) => {
  tempStore(t).raw((db) => {
    put(db, 1, { known_to: '["one"]', sensitivity: 'sensitive' });
    for (const set of ['known_to = NULL', `known_to = '["one","two"]'`, "known_by = 'owner'"])
      assert.throws(() => db.exec(`UPDATE facts SET ${set}`), /only audience/, set);
    const audit = db.prepare(
      "INSERT INTO memory_audit (id, op, target, after, origin, created_at) VALUES (?, 'audience', '', ?, 'owner', 1)",
    );
    audit.run('a', JSON.stringify({ [id('fct', 1)]: { knownTo: ['one', 'two'], by: 'owner' } }));
    assert.throws(() => db.exec(`UPDATE facts SET known_to = NULL, known_by = 'owner'`), /only audience/);
    db.exec(`UPDATE facts SET known_to = '["one","two"]', known_by = 'owner'`);
    audit.run('b', JSON.stringify({ [id('fct', 1)]: { knownTo: null, by: 'owner' } }));
    db.exec(`UPDATE facts SET known_to = NULL, known_by = 'owner'`);
    assert.throws(
      () => db.exec(`UPDATE facts SET known_to = '["one","two"]'`),
      /only audience/,
      'an old row',
    );
  });
});

test('index.mirror: the index of words and the vectors follow every row', (t) => {
  tempStore(t).raw((db) => {
    const found = (q: string): number[] =>
      db
        .prepare('SELECT rowid AS n FROM recall_fts WHERE recall_fts MATCH ? ORDER BY rowid')
        .all(q)
        .map((r) => Number(r['n']));
    put(db, 1, { n: 5, reason: 'it was agreed' });
    db.exec(
      `INSERT INTO chunks VALUES (7, '${id('chk', 1)}', 'note', 'space:work', 'work', 'a.md', 'Fees', 'cap of 15 percent', 'agent', '{}', 'x', 0, 1)`,
    );
    const blob = new Uint8Array(384);
    for (const item of [id('fct', 1), id('chk', 1)])
      db.prepare('INSERT INTO vectors VALUES (?, 1, ?, 1)').run(item, blob);
    assert.deepEqual([found('brandt'), found('agreed'), found('percent')], [[10], [10], [15]]);
    db.exec("UPDATE facts SET search_terms = 'occupation'");
    assert.deepEqual([found('title'), found('occupation')], [[], [10]]);
    assert.throws(() => db.exec("UPDATE chunks SET text = 'other'"), /another chunk/);
    db.exec(`DELETE FROM chunks;
      INSERT INTO tombstones VALUES ('${id('tmb', 1)}', 'purge', '{"refs":["${id('fct', 1)}"]}', '', 'purge', NULL, 1);
      DELETE FROM facts`);
    assert.deepEqual([found('brandt'), found('percent')], [[], []]);
    assert.deepEqual(db.prepare('SELECT * FROM vectors').all(), []);
  });
});

test('secret.words: what opens something is one in any words, and a number that opens nothing is none', () => {
  const secrets = [
    ...['The door code is 4821', 'garage door code 4821', 'The code for the back gate is 48-21-07'],
    ...["the alarm's code: 482913#", 'The PIN for my old phone is 4821', 'wifi: Sommer2024!'],
  ];
  for (const text of secrets) {
    assert.ok(holdsSecret(text), text);
    const out = masked(text);
    assert.equal(out.length, text.length);
    assert.ok(!/\d{2}/.test(out) && holdsSecret(out), out);
  }
  const plain = [
    ...['The building code is 200 pages long', 'The lease is 4471 euros.'],
    ...['The office code review is on 2026-12-23', "Ilse's room is 4471", 'I take 5 mg Quokkaril daily'],
    ...['Harbour Clinic is on +44 20 7946 0123', 'The invoice number is AB-20417', 'My passport is X1234567'],
  ];
  for (const text of plain) assert.equal(masked(text), text);
});
