import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openArchive } from '../../src/bots/import/archive.ts';
import { scanFolder } from '../../src/bots/import/scan.ts';
import { LIMITS } from '../../src/bots/import/sorting.ts';
import { Unread } from '../../src/bots/import/types.ts';
import { importStart } from '../support/import-lab.ts';
import { A_LINK, NOTE_KEY, oldFolder, zipOf } from '../support/old-assistant.ts';
import { ownerRoot } from '../support/folders.ts';
import { onEnd } from '../support/on-end.ts';
import { tempRoot } from '../support/temp-store.ts';
import { Refused } from '../support/scripted-client.ts';

const reasonOf = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => 'read',
    (e: unknown) => (e instanceof Unread ? e.reason : Promise.reject(e as Error)),
  );

test('import.archive_hostile: links, paths that leave it, names that come twice and sizes that lie (ST-37)', async () => {
  const big = Buffer.alloc(LIMITS.file + 1, 'a');
  const zip = openArchive(
    zipOf([
      { name: 'a/MEMORY.md', data: '- One\n' },
      { name: 'a/link.md', data: '/etc/hosts', mode: A_LINK },
      { name: 'a/../../up.md', data: 'x' },
      { name: '/etc/top.md', data: 'x' },
      { name: 'a\\b.md', data: 'x' },
      { name: 'a/memory.md', data: '- Two\n' },
      { name: 'a/notes/big.md', data: big, size: 10 },
      { name: 'a/notes/small.md', data: 'x'.repeat(5_000), size: 10 },
      { name: 'a/notes/honest.md', data: big },
      { name: 'a/notes/locked.md', data: 'x', flags: 0x801 },
      { name: 'a/node_modules/x/index.js', data: 'x' },
      { name: 'a/node_modules/y/index.js', data: 'x' },
      { name: 'a/.env', data: 'x' },
    ]),
    'archive',
  );
  const faults = Object.fromEntries(zip.entries.map((e) => [e.path, e.fault]));
  assert.deepEqual(faults, {
    'MEMORY.md': undefined,
    'link.md': 'link',
    'a/../../up.md': 'invalid',
    '/etc/top.md': 'invalid',
    'a\\b.md': 'invalid',
    'memory.md': 'invalid',
    'notes/big.md': undefined,
    'notes/small.md': undefined,
    'notes/honest.md': 'too_large',
    'notes/locked.md': 'unreadable',
    'node_modules/': 'not_converted',
    '.env': 'sensitive_path',
  });
  assert.equal(Buffer.from(await zip.read('MEMORY.md')).toString(), '- One\n');
  assert.equal(await reasonOf(zip.read('notes/big.md')), 'too_large');
  // Many of these would hold more than all files of an import may.
  assert.equal(await reasonOf(zip.read('notes/small.md')), 'too_large');
  for (const path of ['link.md', '/etc/top.md', 'a/../../up.md'])
    assert.equal(await reasonOf(zip.read(path)), 'unreadable');
});

test('import.archive_hostile: what is no whole archive fails as a whole, and nothing is asked for', async (t) => {
  const x = await importStart(t);
  const whole = zipOf([{ name: 'MEMORY.md', data: '- One\n' }]);
  for (const bytes of [Buffer.from('not a zip'), whole.subarray(0, whole.length - 30)]) {
    const { state, report } = await x.bring({ archive: await x.upload(bytes) });
    assert.deepEqual([state, report['error']], ['failed', 'invalid_argument']);
  }
  await assert.rejects(
    x.bring({ archive: 'ab'.repeat(32) }),
    (e) => e instanceof Refused && e.code === 'not_found',
  );
  assert.deepEqual(x.waiting(), []);
});

test('import.folder_hostile: a link, a pipe, a deep tree and a line without an end hold nothing up', async (t) => {
  const x = await importStart(t);
  const deep = Array.from({ length: 12 }, (_, n) => `d${n}`).join('/');
  const root = oldFolder(t, {
    'MEMORY.md': `- ${'word '.repeat(60_000)}\n- One\n- <script>alert(1)</script> [x](javascript:alert(1))\n`,
    [`${deep}/MEMORY.md`]: '- Never read\n',
    'notes/closed.md': 'x',
  });
  symlinkSync('/etc', join(root, 'notes', 'all'));
  symlinkSync(root, join(root, 'round'));
  execFileSync('/usr/bin/mkfifo', [join(root, 'notes', 'pipe.md')]);
  chmodSync(join(root, 'notes', 'closed.md'), 0);
  const { state, report } = await x.bring({ root });
  assert.equal(state, 'ready', JSON.stringify(report));
  const of = (source: string) => report.items.find((i) => i.source === source);
  assert.equal(of('notes/all')?.reason, 'link');
  assert.equal(of('round')?.reason, 'link');
  assert.equal(of('notes/pipe.md')?.reason, 'unreadable');
  assert.equal(of('d0/d1/d2/d3/d4/d5/d6/d7/d8/')?.reason, 'over_limit');
  if (process.getuid?.() !== 0) assert.equal(of('notes/closed.md')?.reason, 'unreadable');
  assert.equal(x.d.script.seen.length, 0);
});

