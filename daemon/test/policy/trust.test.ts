import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { TrustChange } from '../../src/policy/types.ts';
import { FakeHelper } from '../fakes/fake-helper-verifier.ts';
import { reply, send } from '../fakes/fixture-tools.ts';
import { FakeDevices } from '../support/devices.ts';
import { rest } from '../support/engine-start.ts';
import { type PolicyTest, policyStart } from '../support/policy-start.ts';

interface Trust {
  p: PolicyTest;
  devices: FakeDevices;
  helper: FakeHelper;
}

/** The helper of the host holds the key of the phone, which was confirmed at that Mac. */
async function trustStart(t: TestContext): Promise<Trust> {
  const devices = new FakeDevices();
  const helper = new FakeHelper({ epoch: 1 });
  const p = await policyStart(t, {
    wire(h) {
      devices.wire(h);
      h.provide('hostTrust', helper.take);
    },
  });
  helper.confirm(p.phone);
  devices.of(p);
  return { p, devices, helper };
}
const node = (p: PolicyTest, name: string): FakeHelper => {
  const n = new FakeHelper({ machine: name, epoch: 1 });
  n.confirm(p.phone);
  return n;
};
const attach = (p: PolicyTest, n: FakeHelper): Promise<void> => p.port('trust').attach(n.machine, n.take);
/** Without whose the devices are, which is told of each one that counts. */
const said = (list: readonly TrustChange[]): string[] => all(list).filter((x) => !x.startsWith('vouched'));
const all = (list: readonly TrustChange[]): string[] =>
  list.map((c) => {
    if (c.kind === 'grant_revoked') return `grant ${c.grantId}`;
    if (c.kind === 'device_revoked') return `device ${c.deviceId} ${c.keyIds.join()}`;
    if (c.kind === 'device_enrol') return `enrol ${c.keyId}`;
    if (c.kind === 'device_vouched') return `vouched ${c.deviceId}`;
    return `retired ${c.keyId}${c.activates === undefined ? '' : ` -> ${c.activates}`}`;
  });
const grant = (p: PolicyTest, by = p.phone): string => {
  const { tool, operation, subject } = send(reply(p.mail));
  assert.ok(subject !== null);
  return p.grant({ tool, operation, subject }, by);
};

