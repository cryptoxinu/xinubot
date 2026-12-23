import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerFloor } from '../../src/policy/index.ts';
import { FLOOR_CONDITIONS, signedAheadCovers } from '../../src/policy/floor.data.ts';
import { listFloors } from '../../src/policy/registries.ts';
import type { ProposedAction, Risk } from '../../src/policy/types.ts';
import { type Call, mail, mcp, open, post, read, reply, send } from '../fakes/fixture-tools.ts';
import { type PolicyTest, TAINTED, policyStart } from '../support/policy-start.ts';
import { reasonOf, settled } from '../support/race.ts';
import { other, ruleIds, table, write } from '../support/policy-table.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const EVERYTHING = { mode: 'run_everything' };

/** A grant that would fit the call, with both switches on. */
function grantFor(p: PolicyTest, call: Call): string {
  assert.ok(call.subject !== null);
  return p.grant({
    ...{ tool: call.tool, operation: call.operation, subject: call.subject },
    ...{ coversTainted: true, coversDisclosure: true },
  });
}

test('policy.floor', async (t) => {
  const risks: [Risk, string][] = [
    ['credential_tier1', 'floor.credential_tier1'],
    ['automation_change', 'floor.automation_change'],
    ['new_bot', 'floor.new_bot'],
    ['enable_script', 'floor.enable_script'],
    ['install_extension', 'floor.install_extension'],
    ['bulk_or_permanent_delete', 'floor.bulk_or_permanent_delete'],
    ['shell_floor', 'floor.shell_floor'],
    ['lint_failed_twice', 'floor.lint_failed_twice'],
    ['desktop_commit', 'floor.desktop_commit'],
  ];
  const cases: Record<string, (p: PolicyTest) => { call: Call; rule: string }> = {
    'the owner set it to always ask': (p) => {
      p.item('thing_setting', '*/*/fixture_send.send', 'always_ask');
      return { call: send(post(p.slack)), rule: 'floor.always_ask' };
    },
    'a first contact': (p) => ({ call: send(post(p.slack, 'C-new')), rule: 'floor.first_contact' }),
    'content of another space': (p) => ({ call: send(post(p.slack)), rule: 'floor.crosses_spaces' }),
    'a risk that nobody knows': (p) => ({
      call: send(post(p.slack), 'Hi', { risks: ['made_up' as Risk] }),
      rule: 'floor.made_up',
    }),
    ...Object.fromEntries(
      risks.map(([risk, rule]) => [
        risk,
        (p: PolicyTest) => ({ call: send(post(p.slack), 'Hi', { risks: [risk] }), rule }),
      ]),
    ),
  };
  for (const [name, make] of Object.entries(cases))
    await t.test(name, async (t) => {
      const p = await policyStart(t);
      p.known(p.slack, 'C1');
      const { call, rule } = make(p);
      const grant = grantFor(p, call);
      const thread = p.thread();
      if (rule === 'floor.crosses_spaces')
        p.labels.threads.set(thread, { labels: { ...NO_LABELS, spaces: ['personal'] }, sources: [] });
      const w = await p.atWork({ thread, mode: 'run_everything' });
      const { decision, action } = await p.propose(w.ctx, call);
      assert.equal(p.run(w.run.id).mode, 'run_everything');
      assert.deepEqual([decision.answer, decision.floor], ['ask', true]);
      assert.ok(ruleIds(decision).includes(rule), ruleIds(decision).join());
      assert.deepEqual([decision.choices, decision.covers], [['once', 'deny'], []]);
      const id = action?.id ?? '';
      const { body } = p.card(id);
      assert.deepEqual([body.floor, body.choices, body.grant], [true, ['once', 'deny'], undefined]);
      assert.ok(body.rule.includes(rule));
      // A wider answer than the card offers is no answer.
      for (const wide of ['task', 'always', 'never'] as const)
        assert.throws(() => p.decide(id, wide), { code: 'approval_mismatch' });
      p.decide(id, 'once');
      assert.equal((await p.send(w.ctx, id)).state, 'confirmed');
      assert.equal(p.service.done.length, 1);
      assert.equal(p.grantRow(grant).uses, 0);
      // It allowed that one, and nothing after it.
      assert.equal((await p.judge(w.ctx, { ...call, intentId: 'next' })).answer, 'ask');
      await assert.rejects(p.send(w.ctx, id), { code: 'conflict' });
      assert.equal(p.service.done.length, 1);
    });

  await t.test('a reply to the known people of a thread is no floor', async (t) => {
    const { p, judge } = await table(t);
    const people = ['ann@known.example', 'bo@known.example', 'cy@known.example'];
    p.known(p.mail, ...people);
    const call = send(reply(p.mail, 'th-3', people));
    const ask = await judge(call);
    assert.deepEqual([ask.answer, ask.floor], ['ask', false]);
    grantFor(p, call);
    assert.equal((await judge(call)).answer, 'allow');
  });

  await t.test('it holds for actions that are no message', async (t) => {
    const { judge } = await table(t);
    for (const call of [write({ risks: ['bulk_or_permanent_delete'] }), other({ risks: ['shell_floor'] })])
      assert.deepEqual((await judge(call, NO_LABELS, EVERYTHING)).floor, true);
  });

  await t.test('nothing signed beforehand covers a condition', () => {
    for (const id of [...Object.keys(FLOOR_CONDITIONS), 'floor.group_text', ''])
      assert.equal(signedAheadCovers(id), false, id);
  });
});

