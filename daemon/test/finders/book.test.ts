import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CardRecord, DigestCard } from '@xinu/proto';
import { weigh } from '../../src/finders/worth.ts';
import { levelOf } from '../../src/gateway/push/gate.ts';
import { itemOfCard } from '../../src/gateway/push/words.ts';
import { cardRecord } from '../../src/store/index.ts';
import { rest } from '../support/engine-start.ts';
import { DAY, HOUR, MINUTE, NINE } from '../support/scheduler-lab.ts';
import { BILL, type FindLab, findLab } from './support/lab.ts';

/** Whether the last card of a kind asks to be heard, before the hours and the numbers of the owner have their say. */
const isHeard = (x: FindLab, kind: 'find' | 'digest'): boolean =>
  x.lab.b.read((r) => {
    const row = r
      .prepare('SELECT * FROM cards WHERE kind = ? ORDER BY created_at DESC, id DESC LIMIT 1')
      .get([kind]);
    return levelOf(itemOfCard(r, cardRecord(row ?? assert.fail(`no card: ${kind}`)))) !== null;
  });
const digests = (x: FindLab): (CardRecord & { body: DigestCard })[] =>
  x.lab.b.cards('digest') as unknown as (CardRecord & { body: DigestCard })[];
const byOwner = (deviceId: string) => ({ who: 'owner' as const, deviceId });

test('finds.stages: a bill is a card when it is found, is heard three days before, and once more on its day', async (t) => {
  const x = await findLab(t);
  x.offer();
  x.offer({ title: 'The same bill, read once more' });
  assert.equal(x.all().length, 1, 'one subject is one find');
  x.sweep();
  const [card] = x.cards();
  assert.equal(card?.body.title, BILL.title);
  assert.deepEqual(card.body.choices, [
    { act: 'remind', label: 'Remind me' },
    { act: 'done', label: 'Paid' },
  ]);
  assert.deepEqual(await x.today(), [`coming: ${BILL.title} [remind, done]`]);
  assert.deepEqual(x.lab.pushes.sent, [], 'ten days before it makes no sound');

  const states = () => x.cards().map((c) => c.state);
  await x.lab.pass(6 * DAY, 6 * HOUR);
  assert.deepEqual(states(), ['open'], 'nothing new is said of it before its time');
  await x.lab.pass(DAY + 10 * MINUTE, HOUR);
  assert.deepEqual(states(), ['superseded', 'open']);
  assert.equal(x.all()[0]?.stage, 'soon');
  await x.lab.pass(3 * DAY, HOUR);
  assert.deepEqual(states(), ['superseded', 'superseded', 'open'], 'and on the day itself');
  await x.lab.pass(3 * DAY, 6 * HOUR);
  assert.equal(x.cards().length, 3);
});

test('finds.yes: a reminder is made at the tap, and "not right" takes it back with everything', async (t) => {
  const x = await findLab(t);
  const { b } = x.lab;
  const f = x.offer();
  x.sweep();
  const by = byOwner(b.phone.deviceId);
  const enabled = () =>
    b.read((r) =>
      r.prepare("SELECT slug FROM automations WHERE enabled = 1 AND substr(slug, 1, 2) = 'r-'").all([]),
    ).length;
  assert.equal(enabled(), 0, 'nothing is made before the owner said yes');
  const { find } = b.tx((t2) => x.finds.act(t2, f.id, { state: 'yes', act: 'remind' }, by));
  assert.equal(enabled(), 1);
  assert.match(find.prepared[0]?.text ?? '', /27 January/);
  assert.equal(x.cards()[0]?.state, 'open');
  assert.deepEqual(x.cards()[0]?.body.choices, [{ act: 'done', label: 'Paid' }]);

  b.tx((t2) => x.finds.act(t2, f.id, { state: 'not_right' }, by));
  assert.equal(enabled(), 0);
  assert.equal(x.cards()[0]?.state, 'resolved');
  assert.deepEqual([x.cards()[0]?.body.choices, x.cards()[0]?.body.more], [[], ['undo']]);
  assert.deepEqual(await x.today(), []);
  // The mail is read again, and it stays away.
  x.offer();
  assert.equal(x.all()[0]?.state, 'not_right');
  b.tx((t2) => x.finds.act(t2, f.id, { state: 'undo' }, by));
  assert.equal(x.all()[0]?.state, 'told', 'nothing is prepared any more, so it asks again');
  assert.deepEqual(x.cards()[0]?.body.more, []);
});

