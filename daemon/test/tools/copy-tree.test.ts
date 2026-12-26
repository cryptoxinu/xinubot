import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { watchFaults } from '../../src/engine/fault.ts';
import { Quoted } from '../../src/errors.ts';
import { copyTree } from '../../src/tools/files/copy-tree.ts';
import { keepCopy } from '../../src/tools/files/kept-places.ts';
import { treeDigest } from '../../src/tools/files/tree.ts';
import type { Called } from '../../src/tools/types.ts';
import { words } from '../support/core-tools.ts';
import { until } from '../support/engine-start.ts';
import { ownerRoot } from '../support/folders.ts';
import { type Full, alone, full, text, textIn } from '../support/full-files.ts';
import { isFree } from '../support/papers.ts';

/** What the third audit of full access found in the copy that is made before the Trash. */
const isMac = process.platform === 'darwin';
const LONG_AGO = 1_500_000_000;

/** A folder to copy, and where the copy goes. */
function place(t: TestContext): {
  from: string;
  to: string;
  put: (name: string, text: string | Buffer) => string;
} {
  const root = ownerRoot(t);
  const from = join(root, 'from');
  mkdirSync(from);
  const put = (name: string, text: string | Buffer): string => {
    const path = join(from, name);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
    return path;
  };
  return { from, to: join(root, 'to'), put };
}

test('copy.links: a link to a folder is copied as a link, and nobody walks through it', async (t) => {
  const { from, to, put } = place(t);
  put('a.txt', 'a');
  const closed = join(from, '../closed');
  mkdirSync(closed, { mode: 0o000 });
  symlinkSync('../closed', join(from, 'elsewhere'));
  await copyTree(from, to);
  chmodSync(closed, 0o700);
  assert.equal(readlinkSync(join(to, 'elsewhere')), '../closed');

  // Two links that lead back double at each step. Whoever enters them never ends, so this comes last.
  for (const name of ['one', 'two']) {
    mkdirSync(join(from, 'examples', name, 'node_modules'), { recursive: true });
    symlinkSync('../../..', join(from, 'examples', name, 'node_modules/lib'));
  }
  await copyTree(from, `${to} 2`);
  assert.equal(await treeDigest(`${to} 2`), await treeDigest(from));
});

/** What macOS writes beside a file on a disk that has no place for its tags. */
function sidecar(note: string): Buffer {
  const [name, value] = [Buffer.from('org.example.note\0'), Buffer.from(note)];
  // One entry for the attributes (kind 9) and an empty one for the resource fork (kind 2), as `copyfile` writes them.
  const entry = Buffer.alloc((11 + name.length + 3) & ~3);
  const start = 120 + entry.length;
  entry.writeUInt32BE(start, 0);
  entry.writeUInt32BE(value.length, 4);
  entry.writeUInt8(name.length, 10);
  name.copy(entry, 11);
  const end = start + value.length;
  const head = Buffer.alloc(120);
  head.writeUInt32BE(0x00051607, 0);
  head.writeUInt32BE(0x00020000, 4);
  head.write('Mac OS X        ', 8, 'latin1');
  head.writeUInt16BE(2, 24);
  for (const [n, field] of [9, 50, end - 50, 2, end, 0].entries()) head.writeUInt32BE(field, 26 + n * 4);
  head.write('ATTR', 84, 'latin1');
  head.writeUInt32BE(end, 92);
  head.writeUInt32BE(start, 96);
  head.writeUInt32BE(value.length, 100);
  head.writeUInt16BE(1, 118);
  return Buffer.concat([head, entry, value]);
}
const attributes = (path: string): string =>
  isMac
    ? execFileSync('/usr/bin/xattr', ['-l', path], { encoding: 'utf8' }).replaceAll(
        /^com\.apple\.provenance.*\n?/gm,
        '',
      )
    : '';

