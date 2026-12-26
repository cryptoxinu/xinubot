import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Labels } from '@xinu/proto';
import {
  type Ask,
  registerFloor,
  registerGrantLimit,
  setUnattendedGate,
  term,
} from '../../src/policy/index.ts';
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
  rule: { floor: readonly Ask[]; mayAct: boolean };
}
type By = 'policy' | 'grant' | 'owner';

/** An action that was allowed a moment ago and has not gone out. */
async function ready(t: TestContext, by: By, run: Record<string, string | number> = {}): Promise<Ready> {
  const rule: Ready['rule'] = { floor: [], mayAct: true };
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
  'a floor': { now: 'ask', does: ({ rule }) => (rule.floor = [term('group')]) },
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

  await t.test('the card that takes its place says why', async (t) => {
    const { p, w, id, grant } = await ready(t, 'grant');
    p.labels.threads.set(w.run.threadId, {
      labels: BOTH,
      sources: [{ stepId: 'stp_7', tool: 'mail_read', label: 'untrusted' }],
    });
    assert.equal(reasonOf(await settled(() => p.send(w.ctx, id))), 'needs_approval');
    const [card, ...more] = p.cards('approval');
    assert.deepEqual(more, []);
    const { body } = p.card(card?.body['actionId'] as string);
    assert.equal(body.taintSource, 'mail_read (stp_7)');
    assert.match(body.disclosure ?? '', /^What was read from "mail:box" could go to /);
    assert.deepEqual(body.covers, ['tainted', 'disclosure']);
    const next = p.action(body.actionId);
    assert.deepEqual([next.labels.privateSources, next.labels.untrusted], [['mail:box'], true]);
    const { mandateId } = p.read((r) => r.prepare('SELECT mandate_id AS mandateId FROM grants').get()) ?? {};
    const rule = `mandate.${String(mandateId)}.${grant}`;
    // The judgement that stopped it is written down with the action that waits now.
    const log = p.read((r) =>
      r.prepare('SELECT rule_id, answer FROM policy_log WHERE action_id = ?').all([next.id]),
    );
    assert.deepEqual(
      log.map((x) => `${String(x['rule_id'])} ${String(x['answer'])}`),
      ['mode.ask ask', `${rule} allow`, 'tight.untrusted ask', 'tight.disclosure ask'],
    );
    const row = p.auditRows('decision').find((x) => x.body['actionId'] === next.id && 'effect' in x.body);
    assert.deepEqual(row?.body['rules'], ['mode.ask', rule, 'tight.untrusted', 'tight.disclosure']);
  });

  await t.test('a refusal leaves its rule with the action itself', async (t) => {
    for (const by of ['policy', 'owner'] as const) {
      const { p, w, id } = await ready(t, by);
      p.item('thing_setting', '*/*/fixture_send.send', 'block');
      await settled(() => p.send(w.ctx, id));
      const rows = p.read((r) =>
        r.prepare("SELECT rule_id FROM policy_log WHERE action_id = ? AND answer = 'block'").all([id]),
      );
      assert.deepEqual(
        rows.map((x) => x['rule_id']),
        ['setting.block'],
        by,
      );
      assert.equal(
        p.port('policy').askedMost(0, p.phone.deviceId)?.ruleId,
        by === 'owner' ? 'mode.ask' : undefined,
      );
    }
  });

  await t.test('a send of the owner whose grant has reached its limit since', async (t) => {
    let reached = false;
    const p = await policyStart(t, {
      wire: () =>
        registerGrantLimit('fixture_card_send', 'send', () =>
          reached ? { limit: 'texts_per_day', retryAt: 0 } : null,
        ),
    });
    p.known(p.slack, 'C1');
    const call = { ...send(post(p.slack)), tool: 'fixture_card_send' };
    const { subject, tool, operation } = call;
    assert.ok(subject !== null);
    const grant = p.grant({ tool, operation, subject });
    const w = await p.atWork();
    const { action } = await p.propose(w.ctx, call);
    const id = action?.id ?? '';
    assert.equal(p.action(id).authorisedBy, `grant:${grant}`);
    reached = true;
    assert.equal(reasonOf(await settled(() => p.send(w.ctx, id))), 'needs_approval');
    assert.deepEqual([p.action(id).state, p.grantRow(grant).uses, p.service.done], ['superseded', 0, []]);
    // Its draft is its card, so nothing takes its place; the owner hears of the limit, and the rule is kept with it.
    assert.equal(p.cards('approval').length, 0);
    assert.equal(p.cards('notice').filter((c) => c.body['code'] === 'grant_limit').length, 1);
    assert.ok(p.action(id).decision.rules.some((r) => r.ruleId === 'grant.limit'));
  });

  await t.test('the authority of an action is not another one', async (t) => {
    const x = await ready(t, 'policy');
    const set = (by: string): void =>
      x.p.tx((t) => void t.prepare('UPDATE actions SET authorised_by = ? WHERE id = ?').run([by, x.id]));
    const gate = (): void => x.p.tx((t) => x.p.port('gate').verifyAndConsume(t, x.id));
    for (const by of ['', 'grant:', 'grant:grt_x', 'approval:', 'approval:apr_x', 'owner', 'policy:x:y']) {
      set(by);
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
    // Only a draft brings labels of its own. What another caller says is joined with what the thread holds.
    assert.equal((await p.judge(next.ctx, call, { labels: NO_LABELS })).answer, 'ask');
    const owned = { ...call, tool: 'fixture_card_send' };
    assert.equal((await p.judge(next.ctx, owned, { labels: NO_LABELS })).answer, 'allow');
    assert.deepEqual(p.service.done, []);
    await next.end();
    const clean = await p.atWork({ mode: 'run_everything' });
    assert.equal((await p.judge(clean.ctx, call)).answer, 'allow');
    assert.equal((await p.judge(clean.ctx, call, { labels: BOTH })).answer, 'ask');
  });

  await t.test('and reaches every run below it', async (t) => {
    const p = await policyStart(t);
    p.known(p.slack, 'C1');
    const w = await p.atWork({ mode: 'run_everything' });
    const child = p.child(w.run.id);
    const below = p.child(child);
    const labelsOf = async (id: string): Promise<string[]> =>
      (await p.judge({ run: p.run(id) }, send(post(p.slack)))).covers;
    assert.deepEqual([await labelsOf(child), await labelsOf(below)], [[], []]);
    const readIn = (id: string, labels: Labels): void => {
      const { threadId } = p.run(id);
      p.tx((t) => p.labels.add(t, threadId, labels, 'stp_43'));
    };
    // What the lowest one reads is not in the words of those above it until it answers.
    readIn(below, TAINTED);
    assert.deepEqual([await labelsOf(w.run.id), await labelsOf(child)], [[], []]);
    assert.deepEqual(await labelsOf(below), ['tainted']);
    // Whoever made the child may have told it nothing of them.
    p.tx((t) => p.labels.add(t, w.run.threadId, BOTH, 'stp_42'));
    for (const id of [child, below]) assert.deepEqual(await labelsOf(id), ['tainted', 'disclosure']);
  });
});