test('import.root: the disk, the home folder, a file, a place that is not there and the data of the daemon are refused', async (t) => {
  const x = await importStart(t);
  const folder = ownerRoot(t);
  writeFileSync(join(folder, 'file.md'), 'x');
  symlinkSync(x.d.root, join(folder, 'mine'));
  const closed = join(folder, 'closed');
  mkdirSync(closed, { mode: 0 });
  onEnd(t, () => chmodSync(closed, 0o700));
  const said = async (root: string): Promise<unknown[]> => {
    const { state, report } = await x.bring({ root });
    return [state, report['error'], (report['details'] as { reason?: string } | undefined)?.reason];
  };
  const refused = (reason: string): unknown[] => ['failed', 'invalid_argument', reason];
  assert.deepEqual(await said('/'), refused('whole_disk'));
  assert.deepEqual(await said(homedir()), refused('home_folder'));
  assert.deepEqual(await said(join(folder, 'file.md')), refused('no_folder'));
  assert.deepEqual(await said(join(folder, 'gone')), refused('no_folder'));
  assert.deepEqual(await said('some/folder'), refused('no_folder'));
  assert.deepEqual(await said(join(x.d.root, 'home')), refused('own_data'));
  assert.deepEqual(await said(join(folder, 'mine')), refused('own_data'), 'through a link');
  if (process.getuid?.() !== 0) {
    assert.deepEqual(await said('/usr'), refused('not_yours'));
    assert.deepEqual(await said(closed), ['failed', 'permission_missing', 'closed']);
  }
  assert.deepEqual(x.waiting(), []);
});

test('template.not_built: a bot that another product has exported is refused by name, and so is any other field', async (t) => {
  const x = await importStart(t);
  const refused = (field: string) => (e: unknown) =>
    e instanceof Refused && e.code === 'invalid_argument' && JSON.stringify(e.answer.body).includes(field);
  const root = ownerRoot(t);
  await assert.rejects(x.bring({ template: 'ab'.repeat(32) }), refused('template'));
  await assert.rejects(x.bring({ root, run: true }), refused('input'));
  await assert.rejects(x.bring({ root, text: 'x' }), refused('root'));
  await assert.rejects(x.bring({ root, space: 'moon' }), refused('space'));
  await assert.rejects(x.bring({ root, defaultZone: 'Mars/Base' }), refused('defaultZone'));
  await assert.rejects(x.bring({ root, targetBot: 'nobody' }));
  assert.equal(x.count('SELECT count(*) FROM imports'), 0);
});

test('import.changing_file: a file that another one replaced since is read once more, and one that is a link by now is not', async (t) => {
  const root = ownerRoot(t);
  for (const name of ['new.md', 'link.md', 'long.md']) writeFileSync(join(root, name), 'old');
  const own = tempRoot(t);
  mkdirSync(own);
  const source = await scanFolder(root, own);
  assert.deepEqual(
    source.entries.map((e) => e.path),
    ['link.md', 'long.md', 'new.md'],
  );
  const replace = (name: string, how: (path: string) => void): void => {
    execFileSync('/bin/rm', [join(root, name)]);
    // So that the disk does not give the number of the old file to the next one.
    writeFileSync(join(root, `other-${name}`), 'x');
    how(join(root, name));
  };
  replace('new.md', (p) => writeFileSync(p, 'new'));
  replace('link.md', (p) => symlinkSync('/etc/hosts', p));
  writeFileSync(join(root, 'long.md'), Buffer.alloc(LIMITS.file + 1));
  assert.equal(Buffer.from(await source.read('new.md')).toString(), 'new');
  assert.equal(await reasonOf(source.read('link.md')), 'link');
  assert.equal(await reasonOf(source.read('long.md')), 'too_large');
});

test('import.secrets: with no vault a key is left out, and stands nowhere', async (t) => {
  const x = await importStart(t, { without: ['vault'] });
  const { state, report, id } = await x.bring({ text: `You like tea.\nYour key is ${NOTE_KEY}` });
  assert.equal(state, 'ready', JSON.stringify(report));
  assert.deepEqual(
    report.items.map((i) => i.reason ?? i.as),
    ['fact', 'secret_only'],
  );
  assert.equal(JSON.stringify(x.d.rows('SELECT * FROM proposals')).includes(NOTE_KEY), false);
  assert.equal((await x.list(id)).known.length, 1);
  assert.equal(
    x.count('SELECT count(*) FROM imports WHERE source_blob IS NOT NULL'),
    0,
    'the pasted text stays',
  );
});
