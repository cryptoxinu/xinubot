import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { type JobOutput, registerJob } from '../../src/scheduler/registries.ts';
import type { Tx } from '../../src/store/index.ts';
import { MINUTE } from '../support/scheduler-lab.ts';
import { ACCOUNTS, Feed, bySlack, triggersLab, watches } from '../support/triggers-lab.ts';

// A job that keeps all it did in one transaction, and wants one run of a model for what it has found.

/** `ended`: what happens in the very transaction in which its work is kept. */
async function lab(t: TestContext, ended: (tx: Tx) => void = () => undefined) {
  const feed = new Feed();
  const did: string[] = [];
  const x = await triggersLab(
    t,
    { 'message:slack': feed },
    {
      wire() {
        const run = (): Promise<JobOutput> => {
          did.push('run');
          return Promise.resolve({
            ...{ result: 'nothing', state: 'seen' },
            wake: { context: 'Three are new.', task: 'Say which one matters.' },
          });
        };
        registerJob('keeps', run, {
          effectOf: () => 'asks',
          before: () => (did.push('kept'), 'fire'),
          ended: (tx) => ended(tx),
        });
      },
    },
  );
  const budget = { perRunMicro: 50_000, perDayMicro: 250_000 };
  await x.make(watches('waiting', bySlack, { job: { runner: 'keeps', params: {} }, budget }));
  const come = async (): Promise<void> => {
    feed.add('one');
    await x.tell('message:slack');
  };
  const kept = (): unknown[] =>
    x.b.read((r) => r.prepare("SELECT position FROM cursors WHERE stream GLOB 'wake:*'").all([]));
  return { x, did, come, kept };
}

test('wake.kept: what the job did is kept first, and then one run is asked with its own task', async (t) => {
  const { x, did, come, kept } = await lab(t);
  await come();
  await x.pass(5 * MINUTE, MINUTE);
  assert.deepEqual([did, x.runs().length, kept()], [['run', 'kept'], 1, []]);
});

test('wake.held: a run that is held back before it begins is asked for again, and the job does nothing twice', async (t) => {
  let isHeld = false;
  const stops: { hold: (tx: Tx) => void } = { hold: () => undefined };
  const { x, did, come, kept } = await lab(t, (tx) => {
    if (!isHeld) stops.hold(tx);
    isHeld = true;
  });
  const holds = x.b.port('accountHolds');
  stops.hold = (tx) => void holds.hold(tx, ACCOUNTS.slack);
  await come();
  await x.pass(5 * MINUTE, MINUTE);
  assert.deepEqual([did, x.runs().map((r) => r.state), kept().length], [['run', 'kept'], ['cancelled'], 1]);
  x.b.tx((tx) => holds.release(tx, ACCOUNTS.slack));
  await x.pass(5 * MINUTE, MINUTE);
  assert.deepEqual(did, ['run', 'kept'], 'its work was done');
  assert.deepEqual([x.runs().map((r) => r.state), kept()], [['cancelled', 'nothing_to_do'], []]);
});

test('wake.over: when nobody will ask for that run any more, nothing is kept for it', async (t) => {
  let isHeld = false;
  const stops: { hold: (tx: Tx) => void } = { hold: () => undefined };
  const { x, come, kept } = await lab(t, (tx) => {
    if (!isHeld) stops.hold(tx);
    isHeld = true;
  });
  stops.hold = (tx) => void x.b.port('accountHolds').hold(tx, ACCOUNTS.slack);
  await come();
  await x.pass(5 * MINUTE, MINUTE);
  assert.deepEqual([x.states('waiting'), kept().length], [['due'], 1]);
  await x.b.route('POST /automations/{bot}/{slug}/state', {
    params: { bot: 'primary', slug: 'waiting' },
    body: { clientOpId: 'op-disable', state: 'disable' },
  });
  assert.deepEqual([x.states('waiting'), kept()], [['skipped'], []]);
});