test('finds.closed: what code saw to be done stays for the day, with the way back', async (t) => {
  const x = await findLab(t);
  const { b } = x.lab;
  const f = x.offer();
  x.sweep();
  b.tx((t2) => x.finds.close(t2, x.all()[0] ?? f, 'They wrote on Monday 18 January that it is paid.'));
  assert.equal(x.cards()[0]?.state, 'resolved');
  assert.deepEqual(await x.today(), [`coming: Closed: ${BILL.title} [undo]`]);
  b.tx((t2) => x.finds.act(t2, f.id, { state: 'undo' }, byOwner(b.phone.deviceId)));
  assert.deepEqual(await x.today(), [`coming: ${BILL.title} [remind, done]`]);
  x.sweep();
  assert.equal(x.cards().length, 1, 'it is not told as new');
  b.tx((t2) => x.finds.close(t2, x.all()[0] ?? f, 'Paid.'));
  await x.lab.pass(DAY, 6 * HOUR);
  assert.deepEqual(await x.today(), [], 'the next day nobody hears of it');
  await x.lab.pass(8 * DAY, DAY);
  assert.throws(
    () => b.tx((t2) => x.finds.act(t2, f.id, { state: 'undo' }, byOwner(b.phone.deviceId))),
    /too old/,
  );
});

test('finds.learned: two of a sender called wrong, and what comes from there next is a row and no card', async (t) => {
  const x = await findLab(t);
  const { b } = x.lab;
  for (const n of [1, 2]) {
    const f = x.offer({ key: `bill ${n}` });
    x.sweep();
    b.tx((t2) => x.finds.act(t2, f.id, { state: 'not_right' }, byOwner(b.phone.deviceId)));
    await x.lab.pass(MINUTE);
  }
  assert.equal(x.cards().length, 2);
  x.offer({ key: 'bill 3', title: 'The third' });
  x.sweep();
  assert.equal(x.cards().length, 2);
  assert.deepEqual(await x.today(), ['coming: The third [remind, done]']);
  x.offer({ key: 'other', alike: 'else.example', title: 'From somebody else' });
  x.sweep();
  assert.equal(x.cards().length, 3);
});

test('finds.later: it comes back in the evening, and one that is over by then cannot wait', async (t) => {
  const x = await findLab(t);
  const { b } = x.lab;
  const by = byOwner(b.phone.deviceId);
  const f = x.offer();
  x.sweep();
  b.tx((t2) => x.finds.act(t2, f.id, { state: 'later' }, by));
  assert.deepEqual(await x.today(), []);
  await x.lab.pass(10 * HOUR, HOUR);
  assert.equal(x.cards().length, 2);
  const soon = x.offer({ key: 'soon', endsAt: b.clock.now() + HOUR });
  assert.throws(() => b.tx((t2) => x.finds.act(t2, soon.id, { state: 'later' }, by)), /too late/);
});

test('finds.unsure: who waits is told only after it was looked for an answer elsewhere', async (t) => {
  const x = await findLab(t);
  const f = x.offer({
    kind: 'waits_for_you',
    key: 'm-1',
    fields: { who: 'Dana', handle: 'dana@firm.example' },
  });
  x.sweep();
  assert.deepEqual([x.cards().length, await x.today()], [0, []]);
  x.lab.b.tx((t2) => x.finds.mark(t2, f, { checkedAt: NINE }));
  x.sweep();
  assert.equal(x.cards().length, 1);
});

