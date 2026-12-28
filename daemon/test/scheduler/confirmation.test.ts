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

for (const end of ['returns', 'throws', 'retires the deferred key']) {
  test(`confirmation.hold: a script that ${end} while held runs only once`, async (t) => {
    const feed = new Feed();
    const lab = await triggersLab(t, { 'message:slack': feed });
    const { b } = lab;
    await lab.make(watches('waiting', bySlack));
    const holds = b.port('accountHolds');
    const retired = end === 'retires the deferred key';
    feed.confirm = () => Promise.resolve({ keys: ['live'], later: ['deferred'] });
    lab.scripts.answer = () => {
      b.tx((tx) => {
        if (retired)
          retireQueued(tx, 'message:slack', ACCOUNTS.slack, (k) => k === 'deferred', b.clock.now());
        holds.hold(tx, ACCOUNTS.slack);
      });
      if (end === 'throws') throw new Error('script failed');
      return { result: 'nothing' };
    };
    feed.add('deferred');
    feed.add('live');
    await lab.tell('message:slack');
    const state = (key: string) => lab.all('waiting').find((o) => o.key === key)?.state;
    const held = [state('live'), state('deferred')];
    feed.confirm = (_, keys) => Promise.resolve({ keys });
    lab.scripts.answer = () => ({ result: 'nothing' });
    b.tx((tx) => holds.release(tx, ACCOUNTS.slack));
    await rest();
    assert.deepEqual(
      lab.scripts.seen.map((j) => j.input.events),
      retired ? [[{ key: 'live' }]] : [[{ key: 'live' }], [{ key: 'deferred' }]],
    );
    assert.deepEqual(held, ['skipped', retired ? 'gated_out' : 'due']);
    const after = [state('live'), state('deferred')];
    assert.deepEqual(after, ['skipped', retired ? 'gated_out' : 'nothing_to_do']);
  });
}

test('confirmation.retire: losing a deferred head leaves the live script result in place', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'message:slack': feed });
  const { b } = lab;
  await lab.make(watches('waiting', bySlack));
  feed.confirm = () => Promise.resolve({ keys: ['live'], later: ['deferred'] });
  lab.scripts.answer = () => {
    b.tx((tx) => retireQueued(tx, 'message:slack', ACCOUNTS.slack, (k) => k === 'deferred', b.clock.now()));
    feed.confirm = (_, keys) => Promise.resolve({ keys });
    return { result: 'nothing' };
  };
  feed.add('deferred');
  feed.add('live');
  await lab.tell('message:slack');
  assert.deepEqual(
    lab.scripts.seen.map((j) => j.input.events),
    [[{ key: 'live' }]],
  );
  assert.deepEqual(
    lab.all('waiting').map((o) => [o.key, o.state]),
    [
      ['live', 'nothing_to_do'],
      ['deferred', 'gated_out'],
    ],
  );
});

test('confirmation.retire: retiring a deleted head preserves the live result and deferred work', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'message:slack': feed });
  const { b } = lab;
  await lab.make(watches('waiting', bySlack));
  feed.confirm = () => Promise.resolve({ keys: ['live'], later: ['deferred'] });
  lab.scripts.answer = () => {
    b.tx((tx) => retireQueued(tx, 'message:slack', ACCOUNTS.slack, (k) => k === 'deleted', b.clock.now()));
    feed.confirm = (_, keys) => Promise.resolve({ keys });
    lab.scripts.answer = () => ({ result: 'nothing' });
    return { result: 'nothing', state: 'finished live' };
  };
  feed.add('deleted');
  feed.add('live');
  feed.add('deferred');
  await lab.tell('message:slack');
  assert.deepEqual(
    lab.scripts.seen.map((j) => j.input.events),
    [[{ key: 'live' }], [{ key: 'deferred' }]],
  );
  assert.equal(lab.scripts.seen[1]?.input.state, 'finished live');
  assert.deepEqual(lab.states('waiting'), ['nothing_to_do', 'gated_out', 'nothing_to_do']);
});

test('confirmation.retire: a key ruled out at start cannot cause a failed script to repeat', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'message:slack': feed });
  const { b } = lab;
  await lab.make(watches('waiting', bySlack));
  feed.holds = (keys) => ({ keys: keys.filter((key) => key !== 'gone') });
  lab.scripts.answer = () => {
    b.tx((tx) => retireQueued(tx, 'message:slack', ACCOUNTS.slack, (k) => k === 'gone', b.clock.now()));
    lab.scripts.answer = () => ({ result: 'nothing' });
    throw new Error('script failed');
  };
  feed.add('live');
  feed.add('gone');
  await lab.tell('message:slack');
  assert.deepEqual(
    lab.scripts.seen.map((j) => j.input.events),
    [[{ key: 'live' }]],
  );
  assert.deepEqual(lab.states('waiting'), ['failed', 'gated_out']);
});

