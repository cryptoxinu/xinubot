import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Ask,
  CONDITIONS,
  SIGNATURE_REASONS,
  askOf,
  asksOf,
  signature,
  term,
} from '../../src/policy/asks.ts';
import { FLOOR_CONDITIONS, floorSentence, signedAheadCovers } from '../../src/policy/floor.data.ts';
import { registerFloor } from '../../src/policy/index.ts';
import type { Risk } from '../../src/policy/types.ts';
import { post, send } from '../fakes/fixture-tools.ts';
import { policyStart } from '../support/policy-start.ts';
import { ruleIds, table } from '../support/policy-table.ts';

/** The table of the brief: every reason that code raises by itself, with its list. */
const LISTS: Readonly<Record<string, Ask>> = {
  'floor.first_contact': term('first_contact'),
  'floor.same_text': term('same_text'),
  'floor.desktop_commit': term('desktop_commit'),
  'floor.new_bot': term('new_bot'),
  'floor.automation_change': term('automation'),
  'floor.enable_script': term('automation'),
  'floor.bulk_trash': term('bulk_trash'),
  'floor.permanent_delete': signature('permanent_delete'),
  'floor.always_ask': signature('always_ask'),
  'floor.credential_release': signature('credential_release'),
  'floor.lint_failed_twice': signature('lint_failed_twice'),
  'floor.crosses_spaces': signature('crossing'),
  'floor.install_extension': signature('install'),
  'dup.unresolved': signature('earlier_copy'),
  'dup.other_text': signature('earlier_copy'),
  'dup.recent': signature('earlier_copy'),
  'dup.other_target': signature('earlier_copy'),
  'floor.error': signature('unknown'),
};

test('cond.lists', async (t) => {
  await t.test('every reason is on one list', () => {
    for (const [id, ask] of Object.entries(LISTS)) assert.deepEqual(askOf(id), ask, id);
    for (const c of CONDITIONS) assert.deepEqual(askOf(`floor.${c}`), term(c), c);
    for (const r of SIGNATURE_REASONS) assert.deepEqual(askOf(`floor.${r}`), signature(r), r);
    const both = CONDITIONS.filter((c) => (SIGNATURE_REASONS as readonly string[]).includes(c));
    assert.deepEqual(both, []);
    // Each has words for its card, and nothing signed beforehand covers it before mandates exist.
    for (const id of [
      ...Object.keys(LISTS),
      ...[...CONDITIONS, ...SIGNATURE_REASONS].map((x) => `floor.${x}`),
    ]) {
      assert.ok(id in FLOOR_CONDITIONS, id);
      assert.equal(signedAheadCovers(id), false, id);
    }
  });

  await t.test('a name that nobody knows, or that is gone, only a signature meets', () => {
    for (const id of ['floor.made_up', 'floor.', '', 'floor.constructor', 'floor.shell_floor'])
      assert.deepEqual(askOf(id), signature('unknown'), id);
    assert.deepEqual(askOf('floor.bulk_or_permanent_delete'), signature('permanent_delete'));
  });

  await t.test('an action with three reasons reports three', async (t) => {
    const wire = (): void =>
      registerFloor('fixture_send', 'send', null, () => [term('several_people'), term('group')]);
    const { p, judge } = await table(t, { wire });
    const d = await judge(send(post(p.slack, 'C-new')));
    assert.deepEqual(asksOf(d.rules), [term('first_contact'), term('several_people'), term('group')]);
    assert.deepEqual([d.answer, d.floor, d.choices], ['ask', true, ['once', 'deny']]);
  });

  await t.test('a rule that throws, and an answer that is none, count as unknown', async (t) => {
    const state: { answer: () => unknown } = { answer: () => [] };
    const wire = (): void => registerFloor('fixture_send', 'send', null, () => state.answer() as Ask[]);
    const { p, judge } = await table(t, { wire });
    const call = send(post(p.slack));
    assert.deepEqual(asksOf((await judge(call)).rules), []);
    const odd: Record<string, () => unknown> = {
      throws: () => {
        throw new Error('no answer');
      },
      null: () => null,
      'a string': () => 'group',
      'a promise': () => Promise.resolve([]),
      'an unknown condition': () => [{ list: 'term', condition: 'words of a page' }],
      'a reason on the other list': () => [{ list: 'term', condition: 'always_ask' }],
      'one that is right beside it': () => [term('group'), { list: 'signature' }],
    };
    for (const [name, answer] of Object.entries(odd)) {
      state.answer = answer;
      const d = await judge(call);
      assert.deepEqual([d.answer, d.floor], ['ask', true], name);
      assert.ok(ruleIds(d).includes('floor.error'), name);
      assert.equal(ruleIds(d).join().includes('page'), false, name);
    }
  });

  await t.test('a decision that was stored before the split still draws its card', async (t) => {
    const p = await policyStart(t);
    p.known(p.slack, 'C1');
    const w = await p.atWork();
    const risks = ['bulk_or_permanent_delete', 'shell_floor'] as unknown as Risk[];
    const { action } = await p.propose(w.ctx, send(post(p.slack), 'Hi', { risks }));
    const id = action?.id ?? '';
    const { id: cardId } = p.card(id);
    p.tx((t) => p.port('policy').offer(t, id));
    const body = p.card(id).body;
    assert.deepEqual([body.floor, body.choices], [true, ['once', 'deny']]);
    for (const old of ['floor.bulk_or_permanent_delete', 'floor.shell_floor']) {
      assert.ok(body.rule.includes(old));
      assert.ok(body.rule.includes(floorSentence(old)));
    }
    assert.ok(cardId !== '');
    p.decide(id, 'once');
    assert.equal((await p.send(w.ctx, id)).state, 'confirmed');
  });
});