test('contacts.first_and_fifth', async (t) => {
  await t.test('who is a first contact', async (t) => {
    const { p, judge } = await table(t);
    const isFirst = async (call: Call, more: Partial<ProposedAction> = {}): Promise<boolean> =>
      ruleIds(await judge(call, NO_LABELS, EVERYTHING, more)).includes('floor.first_contact');
    assert.equal(await isFirst(send(mail(p.mail))), false);
    // The domain is written in any case; the part before the sign is not ours to read.
    assert.equal(await isFirst(send(mail(p.mail, { to: [' sam@KNOWN.example '] }))), false);
    assert.equal(await isFirst(send(mail(p.mail, { to: ['Sam@known.example'] }))), true);
    for (const field of ['to', 'cc', 'bcc'] as const) {
      const added = { ...reply(p.mail), [field]: ['sam@known.example', 'new@else.example'] };
      assert.equal(await isFirst(send(added)), true, field);
      assert.equal(await isFirst(send(added), { repliedTo: ['new@else.example'] }), false, field);
      assert.equal(await isFirst(send(added), { repliedTo: ['other@else.example'] }), true, field);
    }
    // Known at one account is not known at another.
    assert.equal(await isFirst(send(post(p.slack, 'sam@known.example'))), true);
    // Whoever the tool names beside the target counts too.
    const stated = [{ account: p.mail, handle: 'hidden@else.example' }];
    assert.equal(await isFirst(send(mail(p.mail)), { recipients: stated }), true);
    assert.equal(await isFirst(send(mail(p.mail, { to: [] }))), true, 'a send to nobody');

    const contacts = p.port('contactsSent');
    assert.equal(contacts.isFirstContact(p.mail, 'sam@known.example', []), false);
    p.tx((t) => contacts.purge(t, p.mail, 'sam@known.example'));
    assert.equal(contacts.isFirstContact(p.mail, 'sam@known.example', []), true);
    assert.equal(await isFirst(send(mail(p.mail))), true);
  });

  await t.test('one text to a fifth person', async (t) => {
    const p = await policyStart(t);
    const people = Array.from({ length: 7 }, (_, i) => `p${i}@known.example`);
    p.known(p.mail, ...people);
    const w = await p.atWork({ mode: 'run_everything' });
    const to = (i: number, text = 'The same words'): Call =>
      send(mail(p.mail, { to: [people[i] ?? ''] }), text);
    const ids: string[] = [];
    for (const i of [0, 1, 2, 3]) {
      const { decision, action } = await p.act(w.ctx, to(i));
      assert.deepEqual([decision.answer, action?.state], ['allow', 'confirmed']);
      ids.push(action?.id ?? '');
    }
    const fifth = await p.judge(w.ctx, to(4));
    assert.deepEqual([fifth.answer, fifth.floor], ['ask', true]);
    assert.ok(ruleIds(fifth).includes('floor.same_text'));
    assert.equal((await p.judge(w.ctx, to(4, 'Other words'))).answer, 'allow');
    // One mail to five people is the same.
    const all = await p.judge(w.ctx, send(mail(p.mail, { to: people.slice(0, 5) }), 'New words'));
    assert.ok(ruleIds(all).includes('floor.same_text'));
    // A purge takes the name, not the count.
    p.tx((t) =>
      t
        .prepare(
          `UPDATE actions SET target = '{"purged":true}', facts = '{"subject":null,"risks":[]}' WHERE id = ?`,
        )
        .run([ids[0] ?? '']),
    );
    assert.ok(ruleIds(await p.judge(w.ctx, to(4))).includes('floor.same_text'));
    await p.clock.advance(24 * 60 * 60_000 + 1);
    assert.equal(ruleIds(await p.judge(w.ctx, to(4))).includes('floor.same_text'), false);
  });
});

