import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileAccess, isCopiedAway, macVolumes } from '../../src/tools/files/local-volume.ts';
import { type Written, isPlainDocument } from '../../src/tools/files/plain-document.ts';
import { ownerRoot } from '../support/folders.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';

const bytes = (text: string): Uint8Array => Buffer.from(text);
const isKept = (path: string, next = 'text', o: { was?: string; mode?: number } & Partial<Written> = {}) => {
  const { was, mode = 0o644, ...rest } = o;
  const before = was === undefined ? null : { data: bytes(was), mode };
  return isPlainDocument({ path, before, next: bytes(next), untrusted: true, ...rest });
};

test('kept.runs_later: only a document that nothing runs or obeys is kept', async (t) => {
  await t.test('the four kinds of a document', () => {
    for (const name of ['a.txt', 'a.md', 'a.csv', 'a.tsv', 'A.TXT', 'my.notes.md', 'agents of change.md'])
      assert.equal(isKept(`/Users/example/Papers/${name}`), true, name);
  });
  await t.test('no other kind', () => {
    const others = ['a', 'a.sh', 'a.command', 'a.html', 'a.json', 'a.yaml', 'a.py', 'a.plist', 'a.txt.sh'];
    for (const name of [...others, 'Makefile', 'a.txt ', 'a.md.', 'a.rtf', 'a.webloc', '.txt'])
      assert.equal(isKept(`/Users/example/Papers/${name}`), false, name);
  });
  await t.test('nothing that an agent reads as its orders', () => {
    for (const name of ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'SKILL.md'])
      for (const as of [
        name,
        name.toLowerCase(),
        name.replace('.md', '.MD'),
        name.replace('.md', '.local.md'),
      ])
        assert.equal(isKept(`/Users/example/Papers/${as}`), false, as);
    // The long s is one more way to write the same name on a Mac.
    assert.equal(isKept('/Users/example/Papers/\u017fkill.md'), false);
  });
  await t.test('nothing that a build runs or installs from', () => {
    for (const name of ['CMakeLists.txt', 'requirements.txt', 'requirements-dev.txt', 'dev_requirements.txt'])
      assert.equal(isKept(`/Users/example/code/${name}`), false, name);
  });
  await t.test('nothing in or named as a hidden place', () => {
    for (const path of [
      '/Users/example/.config/a.txt',
      '/Users/example/Papers/.a.md',
      '/Users/example/Papers/.git/info/a.txt',
    ])
      assert.equal(isKept(path), false, path);
  });
  await t.test('nothing that can be started', () => {
    for (const mode of [0o755, 0o744, 0o654, 0o645])
      assert.equal(isKept('/p/a.txt', 'x', { was: 'y', mode }), false, mode.toString(8));
    assert.equal(isKept('/p/a.txt', '#!/bin/sh\n'), false);
    assert.equal(isKept('/p/a.txt', '\ufeff#!/bin/sh\n'), false);
    assert.equal(isKept('/p/a.txt', 'plain', { was: '#!/bin/sh\n' }), false);
    assert.equal(isKept('/p/a.txt', 'the line #! is no beginning'), true);
  });
  await t.test('no table that gains a formula from a stranger', () => {
    const row = 'name,sum\n';
    for (const cell of [
      ...[
        '=1+1',
        '+1+1',
        '-1+1',
        '@SUM(A1)',
        '=cmd|x',
        ' =A1',
        '"=A1"',
        '" =A1"',
        "'=A1",
        '\uff1dA1',
        '\u0000=A1',
      ],
      ...['"a\n=A1"', '-', '+49 30 1', '-A1'],
    ]) {
      assert.equal(isKept('/p/a.csv', `${row}x,${cell}\n`, { was: row }), false, JSON.stringify(cell));
      assert.equal(isKept('/p/a.tsv', `x\t${cell}\n`), false, JSON.stringify(cell));
      assert.equal(isKept('/p/a.csv', `x;${cell}\n`), false, JSON.stringify(cell));
      assert.equal(isKept('/p/a.csv', `${cell}\n`), false, JSON.stringify(cell));
    }
    assert.equal(isKept('/p/a.csv', '=A1', { was: 'x', untrusted: false }), true, 'it is the owner who asks');
    assert.equal(isKept('/p/a.md', '- a point\n+ another\n'), true, 'a text is no table');
    assert.equal(isKept('/p/a.csv', 'sep=|\nx|=A1'), false, 'with a sign of its own between the cells');
  });
  await t.test('a number is no formula, and a formula that was there may stay', () => {
    for (const n of ['-12', '+3', '-1.5', '-1.234,50', '-.5', '-1e9'])
      assert.equal(isKept('/p/a.tsv', `x\t${n}\ty\n`), true, n);
    const was = 'a,=SUM(B1,B2)\nb,2\n';
    assert.equal(isKept('/p/a.csv', 'a,=SUM(B1,B2)\nb,3\nc,4\n', { was }), true);
    assert.equal(isKept('/p/a.csv', 'b,2\na,=SUM(B1,B2)\n', { was }), true, 'in another row');
    assert.equal(
      isKept('/p/a.csv', 'a,=SUM(B1,WEBSERVICE(B2))\nb,2\n', { was }),
      false,
      'its rest is another',
    );
    assert.equal(isKept('/p/a.csv', `${was}c,=SUM(B1,B2)\n`, { was }), false, 'one more of the same');
  });
});

