import assert from 'node:assert/strict';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { brotliCompressSync } from 'node:zlib';
import { ROOT } from '../../src/lib.ts';
import { checkReleased } from '../../src/released/check.ts';
import {
  byVersion,
  filesOf,
  filesOfRelease,
  migrationsNow,
  protocolIn,
  releasesIn,
} from '../../src/released/folder.ts';
import { checkMigrations } from '../../src/released/migrations.ts';
import { openKeep, packFolder, readKeep } from '../../src/released/xkeep.ts';
import { cleanEnv, runTool, scratchDir } from '../helpers.ts';

/** What the check reads of the repository, with one release of the commit as it is. */
function released(
  t: TestContext,
  before?: (root: string) => void,
): { root: string; file: (name: string) => string } {
  const root = scratchDir(t);
  for (const path of [
    ...['proto/schema', 'proto/src/wire.ts', 'proto/breaks.json', 'recipes'],
    ...['daemon/src/store/migrations', 'daemon/src/features/list.ts'],
  ])
    cpSync(join(ROOT, path), join(root, path), { recursive: true });
  before?.(root);
  const folder = join(root, 'releases', '0.1.0');
  mkdirSync(folder, { recursive: true });
  for (const [name, bytes] of filesOfRelease(root, 'a'.repeat(40), Buffer.from('not looked into here')))
    writeFileSync(join(folder, name), bytes);
  return { root, file: (name) => join(folder, name) };
}
const rules = (root: string): string[] => checkReleased(root).map((f) => f.rule);

// CI and prove check the real tree with --published. Offline, only a fixture knows which releases it has.
test('released.committed: the offline check accepts a release made from this commit', (t) => {
  const { root } = released(t);
  const offline = runTool('src/released/check.ts', [root], cleanEnv({ PATH: root }));
  assert.equal(offline.status, 0, offline.output);
  assert.match(offline.output, /offline/i);
});

test('released.draft_protocol: the next build can return to the protocol of the published app', (t) => {
  const { root } = released(t);
  const wire = join(root, 'proto/src/wire.ts');
  const current = readFileSync(wire, 'utf8');
  const draft = join(root, 'releases', '0.2.0');
  mkdirSync(draft);
  const { min, max } = protocolIn(root);
  writeFileSync(wire, `export const PROTOCOL: ProtocolRange = { min: ${min}, max: ${max + 1} };`);
  for (const [name, bytes] of filesOfRelease(root, 'b'.repeat(40), Buffer.from('draft')))
    writeFileSync(join(draft, name), bytes);
  writeFileSync(wire, current);

  assert.deepEqual(rules(root), ['protocol-went-back']);
  writeFileSync(join(root, 'gh'), '#!/bin/sh\necho mac-v0.1.0\n', { mode: 0o755 });
  const check = () => runTool('src/released/check.ts', [root, '--published'], cleanEnv({ PATH: root }));
  const published = check();
  assert.equal(published.status, 0, published.output);
  writeFileSync(join(draft, 'recipes.json'), '{}');
  assert.match(check().output, /release-changed .*recipes\.json/);
});

test('released.files: a release is whole and stays as it was made', (t) => {
  const { root, file } = released(t);
  assert.deepEqual(rules(root), []);
  mkdirSync(join(root, 'releases', 'next'));
  assert.deepEqual(releasesIn(root), ['0.1.0']);
  writeFileSync(file('recipes.json'), '{}');
  assert.deepEqual(rules(root), ['release-changed']);
  writeFileSync(file('more.txt'), '');
  assert.deepEqual(rules(root), ['release-changed', 'release-has-more']);
  assert.deepEqual(['0.9.0', '0.10.0', '1.0.0', '0.9.2'].sort(byVersion), [
    '1.0.0',
    '0.10.0',
    '0.9.2',
    '0.9.0',
  ]);
  assert.ok('bots/travel.xinu-recipe.json' in filesOf(ROOT, 'recipes'));
});

