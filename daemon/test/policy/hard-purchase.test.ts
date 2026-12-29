import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { OwnerAsked, OwnerRead } from '../../src/policy/owner-reader.ts';
import { giveStanding } from '../../src/policy/standing-order.ts';
import type { Payment } from '../../src/policy/types.ts';
import { LOCK } from '../../src/unlock/open.ts';
import { type Call, mcp } from '../fakes/fixture-tools.ts';
import { OPEN, isRoutine } from '../support/joins.ts';
import { TAINTED, policyStart } from '../support/policy-start.ts';
import { other, ruleIds } from '../support/policy-table.ts';
import { routineTools } from '../support/routine-tools.ts';

// R-711: a purchase that the owner orders is one sheet with the shop, the sum and what pays it. By itself only a routine pays,
// whom and up to which sum its order names.

const pays: Payment = { names: ['City Power'], minor: 4990, currency: 'EUR', by: 'Visa 4242' };
const buying = (more: Partial<Payment> = {}): Pick<Call, 'risks' | 'reach' | 'pays'> => ({
  ...{ risks: ['purchase'], reach: 'money', pays: { ...pays, ...more } },
});
const pressed: Call = { ...other(), target: { control: 'Place order' }, risks: ['purchase'] };

async function lab(t: TestContext, isOn: boolean) {
  const before = LOCK.open;
  LOCK.open = isOn;
  t.after(() => (LOCK.open = before));
  const model = { says: ((): OwnerRead => 'not') as (q: OwnerAsked) => OwnerRead };
  const p = await policyStart(t, {
    readOwner: (q: OwnerAsked) => Promise.resolve(model.says(q)),
    wire: () => routineTools('mcp:tickets', pressed.tool),
  });
  const bill = mcp(p.server, { note: 'the bill' });
  return { p, model, bill };
}
const yes = (q: OwnerAsked): OwnerRead => ({
  ...{ message: q.said.at(-1)?.id ?? '', receivers: [] },
  // R-709: the setup call also goes to a place, the server named by this reading.
  ...(q.place === undefined ? {} : { places: [q.place.name] }),
  ...(q.pays === undefined ? {} : { sum: '49.90 euros' }),
});

for (const isOn of [true, false])
  test(`purchase.ordered: one sheet says whom, how much and with what, with the lock ${isOn ? 'on' : 'off'}`, async (t) => {
    const { p, model, bill } = await lab(t, isOn);
    model.says = yes;
    p.everything('primary');
    // Also where every word fits, and after a page was read: what costs money is seen once before it goes.
    for (const labels of [undefined, TAINTED]) {
      const w = await p.atWork({ words: 'Pay City Power 49.90 euros', mode: 'run_everything', proof: OPEN });
      const more = labels === undefined ? buying() : { ...buying(), labels };
      const d = await p.judge(w.ctx, bill, more);
      assert.deepEqual([d.answer, d.floor, d.choices], ['ask', true, ['once', 'deny']]);
      assert.ok(ruleIds(d).includes('hard.purchase'));
      await w.end();
    }
    const w = await p.atWork({ words: 'Pay City Power 49.90 euros', mode: 'ask', proof: OPEN });
    const { action } = await p.propose(w.ctx, { ...bill, ...buying() });
    const id = action?.id ?? assert.fail('there is no sheet');
    assert.match(p.card(id).body.rule, /This pays 49\.90 EUR to "City Power" with "Visa 4242"\./);
    p.decide(id, 'once');
    assert.equal((await p.send(w.ctx, id)).state, 'confirmed');
    assert.equal(p.service.done.length, 1);
    // Where no code has read a sum, the sheet says that.
    const next = await p.propose(w.ctx, pressed);
    assert.match(p.card(next.action?.id ?? '').body.rule, /no code has checked the sum/);
    await w.end();
  });

test('purchase.not_ordered: a page, a mail or a bot that wants something bought gets no sheet', async (t) => {
  const { p, bill } = await lab(t, true);
  for (const words of ['Sum up what this shop says', 'What does the blue tent cost?', 'Go on'])
    for (const [call, more] of [
      [bill, buying()],
      [pressed, {}],
    ] as const) {
      const w = await p.atWork({ words, mode: 'run_everything', proof: OPEN });
      const d = await p.judge(w.ctx, call, { ...more, labels: TAINTED });
      assert.deepEqual([d.answer, ruleIds(d)], ['block', ['hard.purchase']], words);
      await w.end();
    }
});

test('purchase.routine: within what its order names it pays once without a sheet, and anything else asks', async (t) => {
  const { p, model, bill } = await lab(t, true);
  model.says = yes;
  const routine = { bot: 'primary', automation: 'friday' };
  p.tx((x) =>
    x
      .prepare(
        `INSERT INTO automations (bot, slug, own_id, file_sha, version, approved_version, approved_digest, enabled,
           priority, provenance, unread_count, failure_count, budget_hits, holds, space, per_run_micro, per_day_micro,
           created_at)
         VALUES ('primary', 'friday', 'own-1', 'x', 1, 1, 'plan-1', 1, 'normal', 'user', 0, 0, 0, '[]', 'work', 0, 0, 0)`,
      )
      .run(),
  );
  const made = await p.atWork({ words: 'Every Friday pay City Power 49.90 euros', proof: OPEN, mode: 'ask' });
  const act = { tool: bill.tool, operation: 'call', account: p.server, people: [], only: { pays } };
  const { action } = await p.propose(made.ctx, mcp(p.server, { do: 'schedule' }, { standing: [act] }));
  const given = p.action(action?.id ?? '');
  assert.equal(given.authorisedBy, 'policy');
  assert.ok(given.facts.own?.message);
  assert.equal(
    p.tx((x) => giveStanding(x, routine, given, p.clock.now())),
    true,
  );
  await made.end();
  model.says = () => 'not';
  // R-707: Friday has no new message or open app of the owner.
  const friday = async (slug: string) => {
    const w = await p.atWork({ words: 'x', mode: 'ask' });
    isRoutine(p, w.run);
    p.tx((x) => x.prepare('UPDATE runs SET automation = ? WHERE id = ?').run([slug, w.run.id]));
    return w;
  };

  const w = await friday('friday');
  const paid = await p.act(w.ctx, { ...bill, ...buying({ minor: 4500 }) });
  assert.deepEqual([paid.decision.answer, ruleIds(paid.decision)], ['allow', ['order.routine']]);
  assert.equal(p.service.done.length, 1, 'it went without a sheet');
  const rows: [string, Partial<Payment>][] = [
    ['a second time in one run', { minor: 4500 }],
    ['over the sum', { minor: 4991 }],
    ['another payee', { names: ['City Water'] }],
    ['another currency', { currency: 'USD' }],
  ];
  for (const [about, more] of rows) {
    const d = await p.judge(w.ctx, bill, buying(more));
    assert.deepEqual([d.answer, d.choices], ['ask', ['once', 'deny']], about);
  }
  await w.end();

  // With the lock off nothing pays by itself, and nothing that was ordered is refused.
  LOCK.open = false;
  const off = await friday('friday');
  assert.equal((await p.judge(off.ctx, bill, buying())).answer, 'ask');
  await off.end();
  LOCK.open = true;
  // A routine that was never told to pay asks, and never pays by itself.
  const daily = await friday('daily');
  for (const [call, more] of [
    [bill, buying()],
    [pressed, {}],
  ] as const) {
    const d = await p.judge(daily.ctx, call, more);
    assert.deepEqual([d.answer, d.choices], ['ask', ['once', 'deny']]);
  }
  await daily.end();
});