test('trust.feed', async (t) => {
  await t.test('every kind of change, in order, to the helper and two nodes', async (t) => {
    const { p, devices, helper } = await trustStart(t);
    const nodes = [node(p, 'one'), node(p, 'two')];
    for (const n of nodes) await attach(p, n);

    const laptop = devices.enrol(p.phone, 'Laptop');
    p.port('trust').enrolled(laptop);
    await rest();
    assert.deepEqual(said(helper.heard), [], 'a pending key is never sent');
    devices.signIn(laptop);
    await rest();
    const next = devices.enrol(p.phone, 'Laptop', { for: laptop });
    p.port('trust').enrolled(next);
    devices.signIn(next);
    await rest();
    const [a, b] = [grant(p, next), grant(p, next)];
    p.tx((t) => p.port('grants').revoke(t, a, 'owner'));
    p.tx((t) => p.port('grants').suspend(t, b, 'members_changed'));
    await rest();
    devices.revoke(laptop.deviceId);
    await rest();
    const wanted = [
      `enrol ${laptop.keyId}`,
      `retired ${laptop.keyId} -> ${next.keyId}`,
      `enrol ${next.keyId}`,
      ...[a, b].sort().map((id) => `grant ${id}`),
      `retired ${laptop.keyId}`,
      `retired ${next.keyId}`,
      `device ${laptop.deviceId} ${[laptop.keyId, next.keyId].sort().join()}`,
    ];
    for (const n of [helper, ...nodes]) assert.deepEqual(said(n.heard), wanted, n.machine);
  });

  await t.test(
    'whose a device is comes after each of its keys, to a node that hears of it late too',
    async (t) => {
      const { p, devices, helper } = await trustStart(t);
      const n = node(p, 'one');
      await attach(p, n);
      const laptop = devices.enrol(p.phone, 'Laptop');
      p.port('trust').enrolled(laptop);
      devices.signIn(laptop);
      await rest();
      const next = devices.enrol(p.phone, 'Laptop', { for: laptop });
      p.port('trust').enrolled(next);
      devices.signIn(next);
      await rest();
      const late = node(p, 'two');
      await attach(p, late);
      for (const x of [helper, n, late]) {
        const heard = all(x.heard);
        assert.ok(heard.includes(`vouched ${p.phone.deviceId}`), x.machine);
        const enrolled = heard.lastIndexOf(`enrol ${next.keyId}`);
        const told = `${x.machine}: ${heard.join('; ')}`;
        assert.ok(enrolled >= 0, told);
        assert.ok(heard.lastIndexOf(`vouched ${laptop.deviceId}`) > enrolled, told);
      }
    },
  );

  await t.test('nothing before the commit, and nothing of one that is taken back', async (t) => {
    const { p, helper } = await trustStart(t);
    const id = grant(p);
    await rest();
    assert.throws(() =>
      p.tx((t) => {
        p.port('grants').revoke(t, id, 'owner');
        throw new Error('no');
      }),
    );
    await rest();
    assert.deepEqual(said(helper.heard), []);
  });

  await t.test('a kill between the commit and the sending', async (t) => {
    const { p, helper } = await trustStart(t);
    const id = grant(p);
    helper.broken = true;
    p.tx((t) => p.port('grants').revoke(t, id, 'owner'));
    helper.broken = false;
    await p.crash();
    assert.deepEqual(said(helper.heard), [`grant ${id}`]);
  });

  await t.test('one that fails is detached and gets the whole list the next time', async (t) => {
    const { p, helper } = await trustStart(t);
    const n = node(p, 'one');
    await attach(p, n);
    const [a, b] = [grant(p), grant(p)];
    n.broken = true;
    p.tx((t) => p.port('grants').revoke(t, a, 'owner'));
    await rest();
    n.broken = false;
    p.tx((t) => p.port('grants').revoke(t, b, 'owner'));
    await rest();
    assert.deepEqual([said(n.heard), said(helper.heard).length], [[], 2]);
    await attach(p, n);
    assert.deepEqual(
      said(n.heard),
      [a, b].sort().map((id) => `grant ${id}`),
    );
    // What was purged from the audit log is still told: the list comes from the rows.
    p.tx((t) => p.port('auditLog').purge(t, [1, 2, 3], 'prg_1'));
    const late = node(p, 'two');
    await attach(p, late);
    assert.equal(said(late.heard).length, 2);
  });

  await t.test('one that never answers', async (t) => {
    const { p } = await trustStart(t);
    const id = grant(p);
    p.tx((t) => p.port('grants').revoke(t, id, 'owner'));
    const attached = p.port('trust').attach('slow', () => new Promise(() => undefined));
    const failed = assert.rejects(attached, { code: 'timeout' });
    await p.clock.advance(10_000);
    await failed;
  });

  await t.test('the module attaches the host again after it was lost', async (t) => {
    const { p, helper } = await trustStart(t);
    helper.broken = true;
    const id = grant(p);
    p.tx((t) => p.port('grants').revoke(t, id, 'owner'));
    await rest();
    helper.broken = false;
    await p.clock.advance(10 * 60_000);
    await rest();
    assert.deepEqual(said(helper.heard), [`grant ${id}`]);
  });

  await t.test('a host that is silent at the start takes nothing from the owner', async (t) => {
    const { p, helper } = await trustStart(t);
    helper.broken = true;
    const id = grant(p);
    p.tx((t) => p.port('grants').revoke(t, id, 'owner'));
    await rest();
    await p.crash();
    await rest();
    assert.equal(p.health().find((h) => h.module === 'policy')?.state, 'ready');
    helper.broken = false;
    await p.clock.advance(30_000);
    await rest();
    assert.deepEqual(said(helper.heard), [`grant ${id}`]);
  });

  await t.test('a host that hangs holds up no start', async (t) => {
    let asked = 0;
    const p = await policyStart(t, {
      wire: (h) => h.provide('hostTrust', () => new Promise(() => void (asked += 1))),
    });
    const id = grant(p);
    p.tx((t) => p.port('grants').revoke(t, id, 'owner'));
    await p.crash();
    await rest();
    assert.ok(asked > 0);
    // No time has passed: it was not waited for.
    assert.equal(p.health().find((h) => h.module === 'policy')?.state, 'ready');
  });

  await t.test('a host that is lost while the daemon stops is not asked again', async (t) => {
    const lost: ((e: Error) => void)[] = [];
    const p = await policyStart(t, {
      wire: (h) => h.provide('hostTrust', () => new Promise((_, no) => void lost.push(no))),
    });
    const id = grant(p);
    p.tx((t) => p.port('grants').revoke(t, id, 'owner'));
    await rest();
    await p.crash();
    await rest();
    const asked = lost.length;
    assert.ok(asked > 0);
    await p.f.stop();
    for (const no of lost) no(new Error('the connection is gone'));
    await p.clock.advance(10 * 60_000);
    assert.equal(lost.length, asked);
    assert.equal(p.clock.waiting, 0);
  });
});
test('trust.chain', async (t) => {
  const { p, devices, helper } = await trustStart(t);
  const there = node(p, 'there');
  await attach(p, there);
  // P enrolled A, A enrolled B, and then A was revoked.
  const a = devices.enrol(p.phone, 'A');
  p.port('trust').enrolled(a);
  devices.signIn(a);
  await rest();
  const b = devices.enrol(a, 'B');
  p.port('trust').enrolled(b);
  devices.signIn(b);
  await rest();
  devices.revoke(a.deviceId);
  await rest();
  for (const n of [there, helper])
    assert.deepEqual([n.stateOf(a.keyId), n.stateOf(b.keyId), n.refused], ['retired', 'active', []]);

  const fresh = node(p, 'fresh');
  await attach(p, fresh);
  assert.deepEqual(fresh.refused, [{ keyId: b.keyId, code: 'bad_signature' }]);
  assert.deepEqual([fresh.stateOf(a.keyId), fresh.stateOf(b.keyId)], ['retired', null]);
  fresh.confirm(b);
  await attach(p, fresh);
  assert.deepEqual([fresh.stateOf(a.keyId), fresh.stateOf(b.keyId)], ['retired', 'active']);
  assert.equal(fresh.refused.length, 1);
  assert.throws(() => fresh.confirm(a), { code: 'bad_signature' });
});

test('trust.late_retire', async (t) => {
  const { p, devices, helper } = await trustStart(t);
  const old = devices.enrol(p.phone, 'Laptop');
  p.port('trust').enrolled(old);
  devices.signIn(old);
  await rest();
  const next = devices.enrol(p.phone, 'Laptop', { for: old });
  p.port('trust').enrolled(next);
  // L08 has told the helper of the new key at the pairing itself.
  await helper.take({ kind: 'device_enrol', ...next });
  assert.equal(helper.stateOf(next.keyId), 'pending');
  devices.signIn(next);
  await rest();
  assert.deepEqual([helper.stateOf(old.keyId), helper.stateOf(next.keyId)], ['retired', 'active']);
  for (const activates of [{}, { activates: next.keyId }])
    await helper.take({ kind: 'key_retired', keyId: old.keyId, ...activates });
  assert.equal(helper.stateOf(next.keyId), 'active');
  const list = said(helper.heard);
  assert.equal(list.filter((x) => x.startsWith(`retired ${next.keyId}`)).length, 0);
});
