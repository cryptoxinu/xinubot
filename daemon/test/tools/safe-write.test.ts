import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { watchFaults } from '../../src/engine/fault.ts';
import { applyEdits, diffOf } from '../../src/tools/files/edit.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { countInside, moveTo } from '../../src/tools/files/move.ts';
import { present, replaceFile, requireUnchanged } from '../../src/tools/files/safe-write.ts';
import { search, walk } from '../../src/tools/files/search.ts';
import { macTrash } from '../../src/tools/files/trash.ts';
import { systemClock } from '../../src/clock.ts';
import { ownerRoot } from '../support/folders.ts';
import { codeIs } from '../support/temp-store.ts';

const bytes = (text: string): Buffer => Buffer.from(text);
const NEVER = new AbortController().signal;

test('safe_write.replaces', async (t) => {
  const file = join(ownerRoot(t), 'deep/new/a.txt');
  await replaceFile(file, bytes('one'), { old: null, folders: true });
  chmodSync(file, 0o640);
  await replaceFile(file, bytes('two'), { old: sha256(bytes('one')) });
  assert.equal(readFileSync(file, 'utf8'), 'two');
  assert.equal(statSync(file).mode & 0o777, 0o640);
  await assert.rejects(replaceFile(file, bytes('x'), { old: null }), codeIs('conflict'));
  await assert.rejects(replaceFile(file, bytes('x'), { old: sha256(bytes('one')) }), codeIs('conflict'));
  assert.deepEqual(readdirSync(join(file, '..')), ['a.txt']);
});

test('safe_write.links', async (t) => {
  const root = ownerRoot(t);
  writeFileSync(join(root, 'real'), 'x');
  symlinkSync(join(root, 'real'), join(root, 'link'));
  linkSync(join(root, 'real'), join(root, 'second'));
  await assert.rejects(
    replaceFile(join(root, 'link'), bytes('y'), { old: null }),
    codeIs('invalid_argument'),
  );
  await assert.rejects(
    replaceFile(join(root, 'second'), bytes('y'), { old: null }),
    codeIs('policy_blocked'),
  );
  await assert.rejects(moveTo(join(root, 'link'), join(root, 'b')), codeIs('invalid_argument'));
  assert.equal(readFileSync(join(root, 'real'), 'utf8'), 'x');
});

test('safe_write.changed_meanwhile', async (t) => {
  const root = ownerRoot(t);
  const file = join(root, 'a');
  writeFileSync(file, 'one');
  t.after(() => watchFaults(null));
  watchFaults((point) => {
    if (point === 'file_after_temp') writeFileSync(file, 'by the owner');
  });
  await assert.rejects(replaceFile(file, bytes('two'), { old: sha256(bytes('one')) }), codeIs('conflict'));
  assert.equal(readFileSync(file, 'utf8'), 'by the owner');
  assert.deepEqual(readdirSync(root), ['a']);
});

test('safe_write.killed', async (t) => {
  const root = ownerRoot(t);
  const module = join(import.meta.dirname, '../../src/tools/files/safe-write.ts');
  const code = `import { replaceFile } from ${JSON.stringify(module)};
    await replaceFile(process.argv[1], Buffer.from('new'), { old: process.argv[2] });`;
  await Promise.all(
    (['file_before_temp', 'file_after_temp', 'file_before_rename', 'file_after_rename'] as const).map(
      async (point) => {
        mkdirSync(join(root, point));
        const file = join(root, point, 'a');
        writeFileSync(file, 'old');
        const child = spawn(
          process.execPath,
          ['--input-type=module', '-e', code, file, sha256(bytes('old'))],
          {
            env: { XINU_FAULT: `${point}:1` },
          },
        );
        await once(child, 'exit');
        assert.equal(child.signalCode, 'SIGKILL');
        assert.equal(readFileSync(file, 'utf8'), point === 'file_after_rename' ? 'new' : 'old');
      },
    ),
  );
});

