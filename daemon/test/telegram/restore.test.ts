import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { shrink } from '../../src/connectors/telegram/bot/store.ts';
import {
  KIM,
  LEE,
  connectTelegram,
  hears,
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
