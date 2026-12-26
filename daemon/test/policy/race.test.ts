import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Action, RunContext } from '../../src/engine/types.ts';
import { type Call, reply, send } from '../fakes/fixture-tools.ts';
import { FakeDevices } from '../support/devices.ts';
import { type PolicyTest, policyStart } from '../support/policy-start.ts';
import { race, reasonOf } from '../support/race.ts';

interface Ready {
  p: PolicyTest;
  devices: FakeDevices;
  ctx: RunContext;
  /** An approved action that may go now. */
  id: string;
  grant: string;
}

const answer = (p: PolicyTest): Call => send(reply(p.mail));

/** A reply that waits for its dispatch, allowed by a grant or signed by the owner. */
async function ready(t: TestContext, by: 'grant' | 'owner', maxUses?: number): Promise<Ready> {
  const devices = new FakeDevices();
  const p = devices.of(await policyStart(t, { wire: devices.wire }));
  p.known(p.mail, 'sam@known.example');
  const { ctx } = await p.atWork();
  const grant = by === 'grant' ? grantFor(p, maxUses) : '';
  const { action } = await p.propose(ctx, answer(p));
  const id = action?.id ?? '';
  if (by === 'owner') p.decide(id, 'once');
  assert.equal(p.action(id).state, 'approved');
  return { p, devices, ctx, id, grant };
}

function grantFor(p: PolicyTest, maxUses?: number): string {
  const { tool, operation, subject } = answer(p);
  assert.ok(subject !== null);
  return p.grant({ tool, operation, subject, ...(maxUses === undefined ? {} : { maxUses }) });
}

/** Makes the change just before the dispatch commits, and just after it. */
async function bothOrders(
  t: TestContext,
  o: {
    by: 'grant' | 'owner';
    change: (x: Ready) => void;
    /** With what the dispatch is refused when the change came first. */
    refusedWith: string;
    /** What the same call meets afterwards. */
    then: (x: Ready) => Promise<void>;
  },
): Promise<void> {
  for (const point of ['before_dispatch_commit', 'after_dispatch_commit']) {
    const x = await ready(t, o.by);
    const [sent, changed] = await race(
      point,
      () => x.p.send(x.ctx, x.id),
      () => o.change(x),
    );
    assert.equal(changed?.status, 'fulfilled', point);
    if (point === 'before_dispatch_commit') {
      assert.equal(reasonOf(sent), o.refusedWith);
      assert.deepEqual(x.p.service.done, []);
      if (x.grant !== '') assert.equal(x.p.grantRow(x.grant).uses, 0);
    } else {
      assert.equal((sent as PromiseFulfilledResult<Action>).value.state, 'confirmed');
      assert.equal(x.p.service.done.length, 1);
    }
    const before = x.p.service.done.length;
    await o.then(x);
    assert.equal(x.p.service.done.length, before, 'the change holds from then on');
  }
}

/** The next one of the same kind, in another run, asks. */
const nextAsks = async ({ p }: Ready): Promise<void> => {
  const { ctx } = await p.atWork();
  const { decision } = await p.act(ctx, send(reply(p.mail), 'On my way'));
  assert.equal(decision.answer, 'ask');
};

test('race.setting', async (t) => {
  const block = ({ p }: Ready): void => p.item('thing_setting', '*/*/fixture_send.send', 'block');
  const nextIsBlocked = async ({ p }: Ready): Promise<void> => {
    const { ctx } = await p.atWork();
    assert.equal((await p.act(ctx, send(reply(p.mail), 'On my way'))).decision.answer, 'block');
  };
  await t.test('under a grant', async (t) => {
    await bothOrders(t, { by: 'grant', change: block, refusedWith: 'policy_blocked', then: nextIsBlocked });
  });
  await t.test('signed', async (t) => {
    await bothOrders(t, { by: 'owner', change: block, refusedWith: 'stale_policy', then: nextIsBlocked });
  });
  await t.test('always ask, under a grant', async (t) => {
    const ask = ({ p }: Ready): void => p.item('thing_setting', '*/*/fixture_send.send', 'always_ask');
    await bothOrders(t, { by: 'grant', change: ask, refusedWith: 'needs_approval', then: nextAsks });
  });
});

test('race.grant_revoked', async (t) => {
  await bothOrders(t, {
    by: 'grant',
    change: ({ p, grant }) => p.tx((t) => p.port('grants').revoke(t, grant, 'owner')),
    refusedWith: 'needs_approval',
    then: nextAsks,
  });
});

test('race.last_use', async (t) => {
  for (const point of ['before_dispatch_commit', 'after_dispatch_commit']) {
    const { p, ctx, id, grant } = await ready(t, 'grant', 1);
    const second = await p.propose(ctx, send(reply(p.mail), 'On my way'));
    assert.equal(second.action?.state, 'approved');
    const [a, b] = await race(
      point,
      () => p.send(ctx, id),
      () => p.send(ctx, second.action?.id ?? ''),
    );
    assert.deepEqual([reasonOf(a), reasonOf(b)].sort(), ['needs_approval', null].sort(), point);
    assert.deepEqual([p.service.done.length, p.grantRow(grant).uses], [1, 1], point);
  }
});

test('race.binding', async (t) => {
  // Another principal signed in at the account. That is written together with the grants that end by it.
  const change = ({ p }: Ready): void =>
    p.tx((t) => {
      t.prepare('UPDATE accounts SET binding = binding + 1 WHERE id = ?').run([p.mail]);
      p.port('grants').suspendAccount(t, p.mail);
    });
  for (const by of ['grant', 'owner'] as const)
    await t.test(by, async (t) => {
      await bothOrders(t, { by, change, refusedWith: 'superseded', then: nextAsks });
    });
});

test('race.key_retired', async (t) => {
  const change = ({ p, devices }: Ready): void =>
    devices.dropApproval(p.phone.deviceId, p.phone.keyId, p.phone.deviceId);
  await t.test('of a grant', async (t) => {
    await bothOrders(t, { by: 'grant', change, refusedWith: 'needs_approval', then: nextAsks });
  });
  await t.test('of an approval', async (t) => {
    const then = async (x: Ready): Promise<void> => {
      await nextAsks(x);
      const [waiting] = x.p.cards('approval').filter((c) => c.state === 'open');
      const id = waiting?.body['actionId'] as string;
      assert.throws(() => x.p.decide(id, 'once'), { code: 'bad_signature' });
    };
    // Its action ended in the same transaction as the key.
    await bothOrders(t, { by: 'owner', change, refusedWith: 'conflict', then });
  });
});
