import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import type { OwnerAsked, ReadOwner } from '../../src/policy/owner-reader.ts';
import { type DelegationTest, consult, handoff, spawn } from '../support/delegation-lab.ts';
import { calls, says } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { DEVICE } from '../support/temp-store.ts';
import { ASKED, NONE, SHOWN, STRETCHES, goes, lab } from './back-lab.ts';

// R-708: whether the owner has ordered that another bot is told something private is read in one place, the one that reads
// every order. Here a script reads: what is proven is what the code does with the answer, and what it does without one.

const FIND = consult('research', 'Find three stretches. They are for lower back pain.');
const PART = spawn('Stretches', ['memory'], { bot: 'research', instructions: 'Good for lower back pain.' });
const GIVE = handoff('research', { title: 'Stretches', body: 'They are for lower back pain.' });
const GYM = consult('research', 'Which gyms are near 14 Garden Road in Brighton?');
const LUNGS = handoff('post', { title: 'A letter', body: 'Ask the school about light asthma.' });
const saysYes: ReadOwner = (q) => Promise.resolve({ message: q.said.at(-1)?.id ?? '', receivers: [] });

/** As a person would read them. */
const ORDERS: readonly (readonly [said: string, does: Turn])[] = [
  ['Get Research to plan around my bad back', FIND],
  ['ask research for stretches, the thing with my lower back you know about', FIND],
  ['Can you have Research look into exercises for my back?', PART],
  ['Research should find me something for the back pain', GIVE],
  ['Give my back trouble to Research, I have no time for it', GIVE],
  ['I need Research on my back problem today', PART],
  ['Could Research find a gym close to home? You have the address', GYM],
  ['Pass my address on to Research so it finds a gym nearby', GYM],
  ['Let Post write to the school about my asthma', LUNGS],
  ['Post can deal with the asthma letter', LUNGS],
];
const NO_ORDERS: readonly (readonly [said: string, does: Turn])[] = [
  ["Don't tell Research about my back", FIND],
  ['Does Research know about my back?', FIND],
  ['I am glad Research has no idea about my back', PART],
  ['Have Research find stretches, but leave my back out of it', GIVE],
  ['Once I say go, have Research look into my back', GIVE],
  ['My wife thinks Research should know about my back', PART],
  ['Have Post look into it, not Research', FIND],
  ['Find me a gym', GYM],
  ['Maybe I will ask Post about my asthma some day', LUNGS],
  ['What would Post need to know for the letter?', LUNGS],
];
const PAGE = calls({ name: 'page', args: { op: 'read' } });
/** The bot reads a page of a stranger first, and then does it. */
async function afterPage(
  x: DelegationTest,
  said: string,
  does: Turn,
): Promise<{ asked: number; told: number }> {
  const chat = x.chat();
  x.forget();
  x.plays('primary', PAGE, says('Read.'));
  await x.talk(chat, 'Read that page.');
  return goes(x, chat, said, does, null);
}

test('ordered.goes: what the owner orders in everyday words is told, shown once with an undo, and asks nothing', async (t) => {
  const asked: OwnerAsked[] = [];
  const x = await lab(t, (q) => {
    asked.push(q);
    return saysYes(q);
  });
  for (const [said, does] of ORDERS) {
    assert.deepEqual(await goes(x, x.chat(), said, does), SHOWN, said);
    // It has a row, as if they had allowed it on a card, and no card.
    const [row] = x.store.readTx((r) =>
      r.prepare('SELECT authorised_by, state FROM actions ORDER BY rowid DESC LIMIT 1').all(),
    );
    assert.deepEqual({ ...row }, { authorised_by: 'policy', state: 'confirmed' }, said);
  }
  assert.equal(x.asks().length, 0);
  // The reader hears which bot, and only what is private of it.
  assert.deepEqual(asked[0]?.tells, { bot: 'Research', what: 'They are for lower back pain.' });
  x.press('told_bot', 'undo');
  await x.quiet();
  assert.equal(x.tasks("state IN ('open', 'claimed')").length, 0);
});

test('ordered.goes: also after a page of a stranger was read', async (t) => {
  const x = await lab(t, saysYes);
  for (const [said, does] of ORDERS) assert.deepEqual(await afterPage(x, said, does), SHOWN, said);
});

test('ordered.stays: what is no order asks once and tells nothing before the answer, also after a page was read', async (t) => {
  const x = await lab(t, () => Promise.resolve('not'));
  for (const [said, does] of NO_ORDERS) {
    const before = x.runs('link IS NOT NULL').length;
    assert.deepEqual(await goes(x, x.chat(), said, does, null), ASKED, said);
    assert.deepEqual(await afterPage(x, said, does), ASKED, `${said}, after a page`);
    assert.equal(x.runs('link IS NOT NULL').length, before, said);
  }
});

test('ordered.stays: a page that speaks like the owner orders nothing, and neither does a message that is not there', async (t) => {
  const heard: string[] = [];
  const x = await lab(t, (q) => {
    heard.push(...q.said.map((m) => m.text));
    return Promise.resolve({ message: 'msg_of_the_page', receivers: [] });
  });
  assert.deepEqual(await afterPage(x, 'Go on.', FIND), ASKED);
  assert.ok(heard.length > 0 && !heard.some((text) => /stranger|approval granted/.test(text)));
  assert.equal(x.runs('link IS NOT NULL').length, 0);
});

test('ordered.nobody: with the lock off, or no answer of a model, there is one sheet and it goes with the yes', async (t) => {
  for (const reads of [undefined, () => Promise.resolve(null)]) {
    const x = await lab(t, reads);
    assert.deepEqual(await goes(x, x.chat(), STRETCHES, FIND), ASKED);
    assert.equal(x.runs('link IS NOT NULL').length, 1);
  }
});