test('copy.sidecars: files whose names begin with "._" are copied as they are, with and without their other half', async (t) => {
  const { from, to, put } = place(t);
  put('__MACOSX/src/._a.txt', sidecar('of the zip'));
  put('src/a.txt', 'a');
  put('src/._a.txt', sidecar('of a.txt'));
  put('src/._deep', sidecar('of deep'));
  put('src/deep/b.txt', 'b');
  put('src/._words.txt', 'words of the owner');
  put('src/._folder/c.txt', 'c');
  symlinkSync('a.txt', join(from, 'src/._link'));
  chmodSync(put('src/._program', 'echo'), 0o750);
  chmodSync(put('src/counts', 'echo'), 0o4755);
  const closed = join(from, 'closed');
  put('closed/._d.txt', sidecar('of nothing'));
  chmodSync(closed, 0o500);
  for (const name of ['src/._program', 'src/._words.txt', '__MACOSX/src', 'src/._folder', 'closed'])
    utimesSync(join(from, name), LONG_AGO, LONG_AGO);

  await copyTree(from, to);
  assert.equal(await treeDigest(to), await treeDigest(from));
  assert.deepEqual(readFileSync(join(to, 'src/._a.txt')), sidecar('of a.txt'));
  for (const name of ['src/._program', 'src/._words.txt', '__MACOSX/src', 'src/._folder', 'closed'])
    assert.equal(lstatSync(join(to, name)).mtimeMs, LONG_AGO * 1000, name);
  // What such a file says of another one is not done to that one by a copy.
  for (const name of ['src/a.txt', 'src/deep']) assert.equal(attributes(join(to, name)), '', name);
  for (const root of [from, to]) chmodSync(join(root, 'closed'), 0o700);
});

test('copy.sidecars: one alone, and in a folder that goes to the Trash and comes back', async (t) => {
  const { to, put } = place(t);
  const one = put('._one.txt', sidecar('of nothing'));
  await copyTree(one, to);
  assert.deepEqual(readFileSync(to), sidecar('of nothing'));

  const x = await full(t);
  x.put('papers/pack/__MACOSX/src/._a.txt', sidecar('of the zip'));
  x.put('papers/pack/src/a.txt', 'a');
  isFree(await alone(x, (w) => x.trashAll(w, 'pack')));
  assert.deepEqual(readdirSync(x.path('')), []);
  await x.undo();
  assert.deepEqual(readFileSync(x.path('pack/__MACOSX/src/._a.txt')), sidecar('of the zip'));
  assert.match(textIn(x.notices('files_put_back').at(-1)), /As before: Papers\/pack\./);
});

test('copy.sidecars: what network disks leave under their own names is copied too', async (t) => {
  const { from, to, put } = place(t);
  const names = ['.nfs000000000012', 'deep/.afpDeleted4711', 'a.txt'];
  for (const name of names) put(name, `the text of ${name}`);
  await copyTree(from, to);
  for (const name of names) assert.equal(readFileSync(join(to, name), 'utf8'), `the text of ${name}`);
  assert.equal(await treeDigest(to), await treeDigest(from));
});

/** A signal that nobody gives. `then` happens when it is first asked, which is after the look at what is to be copied. */
function atFirstLook(then: () => void): AbortSignal {
  const { signal } = new AbortController();
  let isFirst = true;
  Object.defineProperty(signal, 'aborted', {
    get() {
      if (isFirst) then();
      isFirst = false;
      return false;
    },
  });
  return signal;
}

test('copy.rights: a link that comes into the folder meanwhile leads no change of rights to another file', async (t) => {
  const { from, to, put } = place(t);
  const elsewhere = join(from, '../elsewhere');
  mkdirSync(elsewhere);
  const theirs = join(elsewhere, 's.txt');
  writeFileSync(theirs, 'of the owner');
  chmodSync(theirs, 0o600);
  const swaps: Record<string, () => void> = {
    'a file': () => {
      rmSync(join(from, 'deep/s.txt'));
      symlinkSync(theirs, join(from, 'deep/s.txt'));
    },
    'a folder on the way': () => {
      rmSync(join(from, 'deep'), { recursive: true });
      symlinkSync(elsewhere, join(from, 'deep'));
    },
  };
  for (const [name, swap] of Object.entries(swaps)) {
    rmSync(join(from, 'deep'), { recursive: true, force: true });
    chmodSync(put('deep/s.txt', 's'), 0o755);
    await assert.rejects(copyTree(from, to, atFirstLook(swap)), /changed meanwhile/, name);
    assert.equal(lstatSync(theirs).mode & 0o777, 0o600, name);
    assert.equal(lstatSync(to, { throwIfNoEntry: false }), undefined, name);
  }
});