test('floor.registered', async (t) => {
  const state = { reason: null as string | null, throws: false, saw: [] as ProposedAction[] };
  const wire = (): void => {
    registerFloor('fixture_send', 'send', 'slack', (a) => {
      state.saw.push(a);
      if (state.throws) throw new Error('no answer');
      // What a rule does to its copy reaches nobody.
      a.payload.fill(0);
      return state.reason;
    });
    registerFloor('mcp:*', '*', null, () => state.reason);
  };

  await t.test('in every mode, attended or not, under a grant for exactly that', async (t) => {
    const { p, judge } = await table(t, { wire });
    const call = send(post(p.slack));
    grantFor(p, call);
    grantFor(p, mcp(p.server));
    state.reason = 'group_text';
    for (const mode of ['ask', 'run_everything'])
      for (const attended of [0, 1])
        for (const c of [call, mcp(p.server)]) {
          const d = await judge(c, NO_LABELS, { mode, attended });
          assert.deepEqual([d.answer, d.floor, d.choices], ['ask', true, ['once', 'deny']]);
          assert.ok(ruleIds(d).includes('floor.group_text'));
        }
    assert.deepEqual(state.saw.at(-1)?.run, {
      ...{ bot: 'primary', space: 'work', source: 'owner', attended: true, mode: 'run_everything' },
    });
    // It is for that kind of account only.
    assert.equal((await judge(send(mail(p.mail)), NO_LABELS, EVERYTHING)).answer, 'allow');
    // No answer, and an answer in words of its own, are reasons too.
    state.throws = true;
    assert.ok(ruleIds(await judge(call)).includes('floor.error'));
    state.throws = false;
    for (const odd of ['Words from a page', '', 'x'.repeat(100)]) {
      state.reason = odd;
      assert.ok(ruleIds(await judge(call)).includes('floor.error'), odd);
    }
    state.reason = null;
    assert.equal((await judge(call)).answer, 'allow');
  });

  await t.test('added between the approval and the dispatch', async (t) => {
    const p = await policyStart(t, { wire });
    p.known(p.slack, 'C1');
    const w = await p.atWork();
    const call = send(post(p.slack));
    const grant = grantFor(p, call);
    state.reason = null;
    const { action, decision } = await p.propose(w.ctx, call);
    assert.equal(decision.grantId, grant);
    state.reason = 'group_text';
    assert.equal(reasonOf(await settled(() => p.send(w.ctx, action?.id ?? ''))), 'needs_approval');
    assert.deepEqual([p.service.done, p.grantRow(grant).uses], [[], 0]);
    const [card] = p.cards('approval');
    assert.deepEqual([card?.body['floor'], card?.body['choices']], [true, ['once', 'deny']]);
    state.reason = null;
  });
});

test('registry.list', async (t) => {
  await policyStart(t);
  // This lane registers none; the rows of 07, section 5, come with the lanes that own them.
  assert.deepEqual(listFloors(), []);
  await t.test('names each with its module', async (t) => {
    await policyStart(t, {
      wire: () => registerFloor('draft_message', 'send', 'telegram', () => 'telegram'),
    });
    assert.deepEqual(listFloors(), [
      { tool: 'draft_message', operation: 'send', kind: 'telegram', module: 'fakes' },
    ]);
  });
});

