import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { FixtureChannel, accountId } from '../fakes/fixture-channel.ts';
import { Counting } from '../support/counting.ts';
import { InventedTexts } from '../support/fake-texts.ts';
import { filesIn, finds, withTables } from '../support/spellings.ts';
import { KIM, SAM, connectTexts, keeps } from '../support/text-desk.ts';
import { app } from '../support/connections-journey.ts';
import { MADE_UP, type UseLab, gives, says, useLab } from '../support/vault-use-lab.ts';

const NORA = 'nora@example.com';
const STAND_IN = /\[vault: Guest network[^\]]*\]/;
/** Every place that the daemon leaves something in, and all that the model was told. */
const places = ({ d }: UseLab): Map<string, Buffer | string> =>
  new Map<string, Buffer | string>([
    ...filesIn(d.root),
    ...withTables(d.root, ({ tables }) => tables),
    ['the log', d.lines.join('')],
    ['the requests to the model', d.script.seen.map((s) => JSON.stringify(s)).join('')],
    ['the mirror', JSON.stringify([d.phone.applied(), d.phone.frames(), d.phone.state()])],
  ]);

/** The bot sends the kept key in these messages, one for each thing that the owner says. */
async function sends(t: TestContext, messages: JsonObject[], o: { messages?: InventedTexts } = {}) {
  const at = { item: '', n: 0 };
  const channel = new FixtureChannel();
  const service = new Counting();
  channel.service = service;
  const turns = () => {
    const message = messages[Math.floor(at.n / 2)] ?? {};
    return at.n++ % 2 === 0 ? gives({ item: at.item, message }) : says('That is all.');
  };
  const x = await useLab(t, turns, o.messages === undefined ? { channel } : o);
  at.item = await x.keepKey({ title: 'Guest network' });
  const say = async (): Promise<string> =>
    (await x.d.phone.send(await x.d.thread(), 'Send it to them.'))['runId'] as string;
  return { x, channel, service, item: at.item, say };
}
const LETTER = { to: 'Nora@Example.com', subject: 'The key', text: 'Here it is: {secret}\n\nSee you.' };

test('sink.message: a mail to one person has the value in it, after a card that shows whom and what', async (t) => {
  const { x, service, say } = await sends(t, [LETTER]);
  keeps(x, 'Nora Lind', NORA);
  const run = await say();
  assert.equal(await x.d.settled(run), 'needs_owner', x.d.lines.slice(-6).join(''));
  assert.deepEqual(service.texts(), [], 'nothing before the yes');
  const card = x.card();
  assert.deepEqual(card.choices, ['once', 'deny']);
  assert.match(card.summary, /something out of your vault to "nora@example\.com", in one message\?/);
  assert.match(card.payload, /^To: Nora Lind \(nora@example\.com\)\nFrom: Home\nSubject: The key\n\n/);
  assert.match(card.payload, STAND_IN);
  assert.deepEqual(card.vault?.place, {
    ...{ kind: 'person', account: accountId('mail', 'personal'), handle: NORA },
  });

  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));
  assert.deepEqual(service.texts(), [`Here it is: ${MADE_UP}\n\nSee you.`]);
  assert.match(x.heard(), /The message went to nora@example\.com/);
  const [use] = x.uses();
  assert.deepEqual([use?.['phase'], use?.['outcome'], use?.['under']], ['over', 'ok', 'once']);
  assert.deepEqual(finds(MADE_UP, places(x)), []);
});

test('sink.message: a new sign-in after the card needs its own approval', async (t) => {
  const { x, service, say } = await sends(t, [LETTER]);
  const run = await say();
  assert.equal(await x.d.settled(run), 'needs_owner');
  x.d.store.tx((tx) => {
    tx.prepare(
      `UPDATE accounts SET config = json_set(config, '$.connection',
        json_object('service', 'mail', 'inForce', 2, 'since', 0, 'deadlines', json_array())) WHERE id = ?`,
    ).run([accountId('mail', 'personal')]);
  });
  await x.allow();
  await x.d.settled(run, 'needs_owner');
  assert.deepEqual([service.texts().length, x.d.mac.vault.releases.asked.length], [0, 0]);
});

test('sink.message: a channel, a second place for the value and a secret in the subject ask nobody and send nothing', async (t) => {
  const wrong: JsonObject[] = [
    { to: '#everyone', text: '{secret}' },
    { to: 'C0123456', text: '{secret}' },
    { to: NORA, text: 'It is {secret}, yes, {secret}' },
    { to: NORA, text: 'Hello.' },
    { to: NORA, subject: '{secret}', text: '{secret}' },
  ];
  const { x, service, say } = await sends(t, wrong);
  for (const one of wrong) {
    const run = await say();
    assert.equal(await x.d.settled(run), 'succeeded', x.d.lines.slice(-6).join(''));
    assert.match(x.heard(), /invalid_argument/, JSON.stringify(one));
  }
  assert.deepEqual([service.texts(), x.uses(), x.d.mac.vault.releases.asked], [[], [], []]);
});

test('sink.message: the words around the value are new each time, so the owner sees them also with “Always”', async (t) => {
  const { x, service, item, say } = await sends(t, [LETTER, { ...LETTER, to: 'nora@example.org' }]);
  await x.owner.choose(item, 'always', {
    places: [{ kind: 'person', account: accountId('mail', 'personal'), handle: NORA }],
  });
  const first = await say();
  assert.equal(await x.d.settled(first), 'needs_owner');
  assert.doesNotMatch(x.card().summary, /another place/);
  await x.allow();
  assert.equal(await x.d.settled(first, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));
  assert.equal(service.texts().length, 1);
  assert.equal(await x.d.settled(await say()), 'needs_owner');
  assert.match(x.card().summary, /You keep it for "nora@example\.com"\. This is another place\./);
  assert.match(x.card().payload, /nora@example\.org \(nobody you know has this address\)/);
  assert.equal(service.texts().length, 1);
});

test('sink.message: a service that took nothing and one that does not answer are told apart, and nothing goes twice', async (t) => {
  const { x, service, say } = await sends(t, [LETTER, LETTER]);
  for (const [mode, outcome] of [
    ['refuse', 'not_sent'],
    ['lose', 'unconfirmed'],
  ] as const) {
    service.mode = mode;
    const run = await say();
    assert.equal(await x.d.settled(run), 'needs_owner', x.d.lines.slice(-6).join(''));
    await x.allow();
    await x.d.settled(run, 'needs_owner');
    assert.equal(x.uses().at(-1)?.['outcome'], outcome);
  }
  assert.equal(service.done.length, 1);
  assert.deepEqual(finds(MADE_UP, places(x)), []);
});

test('sink.text: Xinu Host puts the value into the text itself, and nobody else is in that chat', async (t) => {
  const texts = new InventedTexts();
  const sam = texts.chat([SAM]);
  texts.chat([SAM, KIM]);
  const { x, say } = await sends(t, [{ to: SAM, text: 'It is {secret}' }], { messages: texts });
  await connectTexts({ phone: app(x.d.phone) });
  const run = await say();
  assert.equal(await x.d.settled(run), 'needs_owner', x.d.lines.slice(-6).join(''));
  assert.equal(texts.taken.length, 0);
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));
  assert.deepEqual(
    texts.taken.map((one) => [one.chat, one.text]),
    [[sam.chat, `It is ${MADE_UP}`]],
  );
  assert.equal(x.uses()[0]?.['outcome'], 'ok');
  assert.deepEqual(finds(MADE_UP, places(x)), []);
});
