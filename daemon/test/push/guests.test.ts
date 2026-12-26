import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guestStep } from '../../src/store/guests.ts';
import { pushLab } from '../support/push-lab.ts';

test('push: a guest whom the owner has called answers them, and the bot that had nothing to say is silent', async (t) => {
  const x = await pushLab(t);
  const [talk, own] = [x.g.thread(), x.g.thread()];
  const host = x.run(talk);
  const guest = x.run(own, { source: 'bot', parent: host, link: 'consult' });
  x.g.host.store.tx((tx) =>
    tx
      .prepare('UPDATE runs SET link_step = ? WHERE id = ?')
      .run([guestStep(`msg_${'0'.repeat(26)}`, 'chef'), guest]),
  );
  x.ends(host);
  x.ends(guest, 'Make a risotto.');
  const said = await x.told(1);
  assert.deepEqual(
    said.map((m) => [m.kind, m.body, m.url]),
    [['answer', 'Make a risotto.', `xinubot://thread/${talk}`]],
  );
  await x.g.clock.advance(60_000);
  await x.calm();
  assert.equal(x.apple.alerts.length, 1);
});

test('push: work that ends without a word calls the owner, also when they have asked something beside it', async (t) => {
  const x = await pushLab(t);
  const [talk, own] = [x.g.thread(), x.g.thread()];
  const work = x.run(talk);
  const side = x.run(own, { source: 'bot', parent: work, link: 'consult' });
  x.g.host.store.tx((tx) =>
    tx
      .prepare('UPDATE runs SET root_id = id, link_step = ? WHERE id = ?')
      .run([guestStep(`msg_${'0'.repeat(26)}`, 'primary'), side]),
  );
  x.ends(side, 'Twenty minutes.');
  await x.told(1);
  x.ends(work);
  const said = await x.told(2);
  assert.deepEqual(
    said.map((m) => [m.kind, m.body]),
    [
      ['answer', 'Twenty minutes.'],
      ['answer', 'It is done.'],
    ],
  );
});