test('registry.closed', async (t) => {
  await policyStart(t);
  const { onPolicyConfirm, registerGrantLimit, registerHelperGated, registerRepliedTo } =
    await import('../../src/policy/registries.ts');
  const { registerSubjectRule, setUnattendedGate } = await import('../../src/policy/registries.ts');
  const { cardAnswers } = await import('../../src/policy/gateway-ports.ts');
  const late: Record<string, () => void> = {
    floor: () => registerFloor('x', 'y', null, () => null),
    subject: () => registerSubjectRule('x', 'y', null, () => []),
    gated: () => registerHelperGated('x', 'y', null),
    limit: () => registerGrantLimit('x', 'y', () => null),
    'replied to': () => registerRepliedTo('mail', () => Promise.resolve([])),
    unattended: () => setUnattendedGate(() => true),
    applier: () => onPolicyConfirm('folder', '', () => undefined),
    'card answer': () => cardAnswers.add('question', () => 'final'),
  };
  for (const [name, fn] of Object.entries(late)) assert.throws(fn, /./, name);
});

test('address.use_search', async (t) => {
  const { p, judge } = await table(t);
  const both = { ...TAINTED, private: true, privateSources: ['mail:box'] };
  const url = 'https://shop.example/find?q=abc';
  const reader = { sink: { kind: 'listed_reader', names: 'a page reader' } } as const;
  p.grant({
    ...{ tool: 'fixture_open', operation: 'open', subject: { kind: 'site', origin: 'https://shop.example' } },
    ...{ coversTainted: true, coversDisclosure: true },
  });
  for (const mode of ['read_only', 'ask', 'run_everything'])
    for (const given of ['site', 'none'] as const)
      for (const more of [{}, reader]) {
        const d = await judge(open(url, { given, ...more }), both, { mode });
        assert.deepEqual([d.answer, ruleIds(d), d.choices], ['block', ['tight.use_search'], []]);
        assert.equal(p.port('policy').refusalCode(d), 'use_search');
        assert.equal(
          (await judge(open(url, { given: 'unchanged', ...more }), both, { mode })).answer,
          'allow',
        );
      }
  assert.deepEqual([p.cards('approval'), p.events('approval.requested')], [[], []]);

  // The tool that fetches and states no address counts as one with an address that was made up.
  const bare = { ...read(), tool: 'web_fetch' };
  assert.deepEqual(ruleIds(await judge(bare, both)), ['tight.use_search']);
  assert.equal((await judge(bare, TAINTED)).answer, 'ask');

  const query = (n: number): string => `https://shop.example/find?${'a'.repeat(n)}`;
  const answer = async (call: Call, labels = TAINTED): Promise<string> => (await judge(call, labels)).answer;
  assert.equal(await answer(open(query(128), { given: 'site' })), 'allow');
  assert.equal(await answer(open(query(129), { given: 'site' })), 'ask');
  assert.equal(await answer(open(query(3), { given: 'none' })), 'ask');
  // What the tool counted is not believed when the address holds more, a fragment included.
  const lying = open(query(129), { given: 'site' });
  if (lying.address !== undefined) lying.address.queryLength = 3;
  assert.equal(await answer(lying), 'ask');
  assert.equal(await answer(open(`https://shop.example/#${'a'.repeat(129)}`, { given: 'site' })), 'ask');
  assert.equal(await answer(open(query(500)), { ...NO_LABELS, private: true }), 'allow');
  assert.equal(await answer(open(query(500)), NO_LABELS), 'allow');
  const logged = p.read((r) => r.prepare("SELECT 1 FROM policy_log WHERE rule_id = 'tight.address'").all());
  assert.ok(logged.length > 0);

  const masked = open(url, { given: 'unchanged' });
  if (masked.address !== undefined) masked.address.masked = true;
  assert.deepEqual(ruleIds(await judge(masked, NO_LABELS, EVERYTHING)), ['tight.address']);
});

test('policy.log', async (t) => {
  const { p, judge } = await table(t);
  await judge(send(post(p.slack, 'C-new')));
  const rows = p.read((r) => r.prepare('SELECT rule_id, answer FROM policy_log ORDER BY rule_id').all());
  assert.deepEqual(
    rows.map((r) => [r['rule_id'], r['answer']]),
    [
      ['floor.first_contact', 'ask'],
      ['mode.ask', 'ask'],
    ],
  );
  assert.deepEqual(p.port('policy').askedMost(0), { ruleId: 'floor.first_contact', count: 1 });
});
