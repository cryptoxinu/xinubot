import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { dayOf, ownerZone } from '../../src/engine/zone.ts';
import { trackersModule } from '../../src/trackers/module.ts';
import { type Revision, findRow, revisionsOf } from '../../src/trackers/rows.ts';
import { type Values, textOf } from '../../src/trackers/types.ts';
import { MIRA, NORA, type OutboundTest, UNDO_MS, codeOf, outboundStart } from '../support/outbound-start.ts';
import { crashAt } from '../support/race.ts';
import { shippedTracker } from './support/lab.ts';

const DAY = 24 * 60 * 60_000;
const AT = { space: 'work', slug: 'pipeline' };

interface Lab extends OutboundTest {
  /** The owner writes a row by hand, or changes one. Gives its id. */
  byHand(values: Values, id?: string): Promise<string>;
  last(id: string): Json;
  revisions(id: string): Revision[];
  /** The day of now, as the owner has it. */
  today(): string;
}
async function lab(t: Parameters<typeof outboundStart>[0]): Promise<Lab> {
  const x = (await outboundStart(t, { modules: [trackersModule()] })) as Lab;
  const isReady = async (): Promise<void> => {
    assert.equal(await x.h.need('trackers'), 'ready', x.f.lines.slice(-5).join('\n'));
  };
  await isReady();
  x.put(shippedTracker(AT.space, AT.slug));
  const crash = x.crash.bind(x);
  x.crash = async () => {
    await crash();
    await isReady();
  };
  const row = (id: string) => x.store.readTx((r) => findRow(r, id)) ?? assert.fail(`no row ${id}`);
  x.byHand = async (values, id) => {
    const to = id === undefined ? {} : { recordId: id, rev: row(id).rev };
    const op: JsonObject = { type: 'upsert', values, ...to };
    const done = await x.route('POST /trackers/{space}/{slug}/records', AT, { clientOpId: 'op', op });
    await x.wait(1);
    return textOf(done['id']);
  };
  x.last = (id) => row(id).data['last_contact'] ?? null;
  x.revisions = (id) => x.store.readTx((r) => revisionsOf(r, id));
  x.today = () => dayOf(x.clock.now(), x.store.readTx(ownerZone)).name;
  return x;
}
const settle = (x: OutboundTest, actionId: string, to: 'confirmed' | 'failed'): void =>
  x.tx((tx) => x.port('actionStates').resolve(tx, actionId, to, 'owner'));

test('contact.last: a message that has gone sets the day in the row of whom it went to, and in no other', async (t) => {
  const x = await lab(t);
  x.person({ name: 'Mira Holt', handles: [MIRA], audience: 'investor' });
  const byName = await x.byHand({ firm: 'Holt', contact: 'mira holt' });
  const byAddress = await x.byHand({ firm: 'Holt Two', contact: `Mira Holt <${MIRA.toUpperCase()}>` });
  const other = await x.byHand({ firm: 'Birch', contact: 'nora@birch.example' });
  const nobody = await x.byHand({ firm: 'Ash' });
  assert.deepEqual(
    [byName, byAddress, other, nobody].map((id) => x.last(id)),
    [null, null, null, null],
  );

  const d = await x.mail();
  const p = await x.prepare(d);
  x.sign(p);
  await x.wait(UNDO_MS - 100);
  assert.equal(x.last(byName), null, 'a signature is no message yet');
  await x.wait(200);
  assert.equal(x.states(d)[0], 'sent');
  const day = x.today();
  assert.deepEqual(
    [byName, byAddress, other, nobody].map((id) => x.last(id)),
    [day, day, null, null],
  );
  // It says where it is from, and that code wrote it.
  const [, set, ...more] = x.revisions(byName);
  assert.deepEqual(
    [set?.origin, set?.evidence.map((e) => [e.kind, e.ref]), more],
    ['system', [['send', p.actionId]], []],
  );

  // A second message on that day changes nothing, and one a week later does.
  await x.send(await x.mail({ brief: 'one thing more' }));
  assert.equal(x.revisions(byName).length, 2);
  await x.away(7 * DAY);
  await x.send(await x.mail({ brief: 'and a week later' }));
  assert.equal(x.last(byName), x.today());
  assert.notEqual(x.today(), day);
});

test('contact.last: what was undone, refused or is not known to have gone sets nothing', async (t) => {
  const x = await lab(t);
  const row = await x.byHand({ firm: 'Holt', contact: 'Nora Birch, +1 (212) 555-0101' });
  const d = await x.text();
  const undone = await x.prepare(d);
  x.sign(undone);
  await x.wait(UNDO_MS / 2);
  await x.tap(d, { action: 'undo', actionId: undone.actionId });
  await x.wait(UNDO_MS);
  assert.deepEqual([x.states(d)[0], x.last(row)], ['open', null]);

  x.service.mode = 'refuse';
  await x.send(d);
  assert.deepEqual([x.states(d)[0], x.last(row)], ['open', null]);

  x.service.mode = 'lose';
  x.service.canLook = false;
  const lost = await x.send(d);
  await x.wait(60_000);
  assert.deepEqual([x.states(d), x.last(row)], [['sending', 'unconfirmed', 'open'], null]);
  // Nor when something else has the rows looked at meanwhile.
  await x.byHand({ notes: 'met in spring' }, row);
  assert.equal(x.last(row), null);
  settle(x, lost.actionId, 'failed');
  await x.wait(1);
  assert.deepEqual([x.states(d)[0], x.last(row)], ['open', null]);

  const again = await x.send(d);
  await x.wait(60_000);
  assert.equal(x.last(row), null);
  settle(x, again.actionId, 'confirmed');
  await x.wait(1);
  assert.deepEqual([x.states(d)[0], x.last(row)], ['sent', x.today()], '"It went" is the word of the owner');
});

