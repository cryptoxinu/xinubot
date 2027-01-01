import assert from 'node:assert/strict';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type BackupLab, backupLab, flip, nights, storedAt } from '../support/backup-lab.ts';
import { DAY, jobsOf } from '../support/jobs-lab.ts';

// What goes bad at the destination. What goes bad on this Mac is in `damage.test.ts`: in one file they take too long.

const damagedIn = (lab: BackupLab): number[] => lab.runner.sets().map((s) => s.damaged);

test('blob.damaged_there: whoever finds it marks every set, and the next run makes all of them whole again', async (t) => {
  for (const [what, spoil] of [
    ['a changed byte', (path: string) => flip(path, -100)],
    ['a file that is gone', (path: string) => rmSync(path)],
  ] as const) {
    const lab = await backupLab(t);
    lab.configured();
    const picture = await lab.say('a picture', 3000);
    await nights(lab);
    const sets = lab.sets();
    spoil(await storedAt(lab, picture));
    for (const s of sets) await assert.rejects(lab.open(s), what);

    const tried = await lab.readBack();
    assert.equal(tried.bad.length, 1, what);
    assert.deepEqual(
      damagedIn(lab),
      sets.map(() => 1),
    );
    assert.equal(lab.runner.newestGood(), null);
    // Known also to the next process.
    lab.restart();
    assert.deepEqual(
      damagedIn(lab),
      sets.map(() => 1),
    );

    await lab.runner.run('nightly');
    assert.deepEqual([...new Set(damagedIn(lab))], [0], what);
    assert.ok(lab.sets().length === sets.length + 1);
    for (const s of lab.sets()) await lab.open(s);
    assert.equal(readdirSync(join(lab.to.root, 'blobs')).length, 7, 'the damaged file is gone');
    assert.deepEqual((await lab.readBack()).bad, []);
  }
});

test('blob.damaged_there: an index made again from the manifests does not trust the damaged file for long', async (t) => {
  const lab = await backupLab(t);
  const picture = await lab.say('a picture', 3000);
  await nights(lab, 3);
  flip(await storedAt(lab, picture), -100);
  await lab.readBack();
  rmSync(join(lab.dir.root, 'backup-index.json'));
  lab.restart();
  await lab.runner.run('nightly');
  await lab.readBack();
  await lab.runner.run('nightly');
  for (const s of lab.sets()) await lab.open(s);
});

test('blob.damaged_there: what is gone here too stays marked in the old sets, and the new ones are whole', async (t) => {
  const lab = await backupLab(t);
  const picture = await lab.say('a picture', 3000);
  const { b } = jobsOf(lab);
  lab.configured();
  await nights(lab, 3);
  flip(await storedAt(lab, picture), -100);
  await lab.readBack();
  lab.store.tx((tx) => lab.blobs.dropRef(tx, String(picture)));
  await lab.say('later');
  await b.run('nightly');
  assert.deepEqual(damagedIn(lab), [1, 1, 1, 0]);
  assert.equal(b.status().state, 'ok');
  assert.deepEqual(
    b.status().sets.map((s) => s.damaged),
    [1, 1, 1, undefined],
  );
});

test('restore_test.rotation: each file is read again within 90 days, and one missed week changes nothing', async (t) => {
  const lab = await backupLab(t);
  await lab.many(300);
  await lab.runner.run('nightly');
  const last = new Map<string, number>();
  let most = 0;
  for (let week = 0; week < 26; week++) {
    await lab.clock.advance(7 * DAY);
    if (week === 5) continue;
    const { opened } = await lab.readBack('light');
    for (const b of opened) last.set(b, lab.clock.now());
    if (last.size === 300) most = Math.max(most, lab.clock.now() - Math.min(...last.values()));
    assert.ok(opened.length <= 28, `${opened.length} in one week`);
  }
  assert.equal(last.size, 300);
  assert.ok(most <= 90 * DAY, `${most / DAY} days`);
});
