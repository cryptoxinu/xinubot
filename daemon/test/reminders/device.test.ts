import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DayOrders, JsonObject } from '@xinu/proto';
import { findRows } from '../../src/finders/purge.ts';
import { shownTo } from '../../src/memory/purge/shown.ts';
import { rowsOf } from '../../src/memory/purge/rows.ts';
import { DAY_LINK, appleRows, mirror, queue, targetFor } from '../../src/reminders/apple.ts';
import { remindersStore } from '../../src/tools/schedule/index.ts';
import { calls, says } from '../support/loop-lab.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { until } from '../support/model-lab.ts';

test('reminders.apple: one selected store, stable edit after a lost reply, stale writes refused, disconnect forgets', async (t) => {
  DAY_LINK.lists = true;
  t.after(() => {
    DAY_LINK.lists = false;
  });
  const d = await wholeDaemon(t, []);
  assert.equal(await d.host.need('finders'), 'ready', d.lines.slice(-8).join(''));
  const post = async (body: JsonObject) =>
    (await d.phone.call('POST', '/today/device', body)) as unknown as DayOrders;
  const lists = [
    { id: 'a', title: 'Shopping' },
    { id: 'b', title: 'Home' },
  ];
  const initial = { lists, items: [], defaultList: 'a' };
  await post(initial);
  assert.equal(d.store.readTx(mirror), null, 'a phone cannot speak for EventKit on the Mac');
  d.store.tx((tx) => tx.prepare("UPDATE devices SET kind='mac' WHERE id=?").run([d.phone.id]));
  await post(initial);
  assert.equal(d.store.readTx(remindersStore), 'apple');
  const place = findRows.find((p) => p.table === 'apple_lists') ?? assert.fail();
  const ref = 'apple:' + d.phone.id;
  const visible = (deviceId: string) =>
    d.store.readTx((r) =>
      shownTo(r, { store: d.store, root: d.root, deviceId, now: d.host.clock.now(), digest: (v) => v })(ref),
    );
  assert.equal(visible(d.phone.id), true);
  assert.equal(visible('dev_unknown'), false);
  assert.deepEqual(
    d.store.readTx((r) => rowsOf(r, place, [ref], (v) => v).map((row) => row.item.ref)),
    [ref],
  );
  const current = () => d.store.readTx(mirror) ?? assert.fail('no selected lists');
  assert.throws(() =>
    targetFor({ ...current(), lists: [...lists, { id: 'c', title: 'Shopping' }] }, 'create', {
      list: 'Shopping',
      title: 'Milk',
    }),
  );
  const create = targetFor(current(), 'create', { list: 'shopping', title: 'Milk' });
  const add = () => d.store.tx((tx) => queue(tx, 'personal', create, 'first'));
  add();
  add();
  const reply = await post(initial);
  assert.deepEqual(reply.edits, [{ key: 'first', title: 'Milk', list: 'a' }]);
  assert.deepEqual(await post(initial), reply);
  const item = { list: 'a', title: 'Milk', stamp: 10, id: 'm' };
  const updated = { ...initial, items: [item] };
  assert.deepEqual((await post({ ...updated, applied: 'first' })).edits, []);
  add();
  assert.deepEqual((await post(updated)).edits, []);
  d.store.tx((tx) => queue(tx, 'personal', create, 'another'));
  assert.deepEqual(
    (await post(updated)).edits.map((e) => e.key),
    ['another'],
  );
  await post({ ...updated, applied: 'another' });
  assert.equal(d.store.readTx((r) => appleRows(r, 'personal', d.host.clock.now())).length, 1);
  assert.deepEqual(
    d.store.readTx((r) => appleRows(r, 'work', d.host.clock.now())),
    [],
  );
  const move = targetFor(current(), 'update', { list: 'b', id: 'm', done: true });
  await post({ ...initial, items: [{ ...item, stamp: 11 }] });
  assert.throws(() => d.store.tx((tx) => queue(tx, 'personal', move, 'second')));
  const complete = targetFor(current(), 'update', { id: 'm', done: true });
  d.store.tx((tx) => queue(tx, 'personal', complete, 'third'));
  assert.equal((await post({ ...initial, items: [{ ...item, stamp: 11 }] })).edits[0]?.done, true);
  await post({ ...initial, applied: 'third' });
  assert.deepEqual(current().items, []);
  await post({ lists: [], items: [] });
  assert.equal(d.store.readTx(mirror), null);
  assert.equal(d.rows("SELECT 1 FROM automations WHERE slug LIKE 'r-%'").length, 0);
});

