import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { PairOfKeys } from '../support/vault-keys.ts';
import { vaultLab } from '../support/vault-lab.ts';

test('keys.setup_paper: no vault begins without the recovery key that Xinu Host has now, whatever a device signs', async (t) => {
  const x = await vaultLab(t);
  const { vault } = x.mac;
  await x.say(x.g.thread(), 'the wifi password at the cabin is quillmast7');
  const own = x.owner.letIn(x.phone.id, x.chip.pub);
  const [paper, other] = [new PairOfKeys(), new PairOfKeys()];
  const begin = (...wraps: (typeof own)[]): Promise<JsonObject> => {
    const authority = x.phone.own({ kind: 'vault_setup', ownerPub: x.owner.pub, wraps });
    return x.phone.change('POST', '/vault/setup', { authority: authority as unknown as JsonObject });
  };
  const refused = async (code: string, ...wraps: (typeof own)[]): Promise<void> => {
    await assert.rejects(begin(...wraps), { code });
    assert.deepEqual(x.g.rows('SELECT * FROM vault_keys'), []);
    assert.equal(vault.ownerPub, null);
    assert.ok(!x.mac.calls.some((c) => c.method === 'vault.setup'), 'Xinu Host was not asked to begin');
    assert.equal(x.items()[0]?.state, 'provisional', 'the Mac still opens it');
  };

  await refused('policy_blocked', own);
  // The word of the device alone is no recovery key.
  await refused('policy_blocked', own, x.owner.letIn('recovery', paper.pub));
  vault.recoveryPub = paper.pub;
  await refused('policy_blocked', own);
  await refused('conflict', own, x.owner.letIn('recovery', other.pub));
  await refused('conflict', own, x.owner.letIn('recovery', paper.pub), x.owner.letIn('recovery', other.pub));

  await begin(own, x.owner.letIn('recovery', paper.pub));
  const { setUp, opens, paper: state } = await x.phone.call('GET', '/vault/items');
  assert.deepEqual([setUp, opens, state], [true, true, 'ready']);
  const [row] = x.g.rows("SELECT wrap FROM vault_keys WHERE recipient = 'recovery' AND state = 'in_force'");
  assert.equal(paper.open(String(row?.['wrap'])), x.owner.secret, 'the recovery key opens the vault');
  assert.equal(x.items()[0]?.state, 'in_force');
});
