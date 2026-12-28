import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DraftCard, JsonObject } from '@xinu/proto';
import type { Draft } from '../../src/voices/types.ts';
import type { FixtureThread } from '../fakes/fixture-channel.ts';
import { rest } from '../support/engine-start.ts';
import {
  IF_ALLOWED,
  account,
  again,
  answer,
  lost,
  overtime,
  signed,
  told,
  uses,
  waiting,
  withThread,
} from '../support/if-allowed.ts';
import { MIRA, type OutboundTest, UNDO_MS, outboundStart, toMira } from '../support/outbound-start.ts';
import { race } from '../support/race.ts';

/*
 * Between the draft and its send the outside is asked about it, and each question takes its time (rule 31). Whatever the owner
 * or anybody else does meanwhile counts, at whichever question it comes.
 */

/** Every question before a send, in its order. The second ones are asked when it was allowed already. */
const QUESTIONS: [what: string, nth: number][] = [
  ['excerpt', 1],
  ['canSend', 1],
  ['liveTarget', 1],
  ['signature', 1],
  ['writers', 1],
  ['canSend', 2],
  ['liveTarget', 2],
  ['excerpt', 2],
];
/** Does this while the question is open, once there is a draft. */
function meanwhile(
  x: OutboundTest,
  [what, nth]: [what: string, nth: number],
  does: (d: Draft) => unknown,
): { isDone: boolean } {
  const met = { isDone: false };
  let asks = 0;
  x.channel.during = (asked) => {
    const [d] = x.drafts();
    if (d === undefined || asked !== what || ++asks !== nth) return undefined;
    met.isDone = true;
    return does(d);
  };
  return met;
}
const THEIRS = 'Between us: the price is too high.';
const ACTS: [name: string, act: (d: Draft) => JsonObject, after: string[]][] = [
  ['a discard', ({ rev }) => ({ action: 'discard', rev }), ['discarded', 'resolved']],
  ['an edit', ({ rev }) => ({ action: 'edit', rev, text: THEIRS }), ['open', 'open']],
  // What it says is still the same, and the owner has had a hand in it all the same.
  ['no signature', ({ rev }) => ({ action: 'signature', rev, on: false }), ['open', 'open']],
];
for (const question of QUESTIONS)
  for (const [name, act, after] of ACTS)
    test(`sia.owner_first: ${name} during question ${question[1]} of ${question[0]} wins, and its words stay with the owner`, async (t) => {
      const { x, thread } = await withThread(t);
      const taps: Promise<Draft>[] = [];
      const met = meanwhile(x, question, (d) => void taps.push(x.tap(d, act(d))));
      const d = await answer(x, thread);
      await Promise.all(taps);
      await rest();
      assert.ok(met.isDone, 'the question was asked');
      const [draft, , card] = x.states(d);
      assert.deepEqual([[draft, card], x.service.texts(), uses(x)], [after, [], 0]);
      assert.ok(!told(x).includes('Between us'));
      if (name === 'an edit') assert.equal(x.card(d).body.text, THEIRS);
      // The run waits for a draft that is still there, and for no other.
      assert.equal(waiting(x, d)[0], draft === 'open' ? 'needs_owner' : 'succeeded');
      x.channel.during = null;
      if (draft !== 'open') return;
      await x.send(d);
      await rest();
      assert.deepEqual([x.states(d)[0], x.service.done.length], ['sent', 1]);
      assert.ok(!told(x).includes('Between us'));
    });

test('sia.words_kept: what the owner has written over it and then put away is not told to the bot', async (t) => {
  const { x, thread } = await withThread(t);
  const met = meanwhile(x, ['canSend', 1], async (d) => {
    const { rev } = await x.tap(d, { action: 'edit', rev: d.rev, text: THEIRS });
    await x.tap(d, { action: 'discard', rev });
  });
  const d = await answer(x, thread);
  await rest();
  assert.ok(met.isDone);
  assert.deepEqual([x.states(d)[0], waiting(x, d)[0], x.service.texts()], ['discarded', 'succeeded', []]);
  assert.match(told(x), /discarded/);
  assert.ok(!told(x).includes('Between us'));
});

