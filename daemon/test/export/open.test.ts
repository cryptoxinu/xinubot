import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { sealFor } from '../../src/backup/seal.ts';
import { readOpeningKey } from '../../src/export/key.ts';
import { openExport } from '../../src/export/open.ts';
import { type Part, partsIn, tarOf } from '../../src/export/tar.ts';
import { type ExportLab, decrypted, exportLab, filesIn, newExportKey } from '../support/export-lab.ts';

const reasonOf = (e: unknown): string | undefined => (e as { details?: { reason?: string } }).details?.reason;
/** What opening leaves in the folder around it, besides what was there. */
async function tried(
  lab: ExportLab,
  file: string,
  key: string,
  name = 'opened',
): Promise<{ reason: string | undefined; left: string[] }> {
  const before = readdirSync(lab.outside);
  const folder = join(lab.outside, name);
  const reason = await openExport({ file, key, folder, mark: () => Promise.resolve() }).then(
    () => 'opened',
    (e: unknown) => reasonOf(e) ?? String(e),
  );
  return { reason, left: readdirSync(lab.outside).filter((n) => !before.includes(n)) };
}
const REFUSED = { reason: 'export_damaged', left: [] };

async function small(
  lab: ExportLab,
  words = 'the words',
): Promise<{ file: string; key: string; data: Buffer }> {
  const key = await newExportKey();
  await lab.say(lab.chat('work', 'Plans'), words);
  const file = join(lab.outside, `${words}.tar.age`);
  await lab.make('work', { to: file, recipients: [key.recipient] });
  return { file, key: key.text, data: readFileSync(file) };
}

test('export.damaged: a changed byte, a file cut short or a part of another export leaves nothing behind', async (t) => {
  const lab = await exportLab(t);
  const { key, data } = await small(lab);
  const second = await small(lab, 'other words');
  // Behind it the sealed bytes begin: a nonce, and then parts of 64 KiB.
  const start = data.indexOf('\n', data.indexOf('\n--- ') + 1) + 1;
  assert.ok(start > 100 && start < 600 && data.length > start + 4000);
  const at = [...Array(start + 16).keys()];
  for (let i = start + 16; i < data.length; i += 97) at.push(i);
  at.push(data.length - 1);
  const file = join(lab.outside, 'try.tar.age');
  writeFileSync(file, '');
  const check = async (bytes: Buffer, what: string, isOneOf = ['export_damaged']): Promise<void> => {
    writeFileSync(file, bytes);
    const { reason, left } = await tried(lab, file, key);
    assert.deepEqual([isOneOf.includes(reason ?? ''), left], [true, []], `${what}: ${reason}`);
  };
  for (const i of at) {
    const changed = Buffer.from(data);
    changed[i] = (changed[i] ?? 0) ^ 1;
    // In the lines of the locks a changed byte can make it an export for somebody else.
    await check(changed, `byte ${i}`, i < start ? ['export_damaged', 'other_export'] : undefined);
    await check(data.subarray(0, i), `cut at ${i}`);
  }
  await check(Buffer.concat([data, Buffer.from('x')]), 'one byte more');
  const its = second.data.indexOf('\n', second.data.indexOf('\n--- ') + 1) + 1;
  await check(Buffer.concat([data.subarray(0, start), second.data.subarray(its)]), 'the body of another');
  // And as it was made it opens.
  writeFileSync(file, data);
  assert.equal((await tried(lab, file, key)).reason, 'opened');
});

const textOf = (path: string, text: string): Part => {
  const data = Buffer.from(text);
  return { path, size: data.length, data: [data] };
};
const inventoryOf = (parts: Part[], more: object = {}): Part =>
  textOf(
    'inventory.json',
    JSON.stringify({
      ...{ version: 1, space: 'work', at: 0, leftOut: [] },
      files: parts.map((p) => {
        const sha256 = createHash('sha256')
          .update(Buffer.concat([...(p.data as Uint8Array[])]))
          .digest('hex');
        return { path: p.path, size: p.size, sha256 };
      }),
      ...more,
    }),
  );
