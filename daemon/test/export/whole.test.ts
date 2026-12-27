import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { ExportPreview, ExportState, Json, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { deriveBundle, writeKey } from '../../src/backup/recovery-key.ts';
import { openExport } from '../../src/export/open.ts';
import { everythingIn, filesIn, leftOutOf, newExportKey } from '../support/export-lab.ts';
import { until } from '../support/model-lab.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { tempRoot, typed } from '../support/temp-store.ts';
import { rested, says } from '../support/used-daemon.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

/** What the whole daemon has for its provider. */
const KEY_OF_THE_TEST = 'a-key-of-the-test';

test('export.drill: an upgraded recovery key is available without another backup', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const legacy = JSON.stringify({ ...key, exportPub: undefined });
  const d = await wholeDaemon(t, [], { spaces: ['personal'], backup: { root: disk, key: legacy } });
  const preview = async () =>
    (await d.phone.call('GET', '/exports/preview?space=personal')) as unknown as ExportPreview;
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  await d.host.port('backupService').idle();
  assert.equal((await preview()).recovery, undefined);

  // Xinu Host has checked the recovery key against the vault and saved the upgraded bundle.
  d.mac.secrets.set('backup.key', JSON.stringify(key));
  await d.mac.call('daemon.backup_look', {});
  assert.ok(key.exportPub);
  assert.equal((await preview()).recovery, key.exportPub);

  // The owner chose a different key in the meantime. It cannot stand for the configured one.
  d.mac.secrets.set('backup.key', JSON.stringify(await deriveBundle(randomBytes(32))));
  await assert.rejects(d.mac.call('daemon.backup_look', {}));
  assert.equal((await preview()).recovery, key.exportPub);
});

