import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { RestoreFiles } from '../../src/restore/journal.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { makeSnapshot } from '../../src/update/snapshot.ts';
import { openSet } from '../support/backup-lab.ts';
import { ownerRoot } from '../support/folders.ts';
import { until } from '../support/model-lab.ts';
import { newMac } from '../support/new-mac.ts';
import { onOneDisk, openFolder } from '../support/open-folder.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { tempRoot } from '../support/temp-store.ts';
import { pairAgain, rested, resume, resumeUnread, says } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const noticesOf = (d: WholeDaemon, code: string) =>
  d
    .rows(
      "SELECT id, body FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ? ORDER BY id",
      code,
    )
    .map((r) => ({
      id: String(r['id']),
      ...(JSON.parse(String(r['body'])) as { text: string; actions: string[] }),
    }));
const press = (d: WholeDaemon, id: string): Promise<JsonObject> =>
  d.phone.change('POST', `/cards/${id}/answer`, { answer: { action: 'undo' } });
/** The bot writes the file at `path` anew, in the place of `old`. */
const writes = (path: string, old: Buffer): Turn => {
  const args = { op: 'write', path, content: `new: ${path.length}\n`, expectedSha256: sha256(old) };
  return { events: [{ tool_call: { name: 'files_write', args } }, { stop: 'tool_calls' }] };
};

test('restore.no_undo: no notice offers Undo after a restore, a file changed since stays, and no set holds a version', async (t) => {
  const folder = join(ownerRoot(t), 'papers');
  mkdirSync(folder);
  const [plan, list] = [join(folder, 'plan.md'), join(folder, 'list.md')];
  const old = Buffer.from('a canary: how it was before\n');
  for (const path of [plan, list]) writeFileSync(path, old);
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const was = await wholeDaemon(t, [writes(list, old), says('Done.'), writes(plan, old), says('Done.')], {
    ...{ swap: onOneDisk, backup: { root: disk, key: JSON.stringify(key) } },
  });
  assert.equal(await was.host.need('core-tools'), 'ready');
  await openFolder(was, folder);

  // One change that the owner wants back, which waits because its file is away, and one that could go back.
  assert.equal(await was.ask(await was.thread(), 'Bring my list up to date.'), 'succeeded');
  renameSync(list, join(folder, 'elsewhere.md'));
  await press(was, noticesOf(was, 'files_changed')[0]?.id ?? '');
  await until('the owner is told that it waits', () => noticesOf(was, 'files_put_back').length > 0);
  assert.match(noticesOf(was, 'files_put_back')[0]?.text ?? '', /tries again by itself/);
  assert.equal(await was.ask(await was.thread(), 'Bring my plan up to date.'), 'succeeded');
  assert.ok(noticesOf(was, 'files_changed')[1]?.actions.includes('undo'));

  await was.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set = ''] = (await rested(was)).sets.map((s) => s.name);
  await was.host.port('backupService').idle();
  await was.stop();
  const { manifest } = await openSet(t, disk, key, set);
  assert.ok(!manifest.blobs.some((b) => b.plain === sha256(old)), 'the version before is in no set');

  writeFileSync(plan, 'the owner went on\n');
  const newList = readFileSync(join(folder, 'elsewhere.md'), 'utf8');
  renameSync(join(folder, 'elsewhere.md'), list);
  const mac = newMac(t, { disk, key, set });
  const d = await wholeDaemon(t, [], {
    ...{ swap: onOneDisk, backup: { root: disk, key: JSON.stringify(key) } },
    again: { root: mac.root, secrets: mac.secrets },
  });
  d.phone.sign = was.phone.sign;
  Object.assign(d, { phone: await pairAgain(d, was.phone) });
  await resume(d.phone);
  assert.equal(await d.host.need('core-tools'), 'ready');
  await openFolder(d, folder);
  await d.host.port('fileParts').kept.resume();

  const all = [...noticesOf(d, 'files_changed'), ...noticesOf(d, 'files_put_back')];
  assert.equal(all.length, 3);
  for (const n of all) {
    assert.deepEqual(n.actions, ['ack'], n.text);
    assert.doesNotMatch(n.text, /Undo|tries again/);
  }
  const [, changed] = all;
  assert.match(changed?.text ?? '', /^Changed Papers\/plan\.md\. Xinu Bot was put back from a backup since/);
  await assert.rejects(press(d, changed?.id ?? ''));
  assert.deepEqual(d.rows('SELECT id FROM kept_files'), []);
  assert.deepEqual(
    [readFileSync(plan, 'utf8'), readFileSync(list, 'utf8')],
    ['the owner went on\n', newList],
  );
});

test('rollback.undo_stays: after the way back of an update "Undo" still brings a file back, and leaves one that the owner has changed', async (t) => {
  const folder = join(ownerRoot(t), 'papers');
  mkdirSync(folder);
  const [plan, list] = [join(folder, 'plan.md'), join(folder, 'list.md')];
  const old = Buffer.from('how it was before\n');
  for (const path of [plan, list]) writeFileSync(path, old);
  const was = await wholeDaemon(t, [writes(plan, old), says('Done.'), writes(list, old), says('Done.')], {
    swap: onOneDisk,
  });
  assert.equal(await was.host.need('core-tools'), 'ready');
  await openFolder(was, folder);
  for (const words of ['Bring my plan up to date.', 'And my list.'])
    assert.equal(await was.ask(await was.thread(), words), 'succeeded');

  await makeSnapshot({
    ...{ root: was.root, blobs: dataDir(was.root).blobs, store: was.store, now: Date.now() },
    ...{ version: '1.0.0', history: (commit) => was.host.port('homeRepo').exportAt(commit) },
  });
  await was.stop();
  writeFileSync(list, 'the owner went on\n');
  const back = { v: 1, kind: 'rollback', set: 'before 2.0.0', minEpoch: 2, startedAt: 5 } as const;
  new RestoreFiles(was.root).write({ ...back, step: 'begun', accounts: [] });
  const d = await wholeDaemon(t, [], {
    ...{ swap: onOneDisk, again: { root: was.root, secrets: Object.fromEntries(was.mac.secrets) } },
  });
  const { sign, approve, id, daemonPub } = was.phone;
  Object.assign(d.phone, { sign, approve, id, daemonPub });
  await d.phone.snapshot();
  await resumeUnread(d.phone);
  assert.equal(await d.host.need('core-tools'), 'ready');
  await openFolder(d, folder);

  const notices = noticesOf(d, 'files_changed');
  assert.equal(notices.length, 2);
  for (const n of notices) {
    assert.ok(n.actions.includes('undo'), n.text);
    await press(d, n.id);
  }
  await until('both have an answer', () => noticesOf(d, 'files_put_back').length === 2);
  assert.deepEqual(
    [readFileSync(plan, 'utf8'), readFileSync(list, 'utf8')],
    [String(old), 'the owner went on\n'],
  );
});
