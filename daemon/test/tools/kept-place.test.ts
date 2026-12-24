import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FilePlace } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import { accessAt, placeFinder, serviceOf } from '../../src/tools/files/place.ts';
import { words } from '../support/core-tools.ts';
import { ownerRoot } from '../support/folders.ts';
import { hostOfFiles } from '../support/mac-disk.ts';
import { isFree, papers } from '../support/papers.ts';
import { ruleIds } from '../support/policy-table.ts';
import { stage } from '../support/policy-changes.ts';
import { codeIs } from '../support/temp-store.ts';

const FILE = '/Users/example/Papers/a.txt';
const OWN: FilePlace = { shared: false, othersRead: false };
const finder = (said: () => FilePlace | Promise<FilePlace>, disk: string | null = 'apfs') =>
  placeFinder({ diskOf: () => Promise.resolve(disk), ask: () => Promise.try(said) });
const folder = (more: { copiedBy?: string; editsCopied?: boolean } = {}) => ({
  ...{ id: 'fld_1', space: 'work', label: 'Papers', path: '/Users/example/Papers' },
  ...{ access: 'write' as const, editsCopied: false, ...more },
});
const host = (said: () => FilePlace | Promise<FilePlace>) => hostOfFiles({ 'system.file_place': said });

test('place.names: every place that a service copies is known by its name', () => {
  const home = '/Users/example';
  for (const [path, by] of [
    [`${home}/Library/Mobile Documents/com~apple~CloudDocs/a.txt`, 'iCloud'],
    [`${home}/library/cloudstorage/GoogleDrive-someone/My Drive/a.txt`, 'Google Drive'],
    [`${home}/Library/CloudStorage/OneDrive-Example/a.txt`, 'OneDrive'],
    [`${home}/Library/CloudStorage/Box-Box/a.txt`, 'box'],
    ...(
      [
        ...[['Dropbox', 'Dropbox'] as const, ['dropbox (Work)', 'Dropbox'] as const],
        ...[['Google Drive', 'Google Drive'] as const, ['My Drive', 'Google Drive'] as const],
        ...[['OneDrive - Example', 'OneDrive'] as const, ['Nextcloud', 'Nextcloud'] as const],
        ...[['Sync', 'a sync service'] as const, ['Syncthing', 'Syncthing'] as const],
        ...[['MEGA', 'MEGA'] as const, ['pCloud Drive', 'pCloud'] as const],
        ...[['SynologyDrive', 'Synology Drive'] as const, ['Proton Drive', 'Proton Drive'] as const],
      ] as const
    ).map(([name, by]) => [`/Volumes/Disk/${name}/deep/a.txt`, by] as const),
  ] as const)
    assert.equal(serviceOf(path), by, path);
  for (const path of [
    ...[FILE, `${home}/Sync notes/a.txt`, `${home}/Papers/dropbox.txt`, `${home}/Synced/a.txt`],
    ...[`${home}/Dropbox-alternatives/a.txt`, `${home}/mega sale/a.txt`],
  ])
    assert.equal(serviceOf(path), null, path);
});

test('place.markers: a renamed folder is known by what the service leaves in it', (t) => {
  const root = ownerRoot(t);
  for (const [marker, by] of [
    ...[['.dropbox', 'Dropbox'] as const, ['.stfolder', 'Syncthing'] as const],
    ...[['.tmp.driveupload', 'Google Drive'] as const, ['.sync', 'Resilio Sync'] as const],
    ...[
      ['.nextcloudsync.log', 'Nextcloud'] as const,
      ['.SynologyWorkingDirectory', 'Synology Drive'] as const,
    ],
  ]) {
    const mine = join(root, `mine of ${by}`);
    mkdirSync(join(mine, 'deep/er'), { recursive: true });
    assert.equal(serviceOf(join(mine, 'deep/er/new/a.txt')), null, marker);
    writeFileSync(join(mine, marker), '');
    assert.equal(serviceOf(join(mine, 'deep/er/new/a.txt')), by, marker);
  }
});

test('place.home: the settings of Dropbox in the home folder say nothing of the folders beside them', () => {
  const at = (marker: string) => (path: string) => path === marker;
  assert.equal(serviceOf(FILE, at('/Users/example/.dropbox')), null);
  assert.equal(serviceOf(FILE, at('/Users/example/Papers/.dropbox')), 'Dropbox');
  assert.equal(serviceOf(FILE, at('/Users/example/.dropbox.cache')), 'Dropbox');
});

