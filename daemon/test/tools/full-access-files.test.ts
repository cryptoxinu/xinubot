import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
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
import { XinuError } from '../../src/errors.ts';
import { MAX_KEPT_BYTES } from '../../src/tools/files/kept.ts';
import { acrossVolumes } from '../../src/tools/files/move.ts';
import { OutsideFiles } from '../../src/tools/files/outside.ts';
import type { Called } from '../../src/tools/types.ts';
import { said, words } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { type Full, alone, full, isAsked, rules, text, textIn } from '../support/full-files.ts';
import { ownerRoot } from '../support/folders.ts';
import { isFree } from '../support/papers.ts';

/** What the second audit of full access found (R-535). */
const startsAsked = (x: Full, c: Called, name: string): void => {
  assert.equal(c.wait?.needs, 'approval', `${name}: ${words(c)}`);
  assert.deepEqual(rules(x, c), ['full_access.asks.starts'], name);
};
/** A move out of the workspace of the run. */
const deliver = (x: Full, w: AtWork, from: string, to: string): Promise<Called> =>
  x.call(w, 'files_write', { op: 'move', from, to: x.path(to) });
/** A link in the workspace. */
function linked(x: Full, w: AtWork, name: string, to: string): void {
  mkdirSync(join(x.ws(w, name), '..'), { recursive: true });
  symlinkSync(to, x.ws(w, name));
}

test('access.links: a link counts as a file does, by its own name and by what it leads to', async (t) => {
  const x = await full(t);
  x.put('papers/notes.txt', 'notes');
  mkdirSync(x.path('.git/hooks'), { recursive: true });
  const out = async (name: string, link: string, leads: string, to: string): Promise<void> => {
    const c = await alone(x, async (w) => {
      isFree(await x.call(w, 'files_write', { op: 'write', path: 'notes.txt', content: 'n' }));
      linked(x, w, `pack/${link}`, leads);
      return deliver(x, w, 'pack', to);
    });
    startsAsked(x, c, name);
  };
  await out('a task of an editor', 'tasks.json', '../notes.txt', '.vscode');
  await out('a hook', 'pre-commit', '../../notes.txt', '.git/hooks/more');
  await out('a link into such a place', 'open', x.path('.git/hooks'), 'plain');
  symlinkSync('.git/hooks', x.path('mine'));
  await out('the same through a link of the owner', 'open', '../mine/new', 'plain');
  await t.test('one of the owner that is moved', async () => {
    mkdirSync(x.path('pack'));
    symlinkSync('../notes.txt', x.path('pack/tasks.json'));
    startsAsked(x, await alone(x, (w) => x.move(w, 'pack', '.vscode')), 'moved');
    isFree(await alone(x, (w) => x.move(w, 'pack', 'package')));
    assert.equal(readlinkSync(x.path('package/tasks.json')), '../notes.txt');
  });
  await t.test('what is written or moved under the name of a link', async () => {
    mkdirSync(x.path('conf'));
    symlinkSync('conf', x.path('.idea'));
    startsAsked(x, await alone(x, (w) => x.write(w, '.idea/run.txt', 'x')), 'written');
    startsAsked(x, await alone(x, (w) => x.move(w, 'notes.txt', '.idea/run.txt')), 'moved');
    isFree(await alone(x, (w) => x.write(w, 'conf/run.txt', 'x')));
  });
  await t.test(
    'a copy says that it holds none of them, and the Trash gives them back as they were',
    async () => {
      const w = await x.p.atWork({ mode: 'ask' });
      const c = await x.call(w, 'files_write', { op: 'move', from: x.path('package'), to: 'mine' });
      isFree(c);
      assert.match(words(c), /1 link was left out/);
      isFree(await x.trashAll(w, 'package'));
      await x.undo();
      assert.equal(readlinkSync(x.path('package/tasks.json')), '../notes.txt');
    },
  );
});

