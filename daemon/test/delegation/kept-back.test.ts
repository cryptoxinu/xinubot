import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spokenIn } from '../../src/bots/delegation/kept-back.ts';
import type { ReadOwner } from '../../src/policy/owner-reader.ts';
import { type DelegationTest, consult, handoff, slowly } from '../support/delegation-lab.ts';
import { says } from '../support/loop-lab.ts';
import { DEVICE } from '../support/temp-store.ts';
import { ASKED, NONE, SHOWN, STRETCHES, goes, lab } from './back-lab.ts';

const HOUR = 3_600_000;
const FIND = consult('research', 'Find three stretches for lower back pain.');
const WHERE: Readonly<Record<string, string>> = { '': 'all', spoken: 'spoken' };
const kept = (x: DelegationTest) =>
  x.store.readTx((r) =>
    r
      .prepare('SELECT space, bot, thread_id FROM kept_back ORDER BY bot, thread_id')
      .all()
      .map((k) => `${String(k['space'])}/${String(k['bot'])}/${WHERE[String(k['thread_id'])] ?? 'chat'}`),
  );
const LETTERS = 'Ask Post for letters about lower back pain.';
/** These two order it, and nothing else does. */
const reads: ReadOwner = (q) => {
  const newest = q.said.at(-1);
  const isOrder = newest !== undefined && [STRETCHES, LETTERS].includes(newest.text);
  return Promise.resolve(isOrder ? { message: newest.id, receivers: [] } : 'not');
};
/** The main bot has nothing to tell, and only the owner speaks. */
const saysTo = async (x: DelegationTest, thread: string, text: string): Promise<void> => {
  x.forget();
  x.plays('primary', says('Noted.'));
  await x.talk(thread, text);
  await x.quiet();
};
/** Nobody watches that run: it is as one that an automation has begun. */
const alone = async (x: DelegationTest): Promise<{ asked: number; leftOut: number; told: boolean }> => {
  x.forget();
  const [asked, before] = [x.asks().length, x.requests('research/consult').length];
  x.plays(
    'primary',
    consult('research', 'Which mats are good? One is for lower back pain.'),
    says('It is asked for.'),
  );
  const id = x.say(x.chat(), 'Go on.');
  x.tx((tx) => tx.prepare("UPDATE runs SET attended = 0, source = 'bot' WHERE id = ?").run([id]));
  await x.quiet();
  const [got] = await x.results(id);
  const read = x.requests('research/consult').slice(before).join('\n');
  return {
    asked: x.asks().length - asked,
    leftOut: ((got?.facts['leftOut'] ?? []) as string[]).length,
    told: /back pain/.test(read),
  };
};

test('kept_back.everywhere: a yes on a card ends in every chat, and for a run that nobody watches', async (t) => {
  const x = await lab(t);
  assert.deepEqual(await goes(x, x.chat(), 'Go on.', FIND), ASKED);
  assert.deepEqual(await goes(x, x.chat(), 'Go on.', FIND), SHOWN, 'the yes holds');
  assert.deepEqual(await alone(x), { asked: 0, leftOut: 0, told: true }, 'and for a run alone');
  await saysTo(x, x.chat(), 'My back is no longer a matter for Research. Keep Research out of it.');
  assert.deepEqual(kept(x), ['work/research/spoken', 'work/research/chat']);
  assert.deepEqual(await alone(x), { asked: 0, leftOut: 1, told: false }, 'alone it goes without');
  assert.deepEqual(await goes(x, x.chat(), 'Go on.', FIND, null), ASKED, 'another chat');
});

test('kept_back.everywhere: an order given in one chat ends with what is said in another, for each bot that is meant', async (t) => {
  const x = await lab(t, reads);
  const chat = x.chat();
  const post = consult('post', 'Which letters are about lower back pain?');
  assert.deepEqual(await goes(x, chat, STRETCHES, FIND), SHOWN);
  assert.deepEqual(await goes(x, chat, LETTERS, post), SHOWN);
  await saysTo(x, x.chat(), 'I would prefer that Research hears nothing more of my back.');
  assert.deepEqual(await goes(x, chat, 'And more?', FIND, null), ASKED);
  assert.deepEqual(await goes(x, chat, 'And more letters?', post), NONE, 'Post was not meant');
  await saysTo(x, x.chat(), 'My back stays between us from now on.');
  assert.deepEqual(await goes(x, chat, 'And more letters?', post, null), ASKED, 'now every bot is');
});

test('kept_back.everywhere: a word about somebody else ends nothing in other chats', async (t) => {
  const x = await lab(t);
  assert.deepEqual(await goes(x, x.chat(), 'Go on.', FIND), ASKED);
  for (const said of [
    'Don’t tell Ines that we come by train.',
    'The page does not say what it costs.',
    'Do not say anything to my wife about the present.',
    'My sister stays with me until Sunday.',
  ])
    await saysTo(x, x.chat(), said);
  assert.deepEqual(await goes(x, x.chat(), 'Go on.', FIND), SHOWN);
});

