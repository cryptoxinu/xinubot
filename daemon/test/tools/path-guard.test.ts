import assert from 'node:assert/strict';
import { constants, linkSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { type TestContext, test } from 'node:test';
import { readWhole } from '../../src/tools/files/hash.ts';
import { type Folder, layered } from '../../src/tools/paths/folders.ts';
import { FileGuard } from '../../src/tools/paths/guard.ts';
import { openReal } from '../../src/tools/paths/open.ts';
import { ownerRoot } from '../support/folders.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { codeIs } from '../support/temp-store.ts';

const RUN = 'run_01JZ0000000000000000000000';
const OTHER = 'run_01JZ0000000000000000000001';

function lab(t: TestContext, folders: Omit<Folder, 'id' | 'label'>[] = []) {
  const root = ownerRoot(t);
  const data = join(root, 'data');
  for (const run of [RUN, OTHER])
    for (const area of ['files/deep', 'tmp', 'jobs'])
      mkdirSync(join(data, 'workspaces', run, area), { recursive: true });
  for (const path of ['papers/drafts', 'papers/drafts/open', 'papers/.ssh', 'elsewhere', 'home', '.aws'])
    mkdirSync(join(root, path), { recursive: true });
  for (const path of [
    'papers/a.txt',
    'papers/.ssh/key',
    'papers/.env',
    'papers/.env.local',
    'elsewhere/b',
    'x',
  ])
    writeFileSync(join(root, path), 'text');
  const all: Folder[] = [
    { space: 'work', path: 'papers', access: 'read' as const },
    { space: 'work', path: 'papers/drafts', access: 'write' as const },
    { space: 'home', path: 'home', access: 'write' as const },
    { space: 'work', path: '.aws', access: 'write' as const },
    ...folders,
  ].map((f, n) => ({ ...f, path: join(root, f.path), id: `fld_${n}`, label: `Folder ${n}` }));
  const guard = new FileGuard({
    dataRoot: data,
    spaceOf: () => 'work',
    layers: (space) =>
      layered(
        all.map((folder) => ({ folder, counts: true })),
        space,
      ),
  });
  const own = join(data, 'workspaces', RUN);
  const zone = (path: string): string => guard.resolve(path, RUN).zone;
  return { root, data, own, guard, zone };
}

test('zones.first_match_wins', (t) => {
  const { root, own, data, guard, zone } = lab(t);
  const at = (path: string): string => zone(join(root, path));
  assert.equal(zone('notes.txt'), 'workspace');
  assert.equal(guard.resolve('a/new/one.txt', RUN).inWorkspace, 'files/a/new/one.txt');
  assert.equal(zone(join(own, 'tmp/x')), 'workspace');
  assert.equal(zone('../tmp/x'), 'workspace');
  assert.equal(at('papers/a.txt'), 'folder_read');
  assert.equal(at('papers/new/deeper.txt'), 'folder_read');
  assert.equal(at('papers/drafts/a.txt'), 'folder_write');
  assert.equal(guard.resolve(join(root, 'papers/drafts'), RUN).folderId, 'fld_1');
  assert.equal(at('elsewhere/b'), 'outside');
  assert.equal(at('papers-more/a.txt'), 'outside');
  assert.throws(() => at('home/a.txt'), codeIs('policy_blocked'));
  // It wins over a folder that the owner opened.
  for (const path of [
    '.aws/credentials',
    'papers/.ssh',
    'papers/.ssh/key',
    'papers/.env',
    'papers/.env.local',
  ])
    assert.equal(at(path), 'guarded', path);
  // What holds the bot itself together opens for no order (R-711).
  for (const path of [
    'papers/Library/Application Support/XinuBotCLI/device.json',
    'papers/.config/xinubot-cli/device.json',
  ])
    assert.equal(at(path), 'sensitive', path);
  // The data folder, and in the own workspace what is no file of the run.
  for (const path of [data, join(data, 'xinu.db'), join(own, 'labels.json'), join(own, 'jobs/1/output'), own])
    assert.equal(zone(path), 'sensitive', path);
  assert.equal(zone(join(data, 'workspaces', OTHER, 'files/a')), 'sensitive');
  assert.equal(zone(`../../${OTHER}/files/a`), 'sensitive');
  assert.equal(zone('.env'), 'guarded');
  assert.equal(zone('.ssh/id'), 'guarded');
});

test('path_guard.links', (t) => {
  const { root, own, zone } = lab(t);
  const files = join(own, 'files');
  symlinkSync(join(root, 'elsewhere'), join(files, 'out'));
  symlinkSync(join(root, 'papers/.ssh'), join(files, 'keys'));
  symlinkSync(join(files, 'out'), join(files, 'twice'));
  symlinkSync(join(root, 'nowhere'), join(files, 'dangling'));
  symlinkSync('deep', join(files, 'inner'));
  symlinkSync('loop', join(files, 'loop'));
  assert.equal(zone('out/b'), 'outside');
  assert.equal(zone('out/not/there/yet'), 'outside');
  assert.equal(zone('twice/b'), 'outside');
  assert.equal(zone('keys/key'), 'guarded');
  assert.equal(zone('keys'), 'guarded');
  assert.equal(zone('inner/a'), 'workspace');
  assert.throws(() => zone('dangling'), codeIs('invalid_argument'));
  assert.throws(() => zone('dangling/x'), codeIs('invalid_argument'));
  assert.throws(() => zone('loop/x'), codeIs('conflict'));
  for (const wrong of ['', 'a\0b', '~/x', '$HOME/x', 'x'.repeat(5000)])
    assert.throws(() => zone(wrong), codeIs('invalid_argument'));
});

test('path_guard.closed_on_the_way: what stands in a closed place is not told by the way it fails', (t) => {
  const { root, own, data, guard, zone } = lab(t);
  const files = join(own, 'files');
  const to = (name: string, end: string): void => symlinkSync(end, join(files, name));
  to('there', join(root, 'papers/.ssh/key'));
  to('gone', join(root, 'papers/.ssh/none'));
  to('far', 'gone');
  to('up', '../../../../papers/.ssh/none');
  symlinkSync('round', join(root, 'papers/.ssh/round'));
  writeFileSync(join(data, 'xinu.db'), 'rows');
  for (const path of ['there', 'there/x', 'gone', 'gone/x', 'far', 'up', '.ssh/none/x']) {
    const at = guard.resolve(path, RUN);
    assert.equal(at.zone, 'guarded', path);
    assert.equal(at.inWorkspace, undefined, path);
  }
  for (const path of ['papers/.ssh/key/x', 'papers/.ssh/round', 'papers/.ssh/none', 'papers/.env/x'])
    assert.equal(zone(join(root, path)), 'guarded', path);
  assert.equal(guard.resolve('gone', RUN).real, join(root, 'papers/.ssh/none'));
  // Whoever may act there is told why it does not go.
  assert.equal(guard.resolve('gone', RUN).unreached?.code, 'invalid_argument');
  assert.equal(guard.resolve('there/x', RUN).unreached?.code, 'not_found');
  assert.equal(guard.resolve('there', RUN).unreached, undefined);
  assert.equal(zone(join(data, 'xinu.db/x')), 'sensitive');

  // A guarded name that is a link to something open is that name all the same.
  symlinkSync(join(root, 'papers/a.txt'), join(root, 'papers/.ssh/config'));
  const linked = guard.resolve(join(root, 'papers/.ssh/config'), RUN);
  assert.deepEqual(linked, {
    ...{ real: join(root, 'papers/a.txt'), zone: 'guarded' },
    named: join(root, 'papers/.ssh/config'),
  });
  assert.equal(zone(join(root, 'papers/a.txt')), 'folder_read');
});

test('path_guard.closed_without_it: a guarded name opens nothing that is closed to the run by itself', (t) => {
  const { root, guard, zone } = lab(t, [
    { space: 'work', path: 'chosen', access: 'read', hostChoice: 'one' },
  ]);
  mkdirSync(join(root, 'chosen'));
  mkdirSync(join(root, 'home/.ssh'));
  for (const path of ['chosen/a.txt', 'home/diary.txt', 'home/.ssh/key'])
    writeFileSync(join(root, path), 'text');
  const from = (name: string, end: string): string => {
    symlinkSync(join(root, end), join(root, 'papers/.ssh', name));
    return join(root, 'papers/.ssh', name);
  };
  const why = (path: string): string | undefined => {
    const at = guard.resolve(path, RUN);
    assert.equal(at.zone, 'guarded', path);
    assert.deepEqual([at.folderId, at.hostChoice], [undefined, undefined], path);
    return at.unreached?.code;
  };
  // A folder of another space.
  assert.equal(why(from('diary', 'home/diary.txt')), 'policy_blocked');
  assert.equal(why(join(root, 'home/.ssh/key')), 'policy_blocked');
  // One that only Host reads.
  assert.equal(why(from('chosen', 'chosen/a.txt')), 'permission_missing');
  assert.equal(why(from('open', 'papers/a.txt')), undefined);
  assert.equal(zone(join(root, 'papers/a.txt')), 'folder_read');
});

test('path_guard.names: a path has the name that was given and one more for each link on the way', (t) => {
  const { root, guard } = lab(t);
  symlinkSync('drafts', join(root, 'papers/first'));
  symlinkSync('first', join(root, 'papers/second'));
  const names = guard.names(join(root, 'papers/second/new/a.txt'), RUN);
  assert.deepEqual(
    [...new Set(names)],
    ['second', 'first', 'drafts'].map((name) => join(root, 'papers', name, 'new/a.txt')),
  );
});

test('path_guard.spellings', ON_MAC, (t) => {
  const { root, zone, guard } = lab(t);
  mkdirSync(join(root, 'papers/Caf\u00e9'));
  for (const path of [
    'PAPERS/.SSH/key',
    'papers/.Ssh/new',
    'papers/.ENV',
    'papers/x/../.ssh/key',
    'PAPERS/.Env.Local',
  ])
    assert.equal(zone(join(root, path)), 'guarded', path);
  assert.equal(zone(join(root, 'PAPERS/A.TXT')), 'folder_read');
  assert.equal(guard.resolve(join(root, 'papers/Cafe\u0301'), RUN).zone, 'folder_read');
  assert.equal(zone(join('/System/Volumes/Data', root, 'papers/a.txt')), 'folder_read');
  assert.equal(zone(join('/System/Volumes/Data', root, 'papers/.ssh/key')), 'guarded');
});

test('path_guard.swapped', async (t) => {
  const { root, own, guard } = lab(t);
  const files = join(own, 'files');
  writeFileSync(join(files, 'deep/a'), 'mine');
  const { real } = guard.resolve('deep/a', RUN);
  assert.equal((await readWhole(real)).data.toString(), 'mine');
  // The folder becomes a link after it was judged.
  writeFileSync(join(root, 'elsewhere/a'), 'theirs');
  renameSync(join(files, 'deep'), join(files, 'old'));
  symlinkSync(join(root, 'elsewhere'), join(files, 'deep'));
  if (process.platform === 'darwin') await assert.rejects(readWhole(real), codeIs('conflict'));
  else await assert.rejects(readWhole(real));
  rmSync(join(files, 'deep'));
  mkdirSync(join(files, 'deep'));
  symlinkSync(join(root, 'elsewhere/a'), join(files, 'deep/a'));
  await assert.rejects(readWhole(real), codeIs('conflict'));
  await assert.rejects(openReal(real, constants.O_WRONLY | constants.O_CREAT), codeIs('conflict'));
});

test('path_guard.kinds', async (t) => {
  const { own } = lab(t);
  const files = join(own, 'files');
  await assert.rejects(readWhole(join(files, 'deep')), codeIs('invalid_argument'));
  await assert.rejects(readWhole(join(files, 'none')), codeIs('not_found'));
  writeFileSync(join(files, 'big'), 'x'.repeat(100));
  await assert.rejects(readWhole(join(files, 'big'), 99), codeIs('invalid_argument'));
  linkSync(join(files, 'big'), join(files, 'second'));
  assert.equal((await readWhole(join(files, 'big'))).links, 2);
  assert.equal(relative(own, files), 'files');
});