test('sia.revision: only the draft that the call has made goes, and no later one', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  const d = await x.mail(IF_ALLOWED);
  x.grants(toMira);
  assert.deepEqual(await again(x, d, d.rev + 1), {
    notSent: { code: 'conflict', why: 'the draft has changed since' },
  });
  assert.deepEqual([x.states(d)[0], x.service.done.length], ['open', 0]);
  // The one that the call has made is allowed. It does not go, since the run that asks waits for the owner by now.
  await assert.rejects(again(x, d, d.rev), /no longer holds the run/);
  assert.deepEqual([...x.states(d), x.service.done.length, uses(x)], ['open', null, 'open', 0, 0]);
});

const LATE: [what: string, does: (x: OutboundTest, talk: FixtureThread) => void, flag: string | null][] = [
  [
    'somebody writes there',
    (x, talk) => void talk.messages.push({ id: 'm2', from: MIRA, at: x.clock.now(), text: 'Never mind.' }),
    'thread_moved',
  ],
  [
    'the owner answers there',
    (x, talk) =>
      void talk.messages.push({ id: 'm2', from: null, at: x.clock.now(), text: 'It comes tomorrow.' }),
    'you_replied',
  ],
  ['the conversation cannot be read any more', (x) => void (x.channel.down = true), null],
];
for (const [what, does, flag] of LATE)
  test(`sia.last_look: allowed already, it still stays when ${what} before it leaves`, async (t) => {
    const { x, thread, talk } = await withThread(t);
    const met = meanwhile(x, ['liveTarget', 2], () => does(x, talk));
    const d = await answer(x, thread);
    assert.ok(met.isDone);
    assert.deepEqual([...x.states(d), x.service.done.length, uses(x)], ['open', null, 'open', 0, 0]);
    assert.deepEqual(waiting(x, d), ['needs_owner', 'draft_review']);
    const { flags, notes = [], notSent } = x.card(d).body;
    if (flag !== null) assert.ok(flags.includes(flag as DraftCard['flags'][number]), JSON.stringify(flags));
    assert.ok(notes.some((n) => n.flag === (flag ?? 'thread_moved')));
    assert.ok(notSent);
  });

test('sia.last_look: a conversation that does not answer in time keeps it, and the card says so', async (t) => {
  for (const nth of [1, 2])
    await t.test(`at look ${nth}`, async (t) => {
      const { x, thread } = await withThread(t);
      const met = meanwhile(x, ['excerpt', nth], () => new Promise(() => undefined));
      await overtime(x, answer(x, thread), () => met.isDone);
      const [d] = x.drafts();
      assert.ok(d !== undefined && met.isDone);
      assert.deepEqual([...x.states(d), x.service.done.length, uses(x)], ['open', null, 'open', 0, 0]);
      assert.match(
        x.card(d).body.notSent ?? '',
        /did not send this by itself\. The conversation could not be read again/,
      );
    });
});

const HELD: [what: string, before: (x: OutboundTest) => void, says: RegExp][] = [
  ['nothing allows it', () => undefined, /./],
  [
    'a rule of the owner blocks it',
    (x) => {
      x.grants(toMira);
      signed(x, 'thing_setting', '*/*/draft_message.send', 'block');
    },
    /A rule of yours does not allow it\./,
  ],
  [
    'its account is paused',
    (x) => {
      x.grants(toMira);
      account(x, 'paused = 1');
    },
    /This account is paused\./,
  ],
  [
    'its account is signed out',
    (x) => {
      x.grants(toMira);
      account(x, "state = 'needs_sign_in'");
    },
    /This account needs you to sign in again\./,
  ],
];
for (const [what, before, says] of HELD)
  test(`sia.held_words: when ${what} the card says so, until the owner has a hand in it`, async (t) => {
    const x = await outboundStart(t);
    x.hasVoice();
    before(x);
    const d = await x.mail(IF_ALLOWED);
    const { notSent = '' } = x.card(d).body;
    assert.match(notSent, /^Xinu Bot did not send this by itself\. /);
    assert.match(notSent.slice('Xinu Bot did not send this by itself. '.length), says);
    assert.doesNotMatch(notSent, /[a-z]_[a-z]|undefined/, 'no code of the program');
    await x.tap(d, { action: 'edit', rev: x.now(d).rev, text: 'Other words.' });
    assert.equal(x.card(d).body.notSent, undefined);
  });