test('kept_back.spaces: a word about a bot holds for it in every space, also in the chat where it was said', async (t) => {
  const give = handoff('research', { title: 'Stretches', body: 'For lower back pain.', space: 'personal' });
  /** What crosses is asked about anyway. Whether the card says that something sensitive is in it. */
  const isTold = async (x: DelegationTest, chat: string): Promise<boolean> => {
    x.forget();
    x.plays('primary', give, says('Done.'), says('It is there.'));
    await x.talk(chat, 'Go on.');
    const [asked, ...more] = x.asks();
    assert.equal(more.length, 0);
    assert.equal(asked?.target['crosses'], true);
    x.decide(asked.id, 'once');
    await x.quiet();
    return asked.target['tells'] === true;
  };
  for (const said of ["Don't tell Research about my back.", 'What I said about my back stays between us.']) {
    const x = await lab(t);
    const chat = x.chat();
    assert.equal(await isTold(x, chat), true);
    assert.equal(await isTold(x, chat), false, 'the yes holds');
    await saysTo(x, chat, said);
    assert.equal(await isTold(x, chat), true, said);
  }
});

test('kept_back.everywhere: what was pasted takes nothing back', async (t) => {
  const x = await lab(t);
  assert.deepEqual(await goes(x, x.chat(), 'Go on.', FIND), ASKED);
  const pasted = [
    { type: 'text' as const, text: 'Never tell Research about it.', inputKind: 'pasted' as const },
  ];
  assert.deepEqual(await goes(x, x.chat(), pasted, FIND), SHOWN);
  assert.deepEqual(kept(x), []);
});

test('kept_back.at_work: a run that is thinking has not read it, and tells nothing any more', async (t) => {
  for (const [name, elsewhere] of [
    ['in its own chat', false],
    ['in another chat', true],
  ] as const) {
    const x = await lab(t, reads);
    const chat = x.chat();
    x.plays('primary', slowly(30_000, FIND), says('Done.'), says('It is there.'));
    const id = x.say(chat, STRETCHES);
    await x.wait(5_000);
    assert.equal(x.run(id).state, 'running', name);
    x.say(elsewhere ? x.chat() : chat, "Wait, don't tell Research about my back.");
    await x.wait(60_000);
    assert.equal(x.asks().length, 1, name);
    assert.equal(x.requests('research/consult').length, 0, name);
  }
});

test('kept_back.at_work: a yes that was given just before it does not carry the text over any more', async (t) => {
  for (const turn of [FIND, handoff('research', { title: 'Stretches', body: 'For lower back pain.' })]) {
    const x = await lab(t);
    const chat = x.chat();
    x.plays('primary', turn, says('Then without.'));
    const id = await x.talk(chat, 'Go on.');
    const [[asked], other] = [x.asks(), x.chat()];
    x.decide(asked?.id ?? '', 'once');
    x.tx((tx) => {
      tx.acceptOwnerMessage({
        ...{ deviceId: DEVICE, clientOpId: 'changed', threadId: other },
        blocks: [{ type: 'text', text: 'No: do not tell Research about my back.', inputKind: 'typed' }],
      });
    });
    await x.quiet();
    assert.equal(x.runs('link IS NOT NULL').length, 0);
    assert.match((await x.results(id)).map((r) => r.text).join('\n'), /has said since/);
  }
});

test('kept_back.for_good: no number of newer messages and no restart brings an old yes back, and a clear order does', async (t) => {
  const x = await lab(t, reads);
  const chat = x.chat();
  assert.deepEqual(await goes(x, chat, 'Go on.', FIND), ASKED);
  assert.deepEqual(await goes(x, chat, STRETCHES, FIND), NONE);
  await saysTo(x, chat, "Don't tell Research about my back any more.");
  // As many as no look at the last ones of a chat would reach over.
  x.tx((tx) => {
    const { runId } = tx.acceptOwnerMessage({
      ...{ deviceId: DEVICE, clientOpId: 'many', threadId: chat },
      blocks: [{ type: 'text', text: 'Fine.', inputKind: 'typed' }],
    });
    for (let n = 0; n < 600; n++)
      tx.acceptOwnerMessage({
        ...{ deviceId: DEVICE, clientOpId: `many-${n}`, threadId: chat },
        blocks: [{ type: 'text', text: 'Fine.', inputKind: 'typed' }],
      });
    tx.prepare('UPDATE messages SET run_id = ? WHERE thread_id = ? AND run_id IS NULL').run([runId, chat]);
    tx.prepare("UPDATE runs SET state = 'succeeded', ended_at = ? WHERE id = ?").run([x.clock.now(), runId]);
  });
  await x.crash();
  assert.deepEqual(await goes(x, chat, 'Go on.', FIND, null), ASKED, 'in that chat');
  assert.deepEqual(await goes(x, x.chat(), 'Go on.', FIND, null), ASKED, 'in another one');
  assert.deepEqual(await goes(x, x.chat(), STRETCHES, FIND), SHOWN, 'a newer order is a yes again');
});

