import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { test } from 'node:test';
import type { Reader } from '../../src/engine/rows.ts';
import type { Tx } from '../../src/store/index.ts';
import { HOST_TABLES } from '../../src/store/host-tables.ts';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { answersBefore } from '../../src/tasks/teach/offered.ts';
import { teachDay } from '../support/teach-day.ts';
import { randomFrom } from '../support/temp-store.ts';

// Before the first answer to a typed message, code looks whether it takes up an offer of the last one. In a talk of a
// year that look once took half a minute in which nothing else ran. Plans say how it goes; no test here looks at a clock.

const id = (kind: string, name: string | number): string => `${kind}_${String(name).padStart(26, '0')}`;
/** A step of a plan, and the one that it is a part of. */
interface Step {
  id: number;
  parent: number;
  does: string;
}
/** Whether a talk, or all messages, are gone through again for each row of something. A look by an id or a run is none. */
function walksAgain(plan: readonly Step[]): boolean {
  const isAgain = (s: Step): boolean => {
    const above = plan.find((x) => x.id === s.parent);
    return above !== undefined && (above.does.startsWith('CORRELATED') || isAgain(above));
  };
  return plan.some(
    (s) => /^(?:SCAN (?:messages|m)\b|SEARCH (?:messages|m)\b.*\(thread_id=\?)/.test(s.does) && isAgain(s),
  );
}
/** The tables as they ship, with nothing in them, and what is asked of them. */
function tables() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  for (const m of shippedMigrations()) db.exec(m.sql);
  db.exec(HOST_TABLES);
  const asked = new Set<string>();
  const r = {
    prepare(sql: string) {
      asked.add(sql);
      const s = db.prepare(sql);
      return {
        get: (p: SQLInputValue[] = []) => s.get(...p),
        all: (p: SQLInputValue[] = []) => s.all(...p),
      };
    },
  } as unknown as Reader;
  const says = db.prepare(
    `INSERT INTO messages (n, id, thread_id, role, source, blocks, origin, created_at)
     VALUES (?, ?, ?, ?, 'system', ?, 'system', 0)`,
  );
  return {
    ...{ db, r, asked },
    says: (n: number, thread: string, role: string, blocks: object[]) =>
      says.run(n, id('msg', n), id('thr', thread), role, JSON.stringify(blocks)),
    planOf: (sql: string): Step[] =>
      db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((p) => ({ id: Number(p['id']), parent: Number(p['parent']), does: String(p['detail']) })),
  };
}

test('offer_long_talk.plan: a typed message goes through no talk again for each message in it', async (t) => {
  const d = await teachDay(t);
  const thread = await d.thread();
  await d.ask(thread, 'How is the weather today?');
  const asked = new Set<string>();
  /** A transaction is known by its object, so that one is changed and not wrapped. */
  const noting = <R extends object>(r: R): R => {
    const { prepare } = r as unknown as Pick<Tx, 'prepare'>;
    return Object.assign(r, {
      prepare(sql: string): ReturnType<Tx['prepare']> {
        asked.add(sql);
        return prepare.call(r, sql);
      },
    });
  };
  const [readTx, tx] = [d.store.readTx.bind(d.store), d.store.tx.bind(d.store)];
  d.store.readTx = (fn) => readTx((r) => fn(noting(r)));
  d.store.tx = (fn) => tx((r) => fn(noting(r)));
  await d.ask(thread, 'And how will it be tomorrow?');

  const x = tables();
  const questions = [...asked].filter(
    (sql) => /^\s*(?:SELECT|WITH)\b/i.test(sql) && /\bmessages\b/.test(sql),
  );
  assert.ok(questions.length > 5);
  assert.deepEqual(
    questions.filter((sql) => walksAgain(x.planOf(sql))),
    [],
  );

  x.says(1, 'one', 'owner', []);
  x.says(2, 'one', 'bot', []);
  x.says(3, 'one', 'owner', []);
  assert.equal(answersBefore(x.r, id('thr', 'one'), id('msg', 3)).length, 1);
  for (const sql of x.asked) {
    assert.ok(asked.has(sql), `the daemon asks this before it answers: ${sql}`);
    const plan = x
      .planOf(sql)
      .map((s) => s.does)
      // Whether its run had a number from Apple Health is one look by its key (R-642).
      .filter((does) => does !== 'USING INDEX sqlite_autoindex_health_runs_1 FOR IN-OPERATOR')
      .join('\n');
    // By the number of the message, or by its id.
    assert.match(
      plan,
      /^SEARCH messages USING (?:INTEGER PRIMARY KEY|.*INDEX sqlite_autoindex_\w+ \(id=\?\))/,
    );
    assert.doesNotMatch(plan, /\n|CORRELATED|TEMP B-TREE/, sql);
  }
});