test('place.finds', async (t) => {
  await t.test("the system's own word makes a place the owner's alone", async () => {
    assert.deepEqual(await finder(() => OWN)(FILE), { state: 'own' });
    assert.deepEqual(await finder(() => ({ ...OWN, copiedBy: 'iCloud' }))(FILE), {
      state: 'copied',
      by: 'iCloud',
    });
    assert.deepEqual(await finder(() => ({ ...OWN, shared: true, copiedBy: 'iCloud' }))(FILE), {
      state: 'shared',
    });
    assert.deepEqual(await finder(() => ({ ...OWN, othersRead: true }))(FILE), { state: 'shared' });
  });
  await t.test('where every user of this Mac can read', async () => {
    for (const path of [
      ...['/Users/Shared/a.txt', '/users/shared/deep/a.txt', '/Users/example/Public/a.txt'],
      '/Users/example/Public/Drop Box/a.txt',
    ])
      assert.deepEqual(await finder(() => OWN)(path), { state: 'shared' }, path);
    for (const path of ['/Users/example/Publications/a.txt', '/Users/example/Papers/Public/a.txt'])
      assert.deepEqual(await finder(() => OWN)(path), { state: 'own' }, path);
  });
  await t.test('another volume is unknown, and Xinu Host is not asked', async () => {
    assert.deepEqual(await finder(() => assert.fail('asked'), null)(FILE), { state: 'unknown' });
  });
  await t.test('two services over each other are none that the owner said yes to', async () => {
    const place = await finder(() => ({ ...OWN, copiedBy: 'iCloud' }))('/Users/example/Dropbox/a.txt');
    assert.deepEqual(place, { state: 'copied', by: 'Dropbox and iCloud' });
    for (const copiedBy of ['iCloud', 'Dropbox'])
      assert.equal(accessAt(place, folder({ copiedBy, editsCopied: true })).access, 'unknown');
  });
});

test('place.access: the choice of the owner counts for the service that was named, and never for a shared place', () => {
  const chosen = folder({ copiedBy: 'iCloud', editsCopied: true });
  const at = (...a: Parameters<typeof accessAt>) => accessAt(...a).access;
  assert.equal(at({ state: 'own' }, folder()), 'only_owner');
  assert.equal(at({ state: 'copied', by: 'iCloud' }, folder()), 'unknown');
  assert.equal(at({ state: 'copied', by: 'iCloud' }, folder({ copiedBy: 'iCloud' })), 'unknown');
  assert.equal(at({ state: 'copied', by: 'iCloud' }, chosen), 'only_owner');
  assert.equal(at({ state: 'copied', by: 'Dropbox' }, chosen), 'unknown');
  for (const by of ['Dropbox', 'Google Drive', 'OneDrive'])
    assert.equal(at({ state: 'copied', by }, folder({ copiedBy: by, editsCopied: true })), 'unknown', by);
  assert.equal(at({ state: 'shared' }, chosen), 'shared');
  assert.equal(at({ state: 'unknown' }, chosen), 'unknown');
});

test('kept.place: what Xinu Host says decides whether a change is free', async (t) => {
  for (const [what, said, isSure] of [
    ['shared with people', () => ({ ...OWN, shared: true }), true],
    ['others on this Mac can read it', () => ({ ...OWN, othersRead: true }), true],
    ['a service copies it', () => ({ ...OWN, copiedBy: 'iCloud' }), false],
    ['an error', () => Promise.reject(new XinuError('tool_failed', 'no')), false],
    ['no Xinu Host', () => Promise.reject(new XinuError('timeout', 'gone')), false],
  ] as const)
    await t.test(what, async (t) => {
      const x = await papers(t, { helper: host(said) });
      for (const how of [{}, { mode: 'run_everything', attended: 0 }] as const) {
        const c = await x.write(await x.p.atWork(how), 'a.txt', 'x');
        assert.equal(c.wait?.needs, 'approval', words(c));
        assert.deepEqual(x.rows(), []);
        assert.equal(x.actionOf(c).facts.store?.access, isSure ? 'shared' : 'unknown');
      }
    });
  await t.test('no answer in time', async (t) => {
    let isAsked = (): void => undefined;
    const asked = new Promise<void>((resolve) => (isAsked = resolve));
    const never = new Promise<FilePlace>(() => undefined);
    let isOpen = false;
    const x = await papers(t, {
      helper: host(() => {
        if (!isOpen) return OWN;
        isAsked();
        return never;
      }),
    });
    isOpen = true;
    const w = await x.p.atWork();
    const call = x.write(w, 'a.txt', 'x');
    await asked;
    await x.p.clock.jump(6_000);
    assert.equal((await call).wait?.needs, 'approval');
  });
});

