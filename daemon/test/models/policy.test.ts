import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onThisMachine } from '../../src/models/profiles.ts';
import type { ContextPolicy } from '../../src/models/types.ts';
import { errorOf, refOf, textOf } from '../support/model-lab.ts';
import { ONE, TWO, fails, says, settings, twoProviders } from '../support/two-providers.ts';

const work: ContextPolicy = { spaces: ['work'], dataClass: 'work', private: false, health: false };
const secret: ContextPolicy = { spaces: ['personal'], dataClass: 'personal', private: true, health: false };

test('policy.no_request_leaves: work data with only a public provider, no entry, restricted data and no known space', async (t) => {
  const lab = await twoProviders(t, []);
  await lab.ready();
  lab.allow('work', 'one', { dataClasses: ['public'] });
  lab.allow('work', 'two', { kind: 'search' });
  const cases: [ContextPolicy, RegExp][] = [
    [work, /work data of work.*does not allow work data at one.*no entry in force for two/],
    [{ ...work, spaces: ['family'] }, /family has no entry/],
    [{ ...work, dataClass: 'restricted' }, /restricted data goes to no provider/],
    [{ ...work, spaces: [] }, /not known/],
  ];
  for (const [policy, words] of cases) {
    const events = await lab.ask({ chain: [ONE, TWO], policy });
    assert.equal(events.length, 1);
    const e = errorOf(events);
    assert.equal(e?.code, 'provider_not_allowed');
    assert.match(e.detail, words);
    assert.deepEqual(lab.host.port('allowedChain')([ONE, TWO], policy), []);
  }
  assert.equal(errorOf(await lab.ask({ chain: [] }))?.code, 'provider_not_allowed');
  assert.equal(lab.server.calls().length, 0);
  assert.equal(lab.gate.before_.length, 0);
});

test('policy.every_space: one of two spaces forbids the provider, on fail-over too', async (t) => {
  const lab = await twoProviders(t, [says('two', 'main'), fails({ code: 'provider_error' })]);
  await lab.ready();
  const policy: ContextPolicy = { ...work, spaces: ['work', 'personal'] };
  lab.allow('personal', 'one', { dataClasses: ['public', 'personal'] });
  assert.equal(textOf(await lab.ask({ chain: [ONE, TWO], policy })), 'two');
  assert.equal(errorOf(await lab.ask({ chain: [TWO, ONE], policy }))?.code, 'provider_error');
  assert.deepEqual(
    lab.script.seen.map((s) => s.provider),
    ['two', 'two'],
  );
  lab.script.check();
});

test('policy.open_port: a server on a port of this Mac gets public data only, whatever the owner has signed', async (t) => {
  const lab = await twoProviders(t, [says('from the port'), says('from a vendor')], {
    vendorHere: undefined,
  });
  await lab.ready();
  const open: ContextPolicy = { spaces: ['personal'], dataClass: 'public', private: false, health: false };
  assert.equal(textOf(await lab.ask({ chain: [ONE], policy: open })), 'from the port');
  // Another account can take the port while the server is down, and the key of the owner proves nothing there.
  for (const policy of [work, secret, { ...open, private: true }]) {
    const e = errorOf(await lab.ask({ chain: [ONE, TWO], policy }));
    assert.equal(e?.code, 'provider_not_allowed');
    assert.match(e.detail, /one listens on a port of this Mac.*two listens on a port of this Mac/);
    assert.deepEqual(lab.host.port('allowedChain')([ONE, TWO], policy), []);
  }
  assert.equal(lab.server.calls().length, 1);
});

test('policy.this_machine: every way to write an address of this Mac counts', () => {
  const here = ['127.0.0.1', '127.1', '[::1]', 'localhost', 'LOCALHOST'];
  const alsoHere = ['localhost.', 'x.localhost', '0.0.0.0', '[::]', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]'];
  const away = ['models.example', 'localhost.example', '203.0.113.7', '[::ffff:203.0.113.7]', 'notlocalhost'];
  for (const host of [...here, ...alsoHere]) assert.ok(onThisMachine(`https://${host}:1/v1`), host);
  for (const host of away) assert.ok(!onThisMachine(`https://${host}:1/v1`), host);
});

