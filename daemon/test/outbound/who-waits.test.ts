import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { ownerGate } from '../../src/attention/gate.ts';
import { Decisions } from '../../src/attention/log.ts';
import { isWaitingDraft } from '../../src/gateway/asked.ts';
import { itemOfCard } from '../../src/gateway/push/words.ts';
import type { Draft } from '../../src/voices/types.ts';
import type { FixtureThread } from '../fakes/fixture-channel.ts';
import { soon } from '../support/engine-start.ts';
import { HOUR, IF_ALLOWED, actions, knowsThreads, told as botHeard } from '../support/if-allowed.ts';
import { MIRA, type OutboundTest, UNDO_MS, WORDS, toMira } from '../support/outbound-start.ts';
import { ASKED, MINE, asks, only, own, questions, says, told } from '../support/who-asks.ts';

/*
 * A message that was to go by itself waits while somebody asks who is writing. The owner knows that it waits, and once they
 * have answered, here or elsewhere, it goes, once (R-547, point 6).
 */

const MINUTE = 60_000;
/** The next look at what waits, when nobody says that something has changed. */
const LOOK = 5 * MINUTE + 1;
const ANN = 'ann@holt.example';
const MORE = 'The plan has one more page by now, and I will bring it along.';

/** Mira has asked in a talk that no mail to her names, and the bot may write to her. */
async function scene(
  t: TestContext,
  from = MIRA,
): Promise<{ x: OutboundTest; talk: FixtureThread; answers: () => void }> {
  const x = await knowsThreads(t);
  x.hasVoice();
  x.writes(WORDS, MORE);
  x.grants(toMira);
  const at = x.clock.now() - HOUR;
  const talk = {
    ...{ conversation: 'c9', subject: 'hello', people: [...new Set([MIRA, from])] },
    messages: [{ id: 'q1', from: from as string | null, at, text: ASKED }],
  };
  x.channel.thread('mail', 'work', talk);
  const answers = (): void =>
    void talk.messages.push({ id: 'q2', from: null, at: x.clock.now(), text: MINE });
  return { x, talk, answers };
}
/** Whether the gate of the owner lets this card speak, although the work behind it may only fill the inbox. */
function speaks(x: OutboundTest, d: Draft): boolean {
  const gate = ownerGate({
    read: (fn) => x.store.readTx(fn),
    decisions: new Decisions({ store: () => x.store, log: () => ({ error: () => undefined }) }),
    work: { behind: () => ({ notify: 'inbox', isTheirs: false }), isMorningNear: () => false },
  });
  const item = x.store.readTx((r) => itemOfCard(r, x.card(d)));
  return gate({ ...item, asked: false }, 'time_sensitive', x.clock.now()).as === 'send';
}

test('who.waits: a second one while the question is open is told of, and after the answer both go, once each', async (t) => {
  const { x, answers } = await scene(t);
  const first = await x.mail(IF_ALLOWED);
  const card = only(x);
  assert.match(card.body.prompt, /as written\. A message to them waits until you have answered\.$/);
  assert.match(botHeard(x), /Once they have, this text goes by itself/);
  const second = await x.mail(IF_ALLOWED);
  assert.equal(only(x).id, card.id, 'the same question');
  // Of the first the question tells, and of the second its own card.
  assert.deepEqual(
    [first, second].map((d) => speaks(x, d)),
    [false, true],
  );
  assert.deepEqual(
    [first, second].map((d) => x.now(d).context.flags),
    [[], []],
    'none is in the way of the other',
  );
  await x.wait(LOOK);
  assert.deepEqual([x.service.texts(), actions(x)], [[], 0], 'nobody has answered');

  says(x, MINE);
  await x.wait(1);
  answers();
  await soon(x, 'all of them have gone', () => x.service.done.length === 3);
  await x.wait(LOOK);
  const [mine, one, two, ...more] = x.service.texts();
  assert.ok(mine === MINE && one?.includes(WORDS) === true && two?.includes(MORE) === true, String(more));
  assert.deepEqual([more, questions(x)], [[], []]);
  assert.deepEqual(
    [first, second].map((d) => x.now(d).state),
    ['sent', 'sent'],
  );
  assert.deepEqual([told(x), told(x, 'draft_not_sent')], [[], []]);
});