for (const retired of ['excluded', 'replacement']) {
  test(`confirmation.events: retiring the ${retired} key of one source`, async (t) => {
    const feed = new Feed();
    const lab = await triggersLab(t, { 'message:slack': feed });
    const { b } = lab;
    await lab.make(watches('waiting', bySlack));
    feed.confirm = (_, __, ___, gone) => {
      gone?.('deleted');
      return Promise.resolve({ keys: ['excluded'], events: [{ latest: true }], later: ['waiting'] });
    };
    feed.holds = (keys) => ({ keys: keys.filter((k) => k !== 'excluded') });
    lab.scripts.answer = () => {
      b.tx((tx) => retireQueued(tx, 'message:slack', ACCOUNTS.slack, (k) => k === retired, b.clock.now()));
      feed.confirm = (_, keys) => Promise.resolve({ keys: keys.filter((k) => k !== 'deleted') });
      lab.scripts.answer = () => ({ result: 'nothing' });
      return { result: 'nothing', state: 'finished' };
    };
    for (const key of ['deleted', 'excluded', 'replacement', 'waiting']) feed.add(key);
    await lab.tell('message:slack');
    assert.deepEqual(
      lab.scripts.seen.map((j) => j.input.events),
      [[{ latest: true }], [{ key: 'waiting' }]],
    );
    assert.partialDeepStrictEqual(lab.scripts.seen[0]?.input, { key: 'replacement', missed: 0 });
    assert.equal(lab.scripts.seen[1]?.input.state, retired === 'replacement' ? null : 'finished');
  });
}

test('confirmation.events: a start replacement leaves deferred keys for their own check', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'message:slack': feed });
  const { b } = lab;
  await lab.make(watches('waiting', bySlack));
  feed.holds = () => ({ keys: [], events: [{ latest: true }], eventKeys: ['live'], later: ['waiting'] });
  lab.scripts.answer = () => {
    b.tx((tx) => retireQueued(tx, 'message:slack', ACCOUNTS.slack, (k) => k === 'gone', b.clock.now()));
    feed.holds = (keys) => ({ keys });
    lab.scripts.answer = () => ({ result: 'nothing' });
    return { result: 'nothing', state: 'finished' };
  };
  for (const key of ['gone', 'live', 'waiting']) feed.add(key);
  await lab.tell('message:slack');
  assert.deepEqual(
    lab.scripts.seen.map((j) => [j.input.events, j.input.state]),
    [
      [[{ latest: true }], null],
      [[{ key: 'waiting' }], 'finished'],
    ],
  );
  assert.partialDeepStrictEqual(lab.scripts.seen[0]?.input, { key: 'live', missed: 0 });
});

test('confirmation.retire: losing a live input invalidates the result before deferred work runs', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'message:slack': feed });
  const { b } = lab;
  await lab.make(watches('waiting', bySlack));
  feed.confirm = () => Promise.resolve({ keys: ['live'], later: ['deferred'] });
  lab.scripts.answer = () => {
    b.tx((tx) => retireQueued(tx, 'message:slack', ACCOUNTS.slack, (k) => k === 'live', b.clock.now()));
    feed.confirm = (_, keys) => Promise.resolve({ keys });
    lab.scripts.answer = () => ({ result: 'nothing' });
    return { result: 'nothing', state: 'stale' };
  };
  feed.add('live');
  feed.add('deferred');
  await lab.tell('message:slack');
  assert.deepEqual(
    lab.scripts.seen.map((j) => [j.input.events, j.input.state]),
    [
      [[{ key: 'live' }], null],
      [[{ key: 'deferred' }], null],
    ],
  );
});

test('confirmation.retire: a failed script leaves only the surviving deferred key to run', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'message:slack': feed });
  const { b } = lab;
  await lab.make(watches('waiting', bySlack));
  feed.confirm = () => Promise.resolve({ keys: ['live'], later: ['left', 'waiting'] });
  lab.scripts.answer = () => {
    b.tx((tx) => retireQueued(tx, 'message:slack', ACCOUNTS.slack, (k) => k === 'left', b.clock.now()));
    feed.confirm = (_, keys) => Promise.resolve({ keys });
    lab.scripts.answer = () => ({ result: 'nothing' });
    throw new Error('script failed');
  };
  feed.add('live');
  feed.add('left');
  feed.add('waiting');
  await lab.tell('message:slack');
  assert.deepEqual(
    lab.scripts.seen.map((j) => j.input.events),
    [[{ key: 'live' }], [{ key: 'waiting' }]],
  );
  assert.deepEqual(lab.states('waiting'), ['failed', 'gated_out', 'nothing_to_do']);
});

test('confirmation.cancel: a global pause interrupts a script and keeps both keys for resume', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'message:slack': feed });
  await lab.make(watches('waiting', bySlack));
  feed.confirm = () => Promise.resolve({ keys: ['live'], later: ['deferred'] });
  lab.scripts.answer = () => Promise.withResolvers<never>().promise;
  feed.add('deferred');
  feed.add('live');
  await lab.tell('message:slack');
  const engine = lab.b.port('engine');
  await engine.pause('dev_1');
  await rest();
  assert.deepEqual(lab.states('waiting'), ['due', 'coalesced']);
  feed.confirm = (_, keys) => Promise.resolve({ keys });
  lab.scripts.answer = () => ({ result: 'nothing' });
  await engine.resume('dev_1');
  await rest();
  assert.deepEqual(
    lab.scripts.seen.map((j) => j.input.events),
    [[{ key: 'live' }], [{ key: 'deferred' }, { key: 'live' }]],
  );
});