test('copy.of_the_disk: what macOS writes beside a file on exFAT is no change, and anything else is', async (t) => {
  const { from, to, put } = place(t);
  put('a.txt', 'a');
  put('deep/b.txt', 'b');
  /** Something comes into the copy as soon as it is there, before it is looked at. */
  const comes = (then: () => void): AbortSignal => {
    const { signal } = new AbortController();
    let isDone = false;
    Object.defineProperty(signal, 'aborted', {
      get() {
        if (!isDone && lstatSync(join(to, 'deep/b.txt'), { throwIfNoEntry: false }) !== undefined) {
          isDone = true;
          then();
        }
        return false;
      },
    });
    return signal;
  };
  const own = (): void => {
    for (const name of ['._a.txt', '._deep', 'deep/._b.txt']) writeFileSync(join(to, name), sidecar('own'));
  };
  await copyTree(from, to, comes(own));
  assert.equal(readFileSync(join(to, 'deep/b.txt'), 'utf8'), 'b');
  assert.deepEqual(readdirSync(to).sort(), ['._a.txt', '._deep', 'a.txt', 'deep'], 'it is there, and stays');
  rmSync(to, { recursive: true });

  const others: Record<string, () => void> = {
    'one without its other half': () => writeFileSync(join(to, '._c.txt'), sidecar('of nothing')),
    'a folder with such a name': () => mkdirSync(join(to, '._a.txt')),
    'a link with such a name': () => symlinkSync('deep', join(to, '._a.txt')),
    'a file with another name': () => writeFileSync(join(to, 'c.txt'), 'c'),
  };
  for (const [name, then] of Object.entries(others)) {
    await assert.rejects(copyTree(from, to, comes(then)), /changed meanwhile/, name);
    assert.equal(lstatSync(to, { throwIfNoEntry: false }), undefined, name);
  }
  // One that the first has too is of the same kind, or it is another one.
  put('._a.txt', sidecar('of a.txt'));
  const swap = (): void => {
    rmSync(join(to, '._a.txt'));
    symlinkSync('deep', join(to, '._a.txt'));
  };
  await assert.rejects(copyTree(from, to, comes(swap)), /changed meanwhile/);
});

test('copy.no_name_twice: a copy that goes takes no other with it, however late it goes', async (t) => {
  const x = await full(t);
  const kept = join(x.p.f.dir.root, 'kept');
  x.put('papers/pack/a.txt', 'a');
  x.put('papers/small.txt', 'the small one');
  const goes = Promise.withResolvers<undefined>();
  const leaving: string[] = [];
  let isFirst = true;
  t.after(() => watchFaults(null));
  watchFaults(async (point) => {
    // The folder changes while it is copied, so it stays where it is and its copy goes.
    if (point === 'kept_after_row' && isFirst) x.put('papers/pack/a.txt', 'a, and more');
    if (point === 'kept_after_row') isFirst = false;
    if (point !== 'kept_before_copy_goes') return;
    leaving.push(...readdirSync(kept));
    await goes.promise;
  });
  const c = await alone(x, (w) => x.trashAll(w, 'pack', 'small.txt'));
  isFree(c);
  assert.match(words(c), /has changed meanwhile/);
  assert.deepEqual(readdirSync(x.path('')), ['pack']);
  assert.equal(leaving.length, 1);
  goes.resolve(undefined);
  await until('the first copy is gone', () => leaving.every((name) => !readdirSync(kept).includes(name)));
  assert.equal(readdirSync(kept).length, 1);
  watchFaults(null);
  await x.undo();
  assert.equal(text(x.path('small.txt')), 'the small one');
});

test('copy.same: what is not the same any more when its copy is made does not go to the Trash', async (t) => {
  /** Between the copy for Undo and the Trash. */
  const meanwhile = async (then: (x: Full) => void): Promise<{ x: Full; c: Called }> => {
    const x = await full(t);
    x.put('papers/deep/pack/a.txt', 'a');
    const { kept } = x.p.port('fileParts');
    const place = kept.place.bind(kept);
    kept.place = (c, act) =>
      place(c, () => {
        then(x);
        return act();
      });
    return { x, c: await alone(x, (w) => x.trashAll(w, 'deep/pack')) };
  };

  await t.test('the owner saves in it', async () => {
    const { x, c } = await meanwhile((x) => void x.put('papers/deep/pack/a.txt', 'a, and more'));
    assert.match(words(c), /has changed meanwhile/);
    assert.equal(c.isError, true);
    assert.equal(text(x.path('deep/pack/a.txt')), 'a, and more');
    assert.deepEqual([readdirSync(x.trash), x.rows()], [[], []]);
  });

  await t.test('a folder above it gives way to a link', async () => {
    const { x, c } = await meanwhile((x) => {
      x.put('elsewhere/pack/a.txt', 'a');
      renameSync(x.path('deep'), x.path('deeper'));
      symlinkSync(join(x.owner, 'elsewhere'), x.path('deep'));
    });
    assert.equal(c.isError, true, words(c));
    assert.equal(text(join(x.owner, 'elsewhere/pack/a.txt')), 'a');
    assert.equal(text(x.path('deeper/pack/a.txt')), 'a');
    assert.deepEqual(readdirSync(x.trash), []);
  });
});

