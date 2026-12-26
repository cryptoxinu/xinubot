import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NONE } from '../../src/tools/labels.ts';
import type { ScriptError, Turn } from '../support/scripted-provider/script.ts';
import { ITS_ID, THREE, leftToAutomatic, picker, price, threeModels } from '../support/three-models.ts';
import { lines, sign } from '../support/two-models.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const by = (model: string, text = 'Here.'): Turn => ({
  expect: { model },
  events: [{ text }, { stop: 'end' }],
});
const out = (model: string, error: ScriptError): Turn => ({ expect: { model }, events: [{ error }] });
/** The lines under the answers of a talk, as the apps are told them; null where there is none. */
const under = (d: WholeDaemon, threadId: string): (string | null)[] =>
  d.phone
    .applied()
    .flatMap((e) => (e.type === 'message.created' ? [e.payload.message] : []))
    .filter((m) => m.threadId === threadId && m.role === 'bot')
    .map((m) => m.answeredBy?.line ?? null);
const taint = (d: WholeDaemon, threadId: string): void =>
  void d.store.tx((t) =>
    t
      .prepare('UPDATE threads SET labels = ? WHERE id = ?')
      .run([JSON.stringify({ ...NONE, spaces: ['personal'], untrusted: true }), threadId]),
  );

test('automatic.whole: each message has the model that fits it, with one line under it, and a named one always wins', async (t) => {
  const d = await threeModels(t, [
    ...[by('swift-1'), by('grand-1'), by('grand-1'), by('plain-1'), by('main')],
  ]);
  const id = await leftToAutomatic(d);
  for (const text of [
    'Good morning!',
    'Compare these two offers for me.',
    'And the second one?',
    'Use plain 1 for this: what is a good name for a boat?',
  ])
    assert.equal(await d.ask(id, text), 'succeeded', d.lines.slice(-6).join(''));
  await d.phone.sync();
  assert.deepEqual(under(d, id), [
    'Swift 1, because it is a quick question',
    'Grand 1, because this is hard work',
    'Grand 1, because it goes on with hard work',
    null,
  ]);
  assert.deepEqual(lines(d, id), [], 'nothing else is told in the talk');
  // Another talk, for which nobody chose anything, has what the space is set up with.
  await d.ask(await d.thread(), 'Hello');
  d.script.check();
});

test('automatic.version: a version that is named for one message is that one, also with a later one beside it', async (t) => {
  const signIn = { ...THREE, others: ['plain-5', 'plain-5-6'] };
  const d = await wholeDaemon(t, [by('plain-5'), by('plain-5-6')], { signIns: [signIn] });
  await d.host.need('bots');
  price(d, 'swift-1', 1, 5);
  price(d, 'plain-5-6', 3, 15);
  price(d, 'plain-5', 5, 25);
  await d.phone.change('POST', '/models/allow', { profile: ITS_ID, spaces: ['personal'], every: true });
  await sign(d);
  const id = await leftToAutomatic(d);
  for (const model of ['plain-5', 'plain-5-6'])
    await d.ask(id, `Use ${model} for this: what is a good name for a boat?`);
  d.script.check();
});

test('automatic.said: "use automatic" and "use the same model as before" in plain words', async (t) => {
  const d = await threeModels(t, [by('main'), by('swift-1')]);
  await d.phone.change('POST', '/models/automatic', { askFirst: 'other' });
  const id = await d.thread();
  await d.ask(id, 'Hello');
  await d.ask(id, 'Let the bot choose the model');
  assert.match(lines(d, id)[0] ?? '', /Automatic/);
  await d.ask(id, 'Hello');
  const { automatic } = await picker(d, `scope=thread&id=${id}`);
  assert.equal(automatic.isChosen, true);
  assert.equal(
    automatic.words,
    'Small things go to Swift 1, ordinary ones to Plain 1, hard ones to Grand 1.',
  );
  d.script.check();
});

test('automatic.outside_whole: what came from outside keeps the talk with its company when that has a model left', async (t) => {
  // An outage would hold the whole company.
  const d = await threeModels(t, [by('plain-1'), out('plain-1', { code: 'model_missing' }), by('swift-1')]);
  const id = await leftToAutomatic(d);
  await d.ask(id, 'Where should we eat in Rome?');
  taint(d, id);
  // The owner now puts another company first, and the talk stays where it is all the same. Nothing dearer stands in.
  await d.phone.change('POST', '/models/automatic', { askFirst: 'fake' });
  await d.ask(id, 'And what is there to see?');
  assert.deepEqual(
    d.script.seen.map((s) => [s.provider, s.model]),
    [
      ['other', 'plain-1'],
      ['other', 'plain-1'],
      ['other', 'swift-1'],
    ],
  );
  await d.phone.sync();
  assert.match(under(d, id).at(-1) ?? '', /^Swift 1, because Plain 1 /);
});

test('automatic.money_whole: from the amount of the owner on only small ones, until they lift it for the day', async (t) => {
  const d = await threeModels(t, [by('plain-1'), by('swift-1'), by('grand-1')]);
  const id = await leftToAutomatic(d);
  await d.ask(id, 'Where should we eat in Rome?');
  await d.phone.change('POST', '/models/automatic', { carefulFromMicro: 1 });
  await d.ask(id, 'Compare the two for me.');
  await d.phone.sync();
  assert.match(under(d, id).at(-1) ?? '', /^Swift 1, because today's spending has reached \$0\.00$/);
  const [last] = d.rows("SELECT answered_by FROM messages WHERE role = 'bot' ORDER BY n DESC LIMIT 1");
  assert.equal((JSON.parse(String(last?.['answered_by'])) as { offer?: string }).offer, 'strong_today');
  const state = await d.phone.change('POST', '/models/automatic', { strongToday: true });
  assert.deepEqual([state['isCareful'], state['strongToday']], [false, true]);
  await d.ask(id, 'Compare them once more.');
  d.script.check();
  await assert.rejects(d.phone.change('POST', '/models/automatic', { carefulFromMicro: 200_000_000 }), {
    code: 'invalid_argument',
  });
});

test('automatic.top_whole: a dearest one only after a signature that names it, and then only for care', async (t) => {
  const d = await threeModels(t, [by('plain-1'), by('grand-1'), by('swift-1')]);
  price(d, 'grand-1', 10, 60);
  const id = await leftToAutomatic(d);
  const careful = 'Think hard about this: which of the two is better?';
  await d.ask(id, careful);
  const familyOf = async (): Promise<[boolean, boolean] | undefined> => {
    const { automatic } = await picker(d, `scope=thread&id=${id}`);
    const f = automatic.families.find((x) => x.id === 'other/grand-1');
    return f === undefined ? undefined : [f.isOn, f.needsSignature];
  };
  assert.deepEqual(await familyOf(), [false, true]);
  await d.phone.change('POST', '/models/allow', {
    ...{ profile: ITS_ID, spaces: ['personal'], models: ['grand-1'], automatic: true },
  });
  const { pending } = (await d.phone.call('GET', '/policy')) as unknown as { pending: { diff: string }[] };
  assert.match(pending[0]?.diff ?? '', /Automatic may take Grand 1 by itself, for the hardest work\./);
  await sign(d);
  assert.deepEqual(await familyOf(), [true, false]);
  await d.ask(id, careful);
  await d.phone.change('POST', '/models/automatic', { off: ['other/plain-1'] });
  await d.ask(id, 'Hello');
  d.script.check();
});
