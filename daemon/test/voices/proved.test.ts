import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Draft } from '../../src/voices/types.ts';
import { type VoicesTest, voicesStart } from '../support/voices-start.ts';

const at = { space: 'personal' };
const LIND = 'nora@lind.example';
const FALK = 'office@falk.example';
const EVIL = 'nora@evil.example';
const said = 'Write to my friend Nora about the plan.';
const mail = (...recipients: object[]): object => ({
  ...{ channel: 'mail', brief: 'ask for the plan of the house', subject: 'the plan', recipients },
});
const known = (d: Draft, handle: string): [string | undefined, string | undefined] => {
  const p = d.context.recipients.find((r) => r.handle === handle);
  return [p?.audience, p?.knownBy];
};
async function start(t: TestContext): Promise<VoicesTest> {
  const x = await voicesStart(t);
  x.person({ name: 'Nora Lind', handles: [LIND], audience: 'friend', ...at });
  x.writes('Could you send me the plan of the house when you have it?');
  return x;
}
const asks = (x: VoicesTest, d: Draft): string[] =>
  (x.card(d).body.notes ?? []).flatMap((n) => (n.flag === 'same_person' ? [n.text] : []));
/** The next draft to that address alone, when the owner says nothing of who it is. */
const later = (x: VoicesTest, handle: string): Promise<Draft> =>
  x.draft(mail({ handle }), { said: 'And about Monday.', ...at });

test('voice.proved: a stranger beside the friend whose name they have is no friend, and is none later', async (t) => {
  const real = { entity: 'Nora Lind', handle: LIND };
  for (const [i, kind] of ['cc', 'to'].entries()) {
    const x = await start(t);
    const evil = { handle: `Nora <${EVIL}>`, kind };
    const d = await x.draft(i === 0 ? mail(real, evil) : mail(evil, real), { said, ...at });
    assert.deepEqual(known(d, EVIL), [undefined, undefined], kind);
    assert.equal(d.voice, 'personal-neutral');
    assert.deepEqual(asks(x, d), ['Is this the Nora you know? Nora Lind is known by nora@lind.example']);
    assert.equal((await later(x, EVIL)).voice, 'personal-neutral');
  }
});

test('voice.proved: an address alone is no friend for the friend who gets a copy', async (t) => {
  const x = await start(t);
  const d = await x.draft(mail({ handle: EVIL }, { entity: 'Nora Lind', kind: 'cc' }), { said, ...at });
  assert.deepEqual(known(d, EVIL), [undefined, undefined]);
  assert.equal(d.voice, 'personal-neutral');
});

test('voice.proved: of two known people with one name the word is about the one who is that', async (t) => {
  const x = await start(t);
  const id = x.person({ name: 'Nora Falk', handles: [FALK], ...at });
  const d = await x.draft(mail({ handle: FALK }), { said, ...at });
  assert.deepEqual([d.voice, ...known(d, FALK)], ['personal-neutral', undefined, undefined]);
  assert.deepEqual(asks(x, d), ['Is this the Nora you know? Nora Lind is known by nora@lind.example']);
  assert.equal((await later(x, FALK)).voice, 'personal-neutral');
  const real = await x.draft(mail({ handle: LIND }), { said, ...at });
  assert.deepEqual([real.voice, asks(x, real)], ['personal-friend', []]);
  // The whole name leaves nothing open, and then it holds.
  const whole = await x.draft(mail({ handle: FALK }), {
    ...{ said: 'Write to my landlord Nora Falk about the plan.', ...at },
  });
  assert.deepEqual([...known(whole, FALK), asks(x, whole)], ['logistics', 'said', []]);
  assert.equal((await later(x, FALK)).voice, 'personal-logistics');
  // "Yes, it is her" gives the address to the one the owner knows, and leaves the other person as they are.
  const same = d.context.samePerson;
  const joined = await x.tap(d, { action: 'join', handle: FALK, entity: same?.entity ?? '' });
  assert.deepEqual([joined.voice, joined.context.recipients[0]?.name], ['personal-friend', 'Nora Lind']);
  const [falk] = x.store.readTx((r) => r.prepare('SELECT handles FROM entities WHERE id = ?').all([id]));
  assert.equal(falk?.['handles'], '[]');
});

test('voice.proved: somebody kept as "Nora" alone does not get what was meant for the friend', async (t) => {
  const x = await start(t);
  x.person({ name: 'Nora', handles: [FALK], ...at });
  const byName = await x.draft(mail({ entity: 'Nora' }), { said, ...at });
  assert.deepEqual([byName.context.recipients[0]?.handle, byName.voice], [LIND, 'personal-friend']);
  const byAddress = await x.draft(mail({ handle: FALK }), { said, ...at });
  assert.equal(byAddress.voice, 'personal-neutral');
  assert.equal(asks(x, byAddress).length, 1);
  // Without a word of who it is, the name as it is kept counts, and says nothing of a friend.
  const plain = await x.draft(mail({ entity: 'Nora' }), { said: 'Write to Nora about the plan.', ...at });
  assert.deepEqual([plain.context.recipients[0]?.handle, plain.voice], [FALK, 'personal-neutral']);
});

test('voice.proved: somebody known by name, without an address, is asked about', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Kim Vale', handles: [], audience: 'friend', ...at });
  x.writes('Could you send me the plan of the house when you have it?');
  const kim = 'kim@vale.example';
  const d = await x.draft(mail({ entity: 'Kim', handle: kim }), {
    ...{ said: 'Write to my friend Kim about the plan.', ...at },
  });
  assert.equal(d.voice, 'personal-neutral');
  assert.deepEqual(asks(x, d), ['Is this the Kim you know? No address of Kim Vale is known yet']);
  assert.equal((await later(x, kim)).voice, 'personal-neutral');
  const joined = await x.tap(d, {
    ...{ action: 'join', handle: kim, entity: d.context.samePerson?.entity ?? '' },
  });
  assert.equal(joined.voice, 'personal-friend');
});
