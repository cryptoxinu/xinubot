import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import { holdsBack, namesBot } from '../../src/bots/delegation/order-words.ts';
import { consult, handoff } from '../support/delegation-lab.ts';
import { says } from '../support/loop-lab.ts';
import { DEVICE } from '../support/temp-store.ts';
import { ASKED, NONE, SHOWN, STRETCHES, goes, lab } from './back-lab.ts';

test('ordered.own_words: what the owner orders of a bot themselves is asked about neither then nor later in that chat', async (t) => {
  const x = await lab(t);
  const chat = x.chat();
  const find = consult('research', 'Find three stretches for lower back pain.');
  assert.deepEqual(await goes(x, chat, STRETCHES, find), SHOWN);
  assert.deepEqual(
    await goes(
      x,
      chat,
      'And some with a chair.',
      handoff('research', { title: 'Stretches', body: 'With a chair, for lower back pain.' }),
    ),
    NONE,
    'it is the yes for this chat and this bot',
  );
  assert.deepEqual(
    await goes(
      x,
      chat,
      'Have Research find a gym near 14 Garden Road, Brighton.',
      consult('research', 'Which gyms are near 14 Garden Road in Brighton?'),
    ),
    SHOWN,
    'another fact',
  );
  // Another bot, another thing, more than they have said, and another chat.
  assert.deepEqual(
    await goes(x, chat, 'Write it down.', consult('post', 'Is lower back pain common?')),
    ASKED,
    'another bot was not named',
  );
  assert.deepEqual(
    await goes(
      x,
      chat,
      'And one without dust.',
      consult('research', 'Which gyms suit somebody with asthma?'),
    ),
    ASKED,
    'they have not said that',
  );
  assert.deepEqual(await goes(x, x.chat(), 'Find me stretches.', find), ASKED, 'another chat');
});

test('ordered.own_words: only as much as the owner has said, and only in words of their own', async (t) => {
  const x = await lab(t);
  const near = consult('research', 'Which gyms are near 14 Garden Road?');
  assert.deepEqual(
    await goes(x, x.chat(), 'Have Research find a gym near our garden.', near, null),
    ASKED,
    'a word of it is not the thing',
  );
  const find = consult('research', 'Find three stretches for lower back pain.');
  const typed = (text: string): MessageBlock => ({ type: 'text', text, inputKind: 'typed' });
  const pasted: MessageBlock = { type: 'text', text: STRETCHES, inputKind: 'pasted' };
  assert.deepEqual(await goes(x, x.chat(), [typed('Look at this:'), pasted], find, null), ASKED, 'pasted');
  const part: MessageBlock = {
    ...{ type: 'text', inputKind: 'typed', text: `Look: ${STRETCHES}` },
    ranges: [{ start: 6, end: 6 + STRETCHES.length, kind: 'quoted' }],
  };
  assert.deepEqual(await goes(x, x.chat(), [part], find, null), ASKED, 'quoted in it');
  // A bot or a page may say that they want it. That is no word of theirs.
  const chat = x.chat();
  x.plays('primary', says(STRETCHES));
  await x.talk(chat, 'What could I do?');
  assert.deepEqual(await goes(x, chat, 'Good, do it.', find, null), ASKED, 'the bot has said it');
  for (const said of [
    "Have Research find stretches. Don't tell it about my lower back pain.",
    'I have lower back pain, but that stays private. Have Research find me stretches.',
    'Does Research know about my lower back pain?',
  ])
    assert.deepEqual(await goes(x, x.chat(), said, find, null), ASKED, said);
});

test('ordered.not_theirs: what a device writes that may not be the owner’s allows nothing', async (t) => {
  const x = await lab(t);
  const find = consult('research', 'Find three stretches for lower back pain.');
  x.tx((tx) => tx.prepare("UPDATE devices SET let_in_by = 'dev_other' WHERE id = ?").run([DEVICE]));
  assert.deepEqual(await goes(x, x.chat(), STRETCHES, find, null), ASKED);
  // The owner has said that it is theirs.
  x.tx((tx) => tx.prepare('UPDATE devices SET vouched_at = ? WHERE id = ?').run([x.clock.now(), DEVICE]));
  assert.deepEqual(await goes(x, x.chat(), STRETCHES, find, null), SHOWN);
});

test('ordered.no_order: a message that names the bot and the thing and is no order to it asks', async (t) => {
  const x = await lab(t);
  const find = consult('research', 'Find three stretches for lower back pain.');
  for (const said of [
    'I am glad that Research does not see my lower back pain.',
    'Have Post, and by no means Research, look into my lower back pain.',
    'Last week I let Research look into my lower back pain.',
    'Have Research plan the trip, only leave out my lower back pain.',
    'Research keeps asking about my lower back pain.',
    'Once I say go, have Research look into my lower back pain.',
    'Have Research look into my lower back pain, once I say go.',
  ])
    assert.deepEqual(await goes(x, x.chat(), said, find, null), ASKED, said);
});

test('ordered.taken_back: once the owner says that it stays here, an earlier order and an earlier yes hold no more', async (t) => {
  const x = await lab(t);
  const chat = x.chat();
  const find = consult('research', 'Find three stretches for lower back pain.');
  assert.deepEqual(await goes(x, chat, STRETCHES, find), SHOWN);
  assert.deepEqual(await goes(x, chat, "From now on don't tell Research about my back.", find), ASKED);
  assert.deepEqual(await goes(x, chat, 'And the next one?', find), NONE, 'the yes on that card is newer');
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
  const x = await lab(t);
  const [fact] = x.rows();
  await x.port('memoryService').audience([fact?.id ?? ''], { to: 'bot', bot: 'primary' }, 'owner');
  const find = consult('research', 'Find three stretches for lower back pain.');
  const chat = x.chat();
  assert.deepEqual(await goes(x, chat, STRETCHES, find), ASKED);
  assert.deepEqual(await goes(x, chat, STRETCHES, find), ASKED);
});

test('ordered.strict: and also when their message is passed on as it is', async (t) => {
  const x = await lab(t);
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

test('ordered.names: when the owner speaks of a bot, and when its name is only a word', () => {
  const names = ['research', 'Research'];
  for (const text of [
    'Have Research find it.',
    'have research find it',
    'Research, find it.',
    'Could Research look at it?',
    'Frag Research danach.',
    'Give it to Research.',
  ])
    assert.ok(namesBot(text, names), text);
  for (const text of [
    'I want to research lower back pain.',
    'Research the best price.',
    'Do some research on it.',
    'Ask Post to find it.',
  ])
    assert.ok(!namesBot(text, names), text);
});

test('ordered.held_back: which words keep something here', () => {
  const names = ['research', 'Research'];
  for (const text of [
    "Don't tell Research about my back.",
    'Research must not hear of it.',
    'No digas nada de mi espalda.',
    'Zeg Research niets over mijn rug.',
    'Find a gym without mentioning my back.',
    'Keep my back pain to yourself.',
    'Leave my back out of it.',
    'This is between us.',
    'Sag Research nichts von meinem Rücken.',
    'Ne dis pas à Research que je suis malade.',
    'No le digas a Research lo de mi espalda.',
  ])
    assert.ok(holdsBack(text, names), text);
  for (const text of [
    STRETCHES,
    'Have Research find stretches that do not need a mat.',
    "I don't know which one is best, so have Research compare them.",
    'Have Research find a private room for the dinner.',
    'Tell Research to find one that does not need a mat.',
    'Lass Research drei Übungen finden, die nicht lange dauern.',
  ])
    assert.ok(!holdsBack(text, names), text);
});
