import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { calls } from '../documents/support/talk.ts';
import { until } from '../support/model-lab.ts';
import { newMac } from '../support/new-mac.ts';
import { tempRoot } from '../support/temp-store.ts';
import { onNewMac, pairAgain, rested, resume, says } from '../support/used-daemon.ts';
import { trackerDay } from './support/day.ts';

test('daemon.aims: after restore, Undo brings back the first message and its purge takes the aim', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const setAim = calls('tracker', {
    ...{ op: 'aim', collection: 'books', counts: 'entries', goal: 20, words: { number: '20' } },
  });
  const edit = calls('tracker', { op: 'aim', aim: 1, goal: 30, words: { number: '30' } });
  const old = await trackerDay(t, [setAim, says('Good.'), edit, says('Good.')], {
    backup: { root: disk, key: JSON.stringify(key) },
  });
  old.tracker('books', 'fields: [{ name: title, type: text }]\nkey: [title]\nwriters: [primary]\n');
  assert.equal(await old.ask(await old.thread(), 'Read 20 books'), 'succeeded');
  const first = old.rows('SELECT said FROM aims')[0]?.['said'];
  assert.equal(typeof first, 'string');
  assert.equal(await old.ask(await old.thread(), 'Make that 30 books'), 'succeeded');
  const card = old.notice('aim_set').id;
  assert.notEqual(old.rows('SELECT said FROM aims')[0]?.['said'], first);
  await old.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const set = (await rested(old)).sets[0]?.name;
  assert.ok(set);
  await old.host.port('backupService').idle();
  await old.stop();

  const d = await onNewMac(t, newMac(t, { disk, key, set }), []);
  const phone = await pairAgain(d, old.phone);
  await resume(phone);
  await d.host.need('trackers');
  await phone.change('POST', `/cards/${card}/answer`, { answer: { action: 'undo' } });
  const restored = d.rows("SELECT said, what ->> '$.goal.n' AS goal FROM aims");
  const refs = [String(first)];
  const authority = phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  const { tombstoneId } = await phone.change('POST', '/memory/purge', { refs, authority, keepOldSets: true });
  const done = "SELECT 1 FROM memory_audit WHERE op = 'purge_done' AND target = ?";
  assert.ok(typeof tombstoneId === 'string');
  await until('the first message is gone', () => d.rows(done, tombstoneId).length === 1);
  assert.deepEqual(d.rows('SELECT n FROM aims'), []);
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE body ->> 'code' = 'aim_set'"), []);
  assert.deepEqual(
    restored.map((row) => [row['said'], row['goal']]),
    [[first, 20]],
  );
});
