import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { UpdateStatus } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { HOST_LINK, LinkWay, newLinkKey } from '../support/link-way.ts';
import { ScriptedClients, until } from '../support/scripted-client.ts';
import { ENCLAVE, Shelf, UpdateMac, newerSchema } from '../support/update-lab.ts';

test('R-351, R-542: the owner far away reaches a build that waits, and one that only says what is wrong, over the link', async (t) => {
  const mac = new UpdateMac(t, await Shelf.open(t));
  mac.builds.set('2.0.0', await newerSchema(t, '2.0.0'));
  await mac.up();
  const mine = newLinkKey();
  const { qr } = await mac.daemon.helper.call('daemon.pairing_begin', { link: HOST_LINK });
  await mac.phone.pair(qr, { ...ENCLAVE, linkPub: mine });
  const { entry } = mac.shelf.put('2.0.0');
  await mac.offered('2.0.0');
  await mac.sign(entry);
  await mac.hostGoesOn();
  await mac.rests('good');
  await mac.down();

  const way = new LinkWay(t, mac.root, () => mac.daemon.helper);
  const { port } = await way.dial(mine);
  const far = new ScriptedClients(t, { clock: systemClock, named: 'xinu', port }).device('phone');
  const { sign, id, epoch, daemonPub } = mac.phone;
  Object.assign(far, { sign, id, epoch, daemonPub });
  /** What the page hears by the socket in the data folder, once Xinu Host has the list of who may call. */
  const state = async (): Promise<string | undefined> => {
    way.follow();
    await until(() => mac.daemon.helper.admitted?.devices.includes(mine) === true, 'the list');
    return ((await far.call('GET', '/update')) as unknown as UpdateStatus).state?.state;
  };

  await mac.returns();
  assert.equal(await state(), 'waits_for_owner');
  await mac.down();
  await mac.inRescue();
  assert.equal(await state(), 'rescue');
  assert.equal(way.refused, 0);
});