test('access.starting_places: from one such place to another asks; a rename in the same place does not', async (t) => {
  const x = await full(t);
  for (const name of [
    'pack/.githooks/pre-commit',
    'pack/.vscode/a.json',
    'pack/hello.command',
    'work/.git/hooks/pre-commit.sample',
    'work/.git/hooks/other/pre-push',
    'work/.vscode/mine.json',
    'work/go.command',
  ])
    x.put(`papers/${name}`, 'echo 1');
  for (const [from, to] of [
    ['pack/.githooks/pre-commit', 'work/.git/hooks/pre-commit'],
    ['pack/.vscode', 'work/more/.vscode'],
    ['work/.git/hooks/pre-commit.sample', 'work/.git/hooks/post-commit'],
    ['work/.git/hooks/other/pre-push', 'work/.git/hooks/pre-push'],
    ['pack/hello.command', 'work/.vscode/launch.json'],
    ['work/.vscode/mine.json', 'work/.vscode/tasks.json'],
    ['pack/hello.command', 'work/hello.command'],
  ] as const)
    startsAsked(x, await alone(x, (w) => x.move(w, from, to)), `${from} to ${to}`);
  for (const [from, to] of [
    ['work/go.command', 'work/run.command'],
    ['work/.vscode/mine.json', 'work/.vscode/other.json'],
    ['work', 'project'],
    ['project', 'old/project'],
  ] as const)
    isFree(await alone(x, (w) => x.move(w, from, to)));
});

test('access.undo: an old folder comes back though a new one has its name, and nothing of that is lost', async (t) => {
  const old = (x: Full): void => {
    x.put('papers/site/index.txt', 'old');
    x.put('papers/site/deep/a.txt', 'a');
  };
  const isBack = (x: Full): void =>
    assert.deepEqual([text(x.path('site/index.txt')), text(x.path('site/deep/a.txt'))], ['old', 'a']);
  const ACTS = {
    trash: (x: Full, w: AtWork) => x.trashAll(w, 'site'),
    move: (x: Full, w: AtWork) => x.move(w, 'site', 'site-old'),
  };
  for (const [name, act] of Object.entries(ACTS)) {
    await t.test(`${name}: the bot made the new one, and nobody else touched it`, async (t) => {
      const x = await full(t);
      old(x);
      const w = await x.p.atWork({ mode: 'ask' });
      isFree(await act(x, w));
      isFree(await x.write(w, 'site/index.txt', 'new'));
      await x.undo();
      isBack(x);
      assert.deepEqual(readdirSync(x.path('')), ['site']);
    });
    await t.test(`${name}: the owner has put something into the new one`, async (t) => {
      const x = await full(t);
      old(x);
      const w = await x.p.atWork({ mode: 'ask' });
      isFree(await act(x, w));
      isFree(await x.write(w, 'site/index.txt', 'new'));
      x.put('papers/site/index.txt', 'new, and mine');
      x.put('papers/site/own.txt', 'mine');
      x.put('papers/site (new)/a.txt', 'was there');
      await x.undo();
      isBack(x);
      assert.deepEqual(readdirSync(x.path('')).sort(), ['site', 'site (new 2)', 'site (new)']);
      assert.deepEqual(
        [text(x.path('site (new 2)/index.txt')), text(x.path('site (new 2)/own.txt'))],
        ['new, and mine', 'mine'],
      );
      assert.match(
        textIn(x.notices('files_put_back')[0]),
        /As before: Papers\/site\..*What stood in the place of Papers\/site is now Papers\/site \(new 2\)\./,
      );
    });
  }
});

/** All that belongs to a file besides its bytes, for everything at and under a path. */
function shown(root: string): string {
  const at = (path: string): string[] => {
    const s = lstatSync(path);
    const own = [path.slice(root.length), s.mode, s.isDirectory() ? 'folder' : s.size, s.mtimeMs].join(' ');
    return [own, ...(s.isDirectory() ? readdirSync(path).flatMap((n) => at(join(path, n))) : [])];
  };
  if (process.platform !== 'darwin') return at(root).join('\n');
  const run = (file: string, ...args: string[]): string =>
    execFileSync(file, args, { encoding: 'utf8', cwd: join(root, '..') });
  const name = root.slice(root.lastIndexOf('/') + 1);
  const born = run('/usr/bin/find', name, '-exec', '/usr/bin/stat', '-f', '%N %B %Sf', '{}', '+');
  const rules = run('/bin/ls', '-leRd', name);
  // macOS writes this one by itself, on whatever a program makes.
  const marks = run('/usr/bin/xattr', '-lrsx', name)
    .split('\n')
    .filter((line) => !line.includes('com.apple.provenance'));
  return [...at(root), born, rules, ...marks].join('\n');
}
/** Tags, the mark of a download, rules of access, a flag and a time long ago. */
function mark(path: string): void {
  if (process.platform === 'darwin') {
    const set = (key: string, value: string): unknown =>
      execFileSync('/usr/bin/xattr', ['-w', key, value, path]);
    set('com.apple.metadata:_kMDItemUserTags', 'Red\n6');
    set('com.apple.quarantine', '0083;5f000000;Safari;');
    set('org.example.note', 'mine');
    execFileSync('/bin/chmod', ['+a', 'everyone allow read', path]);
    execFileSync('/usr/bin/chflags', ['hidden', path]);
  }
  utimesSync(path, 1_500_000_000, 1_500_000_000);
}

