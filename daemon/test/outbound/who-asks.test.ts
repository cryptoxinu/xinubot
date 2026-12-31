import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CardRecord, QuestionCard } from '@xinu/proto';
import { LOCK } from '../../src/unlock/open.ts';
import { readAction } from '../../src/engine/rows.ts';
import { WHO_WRITES } from '../../src/gateway/asked.ts';
import { Visibility } from '../../src/gateway/private.ts';
import { itemOfCard, messageOf } from '../../src/gateway/push/words.ts';
import { visibleCard } from '../../src/gateway/routes/cards.ts';
import { isEnoughSaid, mustBeTyped } from '../../src/policy/typed-answer.ts';
import { rest, soon } from '../support/engine-start.ts';
import { HOUR, IF_ALLOWED, actions, again, withThread } from '../support/if-allowed.ts';
import {
  MIRA,
  OTHER,
  type OutboundTest,
  UNDO_MS,
  codeOf as refusalOf,
  outboundStart,
  toMira,
} from '../support/outbound-start.ts';
import { DEVICE } from '../support/temp-store.ts';
import { calls, says as botSays } from '../support/loop-lab.ts';
import { ASKED, MINE, type Question, asks, only, own, questions, says, told } from '../support/who-asks.ts';

/* They ask outright who is writing, and the owner answers on the card of that question (R-547, point 6). */

test('who.answer: a reply from a closed app waits on its draft', async (t) => {
  const { x } = await asks(t);
  t.mock.property(LOCK, 'open', true);
  says(x, MINE);
  await x.wait(UNDO_MS + 1);
  assert.deepEqual(x.service.texts(), []);
  assert.equal(own(x).state, 'open');
  assert.match(told(x).join(), /app was closed/);
});

test('who.answer: what the owner types goes to who asked, as they typed it, and the draft of the bot stays', async (t) => {
  const { x, d, write } = await asks(t);
  const card = only(x);
  assert.match(
    card.body.prompt,
    /“Am I talking to a bot\?” What you type here is sent to Mira Holt as written/,
  );
  assert.deepEqual([card.body.options, card.body.allowFreeText], [['Take over'], true]);
  // Another draft and another look ask nobody again.
  await again(x, d);
  await write();
  assert.equal(only(x).id, card.id);

  says(x, MINE);
  await x.wait(1);
  const mine = own(x);
  assert.deepEqual([...x.states(mine), x.service.texts()], ['prepared', 'approved', 'open', []]);
  assert.deepEqual(mine.target, {
    ...toMira,
    replyTo: { threadId: 'c1', messageId: 'm2' },
  });
  await x.wait(UNDO_MS);
  assert.deepEqual(x.service.texts(), [MINE], 'with no signature block and nothing else around it');
  assert.deepEqual([...x.states(mine), x.states(d)[0]], ['sent', 'confirmed', 'resolved', 'open']);
  assert.equal(x.count(`SELECT count(*) AS n FROM actions WHERE authorised_by = 'answer:${card.id}'`), 1);
  assert.deepEqual([questions(x), told(x)], [[], []]);
  // The same card is good for nothing else.
  x.tx((tx) => {
    const a = readAction(tx, x.now(mine).actionId ?? '');
    const bytes = new TextEncoder().encode(MINE);
    mustBeTyped(tx, a, card.id, bytes);
    assert.throws(() => mustBeTyped(tx, { ...a, id: 'act_other' }, card.id, bytes), /another message/);
    assert.throws(() => mustBeTyped(tx, a, card.id, new TextEncoder().encode('Yes.')), /not what the owner/);
    assert.throws(() => mustBeTyped(tx, a, d.cardId, bytes), /no answer of the owner/);
    // Another action for the same draft, once the first has gone.
    const twin = `act_${'9'.repeat(26)}`;
    tx.prepare('UPDATE drafts SET action_id = ? WHERE id = ?').run([twin, mine.id]);
    assert.throws(() => mustBeTyped(tx, { ...a, id: twin }, card.id, bytes), /it has gone already/);
  });
});

test('who.own_words: what they typed needs no other word of theirs, and nobody is asked for one', async (t) => {
  const { x } = await asks(t);
  const ownerOrder = x.port('ownerOrder');
  const before = ownerOrder.of.bind(ownerOrder);
  t.after(() => {
    ownerOrder.of = before;
  });
  let asked = 0;
  ownerOrder.of = () => {
    asked += 1;
    return Promise.resolve({ answer: 'not' });
  };
  says(x, MINE);
  await x.wait(1);
  await x.wait(UNDO_MS);
  assert.deepEqual([x.service.texts(), own(x).state, asked], [[MINE], 'sent', 0]);
});

