import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import { shownTo } from '../../src/bots/delegation/sources.ts';
import type { Reader } from '../../src/engine/rows.ts';
import { ownWords } from '../../src/memory/pass/own-words.ts';
import { holds, plain } from '../../src/memory/tombstones.ts';
import { type Entry, noted, textPart, userEntry } from '../../src/runtime/history.ts';
import { wordsLine } from '../../src/runtime/notes.ts';
import type { Opening } from '../../src/runtime/session.ts';
import { HOST_TABLES } from '../../src/store/host-tables.ts';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { NONE } from '../../src/tools/labels.ts';
import { randomFrom, typed } from '../support/temp-store.ts';

// Whether a bot was shown something decides what it may tell another one without a question. For that code looks whether
// the message in which the owner told it still stands in the chat. No test here looks at a clock.

const id = (kind: string, name: string | number): string => `${kind}_${String(name).padStart(26, '0')}`;
const THREADS = ['one', 'two', 'three', 'four'].map((name) => id('thr', name));

/** The tables as they ship, with nothing in them, and each statement about events that was run. */
function tables() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  for (const m of shippedMigrations()) db.exec(m.sql);
  db.exec(HOST_TABLES);
  const looks: string[] = [];
  const noting = <T>(sql: string, fn: () => T): T => {
    if (/\bevents\b/.test(sql)) looks.push(sql);
    return fn();
  };
  const r = {
    prepare(sql: string) {
      const s = db.prepare(sql);
      return {
        get: (p: SQLInputValue[] = []) => noting(sql, () => s.get(...p)),
        all: (p: SQLInputValue[] = []) => noting(sql, () => s.all(...p)),
      };
    },
  } as unknown as Reader;
  for (const thread of THREADS)
    db.prepare(
      `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
       VALUES (?, 'main', 'work', 'A thread', 1, '{}', '[]', 0)`,
    ).run(thread);
  let seq = 0;
  const event = (thread: string, type: string, payload: object, at: number): number => {
    db.prepare(
      'INSERT INTO events (seq, thread_id, tseq, type, payload, at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(++seq, thread, seq, type, JSON.stringify(payload), at, at);
    return seq;
  };
  return {
    ...{ db, r, looks, event },
    /** `isPurged`: the event has kept its number and nothing else. */
    says(
      n: number,
      thread: string,
      o: { text: string; run: string; at: number; isPurged?: boolean },
    ): number {
      db.prepare(
        `INSERT INTO messages (n, id, thread_id, role, source, blocks, run_id, origin, created_at)
         VALUES (?, ?, ?, 'owner', 'owner', ?, ?, 'owner', ?)`,
      ).run(n, id('msg', n), thread, JSON.stringify(typed(o.text)), o.run, o.at);
      const whole = { message: { id: id('msg', n), threadId: thread, role: 'owner' } };
      return event(thread, 'message.created', o.isPurged === true ? { purged: 'tmb' } : whole, o.at);
    },
    begins: (thread: string, o: { at: number; fromSeq: number; opening: string | null }) =>
      db
        .prepare(
          `INSERT INTO sessions (id, thread_id, session_no, reason, prefix_sha, prefix_blob, started_at,
             observation_blob, labels, created_at, from_seq) VALUES (?, ?, 1, 'compaction', '', '', ?, ?, '{}', ?, ?)`,
        )
        .run(id('ses', thread), thread, o.at, o.opening, o.at, o.fromSeq),
  };
}
type Tables = ReturnType<typeof tables>;