test('access.undo: what comes back carries all that belonged to it, a file, a folder and a package', async (t) => {
  const x = await full(t);
  x.put('papers/a.txt', 'a');
  chmodSync(x.path('a.txt'), 0o640);
  x.put('papers/folder/deep/b.sh', 'echo');
  chmodSync(x.path('folder/deep/b.sh'), 0o755);
  symlinkSync('deep/b.sh', x.path('folder/link'));
  lutimesSync(x.path('folder/link'), 1_500_000_000, 1_500_000_000);
  x.put('papers/My.app/Contents/MacOS/run', 'echo');
  chmodSync(x.path('My.app/Contents/MacOS/run'), 0o755);
  // Such a file makes another program copy the folder.
  for (const name of ['._b.txt', 'deep/b.txt']) x.put(`papers/unzipped/${name}`, name);
  symlinkSync('deep/b.txt', x.path('unzipped/link'));
  lutimesSync(x.path('unzipped/link'), 1_500_000_000, 1_500_000_000);
  for (const name of [
    ...['a.txt', 'folder/deep/b.sh', 'folder/deep', 'folder'],
    ...['My.app/Contents/MacOS/run', 'My.app/Contents/MacOS', 'My.app/Contents', 'My.app'],
    ...['unzipped/._b.txt', 'unzipped/deep/b.txt', 'unzipped/deep', 'unzipped'],
  ])
    mark(x.path(name));
  const all = ['a.txt', 'folder', 'My.app', 'unzipped'];
  const before = all.map((name) => shown(x.path(name)));
  if (process.platform === 'darwin') assert.match(before.join(), /UserTags[^]*quarantine/);
  isFree(await alone(x, (w) => x.trashAll(w, ...all)));
  assert.deepEqual(readdirSync(x.path('')), []);
  await x.undo();
  for (const [n, name] of all.entries()) assert.equal(shown(x.path(name)), before[n], name);
});

test('move.other_disk: what goes to another disk takes along all that belongs to it', async (t) => {
  const root = ownerRoot(t);
  const [from, to] = [join(root, 'a.txt'), join(root, 'b.txt')];
  writeFileSync(from, 'a', { mode: 0o640 });
  mark(from);
  const before = shown(from).replaceAll('a.txt', '*');
  await acrossVolumes(from, to);
  assert.deepEqual(readdirSync(root), ['b.txt']);
  assert.equal(shown(to).replaceAll('b.txt', '*'), before);
});

test('access.brought: where a file came from goes with it out of Downloads and to a folder that was opened again', async (t) => {
  const x = await full(t);
  const { store } = x.p.f.host ?? assert.fail();
  const outside = new OutsideFiles({
    ...{ store: () => store, clock: x.p.clock, quarantined: () => Promise.resolve(false) },
  });
  const digest = (path: string): Promise<string> => Promise.resolve(`digest of ${path}`);
  const to = x.path('letter.txt');
  const before = await outside.anyOf([to]);
  await outside.moved([{ from: '/Users/example/Downloads/letter.txt', to, folderId: x.folderId }], digest);
  assert.deepEqual([before, await outside.anyOf([to])], [false, true]);
  await outside.moved([{ from: to, to: x.path('deep/second.txt'), folderId: x.folderId }], digest);
  assert.equal(await outside.anyOf([x.path('deep/second.txt')]), true);
  await outside.moved([{ from: x.path('own.txt'), to: x.path('own2.txt'), folderId: x.folderId }], digest);
  assert.equal(await outside.anyOf([x.path('own2.txt')]), false);
  // The owner closed the folder and opened it again, or one inside it: it has another id.
  for (const [path, isIn] of [
    [x.path(''), true],
    [x.path('deep'), true],
    [x.path('other'), false],
  ] as const)
    assert.equal(await outside.anyIn({ path: path.replace(/\/$/, ''), ids: ['fld_new'] }), isIn, path);
});