for (const became of ['undone', 'held', 'sent'] as const)
  test(`who.later: an answer that was ${became} keeps no later draft of the bot back`, async (t) => {
    const { x, d, talk, write } = await asks(t);
    if (became === 'held') x.channel.can = 'host_locked';
    says(x, MINE);
    await x.wait(1);
    if (became === 'undone') await x.tap(own(x), { action: 'undo', actionId: own(x).actionId });
    if (became === 'sent') await x.wait(UNDO_MS);
    x.channel.can = 'ok';
    const mine = own(x);
    assert.equal(mine.state, became === 'sent' ? 'sent' : 'open');
    // Only the answer is there: the draft of before has run out.
    x.tx((tx) => tx.prepare("UPDATE drafts SET state = 'expired' WHERE id = ?").run([d.id]));
    const gone = x.service.done.length;
    // It stands there as they typed it, or they have written there themself since.
    const text = became === 'sent' ? MINE.replaceAll(/ +/g, '\n') : 'It is me.';
    talk.messages.push({ id: 'm3', from: null, at: x.clock.now(), text });
    if (became === 'sent') {
      // A run in which the owner says nothing, as one that begins by itself.
      const args = { op: 'draft', ...IF_ALLOWED, thread: { ...d.context.thread } };
      const news = { type: 'text' as const, text: 'The plan is ready.', inputKind: 'pasted' as const };
      const run = x.tell(
        x.chat({ space: 'work' }),
        [news],
        calls({ name: 'draft_message', args }),
        botSays('Done.'),
      );
      // Unlike write(), a direct run does not advance the clock through the bot's undo time.
      await Promise.all([run, soon(x, 'the later draft has gone', () => x.service.done.length > gone)]);
    } else await write();
    const next = x.drafts().at(-1);
    assert.ok(next !== undefined && next.id !== mine.id && next.id !== d.id);
    assert.deepEqual(
      [next.state, x.service.done.length - gone],
      ['sent', 1],
      String(x.card(next).body.notSent),
    );
    assert.equal(x.now(mine).state, mine.state);
  });

test('who.answer: asked in a talk that the draft does not name, it is answered in that talk', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  const at = x.clock.now() - HOUR;
  const messages = [{ id: 'q1', from: MIRA, at, text: ASKED }];
  x.channel.thread('mail', 'work', { conversation: 'c9', subject: 'hello', people: [MIRA], messages });
  await x.mail(IF_ALLOWED);
  says(x, MINE);
  await x.wait(1);
  assert.deepEqual((own(x).target as { replyTo?: object }).replyTo, { threadId: 'c9', messageId: 'q1' });
});

test('who.answer: of several in a thread the one who asked gets it, whether the draft goes to them or not', async (t) => {
  const ANN = 'ann@holt.example';
  for (const copied of [[{ handle: ANN, kind: 'cc' }], []]) {
    const { x, thread, talk } = await withThread(t, [ANN]);
    x.person({ name: 'Ann Holt', handles: [ANN], audience: 'customer' });
    talk.messages.push({ id: 'm2', from: ANN, at: x.clock.now(), text: ASKED });
    // Mira has written since, and has asked nothing of the kind.
    talk.messages.push({ id: 'm3', from: MIRA, at: x.clock.now(), text: 'And the plan?' });
    const recipients = [...IF_ALLOWED.recipients, ...copied];
    const d = await x.mail({ ...IF_ALLOWED, thread, subject: undefined, recipients });
    const card = only(x);
    assert.match(
      card.body.prompt,
      copied.length > 0 ? /is sent to Ann Holt as/ : /is sent to ann@holt\.example as/,
    );
    // The owner looks at the draft, so its thread is read once more: it is the same question.
    await x.seen(d);
    assert.equal(only(x).id, card.id);
    says(x, MINE);
    await x.wait(1);
    const { to, cc, replyTo } = own(x).target as { to?: string[]; cc?: string[]; replyTo?: object };
    assert.deepEqual([to, cc, replyTo], [[ANN], [], { threadId: 'c1', messageId: 'm2' }]);
    await x.wait(UNDO_MS);
    assert.deepEqual([x.service.texts()[0], told(x)], [MINE, []]);
  }
});

