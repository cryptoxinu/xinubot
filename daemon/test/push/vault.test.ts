import assert from 'node:assert/strict';
import { test } from 'node:test';
import { putCard, question } from '../support/cards.ts';
import { PUSH_SECRET } from '../support/fake-push.ts';
import { type PushLab, pushLab } from '../support/push-lab.ts';
import { until } from '../support/scripted-client.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { vaultParts } from '../support/vault-lab.ts';

/* R-545 on a lock screen: a value that the vault takes later goes out of the notices that showed it. */

const VALUE = 'Heron#Lamp';
const lab = async (t: Parameters<typeof pushLab>[0]): Promise<PushLab> =>
  pushLab(t, { modules: (await vaultParts(t)).modules });
const save = (x: PushLab, messageId: string) => x.phone.change('POST', '/vault/save', { messageId });
/** The ids of the notices that were taken away. */
const gone = async (x: PushLab): Promise<string[]> => {
  await x.g.clock.advance(1000);
  await until(() => x.apple.quiet.length > 0);
  return (await Promise.all(x.apple.quiet.map(async (q) => (await x.open(q)).ids ?? []))).flat().sort();
};

for (const isOpen of [false, true])
  test(`push: what repeated a value leaves the lock screen when the vault takes it, and nothing else does; ${isOpen ? 'the app is open' : 'the app is closed'}`, async (t) => {
    const x = await lab(t);
    const [thread, other] = [x.g.thread(), x.g.thread()];
    const { messageId, runId } = (await x.phone.send(thread, VALUE)) as { messageId: string; runId: string };
    await x.g.clock.advance(1000);
    x.ends(runId, 'What is that?');
    const card = putCard(x.g, thread, question(`Is ${VALUE} a bird?`));
    putCard(x.g, thread, question('Keep me?'));
    x.ends(x.run(other), `They call you ${VALUE}.`);
    const said = await x.told(4);
    assert.equal(said.filter((m) => m.body.includes(VALUE)).length, 2);
    if (isOpen) {
      await x.phone.sync();
      await x.phone.resume();
      await until(() => x.g.host.port('presence').connected(x.phone.id));
    }
    await save(x, messageId);
    assert.deepEqual(await gone(x), [card, other].sort());
    assert.equal(x.g.rows("SELECT 1 FROM cards WHERE id = ? AND state = 'open'", card).length, 1);
  });

test('push: a form for the vault that a bot waits for is told, as a question is', async (t) => {
  const x = await lab(t);
  const body = {
    itemKind: 'login' as const,
    fields: [{ name: 'password', secret: true }],
    why: 'To book the flight.',
  };
  const card = { kind: 'secret_form' as const, body, threadId: x.g.thread(), createdBy: 'bot' as const };
  const id = x.g.host.store.tx((t) => t.putCard({ ...card, labels: NO_LABELS }));
  const [said] = await x.told(1);
  assert.deepEqual([said?.cardId, said?.body], [id, 'To book the flight.']);
  // One that waits at the page of a company goes into no vault, and does not say so.
  x.g.host.store.tx((t) => t.putCard({ ...card, body: { ...body, once: 'Claude' }, labels: NO_LABELS }));
  assert.match((await x.told(2)).at(-1)?.title ?? '', / needs you to sign in$/);
});

/** A phone shows one notice for each conversation, so a newer one takes the place of the older. */
for (const [how, taken] of [
  ['arrived', 0],
  ['may have arrived', 1],
] as const)
  test(`push: an answer with a value, in whose place a newer one ${how}, is ${taken === 0 ? 'left alone' : 'taken away'}`, async (t) => {
    const x = await lab(t);
    const thread = x.g.thread();
    const { messageId, runId } = (await x.phone.send(thread, VALUE)) as { messageId: string; runId: string };
    await x.g.clock.advance(1000);
    x.ends(runId, `What is ${VALUE}?`);
    await x.told(1);
    if (taken === 1) x.apple.next.push('drop');
    x.ends(x.run(thread), 'It is fine now.');
    await x.told(2);
    await save(x, messageId);
    await x.g.clock.advance(1000);
    if (taken === 1) assert.deepEqual(await gone(x), [thread]);
    await x.calm();
    assert.equal(x.apple.quiet.length, taken);
  });

test('push: a notice that waits while the vault takes a value of it goes out with the stand-in', async (t) => {
  const x = await lab(t);
  x.secret.text = null;
  await x.g.restart();
  await x.g.host.need('push');
  const thread = x.g.thread();
  const { messageId } = (await x.phone.send(thread, VALUE)) as { messageId: string };
  await x.g.clock.advance(1000);
  putCard(x.g, thread, question(`Is ${VALUE} a bird?`));
  await x.calm();
  await save(x, messageId);
  x.secret.text = PUSH_SECRET;
  await x.g.clock.advance(60_000);
  const [said] = await x.told(1);
  assert.match(said?.body ?? '', /^Is \[vault: [^\]]+\] a bird\?$/);
  assert.equal(x.apple.quiet.length, 0);
});