test('finds.monthly: a bill of the next month is found while the last one is paid or stands', async (t) => {
  const x = await findLab(t);
  const { b } = x.lab;
  const month = (key: string, day: string, clock: number) =>
    x.offer({
      ...{ key, clock, endsAt: clock + 14 * DAY, title: `Due on ${day}` },
      fields: { ...BILL.fields, day, reference: '40012345' },
    });
  const first = month('power.example:2027-01-28', '2027-01-28', NINE + 10 * DAY);
  x.sweep();
  b.tx((t2) => x.finds.close(t2, x.all()[0] ?? first, 'It is paid.'));
  month('power.example:2027-02-28', '2027-02-28', NINE + 41 * DAY);
  assert.deepEqual(
    x
      .all()
      .map((f) => [f.fields.day ?? '', f.state])
      .sort(),
    [
      ['2027-01-28', 'closed'],
      ['2027-02-28', 'found'],
    ],
  );
  // A reminder names another day for the same bill, and says that it is one.
  x.offer({
    ...{ key: 'power.example:2027-03-05', isAgain: true, title: 'Due on 2027-03-05' },
    ...{ clock: NINE + 46 * DAY, endsAt: NINE + 60 * DAY },
    fields: {
      ...{ ...BILL.fields, day: '2027-03-05', reference: '40012345', askedAt: NINE + 1 },
      amount: { minor: 4900, currency: 'EUR', text: '€49.00' },
    },
  });
  assert.deepEqual(
    x
      .all()
      .map((f) => f.title)
      .sort(),
    ['Due on 2027-01-28', 'Due on 2027-03-05'],
  );
});

test('finds.stranger: what a stranger writes is a row and no card, until the owner has acted on one of theirs', async (t) => {
  const x = await findLab(t);
  const { b } = x.lab;
  const strange = (key: string) =>
    x.offer({ key, title: key, clock: NINE, fields: { ...BILL.fields, isStranger: true } });
  const f = strange('first');
  x.sweep();
  assert.equal(x.cards().length, 0);
  assert.deepEqual(await x.today(), ['due: first [remind, done]']);
  b.tx((t2) => x.finds.act(t2, f.id, { state: 'yes', act: 'remind' }, byOwner(b.phone.deviceId)));
  strange('second');
  x.sweep();
  const [card] = x.cards();
  assert.equal(card?.body.title, 'second');
  assert.ok(isHeard(x, 'find'));
});

test('finds.together: what is due at the same moment is one message, and none beside the morning card', async (t) => {
  const x = await findLab(t);
  const { b } = x.lab;
  const three = (day: string) => {
    for (const n of [1, 2, 3]) x.offer({ key: `${day} ${n}`, title: `${day} ${n}`, clock: NINE });
  };
  three('a');
  x.sweep();
  x.sweep();
  assert.equal(x.cards().length, 0);
  const [card, ...more] = digests(x);
  assert.equal(more.length, 0);
  assert.equal(card?.body.title, '3 bills', 'and it names nobody');
  assert.deepEqual(card.body.items.map((i) => i.title).sort(), ['a 1', 'a 2', 'a 3']);
  assert.ok(isHeard(x, 'digest'));
  // The morning card comes within the hour, and will name them.
  const brief = b.port('brief');
  const far = t.mock.method(brief, 'isNear', () => true);
  three('b');
  x.sweep();
  assert.equal(digests(x).length + x.cards().length, 1);
  far.mock.restore();
  x.sweep();
  assert.equal(digests(x).length, 2);
});

test('finds.quiet_together: a card of several that are worth little makes no sound', async (t) => {
  const x = await findLab(t);
  for (const n of [1, 2]) x.offer({ key: `far ${n}`, title: `far ${n}` });
  x.sweep();
  assert.equal(digests(x).length, 1);
  assert.ok(!isHeard(x, 'digest'));
});

test('finds.perhaps: a promise that may be kept already says so and is not heard', async (t) => {
  const x = await findLab(t);
  const f = x.offer({
    ...{ kind: 'promise', key: 'p', title: 'You told Dana: I will send the plan', clock: NINE },
    fields: { who: 'Dana', handle: 'dana@firm.example', checkedAt: NINE },
  });
  x.lab.b.tx((t2) => x.finds.doubt(t2, f));
  x.sweep();
  const [card] = x.cards();
  assert.match(card?.body.why ?? '', /it may be done/);
  assert.ok(!isHeard(x, 'find'));
});

/**
 * So long at once, as when the Mac slept: every job runs once, late. `pass` lives each minute of it, and for a hundred
 * days those are 144,000, which took a busy machine longer than a test may take.
 */
