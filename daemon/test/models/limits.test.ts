import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelRef } from '../../src/models/types.ts';
import { type SwitchEnd, switchMode, switchPolicy } from '../../src/models/switch-policy.ts';
import { errorOf, refOf, textOf } from '../support/model-lab.ts';
import { tempStore } from '../support/temp-store.ts';
import { ONE, TWO, fails, says, settings, twoProviders } from '../support/two-providers.ts';

const at = (ref: ModelRef, profile: string): ModelRef => ({ ...ref, profile });
const key = (provider: string, allowance: string | null = null): SwitchEnd => ({
  ...{ provider, allowance, kind: 'endpoint' },
});
const plan = (
  provider: string,
  allowance: string | null = null,
  runtime: NonNullable<SwitchEnd['runtime']> = 'claude',
): SwitchEnd => ({ ...{ provider, allowance, kind: 'plan_login', runtime } });
const as = (end: SwitchEnd, account: string): SwitchEnd => ({ ...end, account });

test('limits.table: what R-148 says of each hop, at a limit and when the vendor is out', () => {
  const rows: [string, SwitchEnd, SwitchEnd, string, string][] = [
    ['two keys, nothing said of their limits', key('one'), key('one'), 'not_allowed', 'automatic'],
    ['two keys of one limit', key('one', 'team'), key('one', 'team'), 'not_allowed', 'automatic'],
    ['two keys, only one named', key('one', 'team'), key('one'), 'not_allowed', 'automatic'],
    ['two keys with limits of their own', key('one', 'team'), key('one', 'own'), 'automatic', 'automatic'],
    ['two providers', key('one'), key('two'), 'automatic', 'automatic'],
    ['two providers that share a limit', key('one', 'all'), key('two', 'all'), 'not_allowed', 'automatic'],
    ['two plans', plan('claude'), plan('claude'), 'not_allowed', 'one_tap'],
    ['two plans with names', plan('claude', 'a'), plan('claude', 'b'), 'not_allowed', 'one_tap'],
    ['two plans under two slugs', plan('claude', 'a'), plan('claude-two', 'b'), 'not_allowed', 'one_tap'],
    ['two plans of two logins', as(plan('a'), 'x'), as(plan('b'), 'y'), 'not_allowed', 'one_tap'],
    ['two plans of one login', as(plan('a'), 'x'), as(plan('b'), 'x'), 'not_allowed', 'not_allowed'],
    ['a plan and a key', plan('claude'), key('one'), 'automatic', 'automatic'],
  ];
  for (const [name, from, to, limit, out] of rows) {
    assert.equal(switchPolicy(from, to, 'limit').policy, limit, name);
    assert.equal(switchPolicy(from, to, 'unavailable').policy, out, name);
    // Manual is what stands when the owner has said nothing.
    assert.deepEqual(switchPolicy(from, to, 'limit', 'manual'), switchPolicy(from, to, 'limit'), name);
    assert.deepEqual(switchPolicy(from, to, 'unavailable', 'manual'), switchPolicy(from, to, 'unavailable'));
  }
});

test('limits.automatic: the word of the owner opens the way between two accounts of Claude or of ChatGPT, and no other', () => {
  const [codex, google] = [
    (slug: string) => plan(slug, null, 'codex'),
    (slug: string) => plan(slug, null, 'antigravity'),
  ];
  const rows: [string, SwitchEnd, SwitchEnd, string, string][] = [
    ['two Claude plans', as(plan('a'), 'x'), as(plan('b'), 'y'), 'automatic', 'automatic'],
    ['two ChatGPT plans', as(codex('a'), 'x'), as(codex('b'), 'y'), 'automatic', 'automatic'],
    ['one login twice', as(plan('a'), 'x'), as(plan('b'), 'x'), 'not_allowed', 'not_allowed'],
    ['nobody knows who is at the first', plan('a'), as(plan('b'), 'y'), 'not_allowed', 'not_allowed'],
    ['nobody knows who is at the next', as(plan('a'), 'x'), plan('b'), 'not_allowed', 'not_allowed'],
    ['nobody knows who is at either', plan('a'), plan('b'), 'not_allowed', 'not_allowed'],
    [
      'two logins with one named limit',
      as(plan('a', 'mine'), 'x'),
      as(plan('b', 'mine'), 'y'),
      'not_allowed',
      'not_allowed',
    ],
    ['two Google plans (R-714)', as(google('a'), 'x'), as(google('b'), 'y'), 'not_allowed', 'not_allowed'],
    ['two keys, nothing said of their limits', key('one'), key('one'), 'not_allowed', 'automatic'],
    ['two keys of one limit', key('one', 'team'), key('one', 'team'), 'not_allowed', 'automatic'],
  ];
  for (const [name, from, to, limit, out] of rows) {
    assert.equal(switchPolicy(from, to, 'limit', 'automatic').policy, limit, name);
    assert.equal(switchPolicy(from, to, 'unavailable', 'automatic').policy, out, name);
  }
});

