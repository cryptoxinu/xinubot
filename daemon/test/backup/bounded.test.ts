import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { trouble } from '../../src/backup/destination.ts';
import { unfinishedSets } from '../../src/backup/known.ts';
import { UNFINISHED_MAX } from '../../src/backup/service.ts';
import { type BackupLab, backupLab } from '../support/backup-lab.ts';
import { DAY, type Jobs, jobsOf } from '../support/jobs-lab.ts';

interface Bench {
  lab: BackupLab;
  j: Jobs;
  /** The full sets that were begun, counted by their databases. */
  begun: () => number;
  folders: () => string[];
}
/** So many good nights, the newest a day old, and from then on one old manifest that the disk does not give. */
async function refused(t: TestContext, nights: number): Promise<Bench> {
  const lab = await backupLab(t);
  lab.configured();
  const j = jobsOf(lab);
  for (let n = 0; n < nights; n++) {
    await lab.say(`night ${n}`, 500);
    await lab.runner.run('nightly');
    await lab.clock.advance(DAY);
  }
  const victim = `sets/${lab.sets().at(-3)}/manifest.age`;
  lab.to.beforeGet = (name) => {
    if (name === victim) throw trouble('destination_unreadable');
  };
  const before = lab.to.calls.length;
  return {
    ...{ lab, j },
    begun: () => lab.to.calls.slice(before).filter((c) => /^put .*db\.age$/.test(c)).length,
    folders: () => readdirSync(join(lab.to.root, 'sets')),
  };
}
const hours = async (j: Jobs, count: number): Promise<void> => {
  for (let h = 0; h < count; h++) await j.hour();
};

test('tries.bounded: one manifest that the disk refuses costs one set a day, and no more than three that are unfinished', async (t) => {
  const { lab, j, begun, folders } = await refused(t, 16);
  const start = folders().length;
  for (let day = 1; day <= 5; day++) {
    await lab.say(`later ${day}`, 500);
    await hours(j, 24);
    assert.ok(begun() <= day + 1, `day ${day}: ${begun()} sets were begun`);
    assert.ok(folders().length <= start + UNFINISHED_MAX, `day ${day}: ${folders().length} sets`);
    assert.equal(j.b.state(), 'failed');
  }
  for (const set of lab.sets().slice(-2)) await lab.open(set);
  // It can be read again: the clearing is made up for, and no set is needed for it.
  lab.to.beforeGet = null;
  const were = begun();
  await hours(j, 9);
  assert.equal(j.b.state(), 'ok');
  assert.ok(begun() <= were + 1);
  assert.deepEqual(lab.store.readTx(unfinishedSets), []);
  assert.ok(folders().length <= start + 1, 'a week more than before');
  for (const set of lab.sets()) await lab.open(set);
});

test('tries.bounded: on a small disk the clearing comes before "full", and backups go on by themselves', async (t) => {
  const { lab, j, folders } = await refused(t, 16);
  const room = folders().length + 1;
  lab.to.before = (name) => {
    const set = name.split('/')[1] ?? '';
    if (name.startsWith('sets/') && !folders().includes(set) && folders().length >= room)
      throw trouble('destination_full');
  };
  const good = j.b.status().lastGoodAt ?? 0;
  for (let day = 1; day <= 9; day++) {
    await lab.say(`later ${day}`, 500);
    await hours(j, 24);
    assert.ok(folders().length <= room);
  }
  // After six days the one file counts as damaged, and nobody has to help.
  assert.equal(j.b.state(), 'ok');
  assert.ok((j.b.status().lastGoodAt ?? 0) > good + 6 * DAY);
  lab.to.beforeGet = null;
  await hours(j, 30);
  assert.equal(j.b.state(), 'ok');
  for (const set of lab.sets().slice(-3)) await lab.open(set);
});

test('tries.bounded: a disk that says it is full is cleared first, and then asked again', async (t) => {
  const { lab, j, folders } = await refused(t, 16);
  lab.to.beforeGet = null;
  const before = folders().length;
  const stat = lab.to.stat.bind(lab.to);
  // Room for a new set only when an older one has gone.
  lab.to.stat = async () => ({ ...(await stat()), freeBytes: folders().length >= before ? 1024 : 1e9 });
  await lab.say('one more', 500);
  await j.hour();
  assert.equal(j.b.state(), 'ok');
  assert.equal(folders().length, before);
  // Nothing may go any more, and it is still full: said as it is, and nothing is lost by it.
  lab.to.stat = async () => ({ ...(await stat()), freeBytes: 1024 });
  const sets = lab.sets();
  await lab.clock.advance(DAY);
  await j.hour();
  assert.equal(j.b.state(), 'destination_full');
  assert.deepEqual(lab.sets().slice(-13), sets.slice(-13));
});

test('tries.bounded: what fails is tried less often, up to every eighth hour, and at once when the disk comes back', async (t) => {
  const lab = await backupLab(t);
  lab.configured();
  const j = jobsOf(lab);
  await lab.runner.run('nightly');
  await lab.clock.advance(DAY);
  let puts = 0;
  lab.to.before = (name) => {
    if (!name.endsWith('db.age')) return;
    puts += 1;
    throw trouble('destination_unreadable');
  };
  const tried: number[] = [];
  for (let h = 1; h <= 48; h++) {
    const before = puts;
    await j.hour();
    if (puts > before) tried.push(h);
  }
  assert.deepEqual(tried, [1, 2, 4, 8, 16, 24, 32, 40, 48]);
  lab.to.present = false;
  await j.hour();
  lab.to.present = true;
  lab.to.before = null;
  await j.hour();
  assert.equal(j.b.state(), 'ok');
});

test('tries.bounded: a disk that takes files and gives none back is not filled, and goes on once it does', async (t) => {
  const lab = await backupLab(t);
  lab.configured();
  const j = jobsOf(lab);
  await lab.runner.run('nightly');
  await lab.clock.advance(DAY);
  const remove = lab.to.remove.bind(lab.to);
  lab.to.before = (name) => {
    if (name.endsWith('manifest.age')) throw trouble('destination_unreadable');
  };
  lab.to.remove = () => Promise.reject(trouble('destination_unreadable'));
  const folders = (): number => readdirSync(join(lab.to.root, 'sets')).length;
  for (let day = 0; day < 5; day++) {
    await lab.say(`day ${day}`);
    for (let h = 0; h < 24; h++) await j.hour();
    assert.ok(folders() <= 1 + UNFINISHED_MAX, `${folders()} on day ${day}`);
  }
  lab.to.before = null;
  lab.to.remove = remove;
  for (let h = 0; h < 9; h++) await j.hour();
  assert.equal(j.b.state(), 'ok');
  assert.equal(folders(), lab.sets().length);
  for (const set of lab.sets()) await lab.open(set);
});
