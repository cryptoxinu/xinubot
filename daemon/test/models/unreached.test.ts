import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ModelEvent } from '../../src/models/types.ts';
import { breakingVendor } from '../support/breaking-vendor.ts';
import { errorOf, textOf, until } from '../support/model-lab.ts';
import { ONE, TWO, type Two, says, twoProviders } from '../support/two-providers.ts';

/** With what the owner sees of `one`, and the requests that asked its model, each with what it cost. */
async function vendor(t: TestContext) {
  const lab = await twoProviders(t, []);
  const breaks = breakingVendor(t, lab);
  await lab.ready();
  const state = (): string | undefined =>
    lab.host
      .port('modelControl')
      .profiles()
      .find((p) => p.profile === lab.first)?.state;
  const bills = (): (number | null)[] => lab.gate.after_.map(({ r }) => r?.costMicro ?? null);
  return { lab, breaks, state, bills };
}
/** Of an answer that waits for a moment: how many of them there have been by now. */
const waits = (lab: Two): number => lab.f.lines.filter((l) => l.includes('models.wait')).length;
async function afterWait(lab: Two, answers: Promise<ModelEvent[]>[], ms: number): Promise<ModelEvent[][]> {
  await until('the wait', () => waits(lab) >= answers.length);
  await lab.clock.advance(ms);
  return Promise.all(answers);
}

test('unreached.once: a connection that never came about, between two good answers, is seen by nobody', async (t) => {
  const { lab, breaks, state, bills } = await vendor(t);
  for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']) {
    lab.script.add(says('first'), says('second'), says('third'));
    assert.equal(textOf(await lab.ask({ chain: [ONE] })), 'first');
    const before = bills().length;
    breaks(code, 1);
    const events = await lab.ask({ chain: [ONE, TWO] });
    assert.deepEqual([textOf(events), errorOf(events), state()], ['second', undefined, 'ok'], code);
    // The one that broke had a ticket of its own, which went back, and one request was paid.
    const [broken, paid, ...more] = bills().slice(before);
    assert.ok(broken === null && typeof paid === 'number' && paid > 0 && more.length === 0, code);
    assert.equal(events.filter((e) => e.type === 'usage').length, 1, code);
    assert.equal(textOf(await lab.ask({ chain: [ONE] })), 'third');
    assert.ok(
      lab.f.lines.some((l) => l.includes('models.unreached') && l.includes(code)),
      `the log says ${code}`,
    );
  }
  assert.equal(waits(lab), 0);
  lab.script.check();
  lab.gate.check();
});

test('unreached.sent: what may have been read before it broke is sent again only where it cost nothing', async (t) => {
  const { lab, breaks, state, bills } = await vendor(t);
  breaks('ECONNRESET', 1);
  lab.script.add(says('two', 'main'));
  assert.equal(textOf(await lab.ask({ chain: [ONE, TWO] })), 'two');
  assert.deepEqual([bills().length, state()], [2, 'ok'], 'the next model answers, and nobody cools');
  assert.ok((bills()[0] ?? 0) > 0, 'it may be billed');

  await lab.clock.advance(1);
  lab.price('two', 'main', { input: 0, output: 0 });
  for (const how of ['reset', 'closed'] as const) {
    lab.script.add({ events: [{ breaks: how }] }, says('ok', 'main'));
    const before = bills().length;
    assert.equal(textOf(await lab.ask({ chain: [TWO] })), 'ok', how);
    assert.deepEqual(bills().slice(before), [0, 0], how);
    // Once, and no third time.
    lab.script.add({ events: [{ breaks: how }] }, { events: [{ breaks: how }] });
    assert.equal(errorOf(await lab.ask({ chain: [TWO] }))?.code, 'provider_error', how);
  }
  lab.script.check();
  lab.gate.check();
});

test('unreached.moment: chats that find nobody wait five seconds at first, and are answered', async (t) => {
  const { lab, breaks, state, bills } = await vendor(t);
  const CHATS = 4;
  breaks('ENOTFOUND', Infinity);
  const answers = Array.from({ length: CHATS }, () => lab.ask({ chain: [ONE] }));
  await until('the wait', () => waits(lab) === CHATS);
  const tried = bills();
  assert.ok(
    tried.length >= 2 && tried.length <= 2 * CHATS && tried.every((b) => b === null),
    'nothing is paid',
  );
  assert.equal(state(), 'cooling');
  breaks('', 0);
  // One that comes meanwhile waits too, and asks nobody before.
  answers.push(lab.ask({ chain: [ONE] }));
  await until('the wait', () => waits(lab) === CHATS + 1);
  assert.equal(bills().length, tried.length);
  lab.script.add(...answers.map(() => says('here again')));
  for (const events of await afterWait(lab, answers, 5_100)) assert.equal(textOf(events), 'here again');
  assert.equal(state(), 'ok');
  lab.script.check();
  lab.gate.check();
});

test('unreached.away: a vendor that is really away cools as before, from the second time on', async (t) => {
  const { lab, breaks, state, bills } = await vendor(t);
  breaks('ENOTFOUND', Infinity);
  const [events = []] = await afterWait(lab, [lab.ask({ chain: [ONE] })], 5_100);
  assert.equal(errorOf(events)?.code, 'provider_capacity');
  assert.deepEqual(
    [bills(), waits(lab)],
    [[null, null, null, null], 1],
    'one wait, and two tries before and after',
  );
  for (const minutes of [1, 2, 4, 8, 15, 15]) {
    // Longer than anybody waits for, whichever moment of that wait the rest began at.
    await lab.clock.advance(minutes * 60_000 - 5_100);
    const before = bills().length;
    const e = errorOf(await lab.ask({ chain: [ONE] }));
    assert.deepEqual(
      [e?.code, bills().length, state()],
      ['provider_capacity', before, 'cooling'],
      `${minutes}`,
    );
    await lab.clock.advance(5_100);
    assert.equal(errorOf(await lab.ask({ chain: [ONE] }))?.code, 'provider_capacity');
    assert.equal(bills().length, before + 2, `${minutes}`);
  }
  // Another model that is there answers at once, and nobody waits for the one that is away.
  lab.script.add(says('two', 'main'));
  assert.equal(textOf(await lab.ask({ chain: [ONE, TWO] })), 'two');
  assert.equal(waits(lab), 1);
  lab.gate.check();
});