test('safe_write.expected', async (t) => {
  const file = join(ownerRoot(t), 'a');
  requireUnchanged(await present(file), undefined, 'a');
  assert.throws(() => requireUnchanged(null, 'x', 'a'), codeIs('conflict'));
  writeFileSync(file, 'one');
  const now = await present(file);
  assert.throws(() => requireUnchanged(now, undefined, 'a'), codeIs('conflict'));
  assert.throws(() => requireUnchanged(now, 'other', 'a'), codeIs('conflict'));
  requireUnchanged(now, sha256(bytes('one')), 'a');
});

test('edit.all_or_none', () => {
  const text = 'a b a\nc $& d';
  assert.deepEqual(applyEdits(text, [{ find: 'c $& d', replace: '$1' }]), {
    text: 'a b a\n$1',
    replacements: 1,
  });
  assert.deepEqual(applyEdits(text, [{ find: 'a', replace: 'x', all: true }]), {
    text: 'x b x\nc $& d',
    replacements: 2,
  });
  assert.throws(() => applyEdits(text, [{ find: 'a', replace: 'x' }]), /there 2 times/);
  assert.throws(
    () =>
      applyEdits(text, [
        { find: 'b', replace: 'x' },
        { find: 'z', replace: '' },
      ]),
    /edit 2 is not/,
  );
  const diff = diffOf('1\n2\n3\n4\n5\n6\n7', '1\n2\n3\n4\nfive\n6\n7');
  assert.equal(diff, 'From line 2\n  2\n  3\n  4\n- 5\n+ five\n  6\n  7');
  assert.match(diffOf(null, 'x\n'.repeat(1000)), /more lines are not shown/);
});

test('move.never_replaces', async (t) => {
  const root = ownerRoot(t);
  for (const f of ['a', 'b']) writeFileSync(join(root, f), f);
  mkdirSync(join(root, 'folder/.ssh'), { recursive: true });
  await assert.rejects(moveTo(join(root, 'a'), join(root, 'b')), codeIs('conflict'));
  await assert.rejects(moveTo(join(root, 'none'), join(root, 'c')), codeIs('not_found'));
  await moveTo(join(root, 'a'), join(root, 'c'));
  assert.ok(!existsSync(join(root, 'a')));
  assert.equal(readFileSync(join(root, 'c'), 'utf8'), 'a');
  await moveTo(join(root, 'folder'), join(root, 'other'));
  assert.ok(existsSync(join(root, 'other/.ssh')));
  assert.throws(() => countInside(join(root, 'other')), codeIs('policy_blocked'));
  assert.equal(countInside(root + '/b'), 1);
});

test('trash.missing_program', async (t) => {
  const root = ownerRoot(t);
  writeFileSync(join(root, 'a'), 'x');
  await assert.rejects(macTrash(join(root, 'none'))(join(root, 'a'), NEVER), codeIs('tool_failed'));
  // One that says it did it, and did not.
  await assert.rejects(macTrash('/usr/bin/true')(join(root, 'a'), NEVER), codeIs('tool_failed'));
  assert.ok(existsSync(join(root, 'a')));
});

