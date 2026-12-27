import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { HANDS, isPlainName } from '../../src/desk/files.ts';
import { wholeOf } from '../support/fake-guest.ts';
import { type GuestLab, guestLab } from '../support/guest-lab.ts';

const ORDER = { runId: 'run_01JZ0000000000000000000000', space: 'work' };
const TEXT = Buffer.from('The numbers of the week.\n');
const names = (folder: string): string[] => {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
};

async function begin(t: TestContext): Promise<GuestLab & { quarantine: string[]; hands: string[] }> {
  const x = await guestLab(t);
  await x.wake();
  const { root } = x.lab.x.dir;
  return Object.defineProperties(x, {
    quarantine: { get: () => names(join(root, 'quarantine')) },
    hands: { get: () => names(join(root, 'run', HANDS)) },
  }) as GuestLab & { quarantine: string[]; hands: string[] };
}

test('files_in_out: a file comes out into the quarantine, measured here, and one goes in as it was asked about', async (t) => {
  const x = await begin(t);
  x.guest.folder.set('week.txt', TEXT);
  const { gen, files, others } = await x.files.list(ORDER);
  assert.deepEqual([files, others], [[{ name: 'week.txt', bytes: TEXT.byteLength }], 0]);
  const got = await x.files.get(ORDER, 'week.txt');
  const { sha256, bytes } = wholeOf(TEXT);
  assert.deepEqual([got.name, got.size, got.sha256], ['week.txt', bytes, sha256]);
  assert.match(got.mediaType, /^text\/plain/);
  assert.deepEqual(readFileSync(got.path), TEXT);
  assert.equal(statSync(got.path).mode & 0o777, 0o600);
  assert.equal(x.quarantine.length, 1);
  assert.deepEqual(x.hands, [], 'nothing stays on its way');

  await x.files.put(ORDER, gen, { name: 'answer.txt', data: TEXT, sha256 });
  assert.deepEqual(x.guest.folder.get('answer.txt'), TEXT);
  assert.deepEqual(x.hands, []);
  // Another file than the one that the owner said yes to never leaves.
  await assert.rejects(x.files.put(ORDER, gen, { name: 'b.txt', data: Buffer.from('other'), sha256 }), {
    code: 'approval_mismatch',
  });
  await assert.rejects(x.files.put(ORDER, gen - 1, { name: 'b.txt', data: TEXT, sha256 }), {
    code: 'stale_control',
  });
  assert.equal(x.guest.folder.has('b.txt'), false);
});

test('files.names: no name leads to another place, hides itself or cannot be read', async (t) => {
  const bad = ['', '.', '..', '../up', 'a/b', 'a\\b', 'a:b', '.hidden', 'a\nb', 'a\u0000b', 'a\u202eb', ' a'];
  for (const name of [...bad, 'é'.repeat(128)]) assert.equal(isPlainName(name), false, JSON.stringify(name));
  for (const name of ['Report 1.pdf', 'Año.txt', '数字.csv']) assert.equal(isPlainName(name), true, name);
  const x = await begin(t);
  x.guest.says = [
    ...bad.map((name) => ({ name: name === '' ? '/' : name, kind: 'file' as const, bytes: 1 })),
    { name: 'folder', kind: 'other', bytes: 0 },
    { name: 'good.txt', kind: 'file', bytes: 1 },
  ];
  const { files, others } = await x.files.list(ORDER);
  assert.deepEqual([files.map((f) => f.name), others], [['good.txt'], bad.length + 1]);
  for (const name of bad) {
    await assert.rejects(x.files.get(ORDER, name), { code: 'invalid_argument' });
    const { sha256 } = wholeOf(TEXT);
    await assert.rejects(x.files.put(ORDER, 0, { name, data: TEXT, sha256 }), { code: 'invalid_argument' });
  }
  assert.equal(x.guest.orders.filter((o) => /^(get|put)/.test(o)).length, 0, 'nobody inside was asked');
});

test('files.kinds: a link, a second name, a folder and a pipe are no file, and nothing of them is kept', async (t) => {
  const x = await begin(t);
  const { root } = x.lab.x.dir;
  const secret = join(root, 'secret-of-the-host.txt');
  writeFileSync(secret, 'of the host');
  x.guest.folder.set('a.txt', TEXT);
  const said = wholeOf(Buffer.from('of the host'));
  const lays: Record<string, (path: string) => void> = {
    link: (path) => symlinkSync(secret, path),
    'second name': (path) => linkSync(secret, path),
    folder: (path) => mkdirSync(path),
    pipe: (path) => void execFileSync('mkfifo', [path]),
  };
  for (const [what, lay] of Object.entries(lays)) {
    x.guest.lays = (path) => {
      lay(path);
      return said;
    };
    await assert.rejects(x.files.get(ORDER, 'a.txt'), { code: 'unsupported' }, what);
    assert.deepEqual([x.quarantine, x.hands], [[], []], what);
  }
  assert.equal(readFileSync(secret, 'utf8'), 'of the host');
});

