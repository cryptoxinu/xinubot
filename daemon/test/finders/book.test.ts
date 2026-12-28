import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAY, HOUR, MINUTE, NINE } from '../support/scheduler-lab.ts';
import { BILL, findLab } from './support/lab.ts';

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
  assert.deepEqual(await x.today(), [`due: ${BILL.title} [remind, done]`]);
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
  assert.deepEqual(await x.today(), [`due: Closed: ${BILL.title} [undo]`]);
  b.tx((t2) => x.finds.act(t2, f.id, { state: 'undo' }, byOwner(b.phone.deviceId)));
  assert.deepEqual(await x.today(), [`due: ${BILL.title} [remind, done]`]);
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
  assert.deepEqual(await x.today(), ['due: The third [remind, done]']);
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