async function* each<T>(items: readonly T[]): AsyncGenerator<T> {
  for (const item of items) yield await Promise.resolve(item);
}
async function bytesOf(parts: Part[]): Promise<Buffer> {
  const all: Uint8Array[] = [];
  for await (const chunk of tarOf(each(parts), 0)) all.push(Uint8Array.from(chunk));
  return Buffer.concat(all);
}

test('export.hostile_archive: an archive of somebody else writes nothing outside, and nothing at all', async (t) => {
  const lab = await exportLab(t);
  const key = await newExportKey();
  const file = join(lab.outside, 'made.tar.age');
  const open = async (tar: Buffer, name = 'new'): Promise<{ reason: string | undefined; left: string[] }> => {
    rmSync(file, { force: true });
    await sealFor(ReadableStream.from<Uint8Array>([Uint8Array.from(tar)]), file, [key.recipient]);
    return tried(lab, file, key.text, name);
  };
  const good = [textOf('a.txt', 'one'), textOf('b/c.txt', 'two')];
  assert.equal((await open(await bytesOf([...good, inventoryOf(good)]), 'opened')).reason, 'opened');
  assert.deepEqual([...filesIn(join(lab.outside, 'opened')).keys()], ['a.txt', 'b/c.txt', 'inventory.json']);
  mkdirSync(join(lab.outside, 'kept'));
  writeFileSync(join(lab.outside, 'kept', 'mine.txt'), 'mine');

  for (const path of [
    '../out.txt',
    '/out.txt',
    'a/../../out.txt',
    './a',
    'a//b',
    'a/',
    '..',
    'a\\b',
    'a\u0007',
    '',
  ]) {
    const parts = [textOf(path, 'evil')];
    assert.deepEqual(await open(await bytesOf([...parts, inventoryOf(parts)])), REFUSED, path);
  }
  const doubled: [string, string][] = [
    ['a.txt', 'a.txt'],
    ['a.txt', 'A.TXT'],
    ['caf\u00e9', 'cafe\u0301'],
    ['a', 'a/b'],
    ['a/b', 'a'],
  ];
  for (const [one, two] of doubled) {
    const parts = [textOf(one, 'one'), textOf(two, 'two')];
    assert.deepEqual(await open(await bytesOf([...parts, inventoryOf(parts)])), REFUSED, `${one}, ${two}`);
  }
  // Links, devices, folders and whatever else a header can say.
  for (const type of ['1', '2', '3', '4', '5', '6', '7', 'g', 'L', 'K', '\0'])
    assert.deepEqual(await open(retyped(await bytesOf([...good, inventoryOf(good)]), type)), REFUSED, type);
  // The inventory is there, stands last and says what there is.
  const bad: [string, Part[]][] = [
    ['none', good],
    ['one behind it', [...good, inventoryOf(good), textOf('z.txt', 'late')]],
    ['two of them', [...good, inventoryOf(good), inventoryOf(good)]],
    ['one file less', [...good, inventoryOf(good.slice(1))]],
    ['one file more', [...good, inventoryOf([...good, textOf('d', '')])]],
    ['other bytes', [textOf('a.txt', 'One'), ...good.slice(1), inventoryOf(good)]],
    ['no list', [...good, textOf('inventory.json', '{"version":1,"space":"work","at":0}')]],
    ['no JSON', [...good, textOf('inventory.json', '{')]],
    ['nothing', []],
  ];
  for (const [what, parts] of bad) assert.deepEqual(await open(await bytesOf(parts)), REFUSED, what);
  const newer = await open(await bytesOf([...good, inventoryOf(good, { version: 2 })]));
  assert.deepEqual(newer, { reason: 'export_newer', left: [] });
  assert.equal(readFileSync(join(lab.outside, 'kept', 'mine.txt'), 'utf8'), 'mine');
});
/** The first header says that it is of another kind, and its sum agrees. */
function retyped(tar: Buffer, type: string): Buffer {
  const changed = Buffer.from(tar);
  changed.write(type, 156, 'latin1');
  changed.write('        ', 148, 'latin1');
  const sum = changed.subarray(0, 512).reduce((all, byte) => all + byte, 0);
  changed.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  return changed;
}