test('limits.setting: Manual until the owner chooses, and after an update too', (t) => {
  const s = tempStore(t);
  const mode = (): string => s.store.readTx(switchMode);
  assert.equal(mode(), 'manual', 'nobody has said anything');
  const put = (sql: string): void => s.store.tx((tx) => void tx.prepare(sql).run());
  // As a daemon before this one has written it.
  put(
    "INSERT INTO model_bounds (id, families_off, changes, created_at, updated_at) VALUES (1, '[]', '[]', 0, 0)",
  );
  assert.equal(mode(), 'manual');
  put("UPDATE model_bounds SET switching = 'automatic'");
  assert.equal(mode(), 'automatic');
  assert.throws(() => put("UPDATE model_bounds SET switching = 'always'"), /CHECK/);
});

for (const code of ['provider_quota', 'provider_capacity'] as const)
  test(`limits.one_allowance: a key at its limit (${code}) is not followed by another key of the same limit`, async (t) => {
    const lab = await twoProviders(t, [fails({ code }), says('two', 'main'), says('two again', 'main')]);
    const second = lab.profile('one', 'anthropic', { models: [settings('strong')] });
    await lab.ready();
    const chain = [at(ONE, lab.first), at(ONE, second), TWO];
    assert.equal(textOf(await lab.ask({ chain })), 'two');
    // Also when the limit is known before the request.
    assert.equal(textOf(await lab.ask({ chain })), 'two again');
    const alone = errorOf(await lab.ask({ chain: chain.slice(0, 2) }));
    assert.equal(alone?.code, code);
    const until = lab.host.port('modelControl').profiles()[0]?.until;
    assert.deepEqual(
      alone.skipped?.map((s) => [s.ref.profile, s.why, s.until]),
      [
        [lab.first, code === 'provider_quota' ? 'quota' : 'cooling', until],
        [second, 'limit', until],
      ],
    );
    // Nobody left it for its limit when it was asked for by itself.
    lab.script.add(says('by itself'));
    assert.equal(textOf(await lab.ask({ chain: [at(ONE, second)] })), 'by itself');
    lab.script.check();
  });

test('limits.left_before: what the same step has left already counts as well', async (t) => {
  const lab = await twoProviders(t, [fails({ code: 'provider_quota' }), says('two', 'main')]);
  const second = lab.profile('one', 'anthropic', { models: [settings('strong')] });
  await lab.ready();
  await lab.ask({ chain: [at(ONE, lab.first)] });
  const events = await lab.ask({ chain: [at(ONE, second), TWO], left: [at(ONE, lab.first)] });
  assert.equal(textOf(events), 'two');
  lab.script.check();
});

test('limits.other_allowance: another limit of the same provider is asked, and so is the same one after an outage', async (t) => {
  const lab = await twoProviders(
    t,
    [fails({ code: 'provider_quota' }), says('own'), fails({ code: 'provider_error' }), says('shared')],
    {},
  );
  const [team, own, shared] = ['team', 'own', 'own'].map((allowance) =>
    lab.profile('one', 'anthropic', { models: [settings('strong')], allowance }),
  ) as [string, string, string];
  await lab.ready();
  assert.equal(refOf(await lab.ask({ chain: [at(ONE, team), at(ONE, own)] }))?.profile, own);
  assert.equal(refOf(await lab.ask({ chain: [at(ONE, own), at(ONE, shared)] }))?.profile, shared);
  lab.script.check();
});
