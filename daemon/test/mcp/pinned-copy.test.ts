import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import { type Definition, readConfig } from '../../src/mcp/config.ts';
import { COPY_LIMITS, PinnedCopies } from '../../src/mcp/pinned-copy.ts';
import { isSecret } from '../support/real-redactor.ts';

const d = readConfig(
  { mcpServers: { tasks: { command: 'node', args: ['server.js'] } } },
  { isSecret, folder: { folderId: 'fld_1', relPath: '' } },
)[0]?.definition as Definition;

function lab(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'xinu-copy-'));
  t.after(() => {
    execFileSync('/bin/chmod', ['-R', 'u+rwX', root]);
    rmSync(root, { recursive: true, force: true });
  });
  const from = join(root, 'from');
  const folder = join(root, 'extensions');
  mkdirSync(from);
  writeFileSync(join(from, 'server.js'), 'serve()');
  return { root, from, folder, copies: new PinnedCopies({ folder }) };
}
const left = (folder: string): string[] =>
  (existsSync(folder) ? readdirSync(folder, { recursive: true }) : []) as string[];

test('copy.digest: a copy is the folder, and one changed byte ends it', async (t) => {
  const { from, folder, copies } = lab(t);
  mkdirSync(join(from, 'lib/deep'), { recursive: true });
  writeFileSync(join(from, 'lib/deep/a.js'), 'a');
  writeFileSync(join(from, 'run'), '#!/bin/sh');
  chmodSync(join(from, 'run'), 0o755);
  const { digest, files } = await copies.copy(from, 'tasks', d);
  assert.equal(files, 3);
  const at = copies.pathOf('tasks', digest);
  assert.equal(readFileSync(join(at, 'lib/deep/a.js'), 'utf8'), 'a');
  assert.equal(await copies.check('tasks', digest, d), true);
  // The same folder gives the same digest, whatever its order on the disk; another definition does not.
  assert.equal((await copies.copy(from, 'tasks', d)).digest, digest);
  assert.equal(await copies.check('tasks', digest, { ...d, toolTimeoutSec: 61 }), false);

  chmodSync(join(at, 'lib/deep/a.js'), 0o600);
  writeFileSync(join(at, 'lib/deep/a.js'), 'b');
  assert.equal(await copies.check('tasks', digest, d), false);
  writeFileSync(join(at, 'lib/deep/a.js'), 'a');
  assert.equal(await copies.check('tasks', digest, d), true);
  writeFileSync(join(at, 'more.js'), '');
  assert.equal(await copies.check('tasks', digest, d), false);
  assert.equal(await copies.check('tasks', '0'.repeat(64), d), false);

  await copies.remove('tasks');
  assert.deepEqual(left(folder), []);
});

test('copy.digest: an update is a second copy, and the old one can go', async (t) => {
  const { from, copies } = lab(t);
  const first = await copies.copy(from, 'tasks', d);
  writeFileSync(join(from, 'server.js'), 'serve(2)');
  const second = await copies.copy(from, 'tasks', d);
  assert.notEqual(first.digest, second.digest);
  await copies.remove('tasks', second.digest);
  assert.equal(await copies.check('tasks', first.digest, d), false);
  assert.equal(await copies.check('tasks', second.digest, d), true);
});

const attacks: Record<string, (from: string, root: string) => void> = {
  'a link to a file outside': (from, root) => {
    writeFileSync(join(root, 'secret'), 'x');
    symlinkSync(join(root, 'secret'), join(from, 'a'));
  },
  'a link to a folder': (from) => symlinkSync('/etc', join(from, 'etc')),
  'a second name of a file outside': (from, root) => {
    writeFileSync(join(root, 'secret'), 'x');
    linkSync(join(root, 'secret'), join(from, 'a'));
  },
  'a pipe': (from) => execFileSync('/usr/bin/mkfifo', [join(from, 'pipe')]),
  'an odd name': (from) => writeFileSync(join(from, 'a\nb'), ''),
  'a name with a backslash': (from) => writeFileSync(join(from, '..\\b'), ''),
  'a file that is too large': (from) => {
    writeFileSync(join(from, 'big'), '');
    truncateSync(join(from, 'big'), COPY_LIMITS.fileBytes + 1);
  },
  'more than all may be': (from) => {
    for (let i = 0; i < 6; i++) {
      writeFileSync(join(from, `big${i}`), '');
      truncateSync(join(from, `big${i}`), COPY_LIMITS.fileBytes - 1);
    }
  },
  'too many files': (from) => {
    for (let i = 0; i < COPY_LIMITS.files; i++) writeFileSync(join(from, `f${i}`), '');
  },
  'too deep': (from) => mkdirSync(join(from, ...Array.from({ length: 40 }, () => 'd')), { recursive: true }),
  nothing: (from) => rmSync(join(from, 'server.js')),
};
for (const [what, prepare] of Object.entries(attacks))
  test(`copy.attacks: ${what} is refused and leaves nothing`, async (t) => {
    const { root, from, folder, copies } = lab(t);
    prepare(from, root);
    await assert.rejects(
      copies.copy(from, 'tasks', d),
      (e) => e instanceof XinuError && e.code === 'invalid_argument',
    );
    assert.deepEqual(left(folder), []);
  });

test('copy.attacks: names that are the same without case or accents, where the disk can hold both', async (t) => {
  for (const [a, b] of [
    ['A.js', 'a.js'],
    ['\u00e9.js', 'e\u0301.js'],
  ] as const) {
    const { from, folder, copies } = lab(t);
    writeFileSync(join(from, a), '1');
    writeFileSync(join(from, b), '2');
    if (readdirSync(from).length < 3) continue;
    await assert.rejects(copies.copy(from, 'tasks', d));
    assert.deepEqual(left(folder), []);
  }
});

test('copy.attacks: an id or a digest that would lead elsewhere names no copy', (t) => {
  const { copies } = lab(t);
  for (const id of ['../x', 'a/b', '', 'A', '.']) assert.throws(() => copies.pathOf(id, '0'.repeat(64)));
  for (const digest of ['..', '', '0'.repeat(63)]) assert.throws(() => copies.pathOf('tasks', digest));
});

test('copy.attacks: no room, no copy', async (t) => {
  const { from, folder } = lab(t);
  const room = () => {
    throw new XinuError('disk_low', 'the disk is full');
  };
  await assert.rejects(new PinnedCopies({ folder, room }).copy(from, 'tasks', d), { code: 'disk_low' });
  assert.deepEqual(left(folder), []);
});