test('who.waits: the owner has answered elsewhere, so the question goes and the message with it, once', async (t) => {
  const { x, answers } = await scene(t);
  const d = await x.mail(IF_ALLOWED);
  only(x);
  answers();
  await x.wait(LOOK);
  await soon(x, 'it has gone', () => x.service.done.length > 0);
  await x.crash();
  await x.wait(2 * LOOK);
  assert.equal(x.service.done.length, 1);
  assert.deepEqual([x.now(d).state, questions(x), told(x, 'draft_not_sent')], ['sent', [], []]);
});

test('who.waits: an outside reply in the same thread takes back the draft once, even after a look at its card', async (t) => {
  const { x, d, talk } = await asks(t);
  talk.messages.push({ id: 'm3', from: null, at: x.clock.now(), text: 'It is me. I sent the plan.' });
  await x.seen(d);
  await x.wait(LOOK);
  await x.crash();
  await x.wait(LOOK);
  assert.deepEqual(
    [...x.states(d), questions(x), x.service.texts()],
    ['discarded', null, 'resolved', [], []],
  );
  assert.deepEqual(told(x, 'draft_not_sent'), [
    'You already replied in this conversation, so I withdrew the draft.',
  ]);
});

test('who.waits: an answer typed on the question card lets the thread draft go', async (t) => {
  const { x, d, talk } = await asks(t);
  says(x, MINE);
  await x.wait(1);
  talk.messages.push({ id: 'm3', from: null, at: x.clock.now(), text: MINE });
  await x.wait(UNDO_MS);
  await x.wait(LOOK);
  await soon(x, 'the draft followed the answer', () => x.now(d).state === 'sent');
  assert.deepEqual([x.service.texts().length, told(x, 'draft_not_sent')], [2, []]);
});

test('who.waits: a second held mail cannot overtake one still being sent to that person', async (t) => {
  const { x, answers } = await scene(t);
  const first = await x.mail(IF_ALLOWED);
  const second = await x.mail(IF_ALLOWED);
  // Simulate two insertions in the same millisecond and restart with both still waiting.
  x.tx((t) => t.prepare('UPDATE drafts SET created_at = ? WHERE id = ?').run([first.createdAt, second.id]));
  await x.crash();
  const receipt = Promise.withResolvers<void>();
  x.service.gate = receipt.promise;
  answers();
  try {
    await x.wait(LOOK);
    await soon(x, 'the first mail reached the service', () => x.service.done.length > 0);
    assert.equal(x.now(first).state, 'sending');
    assert.equal(x.now(second).state, 'open');
    assert.equal(actions(x), 1);
  } finally {
    receipt.resolve();
  }
  await soon(x, 'both mails are settled', () => x.now(second).state === 'sent');
  const texts = x.service.texts();
  assert.equal(texts.length, 2);
  assert.ok(texts[0]?.includes(WORDS));
  assert.ok(texts[1]?.includes(MORE));
});