test('who.take_over: the talk is the owner’s until they send a draft there', async (t) => {
  const { x, d, talk, write } = await asks(t);
  says(x, 'Take over');
  await x.wait(1);
  assert.deepEqual([x.drafts().length, questions(x)], [1, []]);
  // Also when nobody asks any more: they write there themself by now.
  talk.messages.push({ id: 'm3', from: null, at: x.clock.now(), text: 'It is me.' });
  talk.messages.push({ id: 'm4', from: MIRA, at: x.clock.now(), text: 'Good. And the plan?' });
  const held = { notSent: { code: 'needs_approval', why: 'taken_over' } };
  assert.deepEqual(await again(x, d), held);
  assert.match(x.card(d).body.notSent ?? '', /You have taken this conversation over/);
  await x.tap(d, { action: 'discard', rev: x.now(d).rev });
  const next = await write();
  assert.deepEqual([next.context.takenOver, await again(x, next)], [true, held]);
  assert.deepEqual([questions(x), x.service.done.length], [[], 0]);
  await x.send(next);
  await rest();
  assert.equal((await write()).context.takenOver, undefined);
});

test('who.closed: the owner has answered in another way, so the question goes', async (t) => {
  const { x, d, talk, write } = await asks(t);
  only(x);
  talk.messages.push({ id: 'm3', from: null, at: x.clock.now(), text: 'It is me.' });
  await again(x, d);
  assert.deepEqual(questions(x), []);
  await x.tap(d, { action: 'discard', rev: x.now(d).rev });
  // Another question is another card, and the older one is over.
  talk.messages.push({ id: 'm4', from: MIRA, at: x.clock.now(), text: ASKED });
  await write();
  const first = only(x);
  talk.messages.push({ id: 'm5', from: MIRA, at: x.clock.now(), text: 'Are you a real person?' });
  const last = await write();
  assert.notEqual(only(x).id, first.id);
  // And so it does when they send the draft as it is.
  await x.send(last);
  await rest();
  assert.deepEqual(questions(x), []);
});

test('who.moved: when others would get it by now, or it would go to another talk, the answer goes nowhere', async (t) => {
  const { x, d } = await asks(t);
  const { context } = x.now(d);
  const { askedIn } = context;
  assert.ok(askedIn !== undefined);
  const others = context.recipients.map((p) => ({ ...p, handle: 'ann@holt.example' }));
  const elsewhere = { ...askedIn, thread: { ...askedIn.thread, threadId: 'c2' } };
  for (const more of [
    { recipients: others, askedIn: { ...askedIn, who: ['ann@holt.example'] } },
    { askedIn: elsewhere },
  ]) {
    x.tx((tx) => x.port('drafts').save(tx, { ...x.now(d), context: { ...context, ...more } }));
    assert.equal(await refusalOf(Promise.try(() => says(x, MINE))), 'conflict');
  }
  await x.wait(UNDO_MS + 1);
  assert.deepEqual([only(x).state, actions(x), x.drafts().length], ['open', 0, 1]);
});

test('who.device: no command line answers it, and no device that is not the owner’s', async (t) => {
  const { x } = await asks(t);
  for (const set of ["kind = 'cli'", "kind = 'phone', disowned_at = 1"]) {
    x.tx((tx) => tx.prepare(`UPDATE devices SET ${set} WHERE id = ?`).run([OTHER]));
    assert.equal(await refusalOf(Promise.try(() => says(x, MINE, OTHER))), 'policy_blocked');
  }
  await x.wait(UNDO_MS + 1);
  assert.deepEqual([only(x).state, actions(x), x.drafts().length], ['open', 0, 1]);
});

const changed = (x: OutboundTest, id: string, more: Partial<QuestionCard>): void =>
  x.tx((tx) => {
    const { body } = visibleCard(tx, id, DEVICE) as Question;
    tx.updateCard(id, { body: { ...body, ...more } });
  });
const CHANGED: [what: string, does: (x: OutboundTest, card: string) => void][] = [
  ['the words on the card are others', (x, card) => changed(x, card, { answer: 'Yes.' })],
  [
    'part of them went to the vault',
    (x, card) => changed(x, card, { answerRanges: [{ start: 0, end: 2, kind: 'vault' }] }),
  ],
  [
    'the device is taken away',
    (x) => void x.tx((tx) => tx.prepare('UPDATE devices SET disowned_at = 1 WHERE id = ?').run([DEVICE])),
  ],
  ['others get it by now', (x) => void (x.channel.from = 'other@acorn.example')],
];
for (const [what, does] of CHANGED)
  test(`who.verify: in the last moment ${what}, and nothing leaves`, async (t) => {
    const { x } = await asks(t);
    const card = says(x, MINE);
    await x.wait(1);
    assert.equal(x.states(own(x))[1], 'approved');
    does(x, card);
    await x.wait(UNDO_MS);
    assert.deepEqual([x.service.texts(), own(x).state], [[], 'open']);
    assert.match(told(x).join(), /^Your answer was not sent\..* It is on its card\.$/);
  });

