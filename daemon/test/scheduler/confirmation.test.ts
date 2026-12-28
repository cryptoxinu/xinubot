import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retireQueued } from '../../src/scheduler/triggers/rows.ts';
import { rest } from '../support/engine-start.ts';
import { MINUTE, id } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { ACCOUNTS, Feed, bySlack, triggersLab, watches } from '../support/triggers-lab.ts';

for (const change of ['shorter', 'replaced', 'unchanged']) {
  test(`confirmation.retry: another watch leaves the waiting batch ${change}`, async (t) => {
    const feed = new Feed();
    const lab = await triggersLab(t, { 'message:slack': feed });
    const { b } = lab;
    await lab.make(watches('waiting', bySlack));
    const asked: string[][] = [];
    feed.confirm = (w, keys) => {
      if (w.slug === 'other') {
        b.tx((tx) => {
          const gone = change === 'unchanged' ? 'elsewhere' : 'old';
          retireQueued(tx, 'message:slack', ACCOUNTS.slack, (k) => k === gone, b.clock.now());
          if (change === 'replaced')
            b.port('fire')(tx, id('waiting'), { key: 'new', event: { key: 'new' }, labels: NO_LABELS });
        });
        return Promise.resolve({ keys: [] });
      }
      asked.push([...keys]);
      return Promise.resolve(asked.length < 3 ? { keys: [], unknown: true } : { keys });
    };
    feed.add('live');
    feed.add('old');
    await lab.tell('message:slack');
    await lab.pass(MINUTE);
    const initial = ['live', 'old'];
    assert.deepEqual(asked, [initial, initial]);
    await lab.make(watches('other', bySlack));
    b.tx((tx) => b.port('fire')(tx, id('other'), { key: 'check', labels: NO_LABELS }));
    await rest();
    assert.deepEqual(lab.states('other'), ['gated_out']);
    if (change === 'unchanged') {
      await lab.pass(2 * MINUTE - 1);
      assert.deepEqual(asked, [initial, initial]);
      await lab.pass(1);
    }
    const live = change === 'shorter' ? ['live'] : change === 'replaced' ? ['live', 'new'] : initial;
    assert.deepEqual(asked, [initial, initial, live]);
    await lab.pass(2 * MINUTE);
    assert.deepEqual(
      lab.scripts.seen.map((j) => j.input.events),
      [live.map((key) => ({ key }))],
    );
  });
}

test('confirmation.hold: a pause during confirmation keeps the whole batch ahead of the script', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'message:slack': feed });
  const { b } = lab;
  await lab.make(watches('waiting', bySlack));
  const holds = b.port('accountHolds');
  feed.confirm = () => {
    b.tx((tx) => holds.hold(tx, ACCOUNTS.slack));
    return Promise.resolve({ keys: ['live'], later: ['deferred'] });
  };
  feed.add('deferred');
  feed.add('live');
  await lab.tell('message:slack');
  assert.equal(lab.scripts.seen.length, 0);
  assert.deepEqual(lab.states('waiting'), ['due', 'coalesced']);
  feed.confirm = (_, keys) => Promise.resolve({ keys });
  b.tx((tx) => holds.release(tx, ACCOUNTS.slack));
  await rest();
  assert.deepEqual(
    lab.scripts.seen.map((j) => j.input.events),
    [[{ key: 'deferred' }, { key: 'live' }]],
  );
});

test('confirmation.hold: a script that already ran is not repeated with the deferred key', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'message:slack': feed });
  const { b } = lab;
  await lab.make(watches('waiting', bySlack));
  const holds = b.port('accountHolds');
  feed.confirm = () => Promise.resolve({ keys: ['live'], later: ['deferred'] });
  lab.scripts.answer = () => {
    b.tx((tx) => holds.hold(tx, ACCOUNTS.slack));
    return { result: 'nothing' };
  };
  feed.add('deferred');
  feed.add('live');
  await lab.tell('message:slack');
  const state = (key: string) => lab.all('waiting').find((o) => o.key === key)?.state;
  assert.deepEqual([state('live'), state('deferred')], ['skipped', 'due']);
  feed.confirm = (_, keys) => Promise.resolve({ keys });
  lab.scripts.answer = () => ({ result: 'nothing' });
  b.tx((tx) => holds.release(tx, ACCOUNTS.slack));
  await rest();
  assert.deepEqual(
    lab.scripts.seen.map((j) => j.input.events),
    [[{ key: 'live' }], [{ key: 'deferred' }]],
  );
  assert.deepEqual([state('live'), state('deferred')], ['skipped', 'nothing_to_do']);
});