test('export.contents: the owner takes one space along, through the routes, and opens it without a daemon', async (t) => {
  const outside = dirname(tempRoot(t));
  const disk = join(outside, 'disk');
  mkdirSync(disk);
  const paper = randomBytes(32);
  const key = await deriveBundle(paper);
  const d = await wholeDaemon(
    t,
    Array.from({ length: 6 }, (_, n) => says(`IN-ANSWER-${n}`)),
    { spaces: ['personal', 'work'], backup: { root: disk, key: JSON.stringify(key) } },
  );
  const { phone } = d;
  const threadIn = async (space: string): Promise<string> => {
    const { thread } = await phone.change('POST', '/threads', { bot: 'primary', space });
    return (thread as { id: string }).id;
  };
  const say = async (thread: string, text: string, file?: [name: string, bytes: Buffer]): Promise<void> => {
    const blocks: unknown[] = [...typed(text)];
    if (file !== undefined) {
      const [name, bytes] = file;
      await phone.raw('POST', '/blobs', new Uint8Array(bytes), { headers: { 'content-type': 'text/plain' } });
      const about = { type: 'attachment', blob: sha256Hex(bytes), name, mediaType: 'text/plain' };
      blocks.push({ ...about, size: bytes.length, inputKind: 'attached' });
    }
    const { runId } = await phone.change('POST', `/threads/${thread}/messages`, { blocks: blocks as Json });
    await d.settled(runId as string);
  };
  const home = await threadIn('personal');
  await say(home, 'IN-WORDS of the harbour', ['harbour.txt', Buffer.from('IN-BYTES')]);
  await say(home, 'OUT-PURGED words that go');
  const work = await threadIn('work');
  await say(work, 'OUT-WORK words', ['plan.txt', Buffer.from('OUT-WORK-BYTES')]);
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  await rested(d);
  await d.host.port('backupService').idle();

  const look = (await phone.call('GET', '/exports/preview?space=personal')) as unknown as ExportPreview;
  assert.equal(look.recovery, key.exportPub, 'the second lock comes with the recovery key');
  const own = await newExportKey();
  const recipients = { key: own.recipient, recovery: look.recovery ?? '' };
  const ask = (
    by: ScriptedDevice,
    signed: JsonObject,
    asked: JsonObject = { space: 'personal', recipients },
  ): Promise<JsonObject> =>
    by.change('POST', '/exports', {
      ...asked,
      authority: by.own({ kind: 'export', ...signed }) as unknown as JsonObject,
    });

  // Nobody gets one without the signature of the owner over this very space and these very locks (E1).
  const good = { space: 'personal', recipients };
  await assert.rejects(phone.change('POST', '/exports', good), { code: 'needs_approval' });
  const thief = (await newExportKey()).recipient;
  await assert.rejects(ask(phone, { ...good, space: 'work' }), { code: 'approval_mismatch' });
  for (const other of [{ key: thief, recovery: recipients.recovery }, { key: recipients.key }])
    await assert.rejects(ask(phone, { ...good, recipients: other }), { code: 'approval_mismatch' });
  const cli = await d.clients.device('cli').pair(d.host.port('pairing').begin().qr);
  await assert.rejects(ask(cli, good));
  await assert.rejects(cli.call('GET', '/exports/preview?space=personal'));
  assert.equal(d.rows('SELECT 1 FROM exports').length, 0);

  const authority = phone.own({ kind: 'export', ...good }) as unknown as JsonObject;
  const { exportId } = await phone.change('POST', '/exports', { ...good, authority });
  const id = exportId as string;
  const state = async (): Promise<ExportState> =>
    (await phone.call('GET', `/exports/${id}`)) as unknown as ExportState;
  const ready = async (): Promise<ExportState> => {
    await until(
      'the export',
      () => d.rows("SELECT 1 FROM exports WHERE state IN ('ready', 'failed')").length > 0,
    );
    const now = await state();
    assert.equal(now.state, 'ready', now.why);
    return now;
  };
  await ready();
  // One that was used is used up.
  await assert.rejects(phone.change('POST', '/exports', { ...good, authority }), { code: 'conflict' });
  assert.equal(d.rows('SELECT 1 FROM exports').length, 1);

  // Something goes for good while the file waits for its device: it is made again without it.
  const [purged] = d.rows("SELECT id FROM messages WHERE blocks LIKE '%OUT-PURGED%' AND role = 'owner'");
  const refs = [String(purged?.['id'])];
  await phone.change('POST', '/memory/purge', {
    ...{ refs, authority: phone.own({ kind: 'purge', refs }) as unknown as JsonObject },
  });
  await until('the purge', () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length > 0);
  const now = await ready();

  // In two parts, as a line that broke makes it.
  const path = `/exports/${id}/file`;
  const whole = await phone.raw('GET', path);
  assert.deepEqual([whole.status, whole.signed, sha256Hex(whole.bytes)], [200, true, now.sha256]);
  const rest = await phone.raw('GET', path, null, { headers: { range: 'bytes=1000-' } });
  assert.deepEqual([rest.status, rest.bytes.equals(whole.bytes.subarray(1000))], [206, true]);
  assert.equal(rest.headers['content-range'], `bytes 1000-${whole.bytes.length - 1}/${whole.bytes.length}`);
  for (const range of ['bytes=0-5', `bytes=${whole.bytes.length}-`, 'bytes=-5'])
    assert.ok((await phone.raw('GET', path, null, { headers: { range } })).status >= 400, range);
  const second = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
  for (const theirs of [path, `/exports/${id}`])
    assert.equal((await second.raw('GET', theirs)).status, 404, theirs);
  assert.equal((await cli.raw('GET', path)).status >= 400, true);

  const listed = async (by: ScriptedDevice): Promise<unknown> =>
    ((await by.call('GET', '/exports'))['exports'] as unknown as ExportState[]).map((e) => e.id);
  assert.deepEqual([await listed(phone), await listed(second)], [[id], []]);

  await phone.change('POST', `/exports/${id}/saved`, { sha256: sha256Hex(whole.bytes) });
  assert.equal((await state()).state, 'saved');
  assert.deepEqual(readdirSync(join(d.root, 'exports')), []);
  assert.ok((await phone.raw('GET', path)).status >= 400);
  const log = d.lines.join('\n') + JSON.stringify(d.rows('SELECT * FROM events'));
  assert.ok(!log.includes(own.text) && !log.includes(writeKey(paper)));

  // What came before it and goes now is still in the file of the owner, and the card says so (E8).
  const [kept] = d.rows("SELECT id FROM messages WHERE blocks LIKE '%IN-WORDS%' AND role = 'owner'");
  const later = [String(kept?.['id'])];
  await phone.change('POST', '/memory/purge', {
    ...{ refs: later, authority: phone.own({ kind: 'purge', refs: later }) as unknown as JsonObject },
  });
  const cards = (): string[] =>
    d
      .rows(
        "SELECT json_extract(body, '$.text') AS text FROM cards WHERE json_extract(body, '$.code') = 'purge_done' ORDER BY rowid",
      )
      .map((c) => String(c['text']));
  await until('the second purge', () => cards().length > 1);
  assert.doesNotMatch(cards()[0] ?? '', /An export of/);
  assert.match(cards()[1] ?? '', /An export of \d+ \w+ may still have this\./);
  await d.stop();

  const file = join(outside, 'saved.tar.age');
  writeFileSync(file, whole.bytes);
  for (const [name, typedKey] of [
    ['one', own.text],
    ['two', writeKey(paper)],
  ] as const) {
    const folder = join(outside, name);
    await openExport({ file, key: typedKey, folder, mark: () => Promise.resolve() });
    const files = filesIn(folder);
    const all = everythingIn(files);
    for (const word of ['IN-WORDS', 'IN-ANSWER-0', 'IN-BYTES']) assert.ok(all.includes(word), word);
    assert.deepEqual([...new Set(all.match(/OUT-[A-Z-]+/g))], []);
    for (const secret of [KEY_OF_THE_TEST, JSON.stringify(key), key.ageIdentity])
      assert.ok(!all.includes(secret));
    assert.ok(leftOutOf(files).some((l) => l.what === 'permissions'));
  }
});