test('released.predecessors: two abandoned drafts leave both published apps in the check', (t) => {
  const { root } = released(t);
  const folder = (v: string): string => join(root, 'releases', v);
  for (const v of ['0.0.1', '0.2.0']) cpSync(folder('0.1.0'), folder(v), { recursive: true });
  const routes = join(root, 'proto/schema/routes.json');
  const schema = JSON.parse(readFileSync(routes, 'utf8')) as { routes: Record<string, unknown> };
  delete schema.routes['POST /threads'];
  writeFileSync(routes, JSON.stringify(schema));
  const migration = join(root, 'daemon/src/store/migrations/9001_draft.sql');
  writeFileSync(migration, 'SELECT 1;');
  mkdirSync(folder('0.3.0'));
  for (const [name, bytes] of filesOfRelease(root, 'b'.repeat(40), Buffer.from('draft')))
    writeFileSync(join(folder('0.3.0'), name), bytes);
  cpSync(folder('0.3.0'), folder('0.4.0'), { recursive: true });
  writeFileSync(migration, 'SELECT 2;');

  // A shallow checkout has no local tags. Only the publication list knows which apps could be installed.
  const gh = join(root, 'gh');
  writeFileSync(gh, '#!/bin/sh\necho mac-v0.0.1\necho mac-v0.1.0\necho mac-v0.2.0\n', { mode: 0o755 });
  const check = (...args: string[]) =>
    runTool('src/released/check.ts', [root, ...args], cleanEnv({ PATH: root }));
  const published = check('--published');
  assert.equal(published.status, 1);
  for (const v of ['0.1.0', '0.2.0'])
    assert.ok(published.output.includes(`an app of ${v} still speaks`), published.output);
  assert.doesNotMatch(published.output, /an app of 0\.0\.1/);
  assert.match(published.output, /migration-changed .*9001_draft/);
  const offline = check();
  assert.match(offline.output, /offline/i);
  assert.match(offline.output, /an app of 0\.0\.1 still speaks/);
  writeFileSync(gh, '#!/bin/sh\nexit 1\n');
  assert.match(check('--published').output, /Command failed: gh api/);
});

test('released.migrations: what ran on a Mac stays as it is, and a new one comes after it', (t) => {
  // One that was built long ago, and is merged only after a release.
  const [, second = assert.fail()] = migrationsNow(ROOT);
  const its = (root: string): string => join(root, 'daemon/src/store/migrations', second.name);
  const { root } = released(t, (r) => renameSync(its(r), join(r, 'late.sql')));
  renameSync(join(root, 'late.sql'), its(root));
  assert.deepEqual(rules(root), ['migration-too-low']);

  const all = migrationsNow(ROOT);
  const [first = assert.fail()] = all;
  const top = { version: 9001, name: '9001_new.sql', digest: 'd' };
  const was = [{ version: '0.1.0', kept: all }];
  const said = (now: typeof all): string[] => checkMigrations(now, was).map((f) => f.rule);
  assert.deepEqual(said([...all, top]), []);
  assert.deepEqual(said(all.slice(1)), ['migration-gone']);
  assert.deepEqual(said([{ ...first, digest: 'x' }, ...all.slice(1)]), ['migration-changed']);
  // A release that is not the last one counts too.
  const older = [{ version: '0.2.0', kept: [] }, ...was];
  assert.deepEqual(checkMigrations([], older).length, all.length);
});

test('released.xkeep: a folder comes out as it went in, and nothing else is opened', (t) => {
  const dir = scratchDir(t);
  const [from, to] = [join(dir, 'from'), join(dir, 'to')];
  mkdirSync(join(from, 'data', 'empty'), { recursive: true });
  writeFileSync(join(from, 'data', 'secret'), Buffer.from([0, 1, 2]), { mode: 0o600 });
  writeFileSync(join(from, 'list.json'), '{}');
  chmodSync(join(from, 'data'), 0o700);
  const packed = packFolder(from);
  assert.deepEqual(packed, packFolder(from));
  openKeep(packed, to);
  assert.deepEqual(filesOf(to, '.'), filesOf(from, '.'));
  assert.equal(statSync(join(to, 'data', 'secret')).mode & 0o777, 0o600);
  assert.equal(statSync(join(to, 'data')).mode & 0o777, 0o700);
  assert.deepEqual(readFileSync(join(to, 'data', 'secret')), Buffer.from([0, 1, 2]));
  assert.ok(statSync(join(to, 'data', 'empty')).isDirectory());

  const forged = (path: string, more = Buffer.alloc(0)): Buffer => {
    const head = Buffer.from(JSON.stringify([{ path, mode: 0o600, size: 1 }]));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(head.length);
    const body = brotliCompressSync(Buffer.concat([length, head, Buffer.from('x'), more]));
    return Buffer.concat([Buffer.from('XKEEP1\n'), body]);
  };
  assert.equal(readKeep(forged('a/b')).length, 1);
  for (const path of ['../a', '/a', 'a/../../b', 'a//b', 'a/./b', ''])
    assert.throws(() => readKeep(forged(path)), /leads out/);
  assert.throws(() => readKeep(forged('a', Buffer.from('y'))), /more than it says/);
  assert.throws(() => readKeep(Buffer.from('something else')), /no kept installation/);
  symlinkSync('/', join(from, 'link'));
  assert.throws(() => packFolder(from), /no plain file/);
});
