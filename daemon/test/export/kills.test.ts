import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { openExport } from '../../src/export/open.ts';
import type { DaemonProcess } from '../support/daemon-process.ts';
import { everythingIn, filesIn, newExportKey } from '../support/export-lab.ts';
import { askExport, fetchExport, madeExport } from '../support/phone-export.ts';
import { typed } from '../support/temp-store.ts';
import { says } from '../support/used-daemon.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const KILLED = { code: null, signal: 'SIGKILL' };
/** More than the sockets between the daemon and the phone hold, so that a fetch can be cut in its middle. */
const LONG_FILE = 24 * 1024 * 1024;

test('export.kills: the program is killed at each step and while the phone fetches, and the phone gets a whole one', async (t) => {
  const d = await wholeDaemon(t, [says('IN-ANSWER')]);
  const { phone } = d;
  const outside = dirname(d.root);
  const long = Buffer.alloc(LONG_FILE, 'IN-BYTES of a long file\n');
  await phone.raw('POST', '/blobs', new Uint8Array(long), { headers: { 'content-type': 'text/plain' } });
  const file = { blob: sha256Hex(long), name: 'long.txt', mediaType: 'text/plain', size: long.length };
  const blocks = [...typed('IN-WORDS'), { type: 'attachment', ...file, inputKind: 'attached' }];
  const { runId } = await phone.change('POST', `/threads/${await d.thread()}/messages`, {
    blocks: blocks as unknown as Json,
  });
  await d.settled(runId as string);
  const own = await newExportKey();
  /** Each one finds what the one before it left. */
  const next = (point?: string): Promise<DaemonProcess> => {
    phone.drop();
    return d.asProcess(point === undefined ? {} : { XINU_FAULT: `${point}:1` });
  };

  const first = await next('before_export_made');
  // Its answer may be lost with it.
  await askExport(phone, 'personal', own.recipient).catch(() => undefined);
  assert.deepEqual(await first.ended, KILLED);
  for (const point of ['after_export_made', 'after_export_ready']) {
    const killed = await next(point);
    // Asked for, it begins at once and not at its turn in the first minute. This answer too may be lost.
    await phone.call('GET', '/exports').catch(() => undefined);
    assert.deepEqual(await killed.ended, KILLED, point);
  }

  const fourth = await next();
  const { exports } = (await phone.call('GET', '/exports')) as { exports: { id: string }[] };
  assert.equal(exports.length, 1);
  const id = exports[0]?.id ?? '';
  const before = await madeExport(phone, id);
  assert.equal(before.state, 'ready', before.why);
  // Neither the copy of the database nor a half lies here from those that were killed.
  assert.deepEqual(readdirSync(join(d.root, 'exports')), [`${id}.tar.age`]);
  const half = join(outside, 'half.tar.age');
  const isWhole = await fetchExport(phone, id, half, async () => {
    fourth.child.kill('SIGKILL');
    await fourth.ended;
  });
  assert.equal(isWhole, false);
  const got = statSync(half).size;
  assert.ok(got < (before.size ?? 0), `${got} of ${before.size}`);

  // It is made again, so what came of the one before it is of no use, and saying that it is saved does not end it.
  const fifth = await next();
  const now = await madeExport(phone, id);
  assert.equal(now.state, 'ready', now.why);
  assert.notEqual(now.sha256, before.sha256);
  for (const sha256 of [sha256Hex(readFileSync(half)), before.sha256 ?? ''])
    await assert.rejects(phone.change('POST', `/exports/${id}/saved`, { sha256 }));
  const whole = join(outside, 'whole.tar.age');
  assert.equal(await fetchExport(phone, id, whole), true);
  assert.equal(sha256Hex(readFileSync(whole)), now.sha256);
  await phone.change('POST', `/exports/${id}/saved`, { sha256: now.sha256 ?? '' });
  assert.deepEqual(readdirSync(join(d.root, 'exports')), []);
  await fifth.helper.call('daemon.shutdown', {});
  await fifth.ended;

  await assert.rejects(
    openExport({
      ...{ file: half, key: own.text, folder: join(outside, 'none') },
      mark: () => Promise.resolve(),
    }),
  );
  const folder = join(outside, 'opened');
  await openExport({ file: whole, key: own.text, folder, mark: () => Promise.resolve() });
  const all = everythingIn(filesIn(folder));
  for (const word of ['IN-WORDS', 'IN-ANSWER', 'IN-BYTES']) assert.ok(all.includes(word), word);
});