test('files.lies: another size, another digest, nothing at all or a program under the name of a document', async (t) => {
  const x = await begin(t);
  const { guest } = x;
  guest.folder.set('a.txt', TEXT);
  const whole = wholeOf(TEXT);
  const other = wholeOf(Buffer.from('x'.repeat(TEXT.byteLength)));
  const cases = [
    { lays: true, says: { ...whole, bytes: whole.bytes + 1 }, code: 'tool_failed' },
    { lays: true, says: other, code: 'tool_failed' },
    { lays: false, says: whole, code: 'tool_failed' },
    { lays: true, says: { ...whole, bytes: 100 * 1024 ** 2 + 1 }, code: 'unsupported' },
  ];
  for (const { lays, says, code } of cases) {
    guest.lays = (path, data) => {
      if (lays) writeFileSync(path, data);
      return says;
    };
    await assert.rejects(x.files.get(ORDER, 'a.txt'), { code });
    assert.deepEqual([x.quarantine, x.hands], [[], []]);
  }
  guest.lays = null;
  const machO = Buffer.concat([Buffer.from('cffaedfe', 'hex'), Buffer.alloc(64)]);
  for (const [name, data] of [
    ['report.pdf', machO],
    ['setup.command', Buffer.from('#!/bin/sh\necho hi\n')],
  ] as const) {
    guest.folder.set(name, data);
    await assert.rejects(x.files.get(ORDER, name), { code: 'unsupported' }, name);
    assert.deepEqual(x.quarantine, [], name);
  }
});

test('files.most: a run takes 500 MB, whatever it took them from', async (t) => {
  const x = await begin(t);
  x.guest.folder.set('a.txt', TEXT);
  const folder = join(x.lab.x.dir.root, 'quarantine');
  mkdirSync(folder, { recursive: true });
  // A file with a hole: it has the size and takes no room.
  const full = join(folder, `${ORDER.runId}-of-the-browser`);
  writeFileSync(full, '');
  truncateSync(full, 500 * 1024 ** 2);
  await assert.rejects(x.files.get(ORDER, 'a.txt'), { code: 'unsupported' });
  assert.ok(!x.guest.orders.includes('get a.txt'));
  const other = { ...ORDER, runId: 'run_01JZ0000000000000000000001' };
  assert.equal((await x.files.get(other, 'a.txt')).size, TEXT.byteLength);
});

test('files.cut: the owner comes: what is on its way is thrown away, and nothing begins', async (t) => {
  const x = await begin(t);
  const { guest } = x;
  guest.folder.set('a.txt', TEXT);
  const { gen } = await x.files.list(ORDER);
  const phone = x.device();
  for (const way of ['out', 'in'] as const) {
    const now = way === 'in' ? (await x.files.list(ORDER)).gen : gen;
    const arrives = Promise.withResolvers<undefined>();
    guest.carrying = () => arrives.promise;
    const file = { name: 'b.txt', data: TEXT, sha256: wholeOf(TEXT).sha256 };
    const going = way === 'out' ? x.files.get(ORDER, 'a.txt') : x.files.put(ORDER, now, file);
    const refused = assert.rejects(going, { code: way === 'out' ? 'owner_in_control' : 'outcome_unknown' });
    while (!x.files.isBusy) await new Promise(setImmediate);
    await x.take(phone);
    await refused;
    assert.deepEqual([x.quarantine, x.hands, x.files.isBusy], [[], [], false], way);
    await assert.rejects(x.files.list(ORDER), { code: 'owner_in_control' });
    await assert.rejects(x.files.get(ORDER, 'a.txt'), { code: 'owner_in_control' });
    arrives.resolve(undefined);
    guest.carrying = () => Promise.resolve();
    assert.equal(await phone.back(), null);
  }
});

test('files.who: only a run of the space that the guest was made for, and only while it is awake', async (t) => {
  const x = await begin(t);
  x.guest.folder.set('a.txt', TEXT);
  await assert.rejects(x.files.list({ ...ORDER, space: 'personal' }), { code: 'policy_blocked' });
  await assert.rejects(x.files.get({ ...ORDER, runId: '../run' }, 'a.txt'), { code: 'invalid_argument' });
  await x.life.stop({ force: true });
  await assert.rejects(x.files.get(ORDER, 'a.txt'), { code: 'node_offline' });
  assert.deepEqual(x.quarantine, []);
});
