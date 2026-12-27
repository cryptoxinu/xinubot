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

test('redaction.migration: every job and every card survives with its place, its indexes and its trigger', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_redaction_and_documents.sql'));
  assert.ok(mine > 0);
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const thread = old.thread();
  const before = old.raw((db) => {
    const job = db.prepare(
      `INSERT INTO file_jobs (id, thread_id, run_id, bot, space, kind, route, state, draft, labels, args, checks,
         outputs, fault, is_giving, ended_at, created_at)
       VALUES (?, ?, 'run_1', 'main', 'work', ?, 'library', ?, 0, '{}', '{}', '[]', ?, NULL, 0, ?, ?)`,
    );
    const card = db.prepare(
      `INSERT INTO cards (id, thread_id, kind, state, body, created_by, labels, fallback, created_at)
       VALUES (?, ?, ?, 'open', ?, 'bot', '{}', ?, ?)`,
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
      card.run(id('crd', 40 - i), thread, i === 0 ? 'files' : 'text', `{"n":${i}}`, i ? 'words' : null, i);
    }
    db.exec("DELETE FROM file_jobs WHERE kind = 'pdf.ocr'; DELETE FROM cards WHERE created_at = 1");
    return [tableOf(db, 'file_jobs'), tableOf(db, 'cards')];
  });
  tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) }).raw((db) => {
    assert.deepEqual([tableOf(db, 'file_jobs'), tableOf(db, 'cards')], before);
    assert.deepEqual(rows(db, 'PRAGMA foreign_key_check'), []);
    assert.deepEqual(
      rows(
        db,
        "SELECT name FROM sqlite_schema WHERE instr(sql, 'file_jobs_next') OR instr(sql, 'cards_next')",
      ),
      [],
    );
    for (const [i, kind] of KINDS.entries())
      db.prepare(
        `INSERT INTO file_jobs SELECT ?, thread_id, run_id, bot, space, ?, 'owner', 'review', 1, labels, args, checks,
           outputs, fault, 0, NULL, created_at FROM file_jobs LIMIT 1`,
      ).run(id('fjb', 100 + i), kind);
  });
});

test('documents.migration: a version stands as it was made, and goes with its document', (t) => {
  const store = tempStore(t);
  store.raw((db) => {
    db.prepare(
      `INSERT INTO documents (id, thread_id, run_id, bot, space, kind, title, style_digest, current, state, rounds,
         spent, created_at) VALUES (?, 'thr', 'run', 'main', 'work', 'contract', 'The lease', 'd', 1, 'draft', 0, 0, 0)`,
    ).run(id('doc', 1));
    db.prepare(
      `INSERT INTO doc_versions (doc_id, n, made_by, sha256, finished, labels, tree, fields, findings, created_at)
       VALUES (?, 1, 'run', ?, 1, '{}', '[]', '[]', '[]', 0)`,
    ).run(id('doc', 1), 'a'.repeat(64));
    for (const change of ['n = 2', "sha256 = 'b'", 'finished = 0'])
      assert.throws(() => db.exec(`UPDATE doc_versions SET ${change}`), /never changed/, change);
    // Words that went into the vault leave a version too.
    db.exec(`UPDATE doc_versions SET fields = '[1]'`);
    db.exec('PRAGMA foreign_keys = ON; DELETE FROM documents');
    assert.deepEqual(rows(db, 'SELECT * FROM doc_versions'), []);
  });
});
