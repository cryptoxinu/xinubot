import assert from 'node:assert/strict';
import { test } from 'node:test';
import { policyStart } from '../support/policy-start.ts';
import { reply, send } from '../fakes/fixture-tools.ts';

test('policy.sends_after_a_signature', async (t) => {
  const p = await policyStart(t);
  p.known(p.mail, 'sam@known.example');
  const w = await p.atWork();
  const done = await p.act(w.ctx, send(reply(p.mail)));
  assert.equal(done.decision.answer, 'ask');
  const id = done.action?.id ?? '';
  assert.deepEqual(p.card(id).body.choices, ['once', 'task', 'always', 'never', 'deny']);
  p.decide(id, 'once');
  assert.equal(p.action(id).state, 'approved');
  assert.equal((await p.send(w.ctx, id)).state, 'confirmed');
  assert.deepEqual(p.service.texts(), ['See you at noon']);
  assert.equal(p.card(id).state, 'resolved');
  await w.end();
});