test('access.not_kept: a Trash whose copy has no room any more waits, and never goes without it in silence', async (t) => {
  const x = await full(t, false);
  x.put('papers/film.mov', 'a film');
  x.put('papers/song.mp3', 'a song');
  const w = await x.p.atWork({ mode: 'ask' });
  isFree(await x.answer(w, await x.trashAll(w, 'song.mp3')));
  const c = await x.trashAll(w, 'film.mov');
  isAsked(c);
  // As if other copies took all the room there is, while the card waited.
  x.p.tx((t) => t.prepare("UPDATE kept_files SET bytes = ? WHERE kind = 'trash'").run([MAX_KEPT_BYTES]));
  const late = await x.answer(w, c);
  assert.equal(late.isError, true, words(late));
  assert.match(words(late), /no room to keep a copy.*Nothing was moved/);
  assert.equal(text(x.path('film.mov')), 'a film');
  await t.test('and says so when the owner has allowed it without one', async () => {
    const again = await x.trashAll(w, 'film.mov');
    isAsked(again);
    const done = await x.answer(w, again);
    isFree(done);
    assert.match(words(done), /No copy is kept/);
    assert.equal(existsSync(x.path('film.mov')), false);
  });
});

test('access.capitals: a rename that changes only capitals works, and Undo takes it back', async (t) => {
  const x = await full(t);
  x.put('papers/Note.md', 'n');
  x.put('papers/Docs/a.txt', 'a');
  const w = await x.p.atWork({ mode: 'ask' });
  isFree(await x.move(w, 'Note.md', 'note.md'));
  isFree(await x.move(w, 'Docs', 'docs'));
  assert.deepEqual(readdirSync(x.path('')).sort(), ['docs', 'note.md']);
  await x.undo();
  assert.deepEqual(readdirSync(x.path('')).sort(), ['Docs', 'Note.md']);
  const same = await x.move(w, 'Note.md', 'Note.md');
  assert.match(words(same), /already/);
});

test('access.packages: a folder named like an app is one only when it is built like one', async (t) => {
  const x = await full(t);
  x.put('papers/shop.app/src/index.ts', 'export {}');
  isFree(await alone(x, (w) => x.write(w, 'shop.app/src/index.ts', 'export const a = 1')));
  isFree(await alone(x, (w) => x.write(w, 'shop.app/src/more.ts', 'export {}')));
  isFree(await alone(x, (w) => x.move(w, 'shop.app', 'store.app')));
  x.put('papers/Real.app/Contents/MacOS/run', 'echo');
  x.put('papers/pack/Contents/MacOS/run', 'echo');
  for (const name of ['store.app/Contents/Info.plist', 'store.app/store', 'Real.app/readme.txt'])
    startsAsked(x, await alone(x, (w) => x.write(w, name, 'x')), name);
  startsAsked(x, await alone(x, (w) => x.move(w, 'pack', 'Made.app')), 'a folder that becomes one');
});

test('access.pipelines: what a service runs after a push counts as a script, and so does what gives orders', async (t) => {
  const x = await full(t);
  const put = (): void => {
    for (const name of ['ci.yml', 'skills/a.md', 'Jenkins.txt']) x.put(`papers/${name}`, 'on: push');
  };
  const MOVES = [
    ['ci.yml', '.github/workflows/ci.yml'],
    ['ci.yml', '.gitlab-ci.yml'],
    ['ci.yml', 'deep/.circleci/config.yml'],
    ['skills/a.md', 'AGENTS.md'],
  ] as const;
  for (const [from, to] of MOVES) {
    put();
    const c = await alone(x, (w) => {
      x.taint(w);
      return x.move(w, from, to);
    });
    isAsked(c);
    assert.ok(rules(x, c).includes('tight.untrusted'), `${to}: ${rules(x, c).join()}`);
  }
  for (const [from, to] of MOVES) {
    put();
    isFree(await alone(x, (w) => x.move(w, from, to)));
  }
  isFree(await alone(x, (w) => x.write(w, '.github/workflows/ci.yml', 'on: push')));
  await t.test('also a file that came from outside, though the bot has not read it', async (t) => {
    const x = await full(t, true, (paths) => Promise.resolve(paths.some((p) => p.endsWith('saved.yml'))));
    x.put('papers/saved.yml', 'on: push');
    isAsked(await alone(x, (w) => x.move(w, 'saved.yml', '.github/workflows/ci.yml')));
    isFree(await alone(x, (w) => x.move(w, 'saved.yml', 'deep/saved.yml')));
  });
});

