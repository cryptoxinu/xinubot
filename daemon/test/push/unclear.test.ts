import assert from 'node:assert/strict';
import { test } from 'node:test';
import { putCard, question } from '../support/cards.ts';
import { PUSH_SECRET, type Reply } from '../support/fake-push.ts';
import { type PushLab, pushLab } from '../support/push-lab.ts';
import { until } from '../support/scripted-client.ts';

const MINUTE = 60_000;

/** From `broken` on nothing can be written, as on a full disk, until it is `whole` again. */
function disk({ g }: PushLab): { broken(): void; whole(): void } {
  const { store } = g.host;
  const tx = store.tx.bind(store);
  return {
    broken() {
      store.tx = () => {
        throw new Error('the disk is full');
      };
    },
    whole() {
      store.tx = tx;
    },
  };
}
const later = (): { reply: Reply; go: () => void } => {
  let go = (): void => undefined;
  const reply = { later: new Promise<void>((done) => (go = done)) };
  return { reply, go: () => go() };
};
/** Real time for a flood, or for a rejection that nobody took, to show itself. */
const turns = async (): Promise<void> => {
  for (let i = 0; i < 200; i++) await new Promise((done) => setImmediate(done));
};

test('PushUnclear: what Apple took goes once, though its end cannot be written', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  const store = disk(x);
  const { reply, go } = later();
  x.apple.next.push(reply);
  const card = putCard(x.g, thread, question());
  await until(() => x.apple.alerts.length === 1);
  store.broken();
  go();
  await until(() => x.apple.busy === 0);
  await turns();
  assert.equal(x.apple.alerts.length, 1);
  store.whole();
  await x.g.clock.advance(5 * MINUTE);
  await turns();
  assert.equal(x.apple.alerts.length, 1, 'not again once it can write');
  // It goes on, and the answer takes the first one away.
  putCard(x.g, thread, question('And this?'));
  await x.told(2);
  x.g.host.store.tx((t2) => t2.updateCard(card, { state: 'resolved', resolvedBy: null }));
  await x.g.clock.advance(1000);
  await until(() => x.apple.quiet.length === 1);
  await x.g.restart();
  await x.g.host.need('push');
  await x.calm();
  assert.equal(x.apple.alerts.length, 2);
});

test('PushUnclear: what cannot be noted does not go out, and goes once when it can', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  x.secret.text = null;
  await x.g.restart();
  await x.g.host.need('push');
  const store = disk(x);
  putCard(x.g, thread, question());
  await x.calm();
  x.secret.text = PUSH_SECRET;
  store.broken();
  await x.g.clock.advance(3 * MINUTE);
  await turns();
  assert.equal(x.apple.alerts.length, 0);
  store.whole();
  // Less than a request may take, so that no time limit passes while Apple is at work.
  for (let i = 0; i < 8; i++) {
    await x.g.clock.advance(MINUTE / 4);
    // It rests for a while after a failed write, so what is due may still wait here.
    await turns();
    await until(() => x.apple.busy === 0);
  }
  await x.told(1);
  await x.g.clock.advance(5 * MINUTE);
  await x.calm();
  assert.equal(x.apple.alerts.length, 1);
});

test('PushUnclear: news that could not be written down is told once it can', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  const { store } = x.g.host;
  const [whole, tx] = [disk(x), store.tx.bind(store)];
  // The card is committed, and what is written after it fails.
  let isFirst = true;
  store.tx = (fn) => {
    if (!isFirst) throw new Error('the disk is full');
    isFirst = false;
    return tx(fn);
  };
  putCard(x.g, thread, question('Which of the two?'));
  whole.whole();
  await x.calm();
  assert.equal(x.apple.alerts.length, 0);
  await x.g.clock.advance(MINUTE);
  const [said] = await x.told(1);
  assert.equal(said?.body, 'Which of the two?');
});

test('PushUnclear: one that broke off, or was going out at a kill, counts as sent', async (t) => {
  const x = await pushLab(t);
  const thread = x.g.thread();
  x.apple.next.push('drop');
  putCard(x.g, thread, question('A?'));
  await until(() => x.g.rows("SELECT 1 FROM pushes WHERE state = 'sent'").length === 1);
  putCard(x.g, thread, question('B?'));
  await x.told(2);
  assert.deepEqual(x.g.rows('SELECT state, reason FROM pushes ORDER BY rowid'), [
    { state: 'sent', reason: 'unclear' },
    { state: 'sent', reason: null },
  ]);
  x.g.host.store.tx((t2) => t2.prepare("UPDATE pushes SET state = 'sending' WHERE reason IS NULL").run([]));
  await x.g.restart();
  await x.g.host.need('push');
  await x.g.clock.advance(10 * MINUTE);
  await x.calm();
  assert.equal(x.apple.alerts.length, 2);
  assert.deepEqual(x.g.rows('SELECT DISTINCT state, reason FROM pushes'), [
    { state: 'sent', reason: 'unclear' },
  ]);
});

test('PushUnclear: a reminder of which nobody knows whether it arrived goes out once more, as the same notice', async (t) => {
  const x = await pushLab(t);
  const remind = (slug: string): string =>
    putCard(x.g, x.g.thread(), {
      kind: 'reminder',
      body: {
        ...{ bot: 'atlas', slug, firingId: `rem:atlas/${slug}:t:1`, text: 'Water the plants' },
        dueAt: x.g.clock.now(),
      },
    });
  const now = (card: string): unknown[] =>
    x.g.rows('SELECT state, reason FROM pushes WHERE subject = ?', `card:${card}`);
  x.apple.next.push('drop', 'drop');
  const card = remind('r-water');
  await until(() => now(card).some((r) => (r as { reason: unknown }).reason === 'unclear'));
  assert.deepEqual(now(card), [{ state: 'waiting', reason: 'unclear' }]);
  await x.g.clock.advance(5000);
  const said = await x.told(2);
  assert.deepEqual(
    said.map((s) => s.once),
    [true, true],
    'no sound where it stands',
  );
  assert.equal(new Set(x.apple.alerts.map((p) => p.headers['apns-collapse-id'])).size, 1);
  await x.g.clock.advance(10 * MINUTE);
  await x.calm();
  assert.equal(x.apple.alerts.length, 2, 'and not a third time');
  assert.deepEqual(now(card), [{ state: 'sent', reason: 'unclear' }]);

  // The daemon ended while one was on its way.
  const other = remind('r-cat');
  await x.told(3);
  x.g.host.store.tx((t2) =>
    t2.prepare("UPDATE pushes SET state = 'sending' WHERE subject = ?").run([`card:${other}`]),
  );
  await x.g.restart();
  await x.g.host.need('push');
  await x.told(4);
  assert.deepEqual(now(other), [{ state: 'sent', reason: null }]);
});
