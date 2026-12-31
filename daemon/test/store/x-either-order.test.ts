import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { tempStore } from '../support/temp-store.ts';

/**
 * 0111 makes `drafts` and `style_events` anew, for a check goes with no other statement. A new installation runs it by its
 * number. One that is there already has had later ones by then, and runs it after them.
 */
const OURS = '0111_x.sql';
const ANEW = ['drafts', 'style_events'];
const INDEXES = /INDEX \w+ ON (drafts|style_events)\b/;
const id = (prefix: string, n: number): string => `${prefix}_${String(n).padStart(26, '0')}`;
type Row = Record<string, unknown>;
const all = (db: DatabaseSync, sql: string, ...values: string[]): Row[] =>
  db
    .prepare(sql)
    .all(...values)
    .map((r) => ({ ...r }));

/** Everything that the database is made of, in words that say the same however a table came to be. */
function madeOf(db: DatabaseSync): Record<string, unknown> {
  const sqlOf = new Map(
    all(db, 'SELECT name, sql FROM sqlite_schema').map((r) => [String(r['name']), r['sql']]),
  );
  const text = (name: string): string => {
    const sql = sqlOf.get(name);
    return (typeof sql === 'string' ? sql : '').replaceAll(/--[^\n]*|\s+/g, ' ');
  };
  const tables = all(
    db,
    "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' ORDER BY name",
  ).map((r) => String(r['name']));
  return Object.fromEntries(
    tables.map((name) => [
      name,
      {
        columns: all(db, 'SELECT * FROM pragma_table_xinfo(?)', name),
        points: all(db, 'SELECT * FROM pragma_foreign_key_list(?)', name),
        checks: checksIn(text(name)),
        isStrict: /\bSTRICT\s*$/.test(text(name)),
        beside: all(
          db,
          "SELECT type, name FROM sqlite_schema WHERE tbl_name = ? AND type IN ('index', 'trigger') ORDER BY name",
          name,
        ).map((r) => [r['type'], r['name'], text(String(r['name']))]),
      },
    ]),
  );
}
/** Each `CHECK (...)` with all that stands between its brackets. */
function checksIn(sql: string): string[] {
  return [...sql.matchAll(/CHECK \(/g)]
    .map(({ index }) => {
      let depth = 0;
      for (let i = index; i < sql.length; i++) {
        if (sql[i] === '(') depth += 1;
        else if (sql[i] === ')' && --depth === 0) return sql.slice(index, i + 1).replaceAll(' ', '');
      }
      return assert.fail(sql);
    })
    .sort();
}

/** A row in every column, by what it may hold, so that a column that comes later is filled too. */
function fill(db: DatabaseSync, table: string, n: number, given: Row): void {
  const [made] = all(db, 'SELECT sql FROM sqlite_schema WHERE name = ?', table);
  const sql = String(made?.['sql']);
  const columns = all(db, 'SELECT * FROM pragma_table_info(?)', table);
  const values = columns.map((c): string | number => {
    const name = String(c['name']);
    const own = given[name] as string | number | undefined;
    const [, first] = new RegExp(`\\b${name} IN \\('?(\\w+)`).exec(sql) ?? [];
    if (own !== undefined) return own;
    if (first !== undefined) return /^\d+$/.test(first) ? Number(first) : first;
    if (sql.includes(`json_valid(${name})`)) return `{"${name}":${n}}`;
    return c['type'] === 'TEXT' ? `${name} ${n}` : n;
  });
  db.prepare(`INSERT INTO ${table} VALUES (${columns.map(() => '?').join(', ')})`).run(...values);
}
/** Their order is that of their numbers, and it is no order of their ids. */
const rowsOf = (db: DatabaseSync): Row[][] => ANEW.map((x) => all(db, `SELECT * FROM ${x} ORDER BY rowid`));

test('x.either_order: 0111 by its number and 0111 after all later ones make the same database, and lose no part and no row', (t) => {
  const shipped = shippedMigrations();
  const at = shipped.findIndex((m) => m.name === OURS);
  // 0216 and 0305 extend x_holds, a table that first exists with 0111.
  const withoutX = shipped.filter((m) => m.name !== OURS && m.version !== 216 && m.version !== 305);
  // An index that came after 0111 is one that no installation has had without it, and 0111 cannot make it again.
  const others = withoutX.filter((m) => m.version < 111 || !INDEXES.test(m.sql));
  assert.ok(at > 0 && at < shipped.length - 1, 'later ones are here already');

  const filled = (migrations: typeof shipped): { before: Row[][]; made: Row; after: Row[][]; now: Row } => {
    const s = tempStore(t, { migrations });
    const thread = s.thread();
    s.close();
    const { before, made } = s.raw((db) => {
      db.exec('PRAGMA foreign_keys = OFF');
      for (const [i, n] of [7, 3, 5].entries()) {
        const channel = ['mail', 'slack', 'text'][i];
        const context = JSON.stringify({ accepted: n });
        const state = ['open', 'sent', 'expired'][i];
        fill(db, 'drafts', n, { id: id('drf', n), thread_id: thread, channel, context, state });
        fill(db, 'style_events', n, { id: id('sty', n), draft_id: id('drf', 7), channel });
      }
      return { before: rowsOf(db), made: madeOf(db) };
    });
    const next = tempStore(t, { dir: s.dir, migrations: shipped });
    const after = next.raw((db) => {
      assert.deepEqual(all(db, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
      assert.deepEqual(
        all(db, 'PRAGMA foreign_key_check').filter((r) => ANEW.includes(String(r['table']))),
        [],
      );
      const kept = { after: rowsOf(db), now: madeOf(db) };
      // A purge still ends a draft, and X is a channel now.
      db.exec("UPDATE drafts SET text_blob = 'purged:x' WHERE state = 'open'");
      const [ended] = all(db, 'SELECT state, context FROM drafts WHERE id = ?', id('drf', 7));
      assert.deepEqual(ended, { state: 'discarded', context: '{}' });
      for (const table of ANEW) db.exec(`UPDATE ${table} SET channel = 'x'`);
      return kept;
    });
    next.reopen();
    return { before, made, ...after };
  };

  const byNumber = filled(shipped.slice(0, at));
  const last = filled(others);
  const fresh = tempStore(t, { migrations: shipped }).raw(madeOf);
  assert.deepEqual(byNumber.now, fresh);
  assert.deepEqual(last.now, fresh);
  for (const { before, after } of [byNumber, last]) {
    assert.deepEqual(
      before.map((rows) => rows.length),
      [3, 3],
    );
    assert.deepEqual(after, before);
  }
  const without = tempStore(t, { migrations: withoutX }).raw(madeOf);
  // Against the newest database without it: one word more in one check of each, and nothing else is different.
  const [was, is] = [without, last.now].map((x) => JSON.stringify(ANEW.map((name) => x[name])));
  assert.equal(
    is,
    was?.replaceAll("channelIN('mail','slack','text')", "channelIN('mail','slack','text','x')"),
  );
  assert.notEqual(is, was);
  const rest = (x: Row): Row =>
    Object.fromEntries(Object.entries(x).filter(([name]) => !ANEW.includes(name)));
  const added = Object.keys(last.now).filter((name) => !(name in without));
  assert.deepEqual(added.sort(), ['send_series', 'x_holds', 'x_looks']);
  assert.deepEqual(
    rest(Object.fromEntries(Object.entries(last.now).filter(([name]) => !added.includes(name)))),
    rest(without),
  );
  // Whoever points at one of them would lose that when it goes.
  const pointed = Object.entries(without).filter(([, x]) =>
    (x as { points: Row[] }).points.some((p) => ANEW.includes(String(p['table']))),
  );
  assert.deepEqual(pointed, []);
});

test('x.versions: existing drafts supply the ids of an edited question across a restart', (t) => {
  const shipped = shippedMigrations();
  const s = tempStore(t, { migrations: shipped.filter((m) => m.version !== 188) });
  const thread = s.thread();
  s.raw((db) => {
    const versions = ['111', '222', '333'];
    for (const [i, history] of [versions, versions.slice(0, 2), ['444', 'bad']].entries()) {
      const context = JSON.stringify({ shown: { versions: history } });
      fill(db, 'drafts', i, { id: id('drf', i), thread_id: thread, channel: 'x', context, state: 'open' });
    }
  });
  const next = tempStore(t, { dir: s.dir, migrations: shipped });
  next.reopen();
  const seen = next.raw((db) => all(db, 'SELECT * FROM x_post_versions ORDER BY revision'));
  assert.deepEqual(
    seen.map((row) => [row['post_id'], row['original_id'], row['revision']]),
    [
      ['111', '111', 0],
      ['222', '111', 1],
      ['333', '111', 2],
    ],
  );
});

test('x.holds: an older browser claim has no evidence that it was text alone', (t) => {
  const shipped = shippedMigrations();
  const old = tempStore(t, { migrations: shipped.filter((m) => m.version !== 216 && m.version !== 305) });
  old.raw((db) =>
    db.exec(`INSERT INTO x_holds (id, "from", ref, intent_id, text_digest, state, opened_at, created_at)
    VALUES ('old', 'browser', 'press', 'order', 'caption', 'unresolved', 1, 1)`),
  );
  const next = tempStore(t, { dir: old.dir, migrations: shipped });
  assert.deepEqual(
    next.raw((db) => all(db, 'SELECT browser_content, poll_digest, state FROM x_holds')),
    [{ browser_content: null, poll_digest: null, state: 'unresolved' }],
  );
});

test('x.holds: a caption from before poll choices were recorded stays open on upgrade', (t) => {
  const shipped = shippedMigrations();
  const old = tempStore(t, { migrations: shipped.filter((m) => m.version !== 305) });
  old.raw((db) =>
    db.exec(`INSERT INTO x_holds (id, "from", ref, intent_id, text_digest, state, opened_at, created_at, browser_content)
    VALUES ('poll', 'browser', 'press', 'order', 'caption', 'unresolved', 1, 1, 'text')`),
  );
  const next = tempStore(t, { dir: old.dir, migrations: shipped });
  assert.deepEqual(
    next.raw((db) => all(db, 'SELECT text_digest, browser_content, poll_digest, state FROM x_holds')),
    [{ text_digest: 'caption', browser_content: null, poll_digest: null, state: 'unresolved' }],
  );
});
