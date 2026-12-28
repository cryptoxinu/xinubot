import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type UpdateJournal } from '../../src/update/journal.ts';
import { until } from '../support/scripted-client.ts';
import { leavesTryOut } from '../support/try-used.ts';
import { Shelf, UpdateMac, newerSchema } from '../support/update-lab.ts';

const file = (mac: UpdateMac, name: string): UpdateJournal & { newSchema?: boolean } =>
  JSON.parse(readFileSync(join(mac.root, 'update', `${name}.json`), 'utf8')) as UpdateJournal;

/** Ends as one does that falls. */
async function falls(mac: UpdateMac): Promise<void> {
  mac.daemon.child.kill('SIGKILL');
  await mac.daemon.ended;
}

test('R-542: while the build before waits, the newer one is tried again by a tap, and nothing is lost', async (t) => {
  const mac = new UpdateMac(t, await Shelf.open(t));
  mac.builds.set('2.0.0', await newerSchema(t, '2.0.0'));
  await mac.up();
  await mac.pair();
  const { entry } = mac.shelf.put('2.0.0');
  await mac.offered('2.0.0');
  await mac.sign(entry);
  await mac.hostGoesOn();
  await mac.rests('good');
  await mac.settled();
  // By this Xinu Host knows that the way back is the dear one.
  assert.equal(file(mac, 'kept').newSchema, true);
  const said = await mac.write('after the update');
  await assert.rejects(mac.phone.change('POST', '/update/again', {}), { code: 'not_found' });
  await mac.down();

  // It fell for a reason that is over. A copy that was made for a try-out cannot be deleted by anybody now (R-569).
  const isGone = leavesTryOut(mac.root);
  await mac.returns();
  const waits = await mac.status();
  await until(isGone, 'the end of the copy');
  assert.deepEqual([waits.state?.state, waits.again], ['waits_for_owner', '2.0.0']);
  mac.refuses = { again: 'no_login_item' };
  await mac.phone.change('POST', '/update/again', {});
  await mac.rests('waits_for_owner');
  mac.refuses = {};
  await mac.phone.change('POST', '/update/again', {});
  await mac.takes();
  await mac.up();
  assert.equal(await mac.row(), 'ok');
  mac.good();
  const now = await mac.status();
  assert.deepEqual([now.current.version, now.again], ['2.0.0', undefined]);
  await mac.down();
  assert.deepEqual(mac.rows(`SELECT id FROM messages WHERE id = '${said}'`), [said]);
  assert.ok(!existsSync(join(mac.root, 'update', 'listener')), 'the copy of the one that waited is gone');
});

test('R-542: only a start that falls counts, and the count begins anew once the build has worked or is the rescue', async (t) => {
  const mac = new UpdateMac(t, await Shelf.open(t));
  mac.builds.set('1.1.0', { version: '1.1.0', args: ['--trial', '1500'] });
  await mac.up();
  await mac.pair();
  const { entry } = mac.shelf.put('1.1.0');
  await mac.offered('1.1.0');
  await mac.sign(entry);
  await mac.takes();
  await mac.up();
  await mac.rests('trial');
  await mac.phone.change('POST', '/pause', {});
  const starts = (): number | undefined => file(mac, 'journal').starts;
  assert.equal(starts(), 1);
  await mac.down();
  assert.equal(starts(), 0, 'an orderly end is no fall');
  await mac.up();
  await falls(mac);
  assert.equal(starts(), 1);

  // It fell more often than it may, and then nothing else runs either: what fell before says nothing any more.
  const tooOften = (): void => {
    writeFileSync(
      join(mac.root, 'update', 'journal.json'),
      JSON.stringify({ ...file(mac, 'journal'), starts: 7 }),
    );
  };
  tooOften();
  await mac.up();
  await mac.rowIs('failed');
  await falls(mac);
  tooOften();
  mac.seen = { ...mac.seen, state: 'rescue' };
  await mac.up();
  await mac.rowIs('trial');
  assert.equal(starts(), 0);
  await mac.phone.change('POST', '/resume', {
    authority: mac.phone.own({ kind: 'resume' }) as never,
  });
  await mac.rowIs('ok');
  assert.equal(starts(), 0, 'it has worked for its time');
});

test('R-542: a build that somebody installs by hand in the trial leaves no copy behind, and the notice says what is true', async (t) => {
  const mac = new UpdateMac(t, await Shelf.open(t));
  mac.builds.set('1.1.0', { version: '1.1.0', args: ['--trial', '60000'] });
  await mac.up();
  await mac.pair();
  const { entry } = mac.shelf.put('1.1.0');
  await mac.offered('1.1.0');
  await mac.sign(entry);
  await mac.takes();
  await mac.up();
  await mac.rests('trial');
  await mac.down();
  mac.byHand({ version: '1.3.0' });
  await mac.up();
  const s = await mac.rests('refused');
  assert.equal(s.state?.reason, 'by_hand');
  await mac.settled();
  await mac.down();
  assert.deepEqual(mac.left(), []);
  const told = mac.notice('update_refused');
  assert.match(told, /installed another build at the Mac/);
  assert.doesNotMatch(told, /Nothing was changed|was not installed/);
});
