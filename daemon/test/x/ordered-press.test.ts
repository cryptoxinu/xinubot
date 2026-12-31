import assert from 'node:assert/strict';
import { test } from 'node:test';
import { xPressGate } from '../../src/connectors/x/browser.ts';
import { Claims, digestOfPost } from '../../src/connectors/x/claims.ts';
import { intentIn } from '../../src/engine/intent.ts';
import { registerEffect } from '../../src/engine/module.ts';
import { registerFacts } from '../../src/policy/index.ts';
import { LOCK } from '../../src/unlock/open.ts';
import { policyStart } from '../support/policy-start.ts';
import { COMPOSE } from '../support/x-website.ts';

LOCK.open = true;

for (const several of [true, false]) {
  test(`x.owner_order: the second press ${several ? 'goes under the same order' : 'waits for one yes naming the first'}`, async (t) => {
    const seen: string[][] = [];
    const looked: string[][] = [];
    const p = await policyStart(t, {
      wire() {
        registerFacts('browser', 'act', []);
        registerEffect({ tool: 'browser', operation: 'act', by: 'run', timeoutMs: 20_000 });
      },
      readOwner(q) {
        if (q.afterPosts !== undefined) {
          seen.push(q.afterPosts);
          if (!several) return Promise.resolve(null);
        }
        return Promise.resolve({
          message: q.said.at(-1)?.id ?? assert.fail('no order'),
          receivers: [],
          isSet: true as const,
          ...(q.place === undefined ? {} : { places: [q.place.name] }),
        });
      },
    });
    const first = 'The garden opens on Sunday.';
    const next = several ? 'There is cake by the gate.' : 'Come to the garden on Sunday.';
    const words = `Post on x.com now: "${first}"` + (several ? ` and then another post: "${next}"` : '');
    const { ctx } = await p.atWork({ mode: 'ask', words, proof: 'session:ses_of_the_phone' });
    const runId = ctx.run.id;
    const intentId = p.read((r) => intentIn(r, runId));
    const claims = new Claims(p.clock);
    const gate = xPressGate({
      store: () => p.f.store ?? assert.fail('the store is closed'),
      claims,
      clock: p.clock,
      lost: {
        look: (q) => {
          looked.push([...(q.despite ?? [])]);
          return Promise.resolve();
        },
      },
      accounts: () => [],
      mustLook: () => assert.fail('no restore'),
    });
    const press = async (text: string, despite?: string) => {
      const at = {
        runId,
        actionId: undefined,
        tab: 'x',
        url: COMPOSE,
        control: 'Post',
        isHarmless: false,
        fields: [text],
        labels: ['Post text'],
      };
      const xPosts = gate.xPosts?.(at) ?? assert.fail('missing post');
      const { action, decision } = await p.propose(ctx, {
        tool: 'browser',
        operation: 'act',
        subject: null,
        risks: [],
        account: null,
        effect: 'external_effect',
        target: { origin: 'https://x.com', url: COMPOSE, role: 'button', control: 'Post', class: 'write' },
        payload: new TextEncoder().encode(text),
        intentId,
        xPosts,
      });
      assert.equal(decision.answer, despite === undefined ? 'allow' : 'ask', JSON.stringify(decision.rules));
      const id = action?.id ?? assert.fail('no action');
      if (despite !== undefined) {
        assert.deepEqual(
          p.card(id).body.earlier.map((one) => one.id),
          [despite],
        );
        p.decide(id, 'once');
      }
      const sent = await ctx.effects.dispatch(id, async (key) => {
        await gate.look?.({ ...at, actionId: key });
        gate.before({ ...at, actionId: key });
        // The browser saw no receipt, then the owner confirmed the post was there.
        gate.after(key, COMPOSE, { url: COMPOSE, outcome: 'done', title: 'X' }, '');
        p.tx((tx) => gate.follow(tx, key, 'unconfirmed', 'confirmed'));
        return { level: 'submitted' as const, at: p.clock.now(), ref: {} };
      });
      assert.equal(sent.state, 'confirmed');
      return id;
    };
    const one = await press(first);
    const two = await press(next, several ? undefined : one);
    assert.deepEqual(seen, [[one]]);
    assert.deepEqual(looked, [[], several ? [] : [one]]);
    // Neither a reading nor a signature for another post permits repeating the same words.
    assert.throws(
      () =>
        p.tx((tx) =>
          claims.claim(tx, { from: 'browser', ref: 'repeat' }, null, {
            intentId,
            textDigest: digestOfPost(tx, first),
            despite: [one, two],
            browserContent: 'text',
          }),
        ),
      { code: 'duplicate_unresolved' },
    );
  });
}
