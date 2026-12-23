import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { setUnattendedGate, registerFloor } from '../../src/policy/index.ts';
import { type Call, post, read, send } from '../fakes/fixture-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { BOTH, type PolicyTest, TAINTED, policyStart } from '../support/policy-start.ts';
import { other, ruleIds, write } from '../support/policy-table.ts';
import { reasonOf, settled } from '../support/race.ts';
import { NO_LABELS } from '../support/temp-store.ts';

interface Ready {
  p: PolicyTest;
  w: AtWork;
  call: Call;
  grant: string | null;
  id: string;
  /** Read by the floor and by the silence gate of this daemon. */
  rule: { floor: string | null; mayAct: boolean };
}
type By = 'policy' | 'grant' | 'owner';

/** An action that was allowed a moment ago and has not gone out. */
async function ready(t: TestContext, by: By, run: Record<string, string | number> = {}): Promise<Ready> {
  const rule: Ready['rule'] = { floor: null, mayAct: true };
  const p = await policyStart(t, {
    wire() {
      registerFloor('fixture_send', 'send', null, () => rule.floor);
      setUnattendedGate(() => rule.mayAct);
    },
  });
  p.known(p.slack, 'C1');
  const call = send(post(p.slack));
  const { subject, tool, operation } = call;
  assert.ok(subject !== null);
  const grant = by === 'grant' ? p.grant({ tool, operation, subject }) : null;
  const w = await p.atWork({ mode: by === 'policy' ? 'run_everything' : 'ask', ...run });
  const { action, decision } = await p.propose(w.ctx, call);
  const id = action?.id ?? '';
  if (by === 'owner') p.decide(id, 'once');
  else assert.equal(decision.answer, 'allow');
  assert.equal(p.action(id).state, 'approved');
  return { p, w, call, grant, id, rule };
}

/** What may change between the approval and the dispatch, and whether it now asks or blocks. */
const CHANGES: Record<
  string,
  { now: 'ask' | 'block'; does: (x: Ready) => void; run?: Record<string, number> }
> = {
  'a block': { now: 'block', does: ({ p }) => p.item('thing_setting', '*/*/fixture_send.send', 'block') },
  'the mode': {
    now: 'block',
    does: ({ p }) => p.tx((t) => void t.prepare("UPDATE runs SET mode = 'read_only'").run([])),
  },
  'a paused account': {
    now: 'block',
    does: ({ p }) =>
      p.tx((t) => void t.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([p.slack])),
  },
  'the tools of the bot': {
    now: 'block',
    does: ({ p }) => p.item('bot_permission', 'primary.tools.allow', ['fixture_read']),
  },
  'a refusal': {
    now: 'block',
    does: ({ p, call }) =>
      p.tx(
        (t) =>
          void t
            .prepare(
              `INSERT INTO denials (id, tool, operation, subject, created_at) VALUES ('d', ?, ?, ?, 0)`,
            )
            .run([call.tool, call.operation, JSON.stringify(call.subject)]),
      ),
  },
  'always ask': {
    now: 'ask',
    does: ({ p }) => p.item('thing_setting', '*/*/fixture_send.send', 'always_ask'),
  },
  'a floor': { now: 'ask', does: ({ rule }) => (rule.floor = 'group_text') },
  'a label': {
    now: 'ask',
    does: ({ p, w }) => p.labels.threads.set(w.run.threadId, { labels: TAINTED, sources: [] }),
  },
  'the contact was purged': {
    now: 'ask',
    does: ({ p }) => p.tx((t) => p.port('contactsSent').purge(t, p.slack, 'C1')),
  },
};