async function sleeps(x: FindLab, ms: number): Promise<void> {
  await x.lab.b.clock.jump(ms);
  await rest();
}

test('finds.not_right_for_good: after a year it still does not come again, and nothing that was written is kept', async (t) => {
  const x = await findLab(t);
  const { b } = x.lab;
  const f = x.offer({ quote: 'Please pay.' });
  x.sweep();
  b.tx((t2) => x.finds.act(t2, f.id, { state: 'not_right' }, byOwner(b.phone.deviceId)));
  await sleeps(x, 100 * DAY);
  x.sweep();
  const [kept] = x.all();
  assert.deepEqual([kept?.title, kept?.why, kept?.quote, kept?.from], ['', '', null, []]);
  assert.equal(kept?.fields.who, undefined);
  x.offer({ endsAt: b.clock.now() + 30 * DAY });
  assert.equal(x.all().length, 1);
});

test('finds.switch: off, what nobody said yes to leaves', async (t) => {
  const x = await findLab(t);
  const { b } = x.lab;
  const yes = x.offer({ key: 'yes', title: 'Asked for' });
  x.offer({ key: 'open', title: 'Open' });
  b.tx((t2) => x.finds.act(t2, yes.id, { state: 'yes', act: 'remind' }, byOwner(b.phone.deviceId)));
  b.tx((t2) => x.finds.stop(t2));
  assert.deepEqual(
    x
      .all()
      .map((f) => `${f.title}: ${f.state}`)
      .sort(),
    ['Asked for: yes', 'Open: ended'],
  );
});

test('finds.resume: bring back only what the switch put away and is still current', async (t) => {
  const x = await findLab(t);
  const { b } = x.lab;
  const card = x.offer({ key: 'card' });
  x.sweep();
  const waiting = x.offer({ key: 'waiting' });
  const gone = x.offer({ key: 'gone' });
  const short = x.offer({ key: 'short', endsAt: NINE + HOUR });
  b.tx((tx) => {
    x.finds.drop(tx, gone);
    x.finds.stop(tx);
  });
  await x.lab.pass(2 * HOUR, HOUR);
  b.tx((tx) => x.finds.resume(tx));
  const state = (id: string) => x.all().find((f) => f.id === id)?.state;
  assert.deepEqual(
    [card, waiting, gone, short].map((f) => state(f.id)),
    ['told', 'found', 'ended', 'ended'],
  );
  x.sweep();
  assert.equal(x.cards().length, 2, 'the card already told is not repeated');
});

test('finds.sender: after the mail is forgotten only its sender is remembered, until purged', async (t) => {
  const x = await findLab(t);
  const { b } = x.lab;
  const fields = { ...BILL.fields, isStranger: true, handle: 'mail@power.example' };
  for (const key of ['one', 'two']) {
    const f = x.offer({ key, fields, quote: 'Your private invoice', accountId: 'acc_1' });
    b.tx((tx) => x.finds.act(tx, f.id, { state: 'yes', act: 'done' }, byOwner(b.phone.deviceId)));
  }
  await sleeps(x, 100 * DAY);
  x.sweep();
  const now = b.clock.now();
  const next = x.offer({ kind: 'renewal', key: 'another', fields, clock: now, endsAt: now + DAY });
  const channel = (domain: string, space = 'personal') =>
    b.read((r) => weigh(r, { ...next, space, fields: { ...fields, domain } }, now).channel);
  assert.equal(channel('power.example'), 'notify');
  assert.equal(channel('other.example'), 'row');
  assert.equal(channel('power.example', 'work'), 'row');
  const old = x.all().filter((f) => f.id !== next.id);
  assert.equal(old.length, 1);
  assert.deepEqual(
    [old[0]?.title, old[0]?.quote, old[0]?.from, old[0]?.fields.askedAt],
    ['', null, [], undefined],
  );
  assert.equal(old[0]?.accountId, 'acc_1');
  b.tx((tx) => tx.prepare('DELETE FROM finds WHERE account_id = ?').run(['acc_1']));
  assert.equal(channel('power.example'), 'row');
});