test('export.folder: it opens into a folder that is new or empty, and into no other', async (t) => {
  const lab = await exportLab(t);
  const { file, key } = await small(lab);
  const mark = (): Promise<void> => Promise.resolve();
  const full = join(lab.outside, 'full');
  mkdirSync(full);
  writeFileSync(join(full, 'mine.txt'), 'mine');
  await assert.rejects(openExport({ file, key, folder: full, mark }), { code: 'invalid_argument' });
  assert.deepEqual([...filesIn(full)], [['mine.txt', 'mine']]);
  const empty = join(lab.outside, 'empty');
  mkdirSync(empty);
  await openExport({ file, key, folder: empty, mark });
  assert.ok(existsSync(join(empty, 'Start Here.html')));
  // A sign that cannot be put on the files is no reason to leave half of them.
  const marked = join(lab.outside, 'marked');
  await assert.rejects(
    openExport({ file, key, folder: marked, mark: () => Promise.reject(new Error('no such program')) }),
  );
  assert.ok(!existsSync(marked) && readdirSync(lab.outside).every((n) => !n.startsWith('.marked')));
  await assert.rejects(openExport({ file: join(lab.outside, 'none'), key, folder: marked, mark }), {
    code: 'not_found',
  });
});

test('export.other_programs: the library for age and the tar of the system open it, without a line of ours', async (t) => {
  const lab = await exportLab(t);
  const title = `Ä long title ${'of many words '.repeat(12)}🏝`;
  await lab.say(lab.chat('work', title), 'the words', { name: 'ü.txt', data: Buffer.from('the bytes') });
  const key = await newExportKey();
  const file = join(lab.outside, 'one.tar.age');
  await lab.make('work', { to: file, recipients: [key.recipient] });
  const tar = await decrypted(file, readOpeningKey(key.text).identity);
  const theirs = join(lab.outside, 'theirs');
  mkdirSync(theirs);
  const run = spawnSync('tar', ['-xf', '-', '-C', theirs], { input: tar });
  assert.equal(run.status, 0, String(run.stderr));
  const ours = join(lab.outside, 'ours');
  await openExport({ file, key: key.text, folder: ours, mark: () => Promise.resolve() });
  const files = filesIn(ours);
  // The tar of a Mac writes an umlaut as a letter and its dots. To its file system that is the same name.
  const named = (all: typeof files) => new Map([...all].map(([path, data]) => [path.normalize('NFC'), data]));
  assert.deepEqual(named(filesIn(theirs)), named(files));
  assert.ok([...files.keys()].some((p) => p.length > 150 && p.startsWith('Chats/')));
});

test('export.tar: what is written is read again, of every size around a block', async () => {
  const parts = [0, 1, 511, 512, 513, 1024, 70_000].map((size, i) => {
    const data = Buffer.alloc(size, i + 1);
    return { path: i % 2 === 0 ? `f/${i}` : `Ordner/ü${'x'.repeat(200)}${i}`, size, data: [data] };
  });
  const tar = await bytesOf(parts);
  for (const step of [1000, 512, 70_001]) {
    const chunks = Array.from({ length: Math.ceil(tar.length / step) }, (_, i) =>
      tar.subarray(i * step, (i + 1) * step),
    );
    const read: [string, Buffer][] = [];
    for await (const p of partsIn(each(chunks))) {
      const all: Uint8Array[] = [];
      for await (const c of p.data) all.push(Uint8Array.from(c));
      read.push([p.path, Buffer.concat(all)]);
    }
    assert.deepEqual(
      read,
      parts.map((p) => [p.path, p.data[0]]),
    );
  }
  const longer = { path: 'a', size: 3, data: [Buffer.from('four')] };
  await assert.rejects(bytesOf([longer]), { code: 'tool_failed' });
  await assert.rejects(bytesOf([{ ...longer, size: 5 }]), { code: 'tool_failed' });
});