test('who.waits: the sixth and seventh held mails follow in order once the hour has passed', async (t) => {
  const { x, answers } = await scene(t);
  const texts = [
    WORDS,
    MORE,
    'The kitchen is ready, so you can bring the boxes in tomorrow.',
    'Nobody has found the second key yet, so we look for it again today.',
    'Please leave the garden gate open, because the wood comes early.',
    'We have moved the big table into the cellar and covered it well.',
    'The lamp in the attic works again, and it needed only a new switch.',
  ];
  x.writes(...texts);
  const drafts: Draft[] = [];
  for (const brief of texts) drafts.push(await x.mail({ ...IF_ALLOWED, brief }));
  assert.ok(drafts.every((d) => x.now(d).context.toGo?.held === true));
  answers();
  await x.wait(LOOK);
  await soon(x, 'the first five have gone', () => x.service.done.length === 5);
  await x.wait(LOOK);
  assert.deepEqual(
    drafts.slice(5).map((d) => x.now(d).context.toGo?.held),
    [true, true],
  );
  assert.deepEqual([x.service.done.length, told(x, 'draft_not_sent')], [5, []]);
  await x.crash();
  await x.wait(HOUR + LOOK);
  await soon(x, 'the last two have gone', () => x.service.done.length === texts.length);
  await x.wait(LOOK);
  assert.equal(x.service.texts().length, texts.length);
  for (const [index, text] of texts.entries()) assert.ok(x.service.texts()[index]?.includes(text), text);
  assert.deepEqual(told(x, 'draft_not_sent'), []);
});

test('who.waits: who gets only a copy asks, and the answer goes to them', async (t) => {
  const { x } = await scene(t, ANN);
  x.person({ name: 'Ann Holt', handles: [ANN], audience: 'customer' });
  const recipients = [...IF_ALLOWED.recipients, { handle: ANN, kind: 'cc' }];
  await x.mail({ ...IF_ALLOWED, recipients });
  assert.match(only(x).body.prompt, /is sent to Ann Holt as written/);
  says(x, MINE);
  await x.wait(1);
  const { to, cc } = own(x).target as { to?: string[]; cc?: string[] };
  assert.deepEqual([to, cc], [[ANN], []]);
});

test('who.waits: somebody else in the talk asks, whom nothing here answers, so its own card says that it waits', async (t) => {
  const { x, answers } = await scene(t, ANN);
  const d = await x.mail(IF_ALLOWED);
  assert.deepEqual([questions(x), speaks(x, d)], [[], true]);
  assert.match(botHeard(x), /The owner is told that this text waits on its card/);
  assert.match(x.card(d).body.notSent ?? '', /They ask who is writing/);
  answers();
  await x.wait(LOOK);
  await soon(x, 'it has gone', () => x.service.done.length > 0);
  assert.equal(x.now(d).state, 'sent');
});

test('who.waits: a talk that they have taken over tells of every message that waits there, and none goes', async (t) => {
  const { x, answers } = await scene(t);
  const before = await x.mail(IF_ALLOWED);
  says(x, 'Take over');
  await x.wait(1);
  const after = await x.mail(IF_ALLOWED);
  assert.ok(speaks(x, after));
  // They have done it themself, so the one from before is no news.
  assert.equal(
    x.store.readTx((r) => isWaitingDraft(r, before.cardId, true)),
    false,
  );
  answers();
  await x.wait(2 * LOOK);
  assert.deepEqual([x.service.texts(), actions(x)], [[], 0]);
});

test('who.waits: an old one that waits does not hold the next', async (t) => {
  const { x, d, talk, write } = await asks(t);
  talk.messages.push({ id: 'm3', from: null, at: x.clock.now(), text: 'It is me.' });
  talk.messages.push({ id: 'm4', from: MIRA, at: x.clock.now(), text: 'Good. And the plan?' });
  const next = await write();
  assert.deepEqual([x.now(next).state, x.service.done.length], ['sent', 1]);
  // The old one answers what was said before that, so it is the owner's now, and they hear of it.
  await x.wait(LOOK);
  assert.deepEqual([x.now(d).state, x.service.done.length], ['open', 1]);
  assert.match(told(x, 'draft_not_sent').join(), /^A message that waited for your answer was not sent\./);
});

