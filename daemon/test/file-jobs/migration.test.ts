import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { KINDS } from '../../src/file-jobs/options.ts';
import { tempStore } from '../support/temp-store.ts';

const rows = (db: DatabaseSync, sql: string): Record<string, unknown>[] =>
  db
    .prepare(sql)
    .all()
    .map((r) => ({ ...r }));
/** All of a table but the list of its kinds. */
const tableOf = (db: DatabaseSync, table: string): Record<string, unknown> => ({
  rows: rows(db, `SELECT rowid, * FROM ${table} ORDER BY rowid`),
  columns: rows(db, `PRAGMA table_xinfo(${table})`),
  keys: rows(db, `PRAGMA foreign_key_list(${table})`),
  others: rows(
    db,
    `SELECT type, name, sql FROM sqlite_schema WHERE tbl_name = '${table}' AND type <> 'table' ORDER BY type, name`,
  ),
});
const id = (prefix: string, n: number): string => `${prefix}_${String(n).padStart(26, '0')}`;

const MINE = ['redact_review', 'file_handoff', 'document'];
const putCard = (db: DatabaseSync, n: number, thread: string, kind: string): void =>
  void db
    .prepare(
      `INSERT INTO cards (id, thread_id, kind, state, body, created_by, labels, fallback, created_at)
       VALUES (?, ?, ?, 'open', ?, 'bot', '{}', ?, ?)`,
    )
    .run(id('crd', n), thread, kind, `{"n":${n}}`, n % 2 === 0 ? 'words' : null, n);

test('redaction.migration: every job and every card survives with its place, its indexes and its trigger', (t) => {
  const shipped = shippedMigrations();
  const upTo = (name: string): number => shipped.findIndex((m) => m.name.endsWith(name));
  const [jobs, cards] = [upTo('_redaction_and_documents.sql'), upTo('_cards_of_files_and_documents.sql')];
  assert.ok(jobs > 0);
  const old = tempStore(t, { migrations: shipped.slice(0, jobs) });
  const thread = old.thread();
  const before = old.raw((db) => {
    const job = db.prepare(
      `INSERT INTO file_jobs (id, thread_id, run_id, bot, space, kind, route, state, draft, labels, args, checks,
         outputs, fault, is_giving, ended_at, created_at)
       VALUES (?, ?, 'run_1', 'main', 'work', ?, 'library', ?, 0, '{}', '{}', '[]', ?, NULL, 0, ?, ?)`,
    );
    for (const [i, kind] of ['pdf.pages', 'pdf.ocr', 'pdf.to_images', 'pdf.compare'].entries()) {
      job.run(
        id('fjb', 40 - i),
        thread,
        kind,
        i === 0 ? 'running' : 'done',
        `{"n":${i}}`,
        i || null,
        900 - i,
      );
      putCard(db, 40 - i, thread, i === 0 ? 'files' : 'text');
    }
    db.exec("DELETE FROM file_jobs WHERE kind = 'pdf.ocr'; DELETE FROM cards WHERE created_at = 39");
    return [tableOf(db, 'file_jobs'), tableOf(db, 'cards')];
  });
  tempStore(t, { dir: old.dir, migrations: shipped.slice(0, jobs + 1) }).raw((db) => {
    assert.deepEqual([tableOf(db, 'file_jobs'), tableOf(db, 'cards')], before);
    for (const [i, kind] of KINDS.entries())
      db.prepare(
        `INSERT INTO file_jobs SELECT ?, thread_id, run_id, bot, space, ?, 'owner', 'review', 1, labels, args, checks,
           outputs, fault, 0, NULL, created_at FROM file_jobs LIMIT 1`,
      ).run(id('fjb', 100 + i), kind);
  });

  // The kinds of cards come behind the last migration that made that table anew, and none is lost.
  assert.ok(
    cards > shipped.findLastIndex((m, i) => i !== cards && m.sql.includes('CREATE TABLE cards_next')),
  );
  const kept = tempStore(t, { dir: old.dir, migrations: shipped.slice(0, cards) }).raw((db) => {
    putCard(db, 50, thread, 'secret_form');
    for (const kind of MINE) assert.throws(() => putCard(db, 51, thread, kind), /CHECK/);
    return tableOf(db, 'cards');
  });
  tempStore(t, { dir: old.dir, migrations: shipped.slice(0, cards + 1) }).raw((db) => {
    assert.deepEqual(tableOf(db, 'cards'), kept);
    for (const [i, kind] of MINE.entries()) putCard(db, 60 + i, thread, kind);
    assert.deepEqual(rows(db, 'PRAGMA foreign_key_check'), []);
    assert.deepEqual(
      rows(
        db,
        "SELECT name FROM sqlite_schema WHERE instr(sql, 'file_jobs_next') OR instr(sql, 'cards_next')",
      ),
      [],
    );
  });
});