/** `notes`: what they say. Without it they quote the words, as after a shortening; else those are only kept beside. */
function openingOf(runs: readonly string[], texts: readonly string[], notes?: string): Opening {
  const words = texts.map((text) => ({ at: 0, text }));
  const said = notes ?? words.map((w) => wordsLine(w, 'UTC')).join('\n');
  const entries = runs.map((run, i): Entry => {
    const kind = i % 4 === 3 ? 'bot' : 'owner';
    return { role: kind === 'bot' ? 'assistant' : 'user', run, parts: [textPart(kind, 'So.', NONE)] };
  });
  return {
    ...{ v: 2, notes: '', words },
    entries: [userEntry(noted('notes', `, in short:\n${said}`, NONE)), ...entries],
  };
}
const stands = (
  x: Tables,
  thread: string,
  opening: Opening | null,
  value = 'Nobody says this',
): ((n: number) => boolean) => {
  const isShown = shownTo(x.r, { id: id('run', 'now'), threadId: thread }, () =>
    opening === null ? null : Buffer.from(JSON.stringify(opening)),
  );
  return (n) => isShown({ id: id('fct', n), value, sourceMsg: id('msg', n) });
};

/** As it was, with the event of each message looked for among all of its chat. */
function stoodBefore(
  x: Tables,
  thread: string,
  s: { at: number; fromSeq: number; opening: Opening | null; isQuoted: boolean },
): (n: number) => boolean {
  const find = x.db.prepare(
    `SELECT m.run_id, m.created_at, m.blocks, e.seq FROM messages m
       JOIN events e ON e.thread_id = m.thread_id AND e.type = 'message.created'
         AND json_extract(e.payload, '$.message.id') = m.id
     WHERE m.id = ? AND m.thread_id = ?`,
  );
  const runs = new Set(
    s.opening?.entries.flatMap((e) => (e.parts.some((p) => p.kind === 'owner') ? [e.run] : [])),
  );
  return (n) => {
    const m = find.get(id('msg', n), thread);
    if (m === undefined || Number(m['seq']) <= s.fromSeq) return false;
    if (s.opening === null || Number(m['created_at']) >= s.at) return true;
    const text = plain(ownWords(JSON.parse(String(m['blocks'])) as MessageBlock[]));
    return (
      runs.has(String(m['run_id'])) || (s.isQuoted && s.opening.words.some((w) => holds(plain(w.text), text)))
    );
  };
}

test('shown_long_chat.same: the same messages stand as when the event of each was looked for first', () => {
  const MOST = 400;
  const met = { stands: 0, not: 0, purged: 0, beforeReset: 0, elsewhere: 0 };
  for (const seed of [1, 2, 3]) {
    const x = tables();
    const random = randomFrom(930 + seed);
    const said = new Map<
      number,
      { thread: string; text: string; run: string; seq: number; isPurged: boolean }
    >();
    for (let n = 1; n <= MOST; n++) {
      const thread = THREADS[random(4)] ?? '';
      const [text, run] = [`${random(6) === 0 ? 'Yes' : `said ${n}`}.`, id('run', Math.floor(n / 3))];
      const isPurged = random(8) === 0;
      // Several have one time, as a reset and a message can.
      const seq = x.says(n, thread, { text, run, at: Math.floor(n / 5), isPurged });
      said.set(n, { thread, text, run, seq, isPurged });
      for (let i = random(3); i > 0; i--) x.event(thread, 'run.changed', { run: { id: run } }, 0);
    }
    for (const [i, thread] of THREADS.entries()) {
      const own = [...said.values()].filter((m) => m.thread === thread);
      const some = own.filter(() => random(5) === 0);
      // With and without a summary, and with and without a reset before it. One quotes the owner's words, one does not.
      const isQuoted = i === 1;
      const opening =
        i % 2 === 0
          ? null
          : openingOf(
              some.map((m) => m.run),
              some.map((m) => `And so: ${m.text}`),
              isQuoted ? undefined : 'It was quiet.',
            );
      const fromSeq = i < 2 ? 0 : (own[Math.floor(own.length / 3)]?.seq ?? 0);
      const at = Math.floor((MOST * 0.8) / 5);
      x.begins(thread, { at, fromSeq, opening: opening === null ? null : 'opening' });
      const [is, was] = [
        stands(x, thread, opening),
        stoodBefore(x, thread, { at, fromSeq, opening, isQuoted }),
      ];
      for (let n = 1; n <= MOST + 1; n++) {
        assert.equal(is(n), was(n), `message ${n} in ${thread}, seed ${seed}`);
        met[was(n) ? 'stands' : 'not']++;
        const m = said.get(n);
        if (m?.thread !== thread) met.elsewhere++;
        else if (m.isPurged) met.purged++;
        else if (m.seq <= fromSeq) met.beforeReset++;
      }
    }
  }
  for (const [what, times] of Object.entries(met)) assert.ok(times > 50, `${what}: ${times}`);
});

