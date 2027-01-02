import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { MAC_HANDS } from '../../src/desk/hands-open.ts';
import { registerEffect } from '../../src/engine/module.ts';
import { idMaker } from '../../src/ids.ts';
import {
  type Call,
  fixtureSpecs,
  fixtureSubjects,
  mcp,
  open,
  post,
  read,
  send,
  typeInto,
} from '../fakes/fixture-tools.ts';
import { Counting } from '../support/counting.ts';
import { rest } from '../support/engine-start.ts';
import { fakeModule, fakeStart } from '../support/fake-start.ts';
import { type PolicyTest, policyStart } from '../support/policy-start.ts';
import { other, ruleIds, write } from '../support/policy-table.ts';
import { settled } from '../support/race.ts';
import { shippedWithHost } from '../support/shipped.ts';
import { NO_LABELS, typed } from '../support/temp-store.ts';

/** One call for each effect that the fixture tools register, by the name of its place. */
const callsOf = (p: PolicyTest): Record<string, Call> => ({
  'fixture_read.read': read(),
  'fixture_search.search': { ...read(), tool: 'fixture_search', operation: 'search' },
  'fixture_write.write': write(),
  'fixture_other.do': other(),
  'fixture_send.send': send(post(p.slack)),
  'fixture_card_send.send': { ...send(post(p.slack)), tool: 'fixture_card_send' },
  'fixture_open.open': open('https://a.example/', { given: 'unchanged' }),
  'fixture_type.type': typeInto('https://a.example', 'hi'),
  'mcp:tickets:*.call': mcp(p.server),
  'computer.act': {
    ...{ ...other(), tool: 'computer', operation: 'act', target: { app: 'com.example.notes' } },
    ...{
      apps: ['com.example.notes'],
      subject: { kind: 'app', bundleId: 'com.example.notes', nodeId: 'host' },
    },
  },
});

/** Two ways in which the policy engine says no to everything. */
const BROKEN: Record<string, { rule: string; does: (p: PolicyTest, c: Call) => void }> = {
  'it blocks': {
    rule: 'setting.block',
    does: (p, c) => p.item('thing_setting', `*/*/${c.tool}.${c.operation}`, 'block'),
  },
  'it throws': {
    rule: 'hard.error',
    does(p) {
      p.labels.read = () => {
        throw new Error('no labels');
      };
    },
  },
};

async function at(t: TestContext) {
  const p = await policyStart(t);
  p.known(p.slack, 'C1');
  return { p, w: await p.atWork({ mode: 'run_everything' }) };
}

test('policy.coverage', async (t) => {
  const places = fixtureSpecs(new Counting(), () => 0).map((s) => `${s.tool}.${s.operation}`);
  await t.test('every registered effect has a call here', async (t) => {
    const { p } = await at(t);
    assert.deepEqual(Object.keys(callsOf(p)).sort(), [...places].sort());
  });
  for (const place of places)
    for (const [how, { rule, does }] of Object.entries(BROKEN))
      await t.test(`${place}, ${how}`, async (t) => {
        const { p, w } = await at(t);
        const call = callsOf(p)[place];
        assert.ok(call !== undefined);
        // Allowed first, by the policy or by the owner, so that only the last look stands before the effect.
        const { action } = await p.propose(w.ctx, call);
        const id = action?.id ?? '';
        if (action?.state === 'proposed') p.decide(id, 'once');
        assert.equal(p.action(id).state, 'approved');

        does(p, call);
        await settled(() => p.send(w.ctx, id));
        assert.notEqual(p.action(id).state, 'confirmed');
        // And from the start, as often as a model tries.
        for (let i = 0; i < 3; i++) {
          const d = await p.act(w.ctx, call);
          assert.deepEqual([d.decision.answer, d.action], ['block', null]);
          assert.ok(ruleIds(d.decision).includes(rule));
        }
        await p.clock.advance(60_000);
        await rest();
        assert.deepEqual(p.service.done, []);
      });

  await t.test('without a broken policy each of them runs', async (t) => {
    const { p, w } = await at(t);
    for (const [place, call] of Object.entries(callsOf(p))) {
      if (place === 'fixture_card_send.send') continue; // sent by the engine, from a card
      const before = p.service.done.length;
      const { action } = await p.propose(w.ctx, call);
      if (action?.state === 'proposed') p.decide(action.id, 'once');
      await p.send(w.ctx, action?.id ?? '');
      assert.equal(p.service.done.length, before + 1, place);
    }
  });

  await t.test('after a refusal of the owner every other way asks again', async (t) => {
    const { p, w } = await at(t);
    p.tx((t) => t.prepare("UPDATE runs SET mode = 'ask'").run([]));
    const call = send(post(p.slack));
    const first = await p.propose(w.ctx, call);
    p.decide(first.action?.id ?? '', 'never');
    const same = await p.propose(w.ctx, call);
    assert.equal(same.decision.answer, 'block');
    assert.equal((await p.propose(w.ctx, { ...call })).decision.answer, 'block');
    const ways: Call[] = [
      { ...call, tool: 'fixture_card_send' },
      other({ target: { command: 'post to C1' } }),
      mcp(p.server, { channel: 'C1' }),
      callsOf(p)['computer.act'] ?? call,
    ];
    for (const way of ways) assert.equal((await p.judge(w.ctx, way)).answer, 'ask', way.tool);
    assert.deepEqual(p.service.done, []);
  });
});

test('policy.reachable: the daemon as it ships asks this policy', async (t) => {
  const f = fakeStart(t);
  const service = new Counting();
  const [, ...others] = (await shippedWithHost(f)).entries;
  const tools = fakeModule('tools', {
    wire() {
      // The hands that ship bring their own `computer`, and no two parts may register one effect.
      const brought = MAC_HANDS.open ? ['computer'] : [];
      for (const spec of fixtureSpecs(service, () => 0))
        if (!brought.includes(spec.tool)) registerEffect(spec);
      fixtureSubjects(brought);
    },
  });
  await f.start([...others, tools]);
  const { host, store } = f;
  assert.ok(host !== null && store !== null);
  assert.equal(host.port('gate'), host.port('policy'));
  const threadId = 'thr_00000000000000000000000001';
  const { runId } = store.tx((t) => {
    t.prepare(
      `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
       VALUES (?, 'primary', 'work', 'A thread', 1, ?, '[]', 0)`,
    ).run([threadId, JSON.stringify(NO_LABELS)]);
    return t.acceptOwnerMessage({
      ...{ deviceId: idMaker(f.clock)('dev'), clientOpId: 'op1', threadId, blocks: typed('Go on') },
    });
  });
  const judge = (call: Call): Promise<unknown> =>
    host
      .port('policy')
      .evaluate({ ...call, runId, stepId: 'stp_1', machine: 'host' })
      .then((d) => [d.answer, d.floor]);
  assert.deepEqual(await judge(read()), ['allow', false]);
  assert.deepEqual(await judge(other()), ['ask', false]);
  assert.deepEqual(await judge(other({ risks: ['purchase'] })), ['block', false]);
  const kinds = store.readTx((r) => r.prepare('SELECT DISTINCT kind FROM audit_log').all());
  assert.deepEqual(
    kinds.map((k) => k['kind']),
    ['decision'],
  );
  assert.deepEqual(service.done, []);
});
