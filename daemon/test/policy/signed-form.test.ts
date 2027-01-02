import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerEffect } from '../../src/engine/registry.ts';
import { registerFacts, registerSubjectRule } from '../../src/policy/index.ts';
import { isOfSignedForm } from '../../src/policy/steps.ts';
import type { Call } from '../fakes/fixture-tools.ts';
import { policyStart } from '../support/policy-start.ts';
import { ruleIds } from '../support/policy-table.ts';

const digest = 'a'.repeat(64);
const subject = { kind: 'errand', digest } as const;
const press: Call = {
  ...{ tool: 'errand', operation: 'submit', effect: 'external_effect', account: null },
  ...{ subject, target: { digest, orders: 'purchase' }, risks: ['purchase'] },
  payload: new TextEncoder().encode('Place order'),
};

for (const model of ['absent', 'not'] as const)
  test(`press.signed: the form alone brings one question about the order, reader ${model}`, async (t) => {
    let asked = 0;
    const p = await policyStart(t, {
      wire() {
        registerEffect({ tool: 'errand', operation: 'submit', timeoutMs: 1000, by: 'run' });
        registerFacts('errand', '*', []);
        registerSubjectRule('errand', 'submit', null, () => [subject]);
      },
      ...(model === 'absent'
        ? {}
        : {
            readOwner: () => {
              asked += 1;
              return Promise.resolve('not' as const);
            },
          }),
    });
    const signed = (key: string) =>
      p.read((r) => isOfSignedForm(r, { subjects: [{ kind: 'errand', digest: key }] }));
    assert.equal(signed(digest), false);
    const id = p.grant({
      tool: 'errand',
      operation: 'fill',
      subject,
      errand: { digest, notAfter: p.clock.now() + 60_000, submits: 0 },
    });
    assert.equal(signed(digest), true);
    assert.equal(signed('b'.repeat(64)), false);
    const w = await p.atWork({ words: 'Fill in my form', mode: 'ask' });
    const d = await p.judge(w.ctx, press);
    assert.deepEqual([d.answer, d.choices, asked], ['ask', ['once', 'deny'], 0]);
    assert.ok(ruleIds(d).includes('hard.purchase'));
    await w.end();
    p.tx((tx) => tx.prepare("UPDATE grants SET state = 'revoked' WHERE id = ?").run([id]));
    assert.equal(signed(digest), false);
  });
