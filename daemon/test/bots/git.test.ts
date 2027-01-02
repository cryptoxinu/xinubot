import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { readCommit, writeCommit } from '../../src/bots/git/commits.ts';
import { Objects } from '../../src/bots/git/objects.ts';
import { readPack, writePack } from '../../src/bots/git/pack-file.ts';
import { patched } from '../../src/bots/git/packs.ts';
import { blobAt, changedTree, filesUnder, treeDiff } from '../../src/bots/git/trees.ts';
import { gitIn } from '../support/real-git.ts';
import { codeIs, randomFrom, tempRoot } from '../support/temp-store.ts';

function repository(t: TestContext): { dir: string; objects: Objects } {
  const dir = tempRoot(t);
  mkdirSync(dir, { recursive: true });
  gitIn(dir, 'init', '--quiet', '--initial-branch=main');
  return { dir, objects: new Objects(join(dir, '.git', 'objects')) };
}

test('home.git_reads_what_we_write', (t) => {
  const { dir, objects } = repository(t);
  const random = randomFrom(7);
  const files = new Map<string, string>();
  let tree: string | null = null;
  let parent: string | null = null;
  // Folders whose names sort differently with and without their slash, and folders that come to be empty.
  const names = ['a', 'a.b/x', 'a-b', 'b/a', 'b/a.b', 'b/a/c', 'c/d/e/f', 'c/d.e', 'z'].map(
    (n) => `f-${n}/g`,
  );
  for (let i = 0; i < 60; i++) {
    const path = names[random(names.length)] ?? '';
    const text = random(3) === 0 ? null : `line ${i}\n`.repeat(1 + random(30));
    const change = new Map([[path, text === null ? null : objects.write('blob', Buffer.from(text))]]);
    if (text === null) files.delete(path);
    else files.set(path, text);
    tree = changedTree(objects, tree, change);
    parent = writeCommit(objects, { tree, parent, at: 1_800_000_000_000 + i * 1000, message: `n ${i}\n` });
  }
  gitIn(dir, 'update-ref', 'refs/heads/main', parent ?? '');
  gitIn(dir, 'fsck', '--strict', '--full');
  assert.deepEqual(gitIn(dir, 'ls-tree', '-r', '--name-only', 'main').split('\n'), [...files.keys()].sort());
  for (const [path, text] of files) assert.equal(gitIn(dir, 'show', `main:${path}`), text.trim());
  // The owner tidies up: the objects now lie in a pack, as differences to each other.
  gitIn(dir, 'gc', '--quiet', '--prune=now');
  const packed = new Objects(join(dir, '.git', 'objects'));
  assert.equal(gitIn(dir, 'count-objects'), '0 objects, 0 kilobytes');
  const packs = readdirSync(join(dir, '.git/objects/pack')).filter((n) => n.endsWith('.idx'));
  const verified = gitIn(dir, 'verify-pack', '-v', ...packs.map((n) => join('.git/objects/pack', n)));
  assert.match(verified, /^chain length/m, 'it holds differences');
  let commit: string | null = parent;
  for (let i = 59; commit !== null; i--) {
    const c = readCommit(packed, commit);
    assert.equal(c.message, `n ${i}\n`);
    for (const oid of filesUnder(packed, c.tree).values()) packed.body(oid, 'blob');
    commit = c.parent;
  }
  assert.deepEqual([...filesUnder(packed, tree ?? '').keys()].sort(), [...files.keys()].sort());
});

test('home.pack_is_a_pack: a long history lets other work have its turn', async () => {
  const bodies = Array.from({ length: 1500 }, (_, n) => ({
    type: 'blob' as const,
    body: Buffer.from(`${n} a line of a note\n`.repeat(200)),
  }));
  let turns = 0;
  const other = setInterval(() => (turns += 1), 1);
  try {
    await writePack(bodies);
  } finally {
    clearInterval(other);
  }
  assert.ok(turns > 1, 'nothing else ran meanwhile');
});

test('home.pack_is_a_pack', async (t) => {
  const { dir, objects } = repository(t);
  const bodies = [0, 1, 15, 16, 2047, 2048, 300_000].map((n) => Buffer.alloc(n, 'abcdefg '));
  const pack = await writePack(bodies.map((body) => ({ type: 'blob', body })));
  writeFileSync(join(dir, 'p.pack'), pack);
  gitIn(dir, 'index-pack', '--strict', 'p.pack');
  const back: Buffer[] = [];
  for await (const o of readPack(pack)) back.push(o.body);
  assert.deepEqual(back, bodies);
  const broken = Buffer.from(pack);
  broken.writeUInt8(broken.readUInt8(40) ^ 1, 40);
  await assert.rejects(readPack(broken).next(), codeIs('tool_failed'));
  assert.equal(objects.has('0'.repeat(40)), false);
});

test('home.differences: every step brings something, and none reaches beyond its source or beyond the size', () => {
  const base = Buffer.from('x'.repeat(100));
  const [from, to] = [100, 100];
  const all = [0x90, 100];
  const made = (...steps: number[][]): Buffer => patched(base, Buffer.from([from, to, ...steps.flat()]));
  assert.deepEqual(made(all), base);
  assert.deepEqual(made([0x90, 99], [1, 65]).toString(), `${'x'.repeat(99)}A`);
  const bad: [string, number[][]][] = [
    ['a step of nothing', [[0], all]],
    ['a step of nothing behind the last', [all, [0]]],
    ['a copy from behind the end', [[0x91, 100, 5], all]],
    [
      'one from behind the end that fits the size',
      [
        [0x91, 100, 5],
        [0x90, 95],
      ],
    ],
    [
      'a copy that goes over the end',
      [
        [0x91, 90, 50],
        [0x90, 90],
      ],
    ],
    [
      'words that are not there',
      [
        [0x90, 98],
        [2, 65],
      ],
    ],
    ['more than the size', [all, all]],
    ['one byte more than the size', [all, [1, 65]]],
    ['less than the size', [[0x90, 99]]],
  ];
  for (const [what, steps] of bad) assert.throws(() => made(...steps), codeIs('tool_failed'), what);
});

test('home.damaged_object_is_an_error', (t) => {
  const { dir, objects } = repository(t);
  const [one, two] = ['one', 'two'].map((s) => objects.write('blob', Buffer.from(s)));
  const path = (oid = ''): string => join(dir, '.git/objects', oid.slice(0, 2), oid.slice(2));
  execFileSync('/bin/cp', [path(two), path(one)]);
  assert.throws(() => objects.read(one ?? ''), codeIs('tool_failed'));
  assert.throws(() => objects.read('f'.repeat(40)), codeIs('tool_failed'));
  assert.throws(() => objects.read('../../etc'), codeIs('tool_failed'));
});

test('home.tree_diff', (t) => {
  const { objects } = repository(t);
  const blob = (s: string): string => objects.write('blob', Buffer.from(s));
  const a = changedTree(
    objects,
    null,
    new Map([
      ['x', blob('1')],
      ['d/y', blob('2')],
      ['e/z', blob('3')],
    ]),
  );
  const b = changedTree(
    objects,
    a,
    new Map([
      ['x', null],
      ['x/in', blob('4')],
      ['d/y', blob('5')],
    ]),
  );
  assert.deepEqual([...treeDiff(objects, a, b).keys()].sort(), ['d/y', 'x', 'x/in']);
  assert.equal(blobAt(objects, b, 'x'), null);
  assert.equal(blobAt(objects, b, 'e/z'), blob('3'));
  assert.equal(blobAt(objects, b, 'e/z/no'), null);
});