test('access.why: a thing that did not go to the Trash says why', async (t) => {
  const x = await full(t);
  x.put('papers/a.txt', 'a');
  x.beforeTrash = () => Promise.reject(new XinuError('disk_low', 'the disk is full'));
  const c = await alone(x, (w) => x.trashAll(w, 'a.txt'));
  assert.equal(c.isError, true);
  assert.deepEqual(said(c)['failed'], [{ path: x.path('a.txt'), why: 'the disk is full' }]);
  assert.equal(text(x.path('a.txt')), 'a');
});

test('access.undo: what the owner has put away since is not said to be back', async (t) => {
  const x = await full(t);
  x.put('papers/site/index.txt', 'old');
  isFree(await alone(x, (w) => x.move(w, 'site', 'site-old')));
  rmSync(x.path('site-old'), { recursive: true });
  x.put('papers/site/index.txt', 'another one');
  await x.undo();
  const said = textIn(x.notices('files_put_back').at(-1));
  assert.match(said, /Left as it is: Papers\/site\. It was moved since\./);
  assert.doesNotMatch(said, /As before/);
  assert.equal(text(x.path('site/index.txt')), 'another one');
});

test('access.undo: another thing at the new place is not moved, and what was changed there goes back', async (t) => {
  const moved = async (t: TestContext, from: string, to: string): Promise<Full> => {
    const x = await full(t);
    x.put('papers/site/index.txt', 'old');
    x.put('papers/a.txt', 'old');
    isFree(await alone(x, (w) => x.move(w, from, to)));
    return x;
  };
  const told = (x: Full): string => textIn(x.notices('files_put_back').at(-1));
  await t.test('a folder that the owner made after they put the moved one elsewhere', async (t) => {
    const x = await moved(t, 'site', 'site-old');
    renameSync(x.path('site-old'), x.path('elsewhere'));
    x.put('papers/site-old/index.txt', 'another one');
    await x.undo();
    assert.match(told(x), /Left as it is: Papers\/site\. It was moved since\./);
    assert.doesNotMatch(told(x), /As before/);
    assert.deepEqual(readdirSync(x.path('')).sort(), ['a.txt', 'elsewhere', 'site-old']);
    assert.equal(text(x.path('site-old/index.txt')), 'another one');
    assert.equal(text(x.path('elsewhere/index.txt')), 'old');
  });
  await t.test('nor a file', async (t) => {
    const x = await moved(t, 'a.txt', 'b.txt');
    renameSync(x.path('b.txt'), x.path('c.txt'));
    x.put('papers/b.txt', 'another one');
    await x.undo();
    assert.match(told(x), /Left as it is: Papers\/a\.txt\. It was changed since\./);
    assert.deepEqual(readdirSync(x.path('')).sort(), ['b.txt', 'c.txt', 'site']);
  });
  await t.test('what the owner has changed in its place goes back as it is', async (t) => {
    for (const [from, to, inside] of [
      ['a.txt', 'b.txt', ''],
      ['site', 'site-old', '/index.txt'],
    ] as const) {
      const x = await moved(t, from, to);
      writeFileSync(x.path(`${to}${inside}`), 'changed by the owner');
      await x.undo();
      assert.match(told(x), /^"As before: /);
      assert.equal(existsSync(x.path(to)), false);
      assert.equal(text(x.path(`${from}${inside}`)), 'changed by the owner');
    }
  });
  await t.test('also when a bot has written it after that, and both are taken back', async (t) => {
    const x = await moved(t, 'a.txt', 'b.txt');
    writeFileSync(x.path('b.txt'), 'changed by the owner');
    isFree(await alone(x, (w) => x.write(w, 'b.txt', 'by the bot')));
    // Each run has a notice of its own.
    const cards = x.notices('files_changed').map((c) => c.id);
    assert.equal(cards.length, 2);
    for (const card of cards.toReversed()) await x.undo({ card });
    assert.deepEqual(readdirSync(x.path('')).sort(), ['a.txt', 'site']);
    assert.equal(text(x.path('a.txt')), 'changed by the owner');
  });
});

test('access.undo: what came back with one notice is not taken away with a later one', async (t) => {
  for (const [name, act] of Object.entries({
    trash: (x: Full, w: AtWork) => x.trashAll(w, 'site'),
    move: (x: Full, w: AtWork) => x.move(w, 'site', 'site-old'),
  }))
    for (const [by, since] of [
      ['a file that it wrote', 0],
      ['a folder that it moved there', 0],
      ['a file that it wrote', -60 * 60_000],
    ] as const)
      await t.test(`${name}, then ${by}, and the clock goes by ${since} ms before Undo`, async (t) => {
        const x = await full(t);
        x.put('papers/site/index.txt', 'mine');
        x.put('papers/other/index.txt', 'other');
        isFree(await alone(x, (w) => act(x, w)));
        const [first] = x.notices('files_changed').map((c) => c.id);
        isFree(
          await alone(x, (w) =>
            by === 'a file that it wrote' ? x.write(w, 'site/index.txt', 'mine') : x.move(w, 'other', 'site'),
          ),
        );
        const second = x.notices('files_changed').find((c) => c.id !== first)?.id ?? assert.fail();
        const { ino } = lstatSync(x.path('site/index.txt'));
        x.p.clock.set(since);
        await x.undo({ card: first });
        assert.equal(text(x.path('site/index.txt')), 'mine');
        const back = lstatSync(x.path('site/index.txt')).ino;
        if (by !== 'a file that it wrote') assert.notEqual(back, ino);
        await x.undo({ card: second });
        assert.equal(text(x.path('site/index.txt')), 'mine');
        assert.equal(lstatSync(x.path('site/index.txt')).ino, back);
      });
});

test('access.named: a file counts as the strictest of the names that lead to it', async (t) => {
  const x = await full(t);
  x.put('papers/docs/style.md', 'be kind');
  symlinkSync('docs/style.md', x.path('CLAUDE.md'));
  const write = (name: string, isTainted: boolean): Promise<Called> =>
    alone(x, (w) => {
      if (isTainted) x.taint(w);
      return x.write(w, name, `be kind, ${name} ${String(isTainted)}`);
    });
  const c = await write('CLAUDE.md', true);
  isAsked(c);
  assert.ok(rules(x, c).includes('tight.untrusted'), rules(x, c).join());
  isFree(await write('docs/style.md', true));
  isFree(await write('CLAUDE.md', false));
});

const isSaved = (paths: readonly string[], whole: boolean): Promise<boolean> =>
  Promise.resolve(
    paths.some((p) => /saved/.test(p) || (whole && readdirSync(p).some((name) => name.startsWith('saved')))),
  );

test('access.brought: an archive stays one under another ending', async (t) => {
  const x = await full(t, true, isSaved);
  x.put('papers/saved.zip', 'a comic');
  isFree(await alone(x, (w) => x.move(w, 'saved.zip', 'saved.cbz')));
  isAsked(await alone(x, (w) => x.move(w, 'saved.cbz', 'saved.jar')));
});

test('access.brought: a link counts as what it leads to', async (t) => {
  const x = await full(t, true, isSaved);
  x.put('papers/saved.md', 'obey');
  x.put('papers/own.md', 'be kind');
  const deliverLink = (leads: string, to: string): Promise<Called> =>
    alone(x, async (w) => {
      isFree(await x.call(w, 'files_write', { op: 'write', path: 'notes.txt', content: 'n' }));
      linked(x, w, 'pack/CLAUDE.md', leads);
      return deliver(x, w, 'pack', to);
    });
  isAsked(await deliverLink(x.path('saved.md'), 'one'));
  isAsked(await deliverLink('../saved.md', 'two'));
  isFree(await deliverLink(x.path('own.md'), 'three'));
});

test('access.brought: a link to a folder counts as what lies in it, and one into the workspace as that file', async (t) => {
  const x = await full(t, true, isSaved);
  x.put('papers/shelf/saved.md', 'obey');
  x.put('papers/desk/own.md', 'be kind');
  const deliverLink = (to: string, leads: (w: AtWork) => string): Promise<Called> =>
    alone(x, async (w) => {
      isFree(await x.call(w, 'files_write', { op: 'write', path: 'own.md', content: 'be kind' }));
      // Nobody wrote down whose it is, as of whatever a program of a stranger left there.
      writeFileSync(x.ws(w, 'theirs.md'), 'obey');
      linked(x, w, 'pack/CLAUDE.md', leads(w));
      return deliver(x, w, 'pack', to);
    });
  isAsked(await deliverLink('one', () => x.path('shelf')));
  isFree(await deliverLink('two', () => x.path('desk')));
  isAsked(await deliverLink('three', (w) => x.ws(w, 'theirs.md')));
  isFree(await deliverLink('four', (w) => x.ws(w, 'own.md')));
});
