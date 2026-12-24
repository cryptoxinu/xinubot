import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Capability, ModelInfo } from '../../src/models/types.ts';
import { currentModel } from '../../src/web/current-model.ts';
import { accountId } from '../support/sign-in.ts';
import { tempStore } from '../support/temp-store.ts';

const [KEY, OPEN, PLAN] = [accountId('A'), accountId('B'), accountId('C')];
const RUN = `run_${'1'.padStart(26, '0')}`;
const ADDRESS = 'https://models.example.test/v1';
const known = (model: string, capabilities: Capability[] = []): ModelInfo => ({
  ...{ provider: 'one', model, contextTokens: 1000, maxOutputTokens: 100, capabilities },
  ...{ priced: true, efforts: [] },
});

/** A store with a sign-in of each kind, and a run whose requests are written as they are made. */
function withRun(t: TestContext) {
  const s = tempStore(t);
  const thread = s.thread();
  const account = (id: string, provider: JsonObject): void =>
    s.store.tx((tx) => {
      tx.prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'work', 'provider', 'A sign-in', 'ok', 0, 1, 1, 1, ?, 0)`,
      ).run([id, JSON.stringify({ provider })]);
    });
  const models = [{ id: 'large', contextTokens: 1000, maxOutputTokens: 100 }];
  account(KEY, { slug: 'one', wire: 'openai_compatible', baseUrl: ADDRESS, keyName: 'provider.one', models });
  account(OPEN, { slug: 'own', wire: 'openai_compatible', baseUrl: ADDRESS, auth: 'none', models });
  account(PLAN, { slug: 'plan', kind: 'plan_login', runtime: 'claude', models });
  s.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
           spent_micro, generation, created_at)
         VALUES (?1, ?1, ?2, 'main', 'work', 'owner', 'ask', 1, 'running', '', 'native', 0, 0, 0, 0)`,
      )
      .run([RUN, thread]),
  );
  let n = 0;
  const used = (provider: string, model: string, profile: string | null, kind = 'model'): void =>
    s.store.tx((tx) => {
      n += 1;
      const step = `stp_${String(n).padStart(26, '0')}`;
      tx.prepare(
        `INSERT INTO steps (id, run_id, n, kind, labels, status, started_at, created_at)
         VALUES (?, ?, ?, ?, '{}', 'done', 0, 0)`,
      ).run([step, RUN, n, kind]);
      tx.prepare(
        `INSERT INTO usage (id, run_id, step_id, attempt, reservation_id, bot, space, source, provider, model, profile,
           input, cached_read, cache_write, output, units, request_bytes, cost_micro, estimated, created_at)
         VALUES (?, ?, ?, 1, ?, 'main', 'work', 'owner', ?, ?, ?, 0, 0, 0, 0, '{}', 0, 0, 0, 0)`,
      ).run([`use_${n}`, RUN, step, `res_${n}`, provider, model, profile]);
    });
  const listed = [known('large', ['native_search']), known('small')];
  const read = currentModel(
    () => s.store,
    () => ({ models: (profile) => (profile === KEY ? listed : []) }),
  );
  return { used, read, store: () => s.store };
}

test('current_model: the search is asked with the sign-in of the model that answered last in this run', (t) => {
  const r = withRun(t);
  assert.equal(r.read(RUN), null, 'none has answered yet');
  r.used('one', 'small', KEY);
  const at = { provider: 'one', wire: 'openai_compatible', baseUrl: ADDRESS, keyName: 'provider.one' };
  assert.deepEqual(r.read(RUN), { ...at, model: 'small', searches: false });
  r.used('one', 'large', KEY);
  assert.deepEqual(r.read(RUN), { ...at, model: 'large', searches: true });
  r.used('one', 'small', KEY, 'tool');
  assert.equal(r.read(RUN)?.model, 'large', 'what a tool has asked is not the model of the talk');
  assert.equal(r.read(`run_${'2'.padStart(26, '0')}`), null, 'another run has a model of its own');
});

test('current_model: nothing is asked with a plan, without a key, or by a sign-in that is gone', (t) => {
  const r = withRun(t);
  r.used('plan', 'large', PLAN);
  assert.equal(r.read(RUN), null, 'a plan has no key to ask with');
  r.used('own', 'large', OPEN);
  assert.equal(r.read(RUN), null, 'an address without a key');
  r.used('one', 'large', KEY);
  assert.equal(r.read(RUN)?.searches, true);
  assert.equal(currentModel(r.store, () => null)(RUN)?.searches, false, 'nobody knows its models');
  r.store().tx((tx) => tx.prepare('DELETE FROM accounts WHERE id = ?').run([KEY]));
  assert.equal(r.read(RUN), null);
});