test('policy.changed_midway: a change counts from the next attempt, and also while the cost is being reserved', async (t) => {
  const lab = await twoProviders(t, [fails({ code: 'provider_error' })]);
  await lab.ready();
  const forbid = (provider: string): void => lab.allow('work', provider, { dataClasses: ['public'] });
  lab.gate.onBefore = (a) => {
    if (a.ref.provider === 'one') forbid('two');
  };
  assert.equal(errorOf(await lab.ask({ chain: [ONE, TWO], policy: work }))?.code, 'provider_error');
  lab.gate.onBefore = () => forbid('one');
  assert.equal(errorOf(await lab.ask({ chain: [ONE, TWO], policy: work }))?.code, 'provider_not_allowed');
  assert.equal(lab.server.calls().length, 1);
  // The place that was held for the second one is given back.
  assert.equal(lab.gate.after_[1]?.r, null);
  lab.gate.check();
});

test('policy.trains: only a signed "no" lets anything but public data through, first, on fail-over and after a change', async (t) => {
  const lab = await twoProviders(t, []);
  await lab.ready();
  lab.allow('personal', 'two', { trains: 'no' });
  const states = [{ trains: 'yes' }, { trains: 'unknown' }, { trains: '' }, { trains: 'no', signed: false }];
  for (const e of states) {
    lab.allow('personal', 'one', e);
    const alone = errorOf(await lab.ask({ chain: [ONE], policy: secret }));
    assert.equal(alone?.code, 'provider_not_allowed', JSON.stringify(e));
    lab.script.add(says('two', 'main'));
    assert.equal(refOf(await lab.ask({ chain: [ONE, TWO], policy: secret }))?.provider, 'two');
    lab.script.add(fails({ code: 'provider_error' }));
    assert.equal(errorOf(await lab.ask({ chain: [TWO, ONE], policy: secret }))?.code, 'provider_error');
    // Whether somebody marked it as private or not; public data that is marked asks for the same.
    for (const policy of [
      { ...secret, private: false },
      { ...secret, dataClass: 'public' as const },
    ])
      assert.equal(errorOf(await lab.ask({ chain: [ONE], policy }))?.code, 'provider_not_allowed');
    lab.script.add(says('one', 'strong'));
    const open = { ...secret, dataClass: 'public' as const, private: false };
    assert.equal(textOf(await lab.ask({ chain: [ONE], policy: open })), 'one');
  }
  lab.allow('personal', 'one', { trains: 'no' });
  lab.script.add(says('one', 'strong'));
  assert.equal(textOf(await lab.ask({ chain: [ONE], policy: secret })), 'one');
  // Between two attempts "no" becomes "unknown".
  lab.script.add(fails({ code: 'provider_error' }));
  lab.gate.onBefore = () => lab.allow('personal', 'one', { trains: 'unknown' });
  assert.equal(errorOf(await lab.ask({ chain: [TWO, ONE], policy: secret }))?.code, 'provider_error');
  lab.script.check();
});

test('policy.empty_proof: only the signature of the owner on this very entry is a proof', async (t) => {
  const lab = await twoProviders(t, []);
  await lab.ready();
  const work: ContextPolicy = {
    spaces: ['personal', 'work'],
    dataClass: 'work',
    private: false,
    health: false,
  };
  const allowed = () => lab.host.port('allowedChain')([ONE], work).length;
  assert.equal(allowed(), 1);
  const set = (sql: string, ...values: (string | null)[]): void => {
    lab.f.store?.tx((tx) => tx.prepare(sql).run(values));
  };
  const signature = (key: string): string =>
    String(
      lab.f.store?.readTx((r) => r.prepare('SELECT signature FROM policy_items WHERE key = ?').get([key]))?.[
        'signature'
      ],
    );
  for (const none of [null, '', ' ', '\n\t', '\u00a0', 'sig', '{}', signature('personal/one')]) {
    lab.allow('work', 'one');
    set("UPDATE policy_items SET signature = ?, confirmed_by = 'dev_1' WHERE key = 'work/one'", none);
    assert.equal(allowed(), 0, `signature ${JSON.stringify(none)}`);
    assert.equal(errorOf(await lab.ask({ chain: [ONE], policy: work }))?.code, 'provider_not_allowed');
  }
  // Another value under a true signature, and a key that was taken back.
  lab.allow('work', 'one', { trains: 'yes' });
  set("UPDATE policy_items SET value = json_set(value, '$.trains', 'no') WHERE key = 'work/one'");
  assert.equal(allowed(), 0);
  assert.equal(lab.server.calls().length, 0);
  lab.allow('work', 'one');
  assert.equal(allowed(), 1);
  set("UPDATE approval_keys SET state = 'retired'");
  assert.equal(allowed(), 0);
});

