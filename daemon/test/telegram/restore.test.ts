import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { digestsOf, shrink } from '../../src/connectors/telegram/bot/store.ts';
import { dataDir } from '../../src/store/datadir.ts';
import {
  KIM,
  LEE,
  connectTelegram,
  hears,
  idOf,
  quiet,
  telegramDesk,
  texts,
} from '../support/fake-telegram/desk.ts';
import { newMac } from '../support/new-mac.ts';
import { tempRoot } from '../support/temp-store.ts';
import { onNewMac, rested } from '../support/used-daemon.ts';

test('tg.restore_evicted: only the messages named by the service go from the earlier set', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const x = await telegramDesk(t, { backup: { root: disk, key: JSON.stringify(key) } });
  const { d, api } = x;
  const link = await connectTelegram(x);
  const other = await connectTelegram(x, 'personal', KIM);
  const { bot, connection } = link;
  const gone = await hears(x, link, LEE, 'Marigold.');
  const stays = await hears(x, link, LEE, 'Lavender.');
  api.write(bot, { connection, chat: KIM, id: gone, text: 'Another chat.' });
  await quiet(x, bot);
  api.write(other.bot, { connection: other.connection, chat: LEE, id: gone, text: 'Another account.' });
  await quiet(x, other.bot);
  const kept = ['Lavender.', 'Another chat.', 'Another account.'];
  assert.deepEqual(texts(d), ['Marigold.', ...kept]);

  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set = ''] = (await rested(d)).sets.map((s) => s.name);
  assert.notEqual(set, '');
  const backups = d.host.port('backupService');
  await backups.idle();
  d.store.tx((tx) => shrink(tx, d.host.clock.now(), 0));
  assert.deepEqual(texts(d), []);
  api.delete(bot, 'con-other', LEE, stays);
  api.delete(bot, connection, LEE, gone);
  await quiet(x, bot);
  await backups.idle();
  await d.stop();

  const restored = await onNewMac(t, newMac(t, { disk, key, set }), []);
  assert.deepEqual(texts(restored), kept);
  const search = 'SELECT rowid FROM telegram_messages_fts WHERE telegram_messages_fts MATCH ?';
  assert.deepEqual(restored.rows(search, 'marigold'), []);
  assert.equal(restored.rows(search, 'lavender').length, 1);
});

test('tg.restore_mixed: a replay after upgrade completes the old deletion exactly once', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const x = await telegramDesk(t, { backup: { root: disk, key: JSON.stringify(key) } });
  const { d, api } = x;
  const link = await connectTelegram(x);
  const first = await hears(x, link, LEE, 'One.');
  const second = await hears(x, link, LEE, 'Two.');
  await hears(x, link, LEE, 'Three.');
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set = ''] = (await rested(d)).sets.map((s) => s.name);
  assert.notEqual(set, '');
  const backups = d.host.port('backupService');
  await backups.idle();

  // The earlier app had already evicted One. It recorded only Two before its cursor was saved.
  const update = api.delete(link.bot, link.connection, LEE, first, second);
  const id = `tgd:${link.id}:${update}`;
  const ledger = d.host.port('revocationLedger');
  const record = (...ids: number[]): void =>
    d.store.tx((tx) => {
      const digests = digestsOf(tx, link.id, idOf(LEE), ids.map(String));
      ledger.serviceDeleted(tx, { id, account: link.id, digests });
    });
  record(second);
  await quiet(x, link.bot);
  const lines = (): string => readFileSync(join(dataDir(d.root).root, 'ledger', 'revocations.jsonl'), 'utf8');
  const before = lines();
  record(second, first, second);
  assert.equal(lines(), before);
  await backups.idle();
  await d.stop();
  const restored = await onNewMac(t, newMac(t, { disk, key, set }), []);
  assert.deepEqual(texts(restored), ['Three.']);
});
