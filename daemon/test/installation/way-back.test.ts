import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { readyIn } from '../../src/installation/ready.ts';
import { asideOf, asidesIn } from '../../src/update/aside.ts';
import { UpdateFiles } from '../../src/update/journal.ts';
import { snapshotNote } from '../../src/update/snapshot.ts';
import { signs } from '../support/hosted.ts';
import { until } from '../support/model-lab.ts';
import { hostedOffer } from '../support/updating.ts';
import { tempRoot } from '../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const HOST = 'Robin';
const NEXT = '9.9.9';
const HOUR = 60 * 60_000;
const answer = { events: [{ text: 'It is noted.' }, { stop: 'end' as const }] };
const said = (d: WholeDaemon, text: string): number =>
  Number(
    d.rows("SELECT count(*) AS n FROM messages WHERE role = 'owner' AND blocks LIKE ?", `%${text}%`)[0]?.[
      'n'
    ],
  );
const paused = (d: WholeDaemon): unknown =>
  d.rows("SELECT value FROM meta WHERE key = 'paused'")[0]?.['value'];

/** A hosted bot whose person has agreed to the next build, and then went on with this one for a while. */
async function agreed(t: TestContext) {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const bundle = await deriveBundle(randomBytes(32));
  const backup = { root: disk, key: JSON.stringify(bundle) };
  const { options, offer, release } = await hostedOffer(t);
  const d = await wholeDaemon(t, [answer, answer], { ...options, hosted: { operatorName: HOST }, backup });
  const thread = await d.thread();
  await d.ask(thread, 'this came before');
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: bundle.fingerprint });
  await until('the first set', () => d.host.port('backupService').state() === 'ok', 120_000);
  await offer(d);
  await d.phone.change('POST', '/installation/ready', { authority: signs(d.phone, release) });
  await until('it is ready', () => d.host.store.readTx((r) => readyIn(r)?.state) === 'ready', 120_000);
  await d.ask(thread, 'this came after');
  const { root } = d;
  /** The next start of the build of before. `at`: when the operator went back to it. */
  const starts = (at: number): Promise<WholeDaemon> =>
    wholeDaemon(t, [], {
      again: { root, secrets: Object.fromEntries(d.mac.secrets) },
      ...{ hosted: { operatorName: HOST, back: { from: NEXT, at } }, backup },
    });
  return { d, root, starts };
}

test('ready.snapshot: what the way back needs is there once a build is ready, and stays for its week', async (t) => {
  const { d, root } = await agreed(t);
  const note = snapshotNote(root);
  assert.equal(note?.version, '0.0.0');
  d.host.port('updates').tidy();
  assert.equal(snapshotNote(root)?.at, note?.at, 'the hourly turn leaves it');
  d.later(7 * 24 * HOUR + HOUR);
  d.host.port('updates').tidy();
  assert.equal(snapshotNote(root), null);
});

test('place.back: a build that the operator went back to puts its own data back, once, and waits for its person', async (t) => {
  const { d, root, starts } = await agreed(t);
  await d.stop();
  const db = new DatabaseSync(join(root, 'xinu.db'));
  // The next build has changed the schema.
  db.exec("INSERT INTO meta (key, value, created_at) VALUES ('migration:9999', 'of the next build', 0)");
  db.close();

  const at = Date.now();
  const back = await starts(at);
  assert.deepEqual([said(back, 'this came before'), said(back, 'this came after')], [1, 0]);
  await until('the way back has ended', () => new UpdateFiles(root).back() === null);
  assert.equal(paused(back), '1');
  const [aside] = asidesIn(root);
  assert.equal(aside?.from, NEXT);
  assert.ok(existsSync(asideOf(root, aside.id)), 'what came after lies aside');
  assert.equal(snapshotNote(root), null);
  back.host.store.tx((x) => x.prepare("UPDATE meta SET value = '0' WHERE key = 'paused'").run([]));
  await back.stop();

  const next = await starts(at);
  await next.host.settled(['update']);
  assert.equal(paused(next), '0', 'the same word of the operator counts once');
});

test('place.back: without another schema nothing is lost, and it waits all the same', async (t) => {
  const { d, root, starts } = await agreed(t);
  await d.stop();
  const back = await starts(Date.now());
  assert.deepEqual([said(back, 'this came before'), said(back, 'this came after')], [1, 1]);
  await until('the way back has ended', () => new UpdateFiles(root).back() === null);
  assert.equal(paused(back), '1');
  assert.deepEqual(asidesIn(root), []);
  assert.equal(
    back.store.readTx((r) => readyIn(r)),
    null,
    'the operator cannot place it again on the old word',
  );
});

test('place.back: an earlier way back says nothing of a build that was agreed to since', async (t) => {
  const { d, root, starts } = await agreed(t);
  await d.stop();
  const before = snapshotNote(root);
  const again = await starts((before?.at ?? 0) - 1);
  await again.host.settled(['update']);
  assert.equal(paused(again), '0');
  assert.deepEqual(snapshotNote(root), before, 'the copy for the next build stays');
});
