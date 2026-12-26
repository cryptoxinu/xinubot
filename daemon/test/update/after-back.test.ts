import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject, UpdateStatus } from '@xinu/proto';
import { parse, stringify } from 'yaml';
import { asideOf, asidesIn } from '../../src/update/aside.ts';
import { Shelf, UpdateMac, newerSchema } from '../support/update-lab.ts';

const PLANTED = "SELECT count(*) FROM sqlite_schema WHERE name = 'planted'";

/** The owner signs the way back that the page offers, once, and the build of before runs. */
async function goesBack(mac: UpdateMac): Promise<UpdateStatus> {
  const { previous } = await mac.status();
  assert.ok(previous?.dataFrom !== undefined);
  await mac.goBack(previous);
  await mac.hostGoesOn();
  mac.phone.epoch = Number((await mac.daemon.helper.call('daemon.status', {})).epoch);
  return mac.status();
}

test('R-542: after a way back that returned the data a Mac without a backup disk takes the next update, and comes back from that too', async (t) => {
  const mac = new UpdateMac(t, await Shelf.open(t));
  mac.builds.set('2.0.0', await newerSchema(t, '2.0.0', { sick: true }));
  const journal = join(mac.root, 'restore', 'journal.json');
  await mac.up();
  await mac.pair();
  const { entry } = mac.shelf.put('2.0.0');
  for (const time of [1, 2]) {
    await mac.offered('2.0.0');
    await mac.sign(entry);
    await mac.hostGoesOn();
    assert.equal((await mac.status()).state?.state, 'waits_for_owner', `time ${time}`);
    assert.equal((await goesBack(mac)).state?.state, 'went_back', `time ${time}`);
    // Nobody has changed anything in the files of the rules, so nothing is said of them.
    assert.doesNotMatch(await mac.told('update_aside'), /rules\//);
    assert.equal(existsSync(journal), false, 'the return of the data is over');
    await mac.settledBack();
    await mac.down();
    assert.deepEqual([mac.rows(PLANTED), asidesIn(mac.root).length], [['0'], time]);
    // A Mac on which an earlier version has left it open is free from the next start on.
    const left = { v: 1, kind: 'rollback', set: 'before 2.0.0', minEpoch: 1, startedAt: 1, step: 'replayed' };
    writeFileSync(journal, JSON.stringify(left));
    await mac.up();
    assert.equal(existsSync(journal), false);
    // The first set of what came back is still asked for, once there is a place for it.
    assert.ok(existsSync(join(mac.root, 'restore', 'first-set.json')));
    await mac.phone.change('POST', '/resume', { authority: mac.phone.own({ kind: 'resume' }) as never });
  }
});

test('R-542: one signature is enough for the way back out of a newer build that runs, also when the older one cannot read the data', async (t) => {
  const mac = new UpdateMac(t, await Shelf.open(t));
  mac.builds.set('2.0.0', await newerSchema(t, '2.0.0'));
  await mac.up();
  await mac.pair();
  const { entry } = mac.shelf.put('2.0.0');
  await mac.offered('2.0.0');
  await mac.sign(entry);
  await mac.takes();
  await mac.up();
  await mac.rests('trial');
  await mac.write('after the update');
  const { state, current } = await goesBack(mac);
  assert.deepEqual([state?.state, state?.version, state?.reason], ['went_back', '2.0.0', undefined]);
  assert.equal(current.version, '1.0.0');
  assert.equal(mac.calls.filter((c) => c.method === 'back').length, 1);
  await mac.settledBack();
  await mac.down();
  assert.deepEqual([mac.rows(PLANTED), mac.left()], [['0'], ['previous/aside']]);
  // The build that could read the data has counted it.
  assert.ok((asidesIn(mac.root)[0]?.added.messages ?? 0) >= 1);
});

test('R-542: what the owner changed in the file of the rules around an update still waits for their answer after the way back', async (t) => {
  const mac = new UpdateMac(t, await Shelf.open(t));
  mac.builds.set('2.0.0', await newerSchema(t, '2.0.0'));
  const path = join(mac.root, 'home', 'rules', 'rules.yaml');
  const edit = (key: string, value: number | string): void => {
    const { items } = parse(readFileSync(path, 'utf8')) as { items: JsonObject[] };
    writeFileSync(path, stringify({ items: [...items, { kind: 'thing_setting', key, value }] }));
  };
  await mac.up();
  await mac.pair();
  const { entry } = mac.shelf.put('2.0.0');
  await mac.offered('2.0.0');
  edit('undo_seconds', 12);
  await mac.sign(entry);
  await mac.takes();
  await mac.up();
  await mac.rests('trial');
  edit('*/*/fixture_other.do', 'block');
  const mine = readFileSync(path, 'utf8');
  assert.equal((await goesBack(mac)).state?.state, 'went_back');

  assert.equal(readFileSync(path, 'utf8'), mine);
  const { pending } = (await mac.phone.call('GET', '/policy')) as unknown as {
    pending: { file?: string; diff: string }[];
  };
  assert.deepEqual(
    pending.map((p) => p.file),
    ['rules.yaml'],
  );
  for (const what of [/undo_seconds: .* 12/, /fixture_other\.do: .* "block"/])
    assert.match(pending[0]?.diff ?? '', what);
  assert.match(await mac.told('update_aside'), /changed in rules\/rules\.yaml .* waits for you again/);
  const [aside] = asidesIn(mac.root);
  assert.equal(
    readFileSync(join(asideOf(mac.root, aside?.id ?? ''), 'home', 'rules', 'rules.yaml'), 'utf8'),
    mine,
  );
});