test('shown_long_chat.noted: what the notes say was shown, and the words kept for the next ones were not', () => {
  const x = tables();
  const [thread = ''] = THREADS;
  for (let n = 1; n <= 3; n++) x.says(n, thread, { text: `said ${n}.`, run: id('run', n), at: n });
  x.begins(thread, { at: 10, fromSeq: 0, opening: 'opening' });
  const shown = (notes?: string, value?: string): boolean[] =>
    [1, 2, 3].map(stands(x, thread, openingOf([id('run', 3)], ['said 2.'], notes), value));
  assert.deepEqual(shown('A quiet time.'), [false, false, true]);
  assert.deepEqual(shown(), [false, true, true]);
  // The notes of code give a long message only in part, and those of a model tell it in other words.
  assert.deepEqual(shown('- The owner wrote: my desk is 4417-B, and', '4417-B'), [true, true, true]);
  assert.deepEqual(shown('- The owner wrote: my desk is 4417-B, and', '17-B'), [false, false, true]);
});

test('shown_long_chat.looks: what a summary has replaced needs no look through the chat, and the rest one from its end', () => {
  const x = tables();
  const [thread = ''] = THREADS;
  const LAST = 300;
  for (let n = 1; n <= LAST; n++) x.says(n, thread, { text: `said ${n}.`, run: id('run', n), at: n });
  x.begins(thread, { at: LAST - 10, fromSeq: 0, opening: 'opening' });
  const is = stands(x, thread, openingOf([id('run', 280)], ['said 270.']));
  assert.deepEqual([is(1), is(100), is(269)], [false, false, false]);
  assert.equal(x.looks.length, 0, 'old ones');

  assert.deepEqual([is(LAST), is(280), is(270)], [true, true, true]);
  assert.equal(x.looks.length, 3);
  const [sql = '', ...more] = new Set(x.looks);
  assert.deepEqual(more, []);
  assert.match(sql, /ORDER BY seq DESC LIMIT 1\s*$/);
  const plan = x.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
  assert.equal(plan.length, 1);
  assert.match(
    String(plan[0]?.['detail']),
    /^SEARCH events USING INDEX events_messages \(thread_id=\? AND (?:seq|rowid)>\?\)$/,
  );
});

test('shown_long_chat.forked: what was said in the talk that this one goes on from stands as its session has it', () => {
  const x = tables();
  const [old = '', now = '', other = ''] = THREADS;
  for (let n = 1; n <= 6; n++)
    x.says(n, n === 6 ? other : old, { text: `said ${n}.`, run: id('run', n), at: n });
  x.db
    .prepare(
      `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, forked_from, forked_message,
         forked_seq, created_at) VALUES (?, 'main', 'work', '', 1, '{}', '[]', ?, ?, 4, 7)`,
    )
    .run(id('thr', 'fork'), old, id('msg', 4));
  const fork = id('thr', 'fork');
  const opening = openingOf(
    [2, 3, 5, 6].map((n) => id('run', n)),
    ['said 1.'],
  );
  x.begins(fork, { at: 8, fromSeq: 0, opening: 'opening' });
  const is = stands(x, fork, opening);
  // The fourth is not in its session, the fifth came after it had left, and the sixth is of another talk.
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(is), [true, true, true, false, false, false]);
  x.db.prepare('UPDATE sessions SET from_seq = 6 WHERE thread_id = ?').run(fork);
  assert.equal(stands(x, fork, opening)(2), false, 'not after a reset');
  assert.equal(stands(x, now, opening)(2), false, 'nor in a talk that began by itself');
});
