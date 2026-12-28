import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { askToGoOn, onAfterBreak } from '../../src/engine/after-break.ts';
import { registerSpaceGate } from '../../src/engine/registry.ts';
import { XinuError } from '../../src/errors.ts';
import { onQuestion, putQuestion } from '../../src/gateway/asked.ts';
import { registeringAs } from '../../src/registry.ts';
import { questionsOf } from '../support/asked.ts';
import { captureLab } from '../support/capture-lab.ts';
import { atWork, engineStart } from '../support/engine-start.ts';
import { NO_LABELS } from '../support/temp-store.ts';

// The one rule for a question that code asks by itself, with a kind of this test: which box a thing goes into.

const GONE = 'That thing is not there any more, so nothing was changed.';
let kinds = 0;
function boxes(t: TestContext, o: { inTalk?: true | undefined; act?: () => void } = {}) {
  const s = captureLab(t);
  const kind = `box_${++kinds}`;
  const [gone, done]: [Set<string>, string[]] = [new Set(), []];
  registeringAs('test', () => {
    onQuestion(kind, {
      ...(o.inTalk === undefined ? {} : { inTalk: o.inTalk }),
      act: (_, __, { answer, kept }) => {
        o.act?.();
        done.push(`${kept['thing'] as string} into ${answer}`);
      },
      over: (_, { kept }) => (gone.has(kept['thing'] as string) ? GONE : null),
    });
  });
  const ask = (thing: string, threadId: string, runId?: string): string =>
    s.store.tx((tx) =>
      putQuestion(tx, {
        ...{ kind, asks: thing, prompt: `Which box is ${thing} for?`, options: ['A', 'B'], threadId },
        ...{ labels: NO_LABELS, kept: { thing } satisfies JsonObject },
        ...(runId === undefined ? {} : { runId }),
      }),
    );
  return { ...questionsOf(() => s.store), s, ask, gone, done };
}

test('asked.stands: long after its run has ended it is open, and the answer does what it was asked for', (t) => {
  const x = boxes(t);
  const thread = x.s.chat();
  const { runId } = x.s.sent(thread, 'Put the lamp away');
  x.ask('the lamp', thread, runId);
  x.s.clock.set(30 * 86_400_000);
  assert.deepEqual(x.upkeep(), ['open']);
  x.answer('B');
  assert.deepEqual([x.done, x.states()], [['the lamp into B'], ['resolved']]);
  // What it kept is gone with the answer.
  const left = x.s.store.readTx((r) =>
    r.prepare("SELECT 1 AS n FROM cursors WHERE account_id LIKE 'question:%'").all(),
  );
  assert.deepEqual(left, []);
});

test('asked.one_card: of the same thing one card is open, and another thing has its own', (t) => {
  const x = boxes(t);
  const thread = x.s.chat();
  const { runId } = x.s.sent(thread, 'Put it away');
  const first = x.ask('the lamp', thread, runId);
  assert.equal(x.ask('the lamp', thread, runId), first, 'the same run has asked already');
  x.ask('the lamp', thread, x.s.sent(thread, 'Put the lamp away').runId);
  x.ask('the vase', thread);
  assert.deepEqual(x.states(), ['superseded', 'open', 'open']);
});

test('asked.ends: what it is about is gone, or the next word of the owner in the talk is a plain no', (t) => {
  const gone = boxes(t);
  gone.ask('the lamp', gone.s.chat());
  gone.gone.add('the lamp');
  assert.deepEqual(gone.upkeep(), ['superseded']);

  for (const [words, ofTalk, state] of [
    ['No thanks', true, 'superseded'],
    ['What is the time?', true, 'open'],
    // A question that is not of the talk is not ended by it.
    ['No thanks', false, 'open'],
  ] as const) {
    const x = boxes(t, ofTalk ? { inTalk: true } : {});
    const thread = x.s.chat();
    x.ask('the lamp', thread);
    x.s.sent(thread, words);
    assert.deepEqual(x.upkeep(), [state], `${words}, ${String(ofTalk)}`);
  }
});

test('asked.late: an answer that nothing can be done with any more says why, and changes nothing', (t) => {
  const x = boxes(t);
  x.ask('the lamp', x.s.chat());
  x.gone.add('the lamp');
  x.answer('A');
  assert.deepEqual([x.done, x.said(), x.states()], [[], GONE, ['resolved']]);

  const stuck = boxes(t, {
    act: () => {
      throw new XinuError('conflict', 'another one has it');
    },
  });
  stuck.ask('the lamp', stuck.s.chat());
  stuck.answer('A');
  assert.equal(
    stuck.said(),
    'I could not do that any more, so nothing was changed. Say it once more, please.',
  );
  // What can be tried again is no answer to the owner: the tap fails, and the card stays open for the next one.
  const busy = boxes(t, {
    act: () => {
      throw new XinuError('host_busy', 'not now');
    },
  });
  busy.ask('the lamp', busy.s.chat());
  assert.throws(
    () => {
      busy.answer('A');
    },
    { code: 'host_busy' },
  );
  assert.deepEqual(busy.states(), ['open']);
});

test('asked.closed_space: in a space that is closed a question rests as it is', (t) => {
  const x = boxes(t);
  x.ask('the lamp', x.s.chat());
  x.gone.add('the lamp');
  let isClosed = true;
  t.after(() => (isClosed = false));
  registeringAs('test', () => registerSpaceGate('test', (space) => isClosed && space === 'work'));
  assert.deepEqual(x.upkeep(), ['open']);
  isClosed = false;
  assert.deepEqual(x.upkeep(), ['superseded']);
});

test('asked.after_break: whether to go on is asked for as long as that work is there', async (t) => {
  const x = await engineStart(t);
  registeringAs('test', onAfterBreak);
  const q = questionsOf(() => x.store);
  const w = await atWork(x);
  x.tx((tx) => askToGoOn(tx, w.run, 'at 14:10'));
  assert.deepEqual(q.upkeep(), ['open']);
  await w.end();
  q.answer('Go on');
  assert.equal(
    q.said(),
    'That work has ended, so I did not go on with it. Say it once more if you still want it.',
  );

  const other = await atWork(x);
  x.tx((tx) => askToGoOn(tx, other.run, 'at 14:10'));
  await other.end();
  assert.deepEqual(q.upkeep(), ['resolved', 'superseded']);
});

for (const stop of ['declined', 'cancelled'])
  test(`asked.late: a tap on a ${stop} question before upkeep changes nothing`, (t) => {
    const x = boxes(t, { inTalk: true });
    const thread = x.s.chat();
    const { runId } = x.s.sent(thread, 'Put it away');
    x.ask('the lamp', thread, runId);
    if (stop === 'declined') x.s.sent(thread, 'Never mind');
    else
      x.s.store.tx((tx) => {
        tx.prepare("UPDATE runs SET state = 'cancelled' WHERE id = ?").run([runId]);
      });
    x.answer('A');
    assert.deepEqual(x.done, []);
    assert.match(x.said(), /nothing was changed/);
  });