/** The statement as it was, which looked for the owner's last message anew for each one of the bot. */
const BEFORE = `SELECT m.blocks FROM messages m, (SELECT n FROM messages WHERE id = ?1) this
  WHERE m.thread_id = ?2 AND m.role = 'bot' AND m.n < this.n
    AND m.n > ifnull((SELECT max(n) FROM messages WHERE thread_id = ?2 AND role = 'owner' AND n < this.n), 0)
  ORDER BY m.n`;

test('offer_long_talk.same: it finds the same answers in the same order as the statement before it', () => {
  const x = tables();
  const random = randomFrom(913);
  const threads = ['one', 'two', 'three'];
  const MOST = 300;
  for (let n = 1; n <= MOST; n++) {
    const role = ['owner', 'owner', 'owner', 'bot', 'bot', 'bot', 'bot', 'system', 'peer'][random(9)] ?? '';
    const text = { type: 'text', text: `said ${n}` };
    const offer = { type: 'receipt', change: 'offered', item: id('itm', n), messageId: id('msg', n - 1) };
    // A purge leaves nothing of a message, or its row without words.
    const blocks = random(10) === 0 ? [] : role === 'bot' && random(3) === 0 ? [text, offer] : [text];
    x.says(n, threads[random(3)] ?? '', role, blocks);
  }
  for (let n = 1; n <= MOST; n++)
    if (random(8) === 0) x.db.prepare('DELETE FROM messages WHERE n = ?').run(n);

  const old = x.db.prepare(BEFORE);
  const role = x.db.prepare('SELECT role FROM messages WHERE id = ? AND thread_id = ?');
  const met = { none: 0, one: 0, several: 0, offered: 0, gone: 0, elsewhere: 0 };
  for (let n = 1; n <= MOST + 1; n++)
    for (const thread of threads.map((name) => id('thr', name))) {
      const message = id('msg', n);
      const was = old.all(message, thread).map((row) => JSON.parse(String(row['blocks'])) as unknown);
      const found = answersBefore(x.r, thread, message);
      assert.deepEqual(found, was, `${message} in ${thread}`);
      met[was.length === 0 ? 'none' : was.length === 1 ? 'one' : 'several']++;
      if (JSON.stringify(was).includes('"offered"')) met.offered++;
      if (x.db.prepare('SELECT 1 FROM messages WHERE id = ?').get(message) === undefined) met.gone++;
      else if (role.get(message, thread) === undefined) met.elsewhere++;
    }
  for (const [what, times] of Object.entries(met)) assert.ok(times > 20, `${what}: ${times}`);
});

test('offer_long_talk.same: before the first word of the owner, all that the bot has said counts', () => {
  const x = tables();
  const said = (n: number) => [{ type: 'text', text: `said ${n}` }];
  x.says(1, 'one', 'bot', said(1));
  x.says(2, 'two', 'owner', said(2));
  x.says(3, 'one', 'bot', said(3));
  x.says(4, 'one', 'owner', said(4));
  x.says(5, 'two', 'bot', said(5));
  x.says(6, 'one', 'owner', said(6));
  const before = (n: number) => answersBefore(x.r, id('thr', 'one'), id('msg', n));
  assert.deepEqual(before(4), [said(1), said(3)]);
  // The owner has said something since, so the offer in an earlier answer is over.
  assert.deepEqual(before(6), []);
  assert.deepEqual(before(7), [], 'a message that is not there');
});
