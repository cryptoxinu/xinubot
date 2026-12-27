import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { leftOut, unpackInto } from '../../src/mcp/extensions/archive.ts';
import { A_LINK, type ZipEntry, zipOf } from '../support/old-assistant.ts';
import { newFolder } from './support.ts';

const MB = 1_000_000;
const plain = (name: string, more: Partial<ZipEntry> = {}): ZipEntry => ({ name, data: 'x', ...more });

test('import.attacks: one entry that is no plain file at a plain place refuses the whole archive', async (t) => {
  const cases: Record<string, [ZipEntry[], RegExp]> = {
    'a path up': [[plain('../out.md')], /leads out/],
    'a path up in the middle': [[plain('a/../../out.md')], /leads out/],
    'a path that stays, but goes up': [[plain('a/../b.md')], /leads out/],
    'an absolute path': [[plain('/tmp/out.md')], /does not begin in/],
    'a drive': [[plain('C:/out.md')], /does not begin in/],
    'a backslash': [[plain('a\\..\\out.md')], /odd name/],
    'a line break in a name': [[plain('a\nb.md')], /odd name/],
    'a zero in a name': [[plain('a\0b.md')], /odd name/],
    'an empty part': [[plain('a//b.md')], /is none/],
    'a link': [[plain('a.md', { data: '/etc', mode: A_LINK })], /holds a link/],
    'a link to a folder, and a file through it': [
      [plain('a', { data: '/tmp', mode: A_LINK }), plain('a/b.md')],
      /holds a link/,
    ],
    'a device': [[plain('null', { mode: 0o020666 })], /cannot be read/],
    'a pipe': [[plain('pipe', { mode: 0o010666 })], /cannot be read/],
    'a locked file': [[plain('a.md', { flags: 0x801 })], /cannot be read/],
    'capitals alone': [[plain('Read.md'), plain('read.md')], /same but for/],
    'capitals in a folder': [[plain('A/x.md'), plain('a/y.md')], /same but for/],
    'two ways to write one letter': [[plain('ﬁle.md'), plain('file.md')], /same but for/],
    'an accent in two ways': [[plain('caf\u00e9.md'), plain('cafe\u0301.md')], /there twice/],
    'one name twice': [[plain('a.md'), plain('a.md', { data: 'y' })], /there twice/],
    'a file that is a folder too': [[plain('a'), plain('a/b.md')], /there twice/],
    'a folder that is a file too': [[plain('a/b.md'), plain('a')], /there twice/],
    'folders without end': [[plain(`${'d/'.repeat(40)}x.md`)], /too deep/],
    'a name that no disk takes': [[plain(`${'n'.repeat(300)}.md`)], /too long a name/],
    'too many files': [Array.from({ length: 2001 }, (_, n) => plain(`f${n}.md`)), /more than 2,000/],
    'a file that is too large': [[plain('a.bin', { data: Buffer.alloc(10 * MB + 1) })], /larger than 10 MB/],
    'a file that lies about its size': [
      [plain('a.bin', { data: Buffer.alloc(10 * MB + 1), size: 1 })],
      /larger than 10 MB/,
    ],
    'many files that are too much together': [
      Array.from({ length: 6 }, (_, n) => plain(`f${n}.bin`, { data: Buffer.alloc(9 * MB) })),
      /larger than 50 MB/,
    ],
    'an attack in what is left out': [[plain('ok.md'), plain('__MACOSX/../../out.md')], /leads out/],
  };
  for (const [what, [entries, why]] of Object.entries(cases)) {
    const around = newFolder(t);
    // The bad entry comes last as well, so that one is found before anything is written.
    await assert.rejects(unpackInto(zipOf([plain('first.md'), ...entries]), join(around, 'in')), why, what);
    const isLimit = /larger than/.test(why.source);
    if (!isLimit) assert.deepEqual(readdirSync(around), [], `${what}: nothing was written`);
    assert.ok(!existsSync(join(around, 'out.md')), what);
  }
  await assert.rejects(unpackInto(Buffer.from('no archive at all'), newFolder(t)), /no whole zip/);
});

test('import.attacks: a sound archive comes out byte by byte, and one inside it stays a file', async (t) => {
  const root = newFolder(t);
  const inner = zipOf([plain('../../out.md')]);
  const { left } = await unpackInto(
    zipOf([
      ...[{ name: 'p/', mode: 0o040755 }, plain('p/a.md', { data: 'one' })],
      ...[plain('p/run.sh', { mode: 0o100755 }), plain('p/more.zip', { data: inner })],
      ...[plain('__MACOSX/p/._a.md'), plain('p/.DS_Store'), plain('p/.git/config')],
    ]),
    root,
  );
  assert.deepEqual((readdirSync(root, { recursive: true }) as string[]).sort(), [
    ...['p', 'p/a.md', 'p/more.zip', 'p/run.sh'],
  ]);
  assert.equal(readFileSync(join(root, 'p/a.md'), 'utf8'), 'one');
  assert.deepEqual(readFileSync(join(root, 'p/more.zip')), inner);
  assert.equal(statSync(join(root, 'p/run.sh')).mode & 0o777, 0o700);
  assert.deepEqual(left.sort(), ['__MACOSX', 'p/.DS_Store', 'p/.git']);
  assert.equal(leftOut('docs/.gitignore'), null);
});