test('who.rules: a rule of the owner that blocks it keeps the answer on its card, and they hear of it', async (t) => {
  const { x } = await asks(t);
  x.channel.can = 'host_locked';
  says(x, MINE);
  await x.wait(1);
  assert.deepEqual([x.states(own(x)), actions(x)], [['open', null, 'open'], 0]);
  assert.match(told(x).join(), /^Your answer was not sent\. The Mac was locked/);
  // Nothing tries it by itself.
  x.channel.can = 'ok';
  await x.crash();
  await x.wait(UNDO_MS + 1);
  assert.deepEqual([x.service.texts(), told(x).length], [[], 1]);
});

test('who.undo: taken back in time it does not go, and no start sends it', async (t) => {
  const { x } = await asks(t);
  says(x, MINE);
  await x.wait(1);
  await x.tap(own(x), { action: 'undo', actionId: own(x).actionId });
  await x.crash();
  await x.wait(UNDO_MS + 1);
  assert.deepEqual([x.service.texts(), own(x).state, told(x)], [[], 'open', []]);
});

test('who.crash: a stop right after the answer loses nothing, and it goes once', async (t) => {
  const { x } = await asks(t);
  says(x, MINE);
  await x.crash();
  await soon(x, 'it has gone', () => x.service.done.length > 0);
  await x.crash();
  await x.wait(UNDO_MS + 1);
  assert.deepEqual(x.service.texts(), [MINE]);
});

test('who.hold: a restart in the time to undo keeps it, and the owner hears of it at once and once', async (t) => {
  const { x } = await asks(t);
  says(x, MINE);
  await x.wait(1);
  assert.equal(x.states(own(x))[1], 'approved');
  await x.crash();
  await x.wait(1);
  assert.match(told(x).join(), /^Your answer was not sent\. .* It is on its card\.$/);
  assert.deepEqual([x.states(own(x))[1], x.service.texts()], ['approved', []]);
  // An hour later its approval is over, and that is no news.
  await x.wait(HOUR + 1);
  assert.deepEqual([own(x).state, told(x).length, x.service.texts()], ['open', 1, []]);
});

test('who.notice: it is urgent and can be answered where it stands, and the answer itself makes no sound', async (t) => {
  const { x } = await asks(t);
  const card = only(x);
  const read = (one: CardRecord) =>
    x.store.readTx((r) => ({
      item: itemOfCard(r, one),
      push: messageOf(r, `card:${one.id}`, new Visibility(r, DEVICE), () => undefined),
    }));
  const { item, push } = read(card);
  assert.deepEqual([item.kind, item.class, push?.kind], ['question', WHO_WRITES, WHO_WRITES]);
  assert.match(push?.body ?? '', /Am I talking to a bot\?/);
  says(x, MINE);
  await x.wait(1);
  assert.equal(read(x.card(own(x))).item.kind, 'own_answer');
});

test('who.enough: what the owner typed meets a rule that wants them to see who gets it, and no other', () => {
  const a = { target: { ...toMira, to: [MIRA] }, threadPeople: [MIRA, 'ann@holt.example'] };
  const said = (ruleId: string, more = {}, step: 4 | 5 | 7 = 4): boolean =>
    isEnoughSaid(
      { answer: 'ask', rules: [{ step, ruleId }], earlier: [], choices: ['once', 'deny'], ...more },
      a,
    );
  for (const id of ['first_contact', 'several_people', 'group', 'text', 'always_ask', 'other_people'])
    assert.ok(said(`floor.${id}`), id);
  assert.ok(said('mode.ask', {}, 5) && said('tight.untrusted', {}, 7));
  for (const id of ['money', 'credential_release', 'crosses_spaces', 'unknown', 'error'])
    assert.ok(!said(`floor.${id}`), id);
  assert.ok(!said('work.rule_1') && !said('dup.recent'));
  assert.ok(!said('floor.group', { answer: 'block' }) && !said('floor.group', { choices: ['deny'] }));
  assert.ok(!said('floor.group', { earlier: ['act_1'] }));
  const outside = { ...a, threadPeople: ['ann@holt.example'] };
  const other = [{ step: 4 as const, ruleId: 'floor.other_people' }];
  assert.ok(
    !isEnoughSaid({ answer: 'ask', rules: other, earlier: [], choices: ['once'] }, outside),
    'to somebody who is not in the thread',
  );
});
