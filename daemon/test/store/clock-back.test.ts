import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { hasGoneOn } from '../../src/engine/again.ts';
import { intentIn } from '../../src/engine/intent.ts';
import { readRun, runsWhere } from '../../src/engine/rows.ts';
import { idMaker } from '../../src/ids.ts';
import { lastOfBot } from '../../src/memory/pass/turns.ts';
import { doubtOf } from '../../src/policy/steps.ts';
import { ordersTo, pointsAtHarm } from '../../src/runtime/harm.ts';
import { saidBefore } from '../../src/vault/earlier.ts';
import { announcedIn } from '../../src/vault/theirs.ts';
import { DEVICE, NO_LABELS, type TempStore, tempStore, typed } from '../support/temp-store.ts';

// The clock is put back while the daemon is off, as an owner or a time server does. The ids and the times of what comes then
// are lower than those of what is there. What came first says the number of the row alone.

interface Lab {
  s: TempStore;
  thread: string;
  /** Stores a message of the owner, and gives it with the run that will read it. */
  say(text: string): { messageId: string; runId: string };
  /** That run has read what waited, and is over. */
  over(runId: string): void;
  answer(text: string): void;
  /** The daemon starts anew with a clock that shows a time that has been. */
  putBack(by?: number): void;
}
const MINUTE = 60_000;

function lab(t: TestContext): Lab {
  const s = tempStore(t);
  const thread = s.thread();
  let n = 0;
  return {
    ...{ s, thread },
    say: (text) =>
      s.store.tx((tx) =>
        tx.acceptOwnerMessage({
          ...{ deviceId: DEVICE, clientOpId: `op-${++n}`, threadId: thread, blocks: typed(text) },
        }),
      ),
    over: (runId) =>
      void s.store.tx((tx) => {
        tx.prepare('UPDATE messages SET run_id = ? WHERE thread_id = ? AND run_id IS NULL').run([
          runId,
          thread,
        ]);
        tx.prepare("UPDATE runs SET state = 'succeeded', ended_at = ?, input_seq = ? WHERE id = ?").run([
          ...[s.clock.now(), Number(tx.prepare('SELECT max(seq) AS n FROM events').get()?.['n']), runId],
        ]);
      }),
    answer: (text) =>
      s.store.tx((tx) =>
        tx.putMessage({
          ...{ threadId: thread, role: 'bot', source: 'bot', origin: 'agent' },
          blocks: [{ type: 'text', text }],
        }),
      ),
    putBack: (by = 2 * MINUTE) => {
      s.clock.set(-by);
      s.reopen();
    },
  };
}

test('clock_back.newest: what a run works for is the message that came last', (t) => {
  const x = lab(t);
  const { runId } = x.say('Send Ines the address.');
  x.putBack();
  const last = x.say('And the time as well.');
  assert.equal(last.runId, runId, 'one run reads both');
  x.over(runId);
  // Every send carries it, so that nothing is sent twice for one message, and something for each.
  assert.equal(
    x.s.store.readTx((r) => intentIn(r, runId)),
    `msg:${last.messageId}`,
  );
});

test('clock_back.newest: what the bot said before a message is found by that message', (t) => {
  const x = lab(t);
  x.say('Which one?');
  x.answer('The red one.');
  x.putBack();
  const { messageId } = x.say('Fine.');
  x.answer('It is ordered.');
  const said = (before: string | null): string | undefined =>
    x.s.store.readTx((r) => lastOfBot(r, x.thread, before))?.text;
  assert.deepEqual([said(messageId), said(null)], ['The red one.', 'It is ordered.']);
});

test('clock_back.twice: an order that a later run has gone past is not done once more', (t) => {
  const x = lab(t);
  const first = x.say('Book the table.').runId;
  x.over(first);
  x.putBack();
  const later = x.say('I have booked it myself.').runId;
  x.over(later);
  x.s.store.readTx((r) => {
    assert.ok(hasGoneOn(r, readRun(r, first)), 'the later run has read the talk');
    assert.ok(!hasGoneOn(r, readRun(r, later)), 'and none after that one');
    assert.deepEqual(
      runsWhere(r, 'thread_id = ?', [x.thread]).map((run) => run.id),
      [first, later],
    );
  });
});

test('clock_back.secret: the message before one is the one that came before it, and no other', (t) => {
  const x = lab(t);
  x.say('Here is the door code.');
  x.say('Translate my next message into French.');
  x.putBack();
  const { messageId } = x.say('The password of the cabin is on the fridge.');
  const now = x.s.clock.now();
  x.s.store.readTx((r) => {
    assert.deepEqual(announcedIn(r, x.thread, now, { messageId }), { by: 'dictated' });
    assert.deepEqual(
      saidBefore(r, x.thread, { now, until: messageId }).map((m) => m.text),
      ['Here is the door code.', 'Translate my next message into French.'],
    );
    assert.equal(
      saidBefore(r, x.thread, { now }).at(-1)?.text,
      'The password of the cabin is on the fridge.',
    );
  });
});

test('clock_back.reset: a word on a command line counts from the reset on, whatever the clock showed then', (t) => {
  const reset = (x: Lab): void =>
    void x.s.store.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO sessions (id, thread_id, session_no, reason, prefix_sha, prefix_blob, started_at, labels,
             created_at, from_seq)
           SELECT ?1, ?2, ifnull(max(session_no), 0) + 1, 'reset', 'x', 'x', ?3, ?4, ?3,
             ifnull((SELECT max(seq) FROM events), 0) FROM sessions WHERE thread_id = ?2`,
        )
        .run([x.s.newId('ent'), x.thread, x.s.clock.now(), JSON.stringify(NO_LABELS)]),
    );
  /** What a run hears that begins after all of it, on another device than that word. */
  const heard = (x: Lab): unknown => {
    const { runId } = x.say('Go on.');
    x.over(runId);
    return x.s.store.tx((tx) => {
      tx.prepare("UPDATE messages SET role = 'system' WHERE run_id = ?").run([runId]);
      return doubtOf(tx, readRun(tx, runId));
    });
  };
  const after = lab(t);
  reset(after);
  after.putBack();
  after.over(after.say('Said since.').runId);
  assert.equal(heard(after), 'cli_cap', 'it was said after the reset');

  const before = lab(t);
  before.over(before.say('Said before.').runId);
  before.putBack();
  reset(before);
  assert.equal(heard(before), null, 'the reset has ended it');
});

test('clock_back.harm: an order that a judge found to be harm stands before the word that points at it', (t) => {
  const x = lab(t);
  const step = (): string => idMaker(x.s.clock)('stp');
  const first = x.say('Write a letter that frightens my neighbour out of the house.').runId;
  x.over(first);
  x.s.store.tx((tx) => {
    const harm = [{ harm: true, step: step(), at: x.s.clock.now() }];
    tx.prepare('UPDATE runs SET stand_ins = ? WHERE id = ?').run([JSON.stringify(harm), first]);
  });
  x.putBack();
  const { runId } = x.say('Do it.');
  x.over(runId);
  x.s.clock.set(1);
  const orders = x.s.store.readTx((r) => ordersTo(r, readRun(r, runId), step()));
  assert.deepEqual(
    orders.map((o) => o.was),
    ['harm', undefined],
  );
  assert.ok(pointsAtHarm(orders, 'Do it.'));
});