test('search.finds', async (t) => {
  const root = ownerRoot(t);
  for (const f of ['in', '.git', 'node_modules', 'secret', 'elsewhere']) mkdirSync(join(root, f));
  writeFileSync(join(root, 'a.txt'), 'one\nTwo words\nthree two\n');
  writeFileSync(join(root, 'in/b.md'), 'two');
  for (const f of ['.git/x', 'node_modules/x', 'secret/x']) writeFileSync(join(root, f), 'two');
  writeFileSync(join(root, 'picture'), 'two\0');
  symlinkSync(join(root, 'secret'), join(root, 'in/link'));
  const o = { clock: systemClock, mayEnter: (p: string) => !p.endsWith('/secret'), signal: NEVER };
  const q = { query: 'two', in: 'content' as const, regex: false, limit: 50 };
  const all = await search(root, q, o);
  assert.deepEqual(all.matches, [
    { path: 'a.txt', line: 2, text: 'Two words' },
    { path: 'a.txt', line: 3, text: 'three two' },
    { path: 'in/b.md', line: 1, text: 'two' },
  ]);
  assert.deepEqual([all.skipped, all.truncated], [1, false]);
  assert.deepEqual((await search(root, { ...q, limit: 1 }, o)).truncated, true);
  assert.equal((await search(root, { ...q, regex: true, query: '^tw' }, o)).matches.length, 2);
  assert.equal((await search(root, { ...q, glob: '*.md' }, o)).matches.length, 1);
  assert.equal((await search(root, { ...q, glob: 'in/**' }, o)).matches.length, 1);
  assert.deepEqual((await search(root, { ...q, in: 'name', query: 'b.m' }, o)).matches, [
    { path: 'in/b.md' },
  ]);
  await assert.rejects(search(root, { ...q, regex: true, query: '(' }, o), codeIs('invalid_argument'));
  const names = await Array.fromAsync(walk(root, { ...o, depth: 1 }), (e) => e.path);
  assert.deepEqual(names, ['.git', 'a.txt', 'elsewhere', 'in', 'node_modules', 'picture']);
});

test('search.whole_lines', async (t) => {
  const root = ownerRoot(t);
  const row = `${'cell,'.repeat(2040)}needle-9,end`;
  writeFileSync(join(root, 'wide.csv'), `head\n${row}\n`);
  const o = { clock: systemClock, mayEnter: () => true, signal: NEVER };
  for (const [query, regex] of [
    ['needle-9', false],
    ['needle-\\d', true],
  ] as const) {
    const { matches } = await search(root, { query, regex, in: 'content', limit: 5 }, o);
    assert.equal(matches[0]?.line, 2, query);
    // What was found is in what is shown of the line.
    assert.match(matches[0].text ?? '', /needle-9/);
    assert.ok((matches[0].text ?? '').length < 400);
  }
});

test('search.says_what_it_left_out', async (t) => {
  const root = ownerRoot(t);
  for (const f of ['a', 'b', 'c', '.git', 'closed', 'locked']) mkdirSync(join(root, f));
  for (const f of ['a/1', 'b/2', 'c/3']) writeFileSync(join(root, f), 'word');
  writeFileSync(join(root, '.env'), 'word');
  chmodSync(join(root, 'locked'), 0);
  const mayEnter = (p: string): boolean => !/closed|[.]env/.test(p);
  const o = { clock: systemClock, mayEnter, signal: NEVER };
  const q = { query: 'word', in: 'content' as const, regex: false, limit: 50 };
  const all = await search(root, q, o);
  chmodSync(join(root, 'locked'), 0o700);
  assert.deepEqual([all.matches.length, all.skipped, all.skippedFolders], [3, 1, 3]);
  assert.deepEqual([all.truncated, all.isCut], [false, false]);
  // The last folder is behind the most that one search looks at.
  const some = await search(root, q, { ...o, most: 9 });
  assert.deepEqual([some.matches.length, some.truncated, some.isCut], [2, true, true]);
  const none = await search(root, { ...q, query: 'nowhere' }, { ...o, most: 9 });
  assert.deepEqual([none.matches, none.truncated], [[], true]);
});

test('search.endless_pattern', async (t) => {
  const root = ownerRoot(t);
  writeFileSync(join(root, 'a'), `${'a'.repeat(60)}!`);
  // Its clock is ahead, so that nobody waits the 5 seconds.
  const clock = {
    now: () => systemClock.now(),
    elapsed: () => systemClock.elapsed(),
    setTimer: (ms: number, fn: () => void) => systemClock.setTimer(ms / 20, fn),
  };
  const o = { clock, mayEnter: () => true, signal: NEVER };
  await assert.rejects(
    search(root, { query: '^(a+)+$', in: 'content', regex: true, limit: 5 }, o),
    /takes too long/,
  );
});
