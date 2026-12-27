import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { XUnit } from '../../src/models/types.ts';
import { type Units, type XRequest, unitsOf } from '../../src/connectors/x/table.ts';
import { calls } from '../support/x-daemon.ts';
import { type XDesk, refused, xDesk } from '../support/x-desk.ts';

/** Each unit has a price of its own that no sum of the others gives, so an amount says what was counted. */
const PRICES = {
  ...{ x_own_read: 1_001, x_read: 2_003, x_user_read: 3_007 },
  ...{ x_post_create: 4_013, x_post_create_link: 5_021, x_reply_called: 6_029, x_delete: 7_039 },
} satisfies Units;
const price = (x: XDesk, units: JsonObject): Promise<unknown> =>
  x.d.phone.change('POST', '/prices', { entry: { kind: 'price', provider: 'x', model: 'api', units } });
const amounts = (x: XDesk): number[] =>
  x.d
    .rows("SELECT amount_micro FROM reservations WHERE provider = 'x' ORDER BY rowid")
    .map((r) => Number(r['amount_micro']));
/** What was held for X while this was done, request by request. */
async function heldFor(x: XDesk, work: () => Promise<unknown>): Promise<number[]> {
  const before = amounts(x).length;
  await work();
  return amounts(x).slice(before);
}

test('x.reserved: each operation has its row, and one without a row has no price', () => {
  const rows: [XRequest, Partial<Record<XUnit, number>>][] = [
    [{ op: 'who' }, { x_user_read: 1 }],
    [{ op: 'mine', limit: 20, ownApp: true }, { x_own_read: 20 }],
    [{ op: 'mine', limit: 20, ownApp: false }, { x_read: 20 }],
    [
      { op: 'replies', limit: 20, ownApp: true, names: true },
      { x_own_read: 20, x_user_read: 20 },
    ],
    [{ op: 'conversation', limit: 20, ownApp: true }, { x_read: 20 }],
    [
      { op: 'conversation', limit: 20, names: true },
      { x_read: 20, x_user_read: 20 },
    ],
    [{ op: 'post' }, { x_post_create: 1 }],
    [{ op: 'post', link: true }, { x_post_create_link: 1 }],
    [{ op: 'answer' }, { x_reply_called: 1 }],
    [{ op: 'answer', link: true }, { x_post_create_link: 1 }],
    [{ op: 'look', ownApp: true }, { x_own_read: 1 }],
    [{ op: 'look', ownApp: false }, { x_read: 1 }],
    [{ op: 'correction' }, { x_post_create: 1 }],
    [{ op: 'correction', link: true }, { x_post_create_link: 1 }],
    [{ op: 'media' }, { x_media: 1 }],
    [{ op: 'media_note' }, { x_media_note: 1 }],
    [{ op: 'delete_own' }, { x_delete: 1 }],
  ];
  for (const [q, units] of rows) assert.deepEqual(unitsOf(q), units, JSON.stringify(q));
  for (const op of ['like', 'toString', 'constructor'])
    assert.equal(unitsOf({ op } as unknown as XRequest), null, op);
});

test('x.reserved: every request holds the most that it can cost at the owner’s own prices, and a read by another’s app the dearer one', async (t) => {
  const x = await xDesk(t);
  await price(x, PRICES);
  const p = PRICES;
  const own = x.x.add({ by: x.me, text: 'The garden is open on Sunday.' });
  const named = x.x.add({ by: x.other, text: 'Is there cake?', names: [x.me.id] });

  // One post is there, and the most that may come is held all the same.
  assert.deepEqual(await heldFor(x, () => x.call('mine', { limit: 10 })), [10 * p.x_own_read]);
  assert.deepEqual(await heldFor(x, () => x.call('replies', { limit: 10, names: true })), [
    10 * (p.x_own_read + p.x_user_read),
  ]);
  // The post itself, and then what was said under it.
  const talk = { postId: named.id, limit: 11, names: true };
  assert.deepEqual(await heldFor(x, () => x.call('conversation', talk)), [
    p.x_read + p.x_user_read,
    10 * (p.x_read + p.x_user_read),
  ]);

  assert.equal((await heldFor(x, () => x.post('A word.'))).at(-1), p.x_post_create);
  assert.equal(
    (await heldFor(x, () => x.post('Read garden.example.com/sunday'))).at(-1),
    p.x_post_create_link,
  );
  assert.equal((await heldFor(x, () => x.post('There is.', { answers: named.id }))).at(-1), p.x_reply_called);
  const linked = x.x.add({ by: x.other, text: 'Where is it?', names: [x.me.id] });
  assert.equal(
    (await heldFor(x, () => x.post('Here: garden.example.com/map', { answers: linked.id }))).at(-1),
    p.x_post_create_link,
  );
  // The look for the card, the look right before, and then the writing, each by itself.
  const corrected = await heldFor(x, () => x.post('The garden is open on Saturday.', { corrects: own.id }));
  assert.deepEqual([corrected[0], ...corrected.slice(-2)], [p.x_own_read, p.x_own_read, p.x_post_create]);

  const last = x.x.standing(x.me).find((one) => one.text === 'A word.');
  const takenBack = await heldFor(x, async () => {
    const turn = calls('delete_own', { postId: last?.id ?? '' });
    const asked = await x.talk([turn], 'Take that post back.');
    assert.equal(asked.state, 'needs_owner', asked.heard);
    assert.equal(await x.d.settled(await x.d.approve(), 'needs_owner'), 'succeeded');
  });
  assert.deepEqual(takenBack, [p.x_delete]);

  // An app that somebody else has registered at X: own data is not cheap there.
  x.d.store.tx((tx) =>
    tx
      .prepare("UPDATE accounts SET config = json_set(config, '$.x.ownApp', json('false')) WHERE id = ?")
      .run([x.account]),
  );
  assert.deepEqual(await heldFor(x, () => x.call('mine', { limit: 10 })), [10 * p.x_read]);
});

test('x.reserved: a post that costs more than the limit leaves makes no request, and says so', async (t) => {
  const x = await xDesk(t);
  const s = await x.draft('This one is dear.');
  await price(x, { x_post_create: 900_000_000 });
  const before = [x.x.requests.length, x.booked().length];
  // It may be refused when it is prepared or when it goes; in both cases X hears nothing of it.
  const p = await x.tap(s).catch((e: unknown) => e as Error);
  if (p instanceof Error) await refused(Promise.reject(p), 'out_of_budget');
  else {
    await x.out();
    assert.equal(x.stateOf(p.actionId), 'failed');
    assert.match(x.card(s).notSent ?? '', /more than your limit leaves/);
  }
  assert.deepEqual([x.x.requests.length, x.booked().length, x.card(s).state], [...before, 'open']);
});