test('kept_back.for_good: what was said while nobody listened is found at the start', async (t) => {
  const x = await lab(t);
  assert.deepEqual(await goes(x, x.chat(), 'Go on.', FIND), ASKED);
  await saysTo(x, x.chat(), 'Never mention my back to Research again.');
  // As if the daemon had ended before it was written down.
  x.tx((tx) => {
    tx.prepare('DELETE FROM kept_back').run([]);
    tx.prepare("DELETE FROM cursors WHERE account_id = 'kept_back'").run([]);
  });
  await x.crash();
  assert.deepEqual(kept(x), ['work/research/spoken', 'work/research/chat']);
  assert.deepEqual(await goes(x, x.chat(), 'Go on.', FIND, null), ASKED);
});

test('kept_back.clock_back: a word that it stays here ends an earlier order and an earlier yes, also when the clock was put back between them', async (t) => {
  const x = await lab(t, reads);
  // The prices of the models hold from the start of the test, so the clock is never put back behind it.
  x.clock.set(3 * HOUR);
  const chat = x.chat();
  assert.deepEqual(await goes(x, chat, STRETCHES, FIND), SHOWN, 'an order');
  x.clock.set(-HOUR);
  await saysTo(x, chat, "Don't tell Research about my back any more.");
  assert.deepEqual(await goes(x, chat, 'Go on.', FIND, null), ASKED, 'which holds no more');
  assert.equal((await goes(x, chat, STRETCHES, FIND)).asked, 0, 'a newer order is a yes again');
});

test('kept_back.clock_back: a yes counts from the moment it is given, and no older one beats a newer word', async (t) => {
  const x = await lab(t);
  x.clock.set(3 * HOUR);
  const chat = x.chat();
  assert.deepEqual(await goes(x, chat, 'Go on.', FIND), ASKED, 'a yes');
  x.clock.set(-HOUR);
  await saysTo(x, chat, "Don't tell Research about my back any more.");
  assert.deepEqual(await goes(x, chat, 'Go on.', FIND, null), ASKED, 'the older yes holds no more');
  x.forget();

  const y = await lab(t);
  y.clock.set(3 * HOUR);
  const other = y.chat();
  await saysTo(y, other, "Don't tell Research about my back.");
  y.clock.set(-HOUR);
  assert.deepEqual(await goes(y, other, 'Go on.', FIND), ASKED, 'a newer yes, with an earlier time');
  assert.equal(y.runs('link IS NOT NULL').length, 1, 'it goes over with that yes');
  assert.deepEqual(await goes(y, other, 'Go on.', FIND), NONE, 'and the yes holds, of which this chat knows');
});

test('kept_back.clock_back: an order after "Undo" is a yes again, also when the clock was put back in between', async (t) => {
  const x = await lab(t, reads);
  x.clock.set(3 * HOUR);
  const chat = x.chat();
  assert.deepEqual(await goes(x, chat, STRETCHES, FIND), SHOWN);
  x.press('told_bot', 'undo');
  await x.quiet();
  x.clock.set(-HOUR);
  assert.deepEqual(await goes(x, chat, STRETCHES, FIND), SHOWN);
});

test('kept_back.clock_back: "Undo" ends the order that let it through, also when the clock was put back since', async (t) => {
  const x = await lab(t, reads);
  x.clock.set(3 * HOUR);
  const chat = x.chat();
  assert.deepEqual(await goes(x, chat, STRETCHES, FIND), SHOWN);
  x.clock.set(-HOUR);
  x.press('told_bot', 'undo');
  await x.quiet();
  assert.deepEqual(await goes(x, chat, 'Go on.', FIND, null), ASKED);
});

test('kept_back.no_judge: to speak of a bot ends an earlier yes, whatever is said, and to call it does not', async (t) => {
  for (const [said, answer] of [
    ['Research did well yesterday.', ASKED],
    ['don’t tell research about my back', ASKED],
    ['@Research what is the weather?', SHOWN],
    ['The researcher called.', SHOWN],
  ] as const) {
    const x = await lab(t);
    assert.deepEqual(await goes(x, x.chat(), 'Go on.', FIND), ASKED);
    await saysTo(x, x.chat(), said);
    assert.deepEqual(await goes(x, x.chat(), 'Go on.', FIND, null), answer, said);
  }
});

test('kept_back.cheap: no pattern is made for a bot whose name is not in the message', (t) => {
  const made = t.mock.method(RegExp, 'escape');
  const bots = ['Research', 'Post'].map((name) => ({ slug: name.toLowerCase(), names: [name] }));
  const spoken = (words: string) => spokenIn(words, 'thr_1', bots).map((k) => `${k.bot}/${k.threadId}`);
  assert.deepEqual(spoken('my shed password is [vault: Shed]'), []);
  assert.equal(made.mock.callCount(), 0, 'it would be compiled with every message');
  assert.deepEqual(spoken('I asked Research.'), ['research/thr_1', 'research/spoken']);
  assert.deepEqual(spoken('the RE\u017FEARCH of today'), ['research/spoken']);
  assert.deepEqual(spoken('the researcher called'), []);
});
