import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject, UpdateStatus } from '@xinu/proto';
import { parse, stringify } from 'yaml';
import { asideOf, asidesIn } from '../../src/update/aside.ts';
import { onEnd } from '../support/on-end.ts';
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
    // Nobody has changed anything by hand, so nothing is said of that.
    assert.equal(await mac.told('update_hand_work'), '');
    assert.doesNotMatch(await mac.told('update_aside'), /shown here any more/);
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
  assert.match(await mac.told('update_hand_work'), /changed rules\/rules\.yaml by hand\. That waits/);
  const [aside] = asidesIn(mac.root);
  assert.equal(
    readFileSync(join(asideOf(mac.root, aside?.id ?? ''), 'home', 'rules', 'rules.yaml'), 'utf8'),
    mine,
  );
});

test('R-542: what the owner changed by hand in home/ before and after an update waits for them after the way back', async (t) => {
  const mac = new UpdateMac(t, await Shelf.open(t));
  mac.builds.set('2.0.0', await newerSchema(t, '2.0.0'));
  const [soul, note] = ['bots/primary/SOUL.md', 'bots/primary/notes/by-hand.md'];
  const path = (name: string): string => join(mac.root, 'home', name);
  await mac.up();
  await mac.pair();
  const { entry } = mac.shelf.put('2.0.0');
  await mac.offered('2.0.0');
  // The bots are made a little after the start, or when somebody asks for them.
  await mac.phone.call('GET', `/home/file?path=${encodeURIComponent(soul)}`);
  const before = readFileSync(path(soul), 'utf8');
  writeFileSync(path(soul), `${before}\nA line of the owner.\n`);
  await mac.sign(entry);
  await mac.takes();
  await mac.up();
  await mac.rests('trial');
  mkdirSync(dirname(path(note)), { recursive: true });
  writeFileSync(path(note), 'A note that nobody has looked at.\n');
  assert.equal((await goesBack(mac)).state?.state, 'went_back');

  const open = async (): Promise<{ target: string; diff: string }[]> => {
    const page = (await mac.phone.call('GET', '/proposals?state=open')) as unknown as {
      proposals: { target: string; diff: string }[];
    };
    return page.proposals.sort((a, b) => (a.target < b.target ? -1 : 1));
  };
  const [one, two, ...others] = await open();
  assert.deepEqual([one?.target, two?.target, others], [soul, note, []]);
  assert.match(one?.diff ?? '', /^\+A line of the owner\.$/m);
  assert.match(two?.diff ?? '', /^\+A note that nobody has looked at\.$/m);
  assert.equal(readFileSync(path(soul), 'utf8'), before, 'nothing is in force without a yes');
  const told = await mac.told('update_hand_work');
  // Its bot works in both spaces and the new note says of neither that it is its own, so no chat has its name.
  assert.match(
    told,
    /You had changed bots\/primary\/SOUL\.md and something whose name does not belong in this chat/,
  );
  // They are asked for once, and a later look or a new start does not lose them.
  await mac.down();
  await mac.up();
  assert.equal((await open()).length, 2);
});

test('R-542: a folder in home/ that nobody may open holds up no way back, and the owner hears of it', async (t) => {
  const mac = new UpdateMac(t, await Shelf.open(t));
  mac.builds.set('2.0.0', await newerSchema(t, '2.0.0'));
  const closed = join('home', 'bots', 'primary', 'closed');
  await mac.up();
  await mac.pair();
  const { entry } = mac.shelf.put('2.0.0');
  await mac.offered('2.0.0');
  await mac.sign(entry);
  await mac.takes();
  await mac.up();
  await mac.rests('trial');
  await mac.phone.call('GET', `/home/file?path=${encodeURIComponent('bots/primary/SOUL.md')}`);
  mkdirSync(join(mac.root, closed));
  chmodSync(join(mac.root, closed), 0o000);
  onEnd(t, () => {
    for (const root of [mac.root, ...asidesIn(mac.root).map(({ id }) => asideOf(mac.root, id))])
      if (existsSync(join(root, closed))) chmodSync(join(root, closed), 0o700);
  });
  assert.equal((await goesBack(mac)).state?.state, 'went_back');
  assert.match(await mac.told('update_hand_work'), /cannot be used, so it lies aside/);
});
