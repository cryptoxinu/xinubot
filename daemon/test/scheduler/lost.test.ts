import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { registerJob } from '../../src/scheduler/registries.ts';
import type { JobOutput } from '../../src/scheduler/registries.ts';
import { retireQueued } from '../../src/scheduler/triggers/rows.ts';
import { MINUTE } from '../support/scheduler-lab.ts';
import { ACCOUNTS, Feed, bySlack, triggersLab, watches } from '../support/triggers-lab.ts';

// What fired some work goes away while the work is on.

const KEYS = ['one', 'two', 'three'];
const eventsOf = (all: readonly { readonly events: readonly { [key: string]: unknown }[] }[]): unknown[][] =>
  all.map((i) => i.events.map((e) => e['key']));

/** `job`: what it answers, and what it is to the owner's things. */
async function waiting(t: TestContext, job?: { effect: 'free' | 'asks'; answer: () => JobOutput }) {
  const feed = new Feed();
  const seen: { events: readonly { [key: string]: unknown }[]; state: unknown }[] = [];
  const lab = await triggersLab(
    t,
    { 'message:slack': feed },
    {
      wire() {
        if (job === undefined) return;
        const run = (i: (typeof seen)[number]) => {
          seen.push(i);
          return Promise.resolve(job.answer());
        };
        registerJob('acts', run, { effectOf: () => job.effect });
      },
    },
  );
  feed.names = (_, __, keys) => keys.map((k) => `the message ${k}`);
  await lab.make(
    watches('waiting', bySlack, job === undefined ? {} : { job: { runner: 'acts', params: {} } }),
  );
  const come = async (): Promise<void> => {
    for (const key of KEYS) feed.add(key);
    await lab.tell('message:slack');
  };
  const state = (key: string) => {
    const o = lab.all('waiting').find((x) => x.key === key);
    return o?.foldedInto === undefined
      ? [o?.state, o?.reason]
      : [`with ${lab.all('waiting').find((x) => x.id === o.foldedInto)?.key ?? ''}`, o.reason];
  };
  const retire = (gone: string): void =>
    lab.b.tx((x) => {
      retireQueued(x, 'message:slack', ACCOUNTS.slack, (k) => k === gone, lab.b.clock.now());
    });
  return { lab, feed, seen, come, state, retire };
}

for (const gone of KEYS) {
  test(`lost.report: when "${gone}" goes during the script, the others are told by a new one`, async (t) => {
    const { lab, feed, come, state } = await waiting(t);
    lab.scripts.answer = ({ input }) => {
      feed.holds = (keys) => ({ keys: keys.filter((k) => k !== gone) });
      const said = input.events.map((e) => String(e['key'])).join(' and ');
      return { result: 'report', text: `New: ${said}.`, state: said };
    };
    await come();
    const rest = KEYS.filter((k) => k !== gone);
    assert.deepEqual(eventsOf(lab.scripts.seen.map((j) => j.input)), [KEYS, rest]);
    assert.equal(lab.scripts.seen[1]?.input.state, null, 'what the first one saved spoke of all three');
    assert.deepEqual(lab.told('text'), [`New: ${rest.join(' and ')}.`]);
    assert.deepEqual(state(gone), ['gated_out', 'changed']);
    assert.deepEqual(state(rest[0] ?? ''), ['done', undefined]);
    assert.deepEqual(state(rest[1] ?? ''), [`with ${rest[0] ?? ''}`, 'folded']);
    await lab.b.crash();
    await lab.pass(5 * MINUTE, MINUTE);
    assert.equal(lab.scripts.seen.length, 2, 'and once');
  });
}

test('lost.report: nothing is told and nothing runs again when all of them have gone', async (t) => {
  const { lab, feed, come } = await waiting(t);
  lab.scripts.answer = () => {
    feed.holds = () => ({ keys: [] });
    return { result: 'report', text: 'Three are new.' };
  };
  await come();
  await lab.pass(5 * MINUTE, MINUTE);
  assert.equal(lab.scripts.seen.length, 1);
  assert.deepEqual([lab.told('text'), lab.notices('automation_failed')], [[], []]);
});

for (const how of ['is retired', 'does not hold any more']) {
  for (const effect of ['asks', 'free'] as const) {
    test(`lost.effects: a job that is ${effect === 'free' ? 'free runs again' : 'not free runs once'} when one ${how}`, async (t) => {
      let lose = (): void => {};
      const answer = (): JobOutput => {
        lose();
        lose = () => {};
        return { result: 'report', text: 'All of them are filed.', state: 'filed' };
      };
      const { lab, feed, seen, come, state, retire } = await waiting(t, { effect, answer });
      lose = () => {
        if (how === 'is retired') retire('one');
        else feed.holds = (keys) => ({ keys: keys.filter((k) => k !== 'one') });
      };
      await come();
      await lab.pass(5 * MINUTE, MINUTE);
      assert.deepEqual(state('one'), ['gated_out', 'changed']);
      const rest = ['two', 'three'];
      if (effect === 'free') {
        assert.deepEqual(eventsOf(seen), [KEYS, rest]);
        assert.deepEqual(lab.told('text'), ['All of them are filed.']);
        return;
      }
      assert.deepEqual(eventsOf(seen), [KEYS]);
      assert.deepEqual(state('two'), ['done', undefined]);
      assert.deepEqual(lab.told('text'), [], 'its words may speak of the one that has gone');
      assert.deepEqual(lab.notices('automation_failed'), [
        '“On waiting” is done, but part of what started it is gone since. So its result was not sent. Look for yourself: the message two , the message three',
      ]);
      // What it has saved stands, so that its next work does not do the same again.
      feed.add('four');
      await lab.tell('message:slack');
      assert.deepEqual([eventsOf(seen)[1], seen[1]?.state], [['four'], 'filed']);
    });
  }
}

test('lost.effects: a job that failed is not begun again because one of its messages went', async (t) => {
  let lose = (): void => {};
  const answer = (): JobOutput => {
    lose();
    throw new Error('it broke in the middle');
  };
  const { lab, seen, come, state, retire } = await waiting(t, { effect: 'asks', answer });
  lose = () => void retire('one');
  await come();
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual([seen.length, state('one'), state('two')[0]], [1, ['gated_out', 'changed'], 'failed']);
});