test("kept.synced: a folder that is copied elsewhere, or lies there, is not known to be the owner's alone", async (t) => {
  const local = () => Promise.resolve(true);
  await t.test('every place that a service copies', async () => {
    for (const path of [
      '/Users/example/Library/CloudStorage/Box-Box/a.txt',
      '/Users/example/library/cloudstorage/a.txt',
      '/Users/example/Library/Mobile Documents/com~apple~CloudDocs/a.txt',
      ...[
        'Dropbox',
        'dropbox',
        'Dropbox (Work)',
        'Google Drive',
        'GoogleDrive',
        'OneDrive',
        'OneDrive - Example',
      ].map((name) => `/Volumes/Disk/${name}/deep/a.txt`),
    ]) {
      assert.equal(isCopiedAway(path), true, path);
      assert.equal((await fileAccess(path, 'Papers', local)).access, 'unknown', path);
    }
    const own = await fileAccess('/Users/example/Papers/a.txt', 'Papers', local);
    assert.deepEqual(own, { ref: 'Papers', access: 'only_owner', version: 'local' });
    assert.equal(
      (await fileAccess('/Users/example/Papers/a.txt', 'Papers', () => Promise.resolve(false))).access,
      'unknown',
    );
  });

  const list = [
    '/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)',
    '/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)',
    '/dev/disk5s2 on /Volumes/Disk (apfs, local, nodev, nosuid, journaled, noowners)',
    '//someone@server/share on /Volumes/Share (smbfs, nodev, nosuid, mounted by x)',
    '//someone@server/b on /Volumes/Disk/inner (smbfs, nodev, nosuid)',
    'someone@server: on /Volumes/Far (macfuse, local, synchronous)',
    '//someone@server/c on /Volumes/x (apfs, local) (smbfs, nodev)',
    'map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)',
  ].join('\n');
  const devices: Record<string, number> = {
    ...{ '/': 1, '/System/Volumes/Data': 2, '/Users': 2, '/Users/example': 2, '/Volumes/Disk': 3 },
    ...{ '/Volumes/Share': 4, '/Volumes/Disk/inner': 5, '/Volumes/Far': 6, '/Volumes/x (apfs, local)': 7 },
  };
  const deviceOf = (path: string): Promise<number> => {
    const dev = devices[path];
    return dev === undefined
      ? Promise.reject(Object.assign(new Error(path), { code: 'ENOENT' }))
      : Promise.resolve(dev);
  };
  const isLocal = macVolumes({ list: () => Promise.resolve(list), deviceOf });
  await t.test('a disk of this Mac, and no other volume', async () => {
    for (const path of ['/Users/example/Papers/new/a.txt', '/Volumes/Disk/a.txt', '/a.txt'])
      assert.equal(await isLocal(path), true, path);
    for (const path of [
      ...['/Volumes/Share/a.txt', '/Volumes/Disk/inner/a.txt', '/Volumes/Far/a.txt'],
      '/Volumes/x (apfs, local)/a.txt',
    ])
      assert.equal(await isLocal(path), false, path);
  });
  await t.test('what the list does not name is not local', async () => {
    const empty = macVolumes({ list: () => Promise.resolve(''), deviceOf });
    assert.equal(await empty('/Users/example/a.txt'), false);
    // Something was mounted between the two looks.
    devices['/Users/example'] = 9;
    assert.equal(await isLocal('/Users/example/a.txt'), false);
  });
  await t.test('the disk of this Mac, as the system lists it', ON_MAC, async () => {
    assert.equal(await macVolumes()(join(ownerRoot(t), 'none/a.txt')), true);
  });
});