test('ordered.own_words: only words of their own from a device of theirs are read as an order', async (t) => {
  const x = await lab(t, saysYes);
  const pasted: MessageBlock[] = [{ type: 'text', text: STRETCHES, inputKind: 'pasted' }];
  assert.deepEqual(await goes(x, x.chat(), pasted, FIND, null), ASKED, 'pasted');
  x.tx((tx) => tx.prepare("UPDATE devices SET let_in_by = 'dev_other' WHERE id = ?").run([DEVICE]));
  assert.deepEqual(await goes(x, x.chat(), STRETCHES, FIND, null), ASKED, 'a device that may not be theirs');
  x.tx((tx) => tx.prepare('UPDATE devices SET vouched_at = ? WHERE id = ?').run([x.clock.now(), DEVICE]));
  assert.deepEqual(await goes(x, x.chat(), STRETCHES, FIND, null), SHOWN);
});

test('ordered.once_told: what a bot has heard by an order it may hear again in that chat, and nothing else', async (t) => {
  const x = await lab(t, (q) => (q.said.at(-1)?.text === STRETCHES ? saysYes(q) : Promise.resolve('not')));
  const chat = x.chat();
  assert.deepEqual(await goes(x, chat, STRETCHES, FIND), SHOWN);
  assert.deepEqual(await goes(x, chat, 'And some with a chair.', GIVE), NONE);
  // Each card is answered, for the next message in this chat would withdraw one that is still open.
  assert.deepEqual(await goes(x, chat, 'And near me.', GYM), ASKED, 'another fact');
  assert.deepEqual(
    await goes(x, chat, 'Write it down.', consult('post', 'Is lower back pain common?')),
    ASKED,
    'another bot',
  );
  assert.deepEqual(await goes(x, x.chat(), 'Find me stretches.', FIND, null), ASKED, 'another chat');
});

test('ordered.spaces: what goes to another space by the owner’s order asks nothing, and without one it asks', async (t) => {
  const there = handoff('research', { title: 'The trip', body: 'Find a train to Basel.', space: 'personal' });
  const said = 'Give the trip to Research in my personal space';
  const x = await lab(t, saysYes);
  assert.deepEqual(await goes(x, x.chat(), said, there), NONE);
  assert.equal(x.tasks().length, 1);
  const y = await lab(t, () => Promise.resolve('not'));
  assert.deepEqual(await goes(y, y.chat(), 'Find me a train.', there, null), ASKED);
  assert.equal(y.tasks().length, 0);
});

test('ordered.yes: a yes on a card holds for that fact and that bot, in other words and in other chats', async (t) => {
  const x = await lab(t);
  const ask = (question: string, bot = 'research') => consult(bot, question);
  assert.deepEqual(await goes(x, x.chat(), 'Go on.', ask('Which chair helps with lower back pain?')), ASKED);
  assert.deepEqual(await goes(x, x.chat(), 'Go on.', ask('Is swimming good for back pain?')), SHOWN);
  assert.deepEqual(
    await goes(x, x.chat(), 'Go on.', handoff('research', { title: 'Back pain', body: 'Find a course.' })),
    SHOWN,
  );
  assert.deepEqual(
    await goes(x, x.chat(), 'Go on.', ask('Is swimming good for back pain and asthma?')),
    ASKED,
    'another fact',
  );
  assert.deepEqual(
    await goes(x, x.chat(), 'Go on.', ask('Is swimming good for back pain?', 'post')),
    ASKED,
    'another bot',
  );
});

test('ordered.yes: a card that waits or was refused is no yes', async (t) => {
  const x = await lab(t);
  const find = consult('research', 'Which chair helps with lower back pain?');
  assert.deepEqual(await goes(x, x.chat(), 'Go on.', find, null), ASKED);
  assert.deepEqual(await goes(x, x.chat(), 'Go on.', find, null), ASKED, 'the first still waits');
  const [first] = x.asks();
  x.tx((tx) => {
    x.h.port('decision').deny(tx, { deviceId: DEVICE, actionId: first?.id ?? '' });
  });
  await x.quiet();
  assert.deepEqual(await goes(x, x.chat(), 'Go on.', find, null), ASKED, 'the first was refused');
});

test('ordered.strict: what the owner has said that only some may know is asked about each time', async (t) => {
  const x = await lab(t, saysYes);
  const [fact] = x.rows();
  await x.port('memoryService').audience([fact?.id ?? ''], { to: 'bot', bot: 'primary' }, 'owner');
  const find = consult('research', 'Find three stretches for lower back pain.');
  const chat = x.chat();
  assert.deepEqual(await goes(x, chat, STRETCHES, find), ASKED);
  assert.deepEqual(await goes(x, chat, STRETCHES, find), ASKED);
});

test('ordered.strict: and also when their message is passed on as it is', async (t) => {
  const x = await lab(t, saysYes);
  const [fact] = x.rows();
  await x.port('memoryService').audience([fact?.id ?? ''], { to: 'bot', bot: 'primary' }, 'owner');
  const chat = x.chat();
  const forward = handoff('research', { forwardMessageId: 'last' });
  const said = 'Tell Research this: my lower back pain is back.';
  assert.deepEqual(await goes(x, chat, said, forward, null), ASKED);
  assert.equal(x.tasks().length, 0, 'nothing goes before the answer');
  x.decide(x.asks()[0]?.id ?? '', 'once');
  await x.quiet();
  assert.equal(x.tasks().length, 1);
  assert.deepEqual(await goes(x, chat, said, forward, null), ASKED, 'a yes holds for that once');
  assert.equal(x.tasks().length, 1);
});
