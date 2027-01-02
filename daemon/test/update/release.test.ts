import assert from 'node:assert/strict';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Shelf, UpdateMac, newerSchema } from '../support/update-lab.ts';

const THREADS = 'SELECT count(*) FROM threads';

/** The command line as the system lists it, from the program of the daemon on. */
const given = (mac: UpdateMac): string[] => mac.daemon.child.spawnargs.slice(3);

/**
 * A release holds its start against what Xinu Host gives, which a build of this tree lets pass. So each of the starts of
 * an update is made here with releases, once with a port and once as a build with the link has it.
 */
for (const linked of [false, true]) {
  const way = linked ? 'over the link, without a port' : 'by a port';
  const address = (mac: UpdateMac): string[] => (linked ? [] : ['--port', String(mac.daemon.port)]);

  test(`R-542, release: the trial, the build that waits, the rescue and the way back, ${way}`, async (t) => {
    const mac = new UpdateMac(t, await Shelf.open(t), { release: true, linked });
    mac.builds.set('2.0.0', await newerSchema(t, '2.0.0', { release: true }));
    const normal = (): string[] => [...address(mac), '--data', mac.root];
    await mac.up();
    assert.deepEqual(given(mac), normal());
    await mac.pair();
    const { entry } = mac.shelf.put('2.0.0');
    await mac.offered('2.0.0');
    await mac.sign(entry);
    await mac.takes();
    await mac.up();
    assert.equal((await mac.rests('trial')).current.version, '2.0.0');
    await mac.rowIs('ok');
    mac.good();
    assert.equal((await mac.rests('good')).previous?.version, '1.0.0');
    await mac.settled();
    await mac.write('after the update');
    await mac.known();

    // It fell too often, and answers all the same.
    await mac.down();
    await mac.inRescue();
    assert.deepEqual(given(mac), [...normal(), '--rescue']);
    const said = await mac.status();
    assert.deepEqual([said.state?.state, said.current.version], ['rescue', '2.0.0']);
    await mac.down();

    // The one before cannot read the data, and waits for a word. It can fall as well.
    await mac.returns();
    const waits = await mac.status();
    assert.deepEqual([waits.state?.state, waits.current.version], ['waits_for_owner', '1.0.0']);
    await mac.down();
    await mac.inRescue();
    assert.equal((await mac.status()).state?.state, 'rescue');
    await mac.down();
    await mac.up();
    const { previous } = await mac.status();
    assert.ok(previous?.dataFrom !== undefined);
    await mac.goBack(previous);
    await mac.over();
    await mac.up();
    mac.phone.epoch = Number((await mac.daemon.helper.call('daemon.status', {})).epoch);
    assert.equal((await mac.rests('went_back')).current.version, '1.0.0');
    await mac.settledBack();
    await mac.down();
    assert.deepEqual(mac.rows(THREADS), ['1'], 'the data of before the update');
  });

  test(`R-542, release: with a database that nobody can read it answers the owner, ${way}`, async (t) => {
    const mac = new UpdateMac(t, await Shelf.open(t), { release: true, linked });
    await mac.up();
    await mac.pair();
    await mac.down();
    await mac.up();
    await mac.known();
    await mac.down();
    for (const name of readdirSync(mac.root).filter((n) => n.startsWith('xinu.db')))
      writeFileSync(join(mac.root, name), 'this is no database '.repeat(1000));
    await assert.rejects(mac.up(), /did not come up/);
    await mac.inRescue();
    const { state } = await mac.status();
    assert.deepEqual([state?.state, state?.reason], ['rescue', 'falls']);
    assert.equal(await mac.row(), 'rescue');
    await mac.down();
  });
}