test('reminders.apple: a request in the chat reaches the selected list once through the normal approval path', async (t) => {
  DAY_LINK.lists = true;
  t.after(() => {
    DAY_LINK.lists = false;
  });
  const d = await wholeDaemon(t, [
    calls({ name: 'tool_search', args: { op: 'search', query: 'Apple Reminders shopping list' } }),
    calls({
      name: 'tool_call',
      args: { op: 'call', name: 'reminders', operation: 'create', args: { list: 'Shopping', title: 'Milk' } },
    }),
    says('Queued for Shopping on your Mac.'),
  ]);
  assert.equal(await d.host.need('finders'), 'ready');
  d.store.tx((tx) => tx.prepare("UPDATE devices SET kind='mac' WHERE id=?").run([d.phone.id]));
  const post = async () =>
    (await d.phone.call('POST', '/today/device', {
      lists: [
        { id: 'home', title: 'Home' },
        { id: 'shop', title: 'Shopping' },
      ],
      defaultList: 'home',
      items: [],
    })) as unknown as DayOrders;
  assert.deepEqual((await post()).edits, []);
  const state = await d.ask(await d.thread(), 'Put milk on my shopping list in Apple Reminders.');
  if (state === 'needs_owner') {
    assert.deepEqual((await post()).edits, []);
    assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  } else assert.equal(state, 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(
    (await post()).edits.map((x) => [x.list, x.title]),
    [['shop', 'Milk']],
    JSON.stringify(d.rows('SELECT state FROM actions')),
  );
  assert.equal(d.rows("SELECT 1 FROM automations WHERE slug LIKE 'r-%'").length, 0);
  d.script.check();
});

test('reminders.region: only a key of this phone and version releases a reminder and only once', async (t) => {
  DAY_LINK.regions = true;
  t.after(() => {
    DAY_LINK.regions = false;
  });
  const d = await wholeDaemon(t, []);
  assert.equal(await d.host.need('finders'), 'ready');
  assert.equal(await d.host.need('scheduler'), 'ready');
  const reminders = d.host.port('reminders');
  const report = async (...crossed: string[]) =>
    (await d.phone.call('POST', '/today/device', { crossed })) as unknown as DayOrders;
  const made = d.store.tx((tx) =>
    reminders.make(
      tx,
      { space: 'personal', text: 'Take the bag', when: {}, wait: { place: 'home', on: 'leave' } },
      {
        bot: 'primary',
        by: 'owner',
        given: [],
        deviceId: d.phone.id,
        labels: { spaces: ['personal'], private: false, untrusted: false, privateSources: [] },
      },
    ),
  );
  assert.match(made.line, /leave home/);
  const first = await report('unknown');
  const boundary = first.boundaries[0] ?? assert.fail('no boundary');
  assert.equal(boundary.entering, false);
  assert.deepEqual(
    (
      (await d.phone.call('POST', '/today/device', {
        crossed: [boundary.key],
        delivered: [boundary.key],
      })) as unknown as DayOrders
    ).boundaries,
    [],
  );
  assert.deepEqual((await report(boundary.key)).boundaries, []);
  const [released] = d.store.readTx((r) => reminders.list(r, 'primary', ['personal']));
  assert.ok(released?.nextAt && released.nextAt < d.host.clock.now() + 5000, 'a crossing releases the wait');
  await d.waited(5000);
  await until(
    'the reminder came',
    () => d.rows("SELECT id FROM cards WHERE kind='reminder'").length === 1,
  ).catch((error: unknown) => {
    const status = d.rows('SELECT state, reason FROM occurrences');
    throw new Error(JSON.stringify({ status, events: d.lines.slice(-10) }), { cause: error });
  });
  const [same] = d.rows(`SELECT json_extract(m.value,'$') AS device FROM cards c JOIN meta m
    ON m.key='place_rang:' || json_extract(c.body,'$.firingId') WHERE c.kind='reminder'`);
  assert.equal(same?.['device'], d.phone.id, 'skip the push on the phone that already rang');
  d.store.tx((tx) =>
    reminders.make(
      tx,
      { space: 'personal', text: 'Take the keys', when: {}, wait: { place: 'home', on: 'arrive' } },
      {
        bot: 'primary',
        by: 'owner',
        given: [],
        deviceId: d.phone.id,
        labels: { spaces: ['personal'], private: false, untrusted: false, privateSources: [] },
      },
    ),
  );
  const other = (await report()).boundaries[0] ?? assert.fail();
  await report(other.key);
  await d.waited(5000);
  await until(
    'the second reminder came',
    () => d.rows("SELECT id FROM cards WHERE kind='reminder'").length === 2,
  );
  assert.equal(
    d.rows("SELECT key FROM meta WHERE key GLOB 'place_rang:*'").length,
    1,
    'a crossing without a notice still needs a push',
  );
});
