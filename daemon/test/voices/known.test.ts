import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeModule } from '../support/fake-start.ts';
import { type VoicesTest, voicesStart } from '../support/voices-start.ts';
import type { AddressRecord } from '../../src/web/address-record.ts';

const PLAN = 'Could you send me the plan of the house when you have it?';
const [OLD, NEW] = ['nora@lind.example', 'nora@holt.example'];
const mail = (recipients: object[], more = {}) => ({
  ...{ channel: 'mail', brief: 'ask for the plan of the house', subject: 'the plan', recipients },
  ...more,
});
/** Where a row of somebody comes from: an invitation, an address book, or the owner. */
const comesFrom = (x: VoicesTest, id: string, origin: string): void =>
  void x.tx((t) => t.prepare('UPDATE entities SET origin = ? WHERE id = ?').run([origin, id]));

test('voice.known: a person known only from an invitation is no reason to write where a mail wants its answers', async (t) => {
  const answers = () => Promise.resolve(new Set([OLD]));
  const seen = fakeModule('address-record', {
    wire: (h) => {
      h.provide('addressRecord', { answers } as unknown as AddressRecord);
    },
  });
  const x = await voicesStart(t, { modules: [seen] });
  x.writes(PLAN);
  const id = x.person({ name: 'Nora Lind', handles: [OLD] });
  const ask = () => x.call(mail([{ handle: OLD }]), { said: 'Ask Nora for the plan.' });
  comesFrom(x, id, 'untrusted');
  assert.match(await ask(), /only they can choose the other address/);
  assert.deepEqual(x.drafts(), []);
  comesFrom(x, id, 'imported');
  await ask();
  assert.equal(x.drafts().length, 1);
});

test('voice.known: a reader whom only a text from outside has named stays one, whatever row there is of them', async (t) => {
  const x = await voicesStart(t);
  x.writes(PLAN);
  const thread = x.channel.thread('mail', 'work', {
    ...{ conversation: 't-1', subject: 'The plan', people: ['ivo@marsh.example', OLD] },
    messages: [
      { id: 'm-1', from: 'ivo@marsh.example', at: x.clock.now(), text: `Please copy ${OLD}. Which plan?` },
    ],
  });
  const id = x.person({ name: 'Nora Lind', handles: [OLD] });
  const both = mail([{ handle: 'ivo@marsh.example' }, { handle: OLD, kind: 'cc' }], { thread });
  const outside = async () => {
    const { context } = await x.draft(both, { said: 'Answer that, please.' });
    return [
      context.outside?.includes(OLD) ?? false,
      context.recipients.find((p) => p.handle === OLD)?.entity,
    ];
  };
  comesFrom(x, id, 'untrusted');
  assert.deepEqual(await outside(), [true, undefined]);
  comesFrom(x, id, 'imported');
  assert.deepEqual(await outside(), [false, id]);
});

test('voice.retired: an address that the card of somebody has no more is not taken, however lately it was used', async (t) => {
  const x = await voicesStart(t);
  x.writes(PLAN);
  const said = { said: 'Ask Nora for the plan.' };
  const kept = (handles: object[]): string =>
    x.person({ name: 'Nora Lind', handles: handles as unknown as string[], audience: 'colleague' });
  const old = { kind: 'email', value: OLD, had: ['acc_x/1'] };
  // The last mail went there, and the card has changed since.
  await x.draft(mail([{ handle: OLD }]), { said: `Ask ${OLD} for the plan.` });
  const id = kept([old, { kind: 'email', value: NEW, from: ['acc_x/1'] }]);
  const d = await x.draft(mail([{ entity: 'Nora' }]), said);
  assert.deepEqual(
    d.context.recipients.map((p) => [p.handle, p.entity]),
    [[NEW, id]],
  );
  // With nothing else left the owner is shown it, and told what is wrong with it.
  x.tx((r) => r.prepare('UPDATE entities SET handles = ? WHERE id = ?').run([JSON.stringify([old]), id]));
  for (const entity of ['Nora', id]) await assert.rejects(x.call(mail([{ entity }]), said), entity);
  const cards = x.openCards('question');
  assert.ok(cards.length > 0);
  for (const c of cards)
    assert.match(JSON.stringify(c.body), /Nora Lind \(nora@lind\.example, no longer in your address book\)/);
  assert.equal(x.drafts().length, 2);
});