test('policy.profile: a space says which profiles it may use, and the next allowed one takes over', async (t) => {
  const lab = await twoProviders(t, []);
  const second = lab.profile('one', 'anthropic', { models: [settings('strong')] });
  await lab.ready();
  const at = (profile: string) => ({ ...ONE, profile });
  const chain = [at(lab.first), at(second)];
  const whys = (policy: ContextPolicy) =>
    lab.host
      .port('modelControl')
      .choices(chain, policy)
      .map((c) => c.skipped?.why);
  const personal: ContextPolicy = { ...secret, private: false };
  // Nothing is said of either: the Personal space may use them and the Work space may not.
  for (const space of ['personal', 'work']) lab.allow(space, 'one', { profiles: {} });
  assert.deepEqual(
    [whys(personal), whys(work)],
    [
      [undefined, undefined],
      ['policy', 'policy'],
    ],
  );
  const none = errorOf(await lab.ask({ chain, policy: work }));
  assert.equal(none?.code, 'provider_not_allowed');
  assert.match(none.detail, new RegExp(`work has not allowed the profile ${second}`));
  assert.equal(lab.server.calls().length, 0);
  // An entry without a profile means the first one, so the question is about that one.
  assert.equal(errorOf(await lab.ask({ chain: [ONE], policy: work }))?.code, 'provider_not_allowed');
  assert.deepEqual(lab.host.port('allowedChain')([ONE, ...chain], work), []);

  lab.allow('work', 'one', { profiles: { [second]: true } });
  lab.script.add(says('second'));
  assert.equal(refOf(await lab.ask({ chain, policy: work }))?.profile, second);
  assert.deepEqual(lab.host.port('allowedChain')([ONE, ...chain], work), [at(second)]);
  // Both spaces of a context have to allow it, and the owner has to have signed.
  lab.allow('personal', 'one', { profiles: { [second]: false } });
  assert.deepEqual(whys({ ...work, spaces: ['work', 'personal'] }), ['policy', 'policy']);
  assert.deepEqual(whys(personal), [undefined, 'policy']);
  lab.allow('work', 'one', { profiles: { [second]: true }, signed: false });
  assert.deepEqual(whys(work), ['policy', 'policy']);
  // A change while the budget is asked counts for this attempt.
  lab.allow('work', 'one', { profiles: { [second]: true } });
  lab.gate.onBefore = () => lab.allow('work', 'one', { profiles: { [second]: false } });
  const late = errorOf(await lab.ask({ chain, policy: work }));
  assert.equal(late?.code, 'provider_not_allowed');
  assert.deepEqual(
    late.skipped?.map((x) => [x.ref.profile, x.why]),
    [
      [lab.first, 'policy'],
      [second, 'policy'],
    ],
  );
  assert.equal(lab.server.calls().length, 1);
  lab.gate.check();
});

test('policy.no_profile: an entry that means no profile in use goes nowhere, whoever asks', async (t) => {
  const lab = await twoProviders(t, []);
  await lab.ready();
  lab.f.store?.tx((tx) => tx.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([lab.first]));
  const policy: ContextPolicy = { ...secret, private: false };
  const allowed = lab.host.port('allowedChain');
  assert.deepEqual(allowed([ONE, { ...ONE, profile: 'acc_nobody' }, TWO], policy), [TWO]);
  // The caller of the model still hears which of the two it is.
  assert.equal(errorOf(await lab.ask({ chain: [ONE], policy }))?.code, 'provider_auth');
});

test('policy.outdated: an entry of more than a year ago is told, and goes on working', async (t) => {
  const lab = await twoProviders(t, [says('one', 'strong')]);
  const YEAR = 365 * 24 * 60 * 60_000;
  lab.allow('personal', 'one', { at: lab.clock.now() - YEAR - 1 });
  lab.allow('work', 'one', { at: lab.clock.now() - YEAR });
  await lab.ready();
  const told = lab.host.port('modelControl').health();
  assert.deepEqual(
    told.map((h) => [h.component, h.state]),
    [['personal/one#entry', 'outdated']],
  );
  const policy: ContextPolicy = { ...secret, private: false };
  assert.equal(textOf(await lab.ask({ chain: [ONE], policy })), 'one');
});

test('policy.outdated: what counts is the day the owner read the terms, not the day of the entry', async (t) => {
  const lab = await twoProviders(t, []);
  const now = lab.clock.now();
  const old = now - 366 * 24 * 60 * 60_000;
  lab.allow('personal', 'one', { at: now, checkedAt: new Date(old).toISOString() });
  lab.allow('work', 'one', { at: old, checkedAt: new Date(now).toISOString() });
  await lab.ready();
  const told = lab.host.port('modelControl').health();
  assert.deepEqual(
    told.map((h) => [h.component, h.state]),
    [['personal/one#entry', 'outdated']],
  );
});