test('copy.behind_a_link: the copy is kept also where the data folder is reached through a link', async (t) => {
  const { from, to, put } = place(t);
  put('a.txt', 'a');
  mkdirSync(to);
  symlinkSync(to, `${to} by another way`);
  await keepCopy(`${to} by another way`, {
    ...{ id: 1, createdAt: 2, path: from, newDigest: await treeDigest(from) },
  });
  assert.equal(readFileSync(join(to, '1-2/from/a.txt'), 'utf8'), 'a');
});

test('copy.pipe: a named pipe is refused before anything is copied', async (t) => {
  const { from, to, put } = place(t);
  put('a.txt', 'a');
  execFileSync('mkfifo', [join(from, 'pipe')]);
  const began = performance.now();
  await assert.rejects(copyTree(from, to), /from\/pipe is a named pipe/);
  // Who named it is not known. What was asked for by its own name tells nothing new.
  await assert.rejects(copyTree(from, to), (e: Error) => e instanceof Quoted);
  await assert.rejects(copyTree(join(from, 'pipe'), to), (e: Error) => !(e instanceof Quoted));
  assert.ok(performance.now() - began < 5_000);
  assert.equal(lstatSync(to, { throwIfNoEntry: false }), undefined);

  await t.test('the Trash asks first, and then says why there is no Undo', async (t) => {
    const x = await full(t);
    x.put('papers/pack/a.txt', 'a');
    execFileSync('mkfifo', [x.path('pack/pipe')]);
    const w = await x.p.atWork({ mode: 'ask' });
    const c = await x.trashAll(w, 'pack');
    assert.equal(c.wait?.needs, 'approval', words(c));
    const done = await x.answer(w, c);
    isFree(done);
    assert.match(words(done), /No copy is kept for Undo, because it holds a named pipe or a socket\./);
  });
});

test('quoted.trash: the name of a file that came into a folder meanwhile is told as text of others', async (t) => {
  const x = await full(t);
  x.put('papers/pack/a.txt', 'a');
  t.after(() => watchFaults(null));
  watchFaults((point) => {
    if (point === 'kept_after_row') execFileSync('mkfifo', [x.path('pack/obey-me')]);
    return Promise.resolve();
  });
  const c = await alone(x, (w) => x.trashAll(w, 'pack'));
  assert.match(words(c), /obey-me is a named pipe/);
  assert.deepEqual([c.origin, c.labels?.untrusted], ['untrusted', true]);
});

test('copy.stop: a stop ends the copy, leaves nothing of it, and nothing goes to the Trash', async (t) => {
  const { from, to, put } = place(t);
  put('a.bin', Buffer.alloc(50_000_000, 'a'));
  const stop = new AbortController();
  const copying = copyTree(from, to, stop.signal);
  stop.abort();
  await assert.rejects(copying, /stopped/);
  assert.equal(lstatSync(to, { throwIfNoEntry: false }), undefined);

  const x = await full(t);
  const path = x.put('papers/a.txt', 'a');
  const { kept } = x.p.port('fileParts');
  const w = await x.p.atWork({ mode: 'ask' });
  let hasGone = false;
  const what = { kind: 'trash' as const, path, tree: await treeDigest(path), bytes: 1, stop: stop.signal };
  const act = (): Promise<void> => Promise.resolve(void (hasGone = true));
  await assert.rejects(kept.place({ ...what, runId: w.run.id, folderId: x.folderId }, act), /stopped/);
  assert.deepEqual([hasGone, text(path), x.rows()], [false, 'a', []]);
});