test('sia.held_copies: a draft that stays because an earlier one may have gone shows that one', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  assert.match(await lost(x), /^outcome_unknown/);
  // Its run has ended there and asks the model nothing more.
  x.script.drop();
  const [first] = x.drafts();
  assert.ok(first !== undefined && first.actionId !== null);
  const { actionId } = first;
  x.service.mode = 'ok';
  const other = 'The kitchen is ready, so you can bring the boxes in tomorrow.';
  x.writes(other);
  const second = await x.draft({ ...IF_ALLOWED, brief: other });
  assert.notEqual(second.id, first.id);
  assert.deepEqual([x.states(second)[0], x.service.done.length], ['open', 1]);
  const { earlier, notSent } = x.card(second).body;
  assert.deepEqual(
    earlier.map((e) => [e.id, e.state]),
    [[actionId, 'unconfirmed']],
  );
  assert.ok(notSent);
  // What the owner sees at "Send" is asked anew, so nothing of then stays beside other words.
  await x.tap(second, { action: 'edit', rev: x.now(second).rev, text: 'Other words.' });
  assert.deepEqual([x.card(second).body.earlier, x.card(second).body.notSent], [[], undefined]);
  assert.ok(!told(x).includes('Other words'));
});

const signInAgain = (x: OutboundTest): void =>
      account(
        x,
        `config = json_set(config, '$.connection', json_object('service', 'mail', 'inForce', 2, 'since', 0, 'deadlines', json_array()))`,
      );

const BETWEEN: [what: string, change: (x: OutboundTest, d: Draft) => void][] = [
  ['binding', (x) => account(x, 'binding = binding + 1')],
  ['sign-in', signInAgain],
  ['restore', (x) => void x.store.bumpEpoch('restore', 2)],
  [
    'another revision',
    (x, d) => void x.tx((tx) => tx.prepare('UPDATE drafts SET rev = rev + 1 WHERE id = ?').run([d.id])),
  ],
];
for (const [what, change] of BETWEEN)
  test(`sia.noted: ${what} while the account is being asked`, async (t) => {
    const x = await outboundStart(t);
    x.hasVoice();
    const first = await x.mail(IF_ALLOWED);
    x.grants(toMira);
    const met = meanwhile(x, ['canSend', 1], (d) => change(x, d));
    const heard = await again(x, first);
    assert.ok(met.isDone);
    assert.deepEqual(heard, { notSent: { code: 'conflict', why: 'the draft has changed since' } });
    assert.deepEqual([x.states(first)[0], x.service.texts(), uses(x)], ['open', [], 0]);
  });

test('sia.reconnect: signing in again during the final conversation read leaves the grant unused', async (t) => {
  const { x, thread } = await withThread(t);
  const met = meanwhile(x, ['excerpt', 2], () => signInAgain(x));
  const d = await answer(x, thread);
  assert.ok(met.isDone);
  assert.deepEqual([...x.states(d), x.service.texts(), uses(x)], ['open', null, 'open', [], 0]);
});

test('sia.reconnect: signing in again at dispatch leaves the grant unused', async (t) => {
  const { x, thread } = await withThread(t);
  const [sent, moved] = await race(
    'before_dispatch_commit',
    () => answer(x, thread),
    () => signInAgain(x),
  );
  assert.deepEqual([sent.status, moved?.status], ['fulfilled', 'fulfilled']);
  const [d] = x.drafts();
  assert.ok(d);
  assert.deepEqual([...x.states(d), x.service.texts(), uses(x)], ['open', null, 'open', [], 0]);
});

test('owner.reconnect: signing in again during undo keeps a signed message on its card', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  const p = await x.prepare(d);
  x.sign(p);
  signInAgain(x);
  await x.wait(UNDO_MS);
  assert.deepEqual([...x.states(d, p.actionId), x.service.texts()], ['open', 'superseded', 'open', []]);
});

test('owner.reconnect: a different sign-in cannot take over between dispatch and the sender', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  const p = await x.prepare(d);
  x.sign(p);
  const [sent, moved] = await race(
    'after_dispatch_commit',
    () => x.wait(UNDO_MS),
    () => signInAgain(x),
  );
  assert.deepEqual([sent.status, moved?.status], ['fulfilled', 'fulfilled']);
  assert.deepEqual([...x.states(d, p.actionId), x.service.texts()], ['open', 'failed', 'open', []]);
});