test('redaction.migration_0302: every kind of card through 0301 keeps its rowid, columns, indexes and trigger', (t) => {
  const shipped = shippedMigrations();
  const change = shipped.find((m) => m.name === '0302_cards_of_files_and_documents.sql');
  assert.ok(change);
  const earlier = shipped.filter((m) => m.version <= 301);
  // On a branch without 0238 yet, give the table of 0110 the one extra kind that 0238 adds.
  const hasFinds = earlier.some((m) => m.name === '0238_finds.sql');
  const prior = earlier.map((m) =>
    !hasFinds && m.name === '0110_calls.sql'
      ? { ...m, sql: m.sql.replace("'secret_form', 'call'", "'secret_form', 'call', 'find'") }
      : m,
  );
  const kinds = [
    'text',
    'question',
    'draft',
    'approval',
    'file',
    'progress',
    'table',
    'trip',
    'digest',
    'challenge',
    'sign_in',
    'proposal',
    'grant_renewal',
    'notice',
    'model_picker',
    'view',
    'house',
    'mandate',
    'reminder',
    'files',
    'errand',
    'screen_help',
    'secret_form',
    'call',
    'find',
  ];
  // A second home gets the document and folder changes late. Neither depends on a kind of card.
  for (const late of [false, true]) {
    const migrations = prior.filter((m) => !late || (m.version !== 226 && m.version !== 286));
    const old = tempStore(t, { migrations });
    const thread = old.thread();
    const before = old.raw((db) => {
      putCard(db, 1, thread, 'text');
      for (const [i, kind] of kinds.entries()) putCard(db, 100 - i, thread, kind);
      db.exec('DELETE FROM cards WHERE created_at = 1');
      for (const kind of MINE) assert.throws(() => putCard(db, 2, thread, kind), /CHECK/);
      return tableOf(db, 'cards');
    });
    tempStore(t, { dir: old.dir, migrations: [...migrations, change] }).raw((db) => {
      assert.deepEqual(tableOf(db, 'cards'), before);
      for (const [i, kind] of MINE.entries()) putCard(db, 200 + i, thread, kind);
      assert.deepEqual(rows(db, 'PRAGMA foreign_key_check'), []);
    });
    tempStore(t, { dir: old.dir, migrations: [...prior, change] }).raw((db) => {
      assert.deepEqual(
        rows(db, 'SELECT kind FROM cards ORDER BY rowid'),
        [...kinds, ...MINE].map((kind) => ({ kind })),
      );
      assert.deepEqual(rows(db, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
    });
  }
});

test('redaction.migration_late: a home that has had every other migration takes them, with its cards', (t) => {
  const shipped = shippedMigrations();
  const isMine = ({ name }: { name: string }): boolean =>
    /_(?:redaction_and_documents|cards_of_files_and_documents|documents_from_files)\.sql$/.test(name);
  const others = shipped.filter((m) => !isMine(m));
  assert.equal(others.length, shipped.length - 3);
  const old = tempStore(t, { migrations: others });
  const thread = old.thread();
  const before = old.raw((db) => {
    putCard(db, 1, thread, 'secret_form');
    return tableOf(db, 'cards');
  });
  old.close();
  tempStore(t, { dir: old.dir }).raw((db) => {
    assert.deepEqual(tableOf(db, 'cards'), before);
    for (const [i, kind] of MINE.entries()) putCard(db, 10 + i, thread, kind);
  });
});

test('documents.migration: a version stands as it was made, and goes with its document', (t) => {
  const store = tempStore(t);
  store.raw((db) => {
    db.prepare(
      `INSERT INTO documents (id, thread_id, run_id, bot, space, kind, title, style_digest, current, state,
         created_at) VALUES (?, 'thr', 'run', 'main', 'work', 'contract', 'The lease', 'd', 1, 'draft', 0)`,
    ).run(id('doc', 1));
    db.prepare(
      `INSERT INTO doc_versions (doc_id, n, made_by, sha256, format, finished, labels, tree, fields, findings,
         created_at) VALUES (?, 1, 'run', ?, 'pdf', 1, '{}', '[]', '[]', '[]', 0)`,
    ).run(id('doc', 1), 'a'.repeat(64));
    for (const change of ['n = 2', "sha256 = 'b'", 'finished = 0', "made_by = 'owner'", "format = 'docx'"])
      assert.throws(() => db.exec(`UPDATE doc_versions SET ${change}`), /never changed/, change);
    // Words that went into the vault leave a version too.
    db.exec(`UPDATE doc_versions SET fields = '[1]'`);
    db.exec('PRAGMA foreign_keys = ON; DELETE FROM documents');
    assert.deepEqual(rows(db, 'SELECT * FROM doc_versions'), []);
  });
});

test('filled.migration: documents and versions of before keep their rows, places and rules', (t) => {
  const shipped = shippedMigrations();
  const at = shipped.findIndex((m) => m.name.endsWith('_documents_from_files.sql'));
  assert.ok(at > 0);
  const old = tempStore(t, { migrations: shipped.slice(0, at) });
  const state = (n: number): string => ['draft', 'finished', 'delivered'][n % 3] ?? '';
  const before = old.raw((db) => {
    for (const n of [5, 4, 3, 2]) {
      db.prepare(
        `INSERT INTO documents (id, thread_id, run_id, bot, space, kind, title, style_digest, current, state, rounds,
           spent, created_at) VALUES (?, 'thr', 'run', 'main', 'work', 'contract', ?, 'd', 2, ?, 1, 7, ?)`,
      ).run(id('doc', n), `Lease ${n}`, state(n), n);
      for (const v of [2, 1])
        db.prepare(
          `INSERT INTO doc_versions (doc_id, n, parent, made_by, sha256, finished, labels, tree, fields, findings,
             created_at) VALUES (?, ?, ?, 'run', ?, 1, '{}', '[]', '[]', '[]', ?)`,
        ).run(id('doc', n), v, v === 2 ? 1 : null, String(v).repeat(64), v);
    }
    db.prepare('DELETE FROM documents WHERE id = ?').run(id('doc', 4));
    return ['documents', 'doc_versions'].map((name) =>
      rows(db, `SELECT rowid AS at, * FROM ${name} ORDER BY at`),
    );
  });
  old.close();
  tempStore(t, { dir: old.dir, migrations: shipped.slice(0, at + 1) }).raw((db) => {
    const after = ['documents', 'doc_versions'].map((name) =>
      rows(db, `SELECT rowid AS at, * FROM ${name} ORDER BY at`),
    );
    assert.equal(before[1]?.length, 6);
    assert.deepEqual(after, [
      // What a build cost was never counted.
      before[0]?.map((r) => ({
        ...Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'rounds' && k !== 'spent')),
        ...{ form_sha: null, form_body: null, given_out: r['state'] === 'delivered' ? 2 : null },
      })),
      before[1]?.map((r) => ({ ...r, format: 'pdf' })),
    ]);
    assert.deepEqual(rows(db, 'PRAGMA foreign_key_check'), []);
    assert.deepEqual(
      rows(
        db,
        "SELECT name FROM sqlite_schema WHERE instr(sql, 'documents_next') OR instr(sql, 'doc_versions_next')",
      ),
      [],
    );
    db.exec('PRAGMA foreign_keys = ON; DELETE FROM documents');
    assert.deepEqual(rows(db, 'SELECT * FROM doc_versions'), []);
  });
});
