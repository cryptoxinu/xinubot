import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContextPolicy } from '../../src/models/types.ts';
import { errorOf, refOf, textOf } from '../support/model-lab.ts';
import { ONE, TWO, fails, says, twoProviders } from '../support/two-providers.ts';

const work: ContextPolicy = { spaces: ['work'], dataClass: 'work', private: false };
const secret: ContextPolicy = { spaces: ['personal'], dataClass: 'personal', private: true };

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

test('policy.trains: only a signed "no" lets a private context through, first, on fail-over and after a change', async (t) => {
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
    lab.script.add(says('one', 'strong'));
    assert.equal(textOf(await lab.ask({ chain: [ONE], policy: { ...secret, private: false } })), 'one');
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