test('contact.last: a send that is known not to have gone after all does not leave its day behind', async (t) => {
  const x = await lab(t);
  const row = await x.byHand({ firm: 'Holt', contact: MIRA });
  await x.send(await x.mail());
  const first = x.last(row);
  await x.away(3 * DAY);
  const { actionId } = await x.send(await x.mail({ brief: 'another thing' }));
  assert.equal(x.last(row), x.today());
  const isNot = (id: string): Promise<void> => {
    x.tx((tx) => tx.prepare("UPDATE actions SET state = 'failed' WHERE id = ?").run([id]));
    return x.crash();
  };
  await isNot(actionId);
  assert.equal(x.last(row), first, 'the one before it counts again');
  const [{ id } = assert.fail()] = x.store.readTx((r) =>
    r.prepare("SELECT id FROM actions WHERE state = 'confirmed'").all(),
  );
  await isNot(String(id));
  assert.equal(x.last(row), null);
});

test('contact.last: a hand of the owner stands until there is a later message, and no bot writes it', async (t) => {
  const x = await lab(t);
  const row = await x.byHand({ firm: 'Holt', contact: MIRA });
  await x.send(await x.mail());
  const day = x.today();
  await x.away(DAY);
  await x.byHand({ last_contact: '2026-12-01' }, row);
  assert.equal(x.last(row), '2026-12-01');
  await x.byHand({ last_contact: null }, row);
  await x.crash();
  assert.equal(x.last(row), null, 'also when it is empty');
  await x.byHand({ last_contact: '2027-06-01' }, row);
  await x.send(await x.mail({ brief: 'one thing more' }));
  assert.equal(x.last(row), '2027-06-01', 'and it does not go back');
  assert.notEqual(day, x.today());

  const thread = x.chat();
  await x.tell(thread, 'I wrote to them yesterday.');
  const runId = String(
    x.store.readTx((r) => r.prepare('SELECT id FROM runs WHERE thread_id = ?').get([thread]))?.['id'],
  );
  const write = async (): Promise<void> => {
    x.tx((tx) =>
      x.port('trackers').writeRecord(tx, {
        ...{ space: 'work', collection: 'pipeline', key: {}, recordId: row, origin: 'agent', runId },
        values: { last_contact: '2027-07-01' },
        ...{ labels: { untrusted: false, private: false, privateSources: [], spaces: ['work'] } },
        evidence: [{ kind: 'send', ref: 'act_1', digest: '', observedAt: 1 }],
      }),
    );
    await x.wait(1);
  };
  assert.equal(await codeOf(write()), 'policy_blocked');
});

test('contact.linked_later: a contact that is written down later has what went to them before', async (t) => {
  const x = await lab(t);
  await x.send(await x.mail());
  const day = x.today();
  await x.away(2 * DAY);
  const row = await x.byHand({ firm: 'Holt', contact: MIRA });
  assert.equal(x.last(row), day);
  // Two people of one name are nobody.
  for (const handle of [MIRA, 'mira@elm.example']) x.person({ name: 'Mira', handles: [handle] });
  const either = await x.byHand({ firm: 'Elm', contact: 'Mira' });
  assert.equal(x.last(either), null);
  await x.byHand({ contact: MIRA }, either);
  assert.equal(x.last(either), day, 'and the address says who it is');
});

test('contact.last: the day is that of the owner, wherever the Mac stands', async (t) => {
  const x = await lab(t);
  const row = await x.byHand({ firm: 'Holt', contact: MIRA });
  const days: Json[] = [];
  // Between these it is never the same day.
  for (const zone of ['Pacific/Pago_Pago', 'Pacific/Kiritimati']) {
    x.tx((tx) => tx.prepare('UPDATE devices SET time_zone = ?').run([zone]));
    await x.send(await x.mail({ brief: `from ${zone}` }));
    days.push(x.last(row));
  }
  const at = (timeZone: string): string =>
    new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(x.clock.now());
  assert.deepEqual(days, [at('Pacific/Pago_Pago'), at('Pacific/Kiritimati')]);
});

for (const [point, isSent] of [
  ['after_effect_call', true],
  ['before_receipt_commit', true],
  ['after_receipt_commit', true],
  ['after_dispatch_commit', false],
] as const)
  test(`contact.last: killed at ${point}, the row says what is known`, async (t) => {
    const x = await lab(t);
    const row = await x.byHand({ firm: 'Holt', contact: NORA });
    const d = await x.text();
    x.sign(await x.prepare(d));
    await crashAt(point, () => x.wait(UNDO_MS), x.crash);
    await x.wait(60_000);
    assert.equal(x.states(d)[0], isSent ? 'sent' : 'sending');
    assert.equal(x.last(row), isSent ? x.today() : null);
  });
