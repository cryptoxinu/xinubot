import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { HealthComponent } from '@xinu/proto';
import { contextOf, settled } from '../support/memory-lab.ts';
import { memoryStart } from '../support/memory-start.ts';

const MINUTE = 60_000;

/** Memory as the daemon runs it, with an embedder that is up, or sleeps, and answers in time or never. */
async function asked(t: TestContext, isUp = true) {
  const rows: (() => HealthComponent[])[] = [];
  const x = await memoryStart(t, {
    extend: (h) =>
      h.provide('healthParts', {
        also: (more) => void rows.push(more),
        components: () => rows.flatMap((more) => more()),
        dates: () => [],
      }),
  });
  const { answer } = x.embedder;
  // It is made at its first use. A sleeping one has been asked to wake as well, and is not there yet.
  x.port('embedder').wake();
  if (isUp) x.woken();
  await x.wait(3_000);
  return {
    x,
    /** So many questions, one each `every` milliseconds. */
    ask: async (times: number, inTime: boolean, every = 1_000): Promise<void> => {
      x.embedder.answer = inTime ? answer : () => new Promise(() => undefined);
      for (let i = 0; i < times; i++) {
        const q = { ctx: contextOf(), text: 'where is the boiler man', limit: 10, maxTokens: 900 };
        await settled(x.clock, x.port('retriever').search({ ...q, purpose: 'tool' }));
        await x.wait(every);
      }
    },
    /** What the Health window shows of it. */
    row: () =>
      x
        .port('healthParts')
        .components()
        .find((c) => c.component === 'memory.in_time'),
  };
}

test('in_time.appears: when most questions get no vector in time for ten minutes, Health says so', async (t) => {
  const { x, ask, row } = await asked(t);
  const all = () => x.port('healthParts').components();
  await ask(20, true);
  await ask(11, false);
  assert.equal(row(), undefined, 'not at once');
  await ask(11, false, MINUTE);
  const said = row();
  assert.deepEqual([said?.title, said?.state], ['Memory', 'degraded']);
  assert.equal(all().filter((c) => c.component === 'memory.in_time').length, 1, 'one row');
  assert.match(said?.detail ?? '', /by words alone.*too busy.*goes away by itself/);
  assert.match(JSON.stringify(x.events('health.changed')), /memory\.in_time/);
});

test('in_time.dip: a slow moment is no news', async (t) => {
  const { x, ask, row } = await asked(t);
  await ask(20, true);
  // Eleven of twenty, and all in time from then on.
  await ask(11, false);
  await ask(10, true, 5 * MINUTE);
  assert.equal(row(), undefined);
  // Half of them, for hours.
  for (let i = 0; i < 20; i++) {
    await ask(1, false, 5 * MINUTE);
    await ask(1, true, 5 * MINUTE);
  }
  assert.equal(row(), undefined);
  assert.doesNotMatch(JSON.stringify(x.events('health.changed')), /memory\.in_time/);
});

test('in_time.asleep: a question while the embedder sleeps or starts does not count', async (t) => {
  const { ask, row } = await asked(t, false);
  await ask(31, false, MINUTE);
  assert.equal(row(), undefined);
});

test('in_time.goes: the row goes away by itself, and what was late before does not bring it back', async (t) => {
  const { ask, row } = await asked(t);
  await ask(31, false, MINUTE);
  assert.ok(row() !== undefined);
  await ask(4, true);
  assert.ok(row() !== undefined, 'four are luck');
  await ask(1, true);
  assert.equal(row(), undefined);
  await ask(3, false, 5 * MINUTE);
  assert.equal(row(), undefined);
});