test('dispatch.judged_again', async (t) => {
  for (const by of ['policy', 'grant'] as const)
    for (const [name, change] of Object.entries(CHANGES))
      await t.test(`${by}: ${name}`, async (t) => {
        const x = await ready(t, by);
        const { p, w, id, grant } = x;
        change.does(x);
        const code = reasonOf(await settled(() => p.send(w.ctx, id)));
        assert.equal(code, change.now === 'block' ? 'policy_blocked' : 'needs_approval');
        assert.deepEqual([p.service.done, p.action(id).state], [[], 'superseded']);
        if (grant !== null) assert.equal(p.grantRow(grant).uses, 0);
        const cards = p.cards('approval');
        assert.equal(cards.length, change.now === 'block' ? 0 : 1);
        if (change.now === 'block') return;
        const next = p.action(cards[0]?.body['actionId'] as string);
        assert.deepEqual([next.state, next.intentId], ['proposed', p.action(id).intentId]);
        // What the owner then signs goes, once.
        p.decide(next.id, 'once');
        assert.equal((await p.send(w.ctx, next.id)).state, 'confirmed');
        assert.equal(p.service.done.length, 1);
      });

  for (const [name, change] of Object.entries(CHANGES))
    await t.test(`signed: ${name}`, async (t) => {
      const x = await ready(t, 'owner');
      const { p, w, id } = x;
      change.does(x);
      const r = await settled(() => p.send(w.ctx, id));
      if (change.now === 'ask') {
        assert.equal(reasonOf(r), null);
        assert.equal(p.service.done.length, 1);
        return;
      }
      assert.equal(reasonOf(r), 'stale_policy');
      assert.deepEqual([p.service.done, p.action(id).state], [[], 'superseded']);
    });

  await t.test('the authority of an action is not another one', async (t) => {
    const x = await ready(t, 'policy');
    const set = (by: string): void =>
      x.p.tx((t) => void t.prepare('UPDATE actions SET authorised_by = ? WHERE id = ?').run([by, x.id]));
    const gate = (): void => x.p.tx((t) => x.p.port('gate').verifyAndConsume(t, x.id));
    for (const by of ['', 'grant:', 'grant:grt_x', 'approval:', 'approval:apr_x', 'owner', 'policy:x:y']) {
      set(by);
      if (by === 'policy:x:y') continue;
      assert.throws(gate, { name: /XinuError|StricterAnswer|Error/ }, by);
    }
    // A decision to ask cannot be turned into one of the policy.
    set('policy');
    x.p.tx(
      (t) =>
        void t
          .prepare("UPDATE actions SET decision = json_set(decision, '$.answer', 'ask') WHERE id = ?")
          .run([x.id]),
    );
    assert.throws(gate, { code: 'stale_policy' });
    assert.deepEqual(x.p.service.done, []);
  });
});

test('silence.gate', async (t) => {
  await t.test('what goes on and what does not', async (t) => {
    const { p, w, rule } = await ready(t, 'owner');
    rule.mayAct = false;
    const judge = (call: Call, attended = 0) => {
      p.tx((t) => void t.prepare('UPDATE runs SET attended = ? WHERE id = ?').run([attended, w.run.id]));
      return p.judge(w.ctx, call);
    };
    const outside = [send(post(p.slack), 'Other'), other()];
    for (const call of outside) {
      const d = await judge(call);
      assert.deepEqual([d.answer, ruleIds(d)], ['block', ['silence_limit']]);
      assert.equal((await judge(call, 1)).answer, 'ask');
    }
    for (const call of [read(), write(), write({ target: { draft: 'd1' } })])
      assert.equal((await judge(call)).answer, 'allow');
    assert.equal(p.cards('approval').length, 1);
  });

  await t.test('under a grant, at dispatch', async (t) => {
    const { p, w, id, rule, grant } = await ready(t, 'grant', { attended: 0 });
    rule.mayAct = false;
    assert.equal(reasonOf(await settled(() => p.send(w.ctx, id))), 'policy_blocked');
    assert.deepEqual([p.service.done, p.grantRow(grant ?? '').uses], [[], 0]);
  });

  await t.test('signed by the owner', async (t) => {
    const { p, w, id, rule } = await ready(t, 'owner', { attended: 0 });
    rule.mayAct = false;
    assert.equal((await p.send(w.ctx, id)).state, 'confirmed');
  });
});

test('labels.decide', async (t) => {
  await t.test('what was read stays with the thread', async (t) => {
    const p = await policyStart(t);
    p.known(p.slack, 'C1');
    const thread = p.thread();
    const w = await p.atWork({ thread, mode: 'run_everything' });
    const call = send(post(p.slack));
    assert.equal((await p.judge(w.ctx, call)).answer, 'allow');
    p.tx((t) => p.labels.add(t, thread, TAINTED, 'stp_42'));
    const { action, decision } = await p.propose(w.ctx, call);
    assert.deepEqual([decision.answer, decision.covers], ['ask', ['tainted']]);
    assert.equal(p.card(action?.id ?? '').body.taintSource, 'fixture_read (stp_42)');
    await w.end();
    const next = await p.atWork({ thread, mode: 'run_everything' });
    assert.equal((await p.judge(next.ctx, call)).answer, 'ask');
    // Only a draft brings labels of its own. What a caller says too little shows at dispatch.
    const less = await p.propose(next.ctx, { ...call, labels: NO_LABELS });
    assert.equal(less.action?.state, 'approved');
    const sent = await settled(() => p.send(next.ctx, less.action?.id ?? ''));
    assert.equal(reasonOf(sent), 'needs_approval');
    assert.deepEqual(p.service.done, []);
    await next.end();
    const clean = await p.atWork({ mode: 'run_everything' });
    assert.equal((await p.judge(clean.ctx, call)).answer, 'allow');
    assert.equal((await p.judge(clean.ctx, call, { labels: BOTH })).answer, 'ask');
  });
});