test('kept.copied: the owner can say once that bots may edit in a folder that iCloud copies', async (t) => {
  const iCloud = { helper: host(() => ({ ...OWN, copiedBy: 'iCloud' })) };
  await t.test('with that yes a plain edit is free, and without it the bot asks', async (t) => {
    const x = await papers(t, { ...iCloud, signs: { editsCopied: true } });
    const c = await x.write(await x.p.atWork(), 'a.txt', 'x');
    isFree(c);
    assert.deepEqual(x.actionOf(c).facts.store, {
      ref: 'Papers',
      access: 'only_owner',
      version: 'copied:iCloud',
    });
    const script = await x.write(await x.p.atWork(), 'run.sh', 'x');
    assert.equal(script.wait?.needs, 'approval');

    const y = await papers(t, iCloud);
    const asks = await y.write(await y.p.atWork({ mode: 'run_everything', attended: 0 }), 'a.txt', 'x');
    assert.equal(asks.wait?.needs, 'approval');
    assert.deepEqual(ruleIds(y.actionOf(asks).decision), ['store.unknown']);
  });
  await t.test('a folder in it that is shared with people asks all the same', async (t) => {
    let shared = false;
    const helper = host(() => ({ shared, othersRead: false, copiedBy: 'iCloud' }));
    const x = await papers(t, { helper, signs: { editsCopied: true } });
    shared = true;
    assert.equal((await x.write(await x.p.atWork(), 'a.txt', 'x')).wait?.needs, 'approval');
  });
  await t.test('the choice is signed with what was found, or it opens nothing', async (t) => {
    const wrong = codeIs('approval_mismatch');
    for (const signs of [{ copiedBy: 'Dropbox' }, { copiedBy: 'Dropbox', editsCopied: true }])
      await assert.rejects(papers(t, { ...iCloud, signs }), wrong);
    await assert.rejects(papers(t, { signs: { copiedBy: 'iCloud', editsCopied: true } }), wrong);
    await assert.rejects(papers(t, { signs: { editsCopied: true } }), codeIs('invalid_argument'));
  });
});

test('kept.sheet: the owner is told what was found before the folder is signed', async (t) => {
  let said: () => FilePlace | Promise<FilePlace> = () => OWN;
  const x = await papers(t, { helper: host(() => said()) });
  mkdirSync(join(x.owner, 'more'));
  const item = { kind: 'folder', path: join(x.owner, 'more'), space: 'work', label: 'More' };
  const shows = async (access: string): Promise<{ text: string; item: Record<string, unknown> }> => {
    const { pendingId } = await stage(x.p, { ...item, access });
    const row = x.p.read((r) =>
      r
        .prepare("SELECT diff, json_extract(source, '$.item') AS item FROM proposals WHERE id = ?")
        .get([pendingId]),
    );
    return {
      text: String(row?.['diff']),
      item: JSON.parse(String(row?.['item'])) as Record<string, unknown>,
    };
  };
  const own = await shows('write');
  assert.equal(own.item['place'], 'own');
  assert.doesNotMatch(own.text, /copies|Others|Nobody/, 'nothing more is said of an ordinary folder');

  said = () => ({ ...OWN, copiedBy: 'iCloud' });
  const copied = await shows('write');
  assert.deepEqual([copied.item['place'], copied.item['copiedBy']], ['copied', 'iCloud']);
  assert.match(copied.text, /iCloud copies it, so bots ask before each change unless you allow it here\./);
  assert.doesNotMatch((await shows('read')).text, /iCloud/);

  said = () => ({ ...OWN, shared: true });
  assert.match((await shows('write')).text, /Others can read it, so bots ask before each change\./);
  said = () => Promise.reject(new XinuError('tool_failed', 'no'));
  const unknown = await shows('write');
  assert.equal(unknown.item['place'], 'unknown');
  assert.match(unknown.text, /Nobody could tell who else can read it\./);

  // The folder itself is looked at, not the one that it lies in.
  said = () => OWN;
  mkdirSync(join(x.owner, 'Dropbox'));
  item.path = join(x.owner, 'Dropbox');
  assert.equal((await shows('write')).item['copiedBy'], 'Dropbox');
  for (const claim of [{ place: 'own' }, { copiedBy: 'iCloud' }])
    await assert.rejects(stage(x.p, { ...item, access: 'write', ...claim }), codeIs('invalid_argument'));
});
