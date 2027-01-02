import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rest } from '../support/engine-start.ts';
import { MINUTE, id } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { ACCOUNTS, Feed, bySlack, triggersLab, watches } from '../support/triggers-lab.ts';

for (const change of ['longer', 'unchanged']) {
  test(`confirmation.retry: a batch that is ${change} is asked for again ${change === 'longer' ? 'at once' : 'a little later'}`, async (t) => {
    const feed = new Feed();
    const lab = await triggersLab(t, { 'message:slack': feed });
    const { b } = lab;
    await lab.make(watches('waiting', bySlack));
    const asked: string[][] = [];
    feed.confirm = (_, keys) => {
      asked.push([...keys]);
      return Promise.resolve(asked.length < 3 ? { keys: [], unknown: true } : { keys });
    };
    feed.add('live');
    feed.add('old');
    await lab.tell('message:slack');
    await lab.pass(MINUTE);
    const initial = ['live', 'old'];
    assert.deepEqual(asked, [initial, initial]);
    if (change === 'longer') {
      b.tx((tx) =>
        b.port('fire')(tx, id('waiting'), { key: 'new', event: { key: 'new' }, labels: NO_LABELS }),
      );
      await rest();
    } else {
      await lab.pass(2 * MINUTE - 1);
      assert.deepEqual(asked, [initial, initial]);
      await lab.pass(1);
    }
    const live = change === 'longer' ? [...initial, 'new'] : initial;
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

for (const end of ['returns', 'throws']) {
  test(`confirmation.hold: a script that ${end} while held runs only once`, async (t) => {
    const feed = new Feed();
    const lab = await triggersLab(t, { 'message:slack': feed });
    const { b } = lab;
    await lab.make(watches('waiting', bySlack));
    const holds = b.port('accountHolds');
    feed.confirm = () => Promise.resolve({ keys: ['live'], later: ['deferred'] });
    lab.scripts.answer = () => {
      b.tx((tx) => holds.hold(tx, ACCOUNTS.slack));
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
      [[{ key: 'live' }], [{ key: 'deferred' }]],
    );
    assert.deepEqual(held, ['skipped', 'due']);
    const after = [state('live'), state('deferred')];
    assert.deepEqual(after, ['skipped', 'nothing_to_do']);
  });
}

test('confirmation.defer: what waits for its check gets it after the work on the others, whose state stands', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'message:slack': feed });
  await lab.make(watches('waiting', bySlack));
  feed.confirm = () => Promise.resolve({ keys: ['live'], later: ['deferred'] });
  lab.scripts.answer = () => {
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
  assert.deepEqual(
    lab.all('waiting').filter((o) => o.state === 'due'),
    [],
  );
});

test('confirmation.defer: a key ruled out at start cannot cause a failed script to repeat', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'message:slack': feed });
  await lab.make(watches('waiting', bySlack));
  feed.holds = (keys) => ({ keys: keys.filter((key) => key !== 'gone') });
  lab.scripts.answer = () => {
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
  assert.deepEqual(lab.states('waiting'), ['failed', 'coalesced']);
});

test('confirmation.events: what a check excludes or finds deleted is in no work, and what waits comes after it', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'message:slack': feed });
  await lab.make(watches('waiting', bySlack));
  feed.confirm = () =>
    Promise.resolve({ keys: ['excluded'], events: [{ latest: true }], later: ['waiting'] });
  feed.holds = (keys) => ({ keys: keys.filter((k) => k !== 'excluded') });
  lab.scripts.answer = () => {
    feed.confirm = (_, keys) => Promise.resolve({ keys });
    lab.scripts.answer = () => ({ result: 'nothing' });
    return { result: 'nothing', state: 'finished' };
  };
  for (const key of ['deleted', 'excluded', 'replacement', 'waiting']) feed.add(key);
  await lab.tell('message:slack');
  assert.deepEqual(
    lab.scripts.seen.map((j) => [j.input.events, j.input.state]),
    [
      [[{ latest: true }], null],
      [[{ key: 'waiting' }], 'finished'],
    ],
  );
});

test('confirmation.events: a start replacement leaves deferred keys for their own check', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'message:slack': feed });
  await lab.make(watches('waiting', bySlack));
  feed.holds = () => ({ keys: [], events: [{ latest: true }], eventKeys: ['live'], later: ['waiting'] });
  lab.scripts.answer = () => {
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

test('confirmation.defer: a failed script leaves what waits to run', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'message:slack': feed });
  await lab.make(watches('waiting', bySlack));
  feed.confirm = () => Promise.resolve({ keys: ['live'], later: ['waiting'] });
  lab.scripts.answer = () => {
    feed.confirm = (_, keys) => Promise.resolve({ keys });
    lab.scripts.answer = () => ({ result: 'nothing' });
    throw new Error('script failed');
  };
  feed.add('live');
  feed.add('waiting');
  await lab.tell('message:slack');
  assert.deepEqual(
    lab.scripts.seen.map((j) => j.input.events),
    [[{ key: 'live' }], [{ key: 'waiting' }]],
  );
  assert.deepEqual(lab.states('waiting'), ['failed', 'nothing_to_do']);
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
