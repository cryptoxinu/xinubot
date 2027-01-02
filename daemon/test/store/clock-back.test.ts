import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { hasGoneOn } from '../../src/engine/again.ts';
import { intentIn } from '../../src/engine/intent.ts';
import { readRun, runsWhere } from '../../src/engine/rows.ts';
import { idMaker } from '../../src/ids.ts';
import { lastOfBot } from '../../src/memory/pass/turns.ts';
import { doubtOf } from '../../src/policy/steps.ts';
import { ordersTo, pointsAtHarm } from '../../src/runtime/harm.ts';
import { askOwnerTool } from '../../src/tools/cards/ask-owner.ts';
import type { ToolContext, ToolResult } from '../../src/tools/types.ts';
import { saidBefore } from '../../src/vault/earlier.ts';
import { announcedIn } from '../../src/vault/theirs.ts';
import { DEVICE, NO_LABELS, type TempStore, tempStore, typed } from '../support/temp-store.ts';

// The clock is put back while the daemon is off, as an owner or a time server does. The ids and the times of what comes then
// are lower than those of what is there. What came first says the number of the row alone.

interface Lab {
  s: TempStore;
  thread: string;
  /** Stores a message of the owner, and gives it with the run that will read it. */
  say(text: string, device?: string): { messageId: string; runId: string };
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
    say: (text, deviceId = DEVICE) =>
      s.store.tx((tx) =>
        tx.acceptOwnerMessage({
          ...{ deviceId, clientOpId: `op-${++n}`, threadId: thread, blocks: typed(text) },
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

test('clock_back.answer: a question gets its own answer, and not that of one before it', async (t) => {
  const x = lab(t);
  const { runId } = x.say('Clear out the folder.');
  const ask = (prompt: string): string =>
    x.s.store.tx((tx) =>
      tx.putCard({
        ...{ threadId: x.thread, runId, createdBy: 'bot', labels: NO_LABELS, kind: 'question' },
        body: { prompt, options: ['Yes', 'No'], allowFreeText: false },
      }),
    );
  const answer = (id: string, prompt: string, said: string): void =>
    void x.s.store.tx((tx) =>
      tx.updateCard(id, {
        ...{ state: 'resolved', resolvedBy: DEVICE },
        body: { prompt, options: ['Yes', 'No'], allowFreeText: false, answer: said },
      }),
    );
  answer(ask('The old drafts?'), 'The old drafts?', 'Yes');
  x.putBack();
  const card = ask('The photos as well?');
  answer(card, 'The photos as well?', 'No');
  const ctx = { runId, threadId: x.thread } as ToolContext;
  const wait = { needs: 'question', card, expiresAt: 0 } as const;
  const { content } = await (askOwnerTool({ store: () => x.s.store }).resume?.('ask', {}, ctx, {
    ...{ stepId: x.s.newId('stp'), by: 'answer', wait, asked: [card] },
  }) as Promise<ToolResult>);
  assert.equal(
    (JSON.parse(String((content[0] as { text?: string }).text)) as { option?: string }).option,
    'No',
  );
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
  /** What a run hears that begins after all of it, with no word of its own. */
  const heard = (x: Lab, runId: string): unknown =>
    x.s.store.readTx((r) => doubtOf(r, { ...readRun(r, runId), id: x.s.newId('run') }));
  const after = lab(t);
  reset(after);
  after.putBack();
  const since = after.say('Said since.').runId;
  after.over(since);
  assert.equal(heard(after, since), 'cli_cap', 'it was said after the reset');

  const before = lab(t);
  const earlier = before.say('Said before.').runId;
  before.over(earlier);
  before.putBack();
  reset(before);
  assert.equal(heard(before, earlier), null, 'the reset has ended it');
});

test('clock_back.not_me: a run that begins after "This was not me" is trusted again, whatever the clock showed then', (t) => {
  const x = lab(t);
  const program = 'dev_01JZ0000000000000000000009';
  x.s.store.tx((tx) => {
    const add = tx.prepare(
      `INSERT INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces, capabilities,
         last_seen_at, created_at) VALUES (?1, ?1, ?2, 0, 'enrolled', ?1, ?1, '[]', '[]', 0, 0)`,
    );
    add.run([DEVICE, 'phone']);
    add.run([program, 'cli']);
  });
  const first = x.say('Look at the folder.', program).runId;
  x.over(first);
  x.s.store.tx((tx) =>
    tx
      .prepare(
        `UPDATE devices SET disowned_at = ?, out_run = (SELECT max(rowid) FROM runs), out_session = 0 WHERE id = ?`,
      )
      .run([x.s.clock.now(), program]),
  );
  x.putBack();
  const later = x.say('Look at it now.').runId;
  x.s.store.readTx((r) => {
    assert.deepEqual([doubtOf(r, readRun(r, first)), doubtOf(r, readRun(r, later))], ['cli_cap', null]);
  });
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