test('who.waits: what is only for now keeps it waiting, and what a rule keeps is told once', async (t) => {
  const { x, answers } = await scene(t);
  const d = await x.mail(IF_ALLOWED);
  answers();
  x.channel.can = 'host_locked';
  await x.wait(LOOK);
  assert.deepEqual([told(x, 'draft_not_sent'), x.now(d).context.toGo?.held], [[], true]);
  x.channel.can = 'switched_off';
  await x.wait(LOOK);
  assert.match(
    told(x, 'draft_not_sent').join(),
    /^A message that waited for your answer was not sent\..* It is on its card\.$/,
  );
  x.channel.can = 'ok';
  await x.wait(2 * LOOK);
  assert.deepEqual([told(x, 'draft_not_sent').length, x.service.done.length, x.now(d).state], [1, 0, 'open']);
});

test('who.waits: while nobody knows what became of the one before, the next waits without a word, and then it goes', async (t) => {
  const { x, talk, answers } = await scene(t);
  const first = await x.mail(IF_ALLOWED);
  answers();
  x.service.mode = 'lose';
  x.service.canLook = false;
  await x.wait(LOOK);
  await soon(x, 'the first may have gone', () => x.states(first)[1] === 'unconfirmed');
  // They ask once more, so the second waits as well, and is answered elsewhere again.
  talk.messages.push({ id: 'q3', from: MIRA, at: x.clock.now(), text: ASKED });
  const second = await x.mail(IF_ALLOWED);
  assert.equal(x.now(second).context.toGo?.held, true);
  answers();
  await x.wait(LOOK);
  assert.deepEqual([x.now(second).context.asksWho, x.now(second).context.toGo?.held], [undefined, true]);
  assert.deepEqual([told(x, 'draft_not_sent'), x.service.done.length], [[], 1]);

  x.service.mode = 'ok';
  x.service.canLook = true;
  await x.tap(first, { action: 'check_again', actionId: x.now(first).actionId });
  await soon(x, 'both have gone', () => x.now(second).state === 'sent');
  assert.deepEqual([x.now(first).state, x.service.done.length], ['sent', 2]);
});

test('who.waits: after a day without an answer it does not go any more, and they hear of it once', async (t) => {
  const { x, answers } = await scene(t);
  const d = await x.mail(IF_ALLOWED);
  await x.away(25 * HOUR);
  await x.wait(LOOK);
  assert.match(told(x, 'draft_not_sent').join(), /It has waited for your answer for a day\./);
  // They can still answer, and nothing waits for it any more.
  assert.match(only(x).body.prompt, /is sent to Mira Holt as written\.$/);
  answers();
  await x.wait(2 * LOOK);
  assert.deepEqual([x.now(d).state, x.service.done.length, told(x, 'draft_not_sent').length], ['open', 0, 1]);
});

test('who.waits: the question says that a message waits for as long as one does', async (t) => {
  const { x } = await scene(t);
  const [first, second] = [await x.mail(IF_ALLOWED), await x.mail(IF_ALLOWED)];
  const card = only(x);
  const WAITS = /A message to them waits until you have answered\.$/;
  await x.tap(first, { action: 'discard', rev: x.now(first).rev });
  assert.match(only(x).body.prompt, WAITS, 'the other one waits still');
  // What the owner has changed is theirs to send.
  await x.tap(second, { action: 'edit', rev: x.now(second).rev, text: 'The plan comes on Monday.' });
  assert.doesNotMatch(only(x).body.prompt, WAITS);
  x.writes('On Tuesday we can look at the budget together, if that suits you.');
  await x.mail({ ...IF_ALLOWED, brief: 'the budget on Tuesday' });
  assert.match(only(x).body.prompt, WAITS);
  assert.equal(only(x).id, card.id, 'the same question all along');
});

test('who.waits: a stop after the answer has gone keeps the message, and it goes later, once', async (t) => {
  const { x, answers } = await scene(t);
  const d = await x.mail(IF_ALLOWED);
  says(x, MINE);
  await x.wait(1);
  answers();
  await x.wait(UNDO_MS - 1);
  await x.crash();
  await x.wait(2 * LOOK);
  await soon(x, 'it has gone', () => x.now(d).state === 'sent');
  await x.wait(LOOK);
  assert.equal(x.service.texts().filter((text) => text.includes(WORDS)).length, 1);
});
