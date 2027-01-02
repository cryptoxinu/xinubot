import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { type HandWork, bringHandWork } from '../../src/bots/hand-work.ts';
import { importInto } from '../../src/bots/home-repo.ts';
import { type HomeTest, homeStart } from '../support/home-start.ts';
import { onEnd } from '../support/on-end.ts';
import { gitIn } from '../support/real-git.ts';

const SOUL = 'bots/ada/SOUL.md';
const NOTE = 'bots/ada/notes/one.md';
const TWO = 'bots/ada/notes/two.md';
const SKILL = 'skills/a/SKILL.md';
const LINES = 'one\ntwo\nthree\nfour\nfive\n';

interface Gone {
  /** The `home/` of the newer build, which goes aside. */
  h: HomeTest;
  /** The one that came back, at `then`. */
  back: string;
  then: string;
  write: (path: string, text: string) => void;
  brings(shown?: string[]): HandWork;
  /** What the owner is asked about there, by the name of the commit. */
  asked(): [string, Record<string, string | null>][];
}
/** `before`: what the owner does by hand before the copy is made, `after` once the newer build runs. */
async function wentBack(
  t: TestContext,
  o: { before?: (g: Gone) => void; after: (g: Gone) => Promise<unknown> },
): Promise<Gone> {
  const h = homeStart(t);
  const { commit: then } = await h.edit(
    ...[SOUL, NOTE, TWO, SKILL].map((path) => ({ path, text: path === SOUL ? LINES : 'text\n' })),
  );
  const back = join(h.dir.root, 'back');
  const g: Gone = {
    ...{ h, back, then },
    write: (path, text) => {
      writeFileSync(join(h.root, path), text);
    },
    brings: (shown = [gitIn(h.root, 'rev-parse', 'main')]) =>
      bringHandWork({ aside: h.root, home: back, commit: then, shown }),
    asked: () =>
      gitIn(back, 'for-each-ref', '--format=%(refname:lstrip=3)', 'refs/xinu/kept')
        .split('\n')
        .filter(Boolean)
        .map((name) => {
          const changed = gitIn(back, 'diff', '--name-only', then, name).split('\n');
          const there = gitIn(back, 'ls-tree', '-r', '--name-only', name).split('\n');
          const textOf = (path: string): string | null =>
            there.includes(path) ? `${gitIn(back, 'show', `${name}:${path}`)}\n` : null;
          return [name, Object.fromEntries(changed.map((path) => [path, textOf(path)]))];
        }),
  };
  o.before?.(g);
  const pack = await h.home.exportAt(then, true);
  await o.after(g);
  await importInto(back, pack, then);
  return g;
}

test('home.hand_work: what the owner changed by hand is asked again, and no file is written over', async (t) => {
  const g = await wentBack(t, {
    async after({ h, write }) {
      await h.edit({ path: SOUL, text: LINES.replace('five', 'FIVE') }, { path: TWO, text: 'newer\n' });
      await h.edit({ path: SKILL, text: 'newer\n' });
      write(SOUL, LINES.replace('five', 'FIVE').replace('one', 'ONE'));
      write(TWO, 'by hand\n');
      rmSync(join(h.root, NOTE));
    },
  });
  const found = g.brings();
  assert.deepEqual(found, { waits: [SOUL, NOTE, TWO], unusable: [], git: [] });
  const asked = g.asked();
  // Of the first only the line of the owner. In the third both changed the same one, so all of it is shown.
  assert.deepEqual(
    asked.map(([, texts]) => texts),
    [{ [SOUL]: LINES.replace('one', 'ONE'), [NOTE]: null, [TWO]: 'by hand\n' }],
  );
  assert.equal(readFileSync(join(g.back, SOUL), 'utf8'), LINES);
  assert.equal(gitIn(g.back, 'status', '--porcelain'), '');
  assert.equal(gitIn(g.back, 'fsck', '--strict', '--no-dangling'), '');
  // After a kill it is done once more.
  assert.deepEqual([g.brings(), g.asked()], [found, asked]);
  // Without a word of the newer data the history says itself what is ours.
  assert.deepEqual([g.brings([]), g.asked()], [found, asked]);
});

test('home.hand_work: a change that waited when the copy was made waits again, whatever came of it, and the later one wins', async (t) => {
  const g = await wentBack(t, {
    before({ write }) {
      write(SOUL, 'mine\n');
      write(NOTE, 'mine too\n');
    },
    async after({ h, write }) {
      await h.edit({ path: SOUL, text: 'mine\n' });
      write(NOTE, 'mine three\n');
    },
  });
  assert.equal(g.asked().length, 1, 'the copy has them as one commit');
  assert.deepEqual(g.brings(), { waits: [SOUL, NOTE], unusable: [], git: [] });
  const asked = g.asked();
  assert.deepEqual(
    asked.map(([, texts]) => texts),
    [{ [SOUL]: 'mine\n', [NOTE]: 'mine three\n' }],
  );
  assert.deepEqual([g.brings().waits, g.asked()], [[SOUL, NOTE], asked]);
});

test('home.hand_work: what the owner made with git and what cannot be used is named', async (t) => {
  const g = await wentBack(t, {
    async after({ h, write }) {
      const git = (...args: string[]): string => gitIn(h.root, ...args);
      write(SOUL, 'committed\n');
      git('commit', '-qam', 'mine');
      const mine = git('rev-parse', 'HEAD');
      await h.edit({ path: NOTE, text: 'newer\n' });
      git('branch', 'trip', mine);
      git('tag', 'nice', mine);
      git('update-ref', 'refs/stash', mine);
      write(TWO, 'staged\n');
      git('add', '--', TWO);
      write(TWO, 'and again\n');
      symlinkSync('/etc/hosts', join(h.root, 'bots/ada/notes/link.md'));
      mkdirSync(join(h.root, 'bots/ada/own'));
      write('bots/ada/own/list.txt', 'a list\n');
    },
  });
  assert.deepEqual(g.brings(), {
    waits: [SOUL, TWO],
    unusable: ['bots/ada/notes/link.md', 'bots/ada/own/list.txt'],
    git: ['commits', 'branches', 'tags', 'a stash', 'staged files'],
  });
});

test('home.hand_work: nothing is said of files that nobody touched, and a damaged history holds up no way back', async (t) => {
  const g = await wentBack(t, { after: ({ h }) => h.edit({ path: SOUL, text: 'newer\n' }) });
  assert.deepEqual([g.brings(), g.asked()], [{ waits: [], unusable: [], git: [] }, []]);
  const head = gitIn(g.h.root, 'rev-parse', 'main');
  rmSync(join(g.h.root, '.git/objects', head.slice(0, 2)), { recursive: true });
  assert.deepEqual(g.brings([head]), { waits: [], unusable: [], git: [], unread: true });
});

/** Nobody may open it, and the end of the test may remove it all the same. */
function closed(t: TestContext, folder: string): void {
  chmodSync(folder, 0o000);
  onEnd(t, () => {
    chmodSync(folder, 0o700);
  });
}

test('home.hand_work: a folder that this user may not open is named, and all else is asked again', async (t) => {
  const g = await wentBack(t, { after: ({ h }) => h.edit({ path: SKILL, text: 'newer\n' }) });
  const shown = [gitIn(g.h.root, 'rev-parse', 'main')];
  g.write(SOUL, LINES.replace('one', 'ONE'));
  for (const name of ['bots/ada/own', '.git/refs/tags']) mkdirSync(join(g.h.root, name), { recursive: true });
  closed(t, join(g.h.root, 'bots/ada/own'));
  closed(t, join(g.h.root, 'bots/ada/notes'));
  const found = { waits: [SOUL], unusable: ['bots/ada/notes', 'bots/ada/own'], git: [] };
  assert.deepEqual(g.brings(shown), found);
  // A part of its history takes nothing away from what the files say.
  closed(t, join(g.h.root, '.git/refs/tags'));
  assert.deepEqual(g.brings(shown), { ...found, unread: true });
  assert.deepEqual(
    g.asked().map(([, texts]) => texts),
    [{ [SOUL]: LINES.replace('one', 'ONE') }],
  );
});

test('home.hand_work: a file whose name has other letters in the older data is asked about under that name', async (t) => {
  const g = await wentBack(t, {
    async after({ h, write }) {
      await h.edit({ path: NOTE, text: null }, { path: TWO, text: null });
      await h.edit({ path: 'bots/ada/notes/ONE.md', text: 'text\nmore\n' });
      write('bots/ada/notes/ONE.md', 'text\nmore\nby hand\n');
      mkdirSync(join(h.root, 'bots/ada/notes/two.md'));
      write('bots/ada/notes/two.md/list.md', 'a folder now\n');
    },
  });
  // Where the older data has a file nothing can lie below its name.
  assert.deepEqual(g.brings(), { waits: [NOTE], unusable: ['bots/ada/notes/two.md/list.md'], git: [] });
  assert.deepEqual(
    g.asked().map(([, texts]) => Object.keys(texts)),
    [[NOTE]],
  );
  assert.match(g.asked()[0]?.[1][NOTE] ?? '', /by hand/);
});

test('home.hand_work: a commit of ours that the owner has amended is theirs, also when the newer data says nothing', async (t) => {
  const g = await wentBack(t, {
    async after({ h, write }) {
      await h.edit({ path: SOUL, text: 'newer\n' });
      write(NOTE, 'amended\n');
      gitIn(h.root, 'commit', '-qa', '--amend', '--no-edit');
    },
  });
  const { waits, git } = g.brings([]);
  assert.ok(waits.includes(NOTE), waits.join());
  assert.deepEqual(git, ['commits']);
});

test('home.hand_work: a damaged text of the older data takes no other question along', async (t) => {
  const g = await wentBack(t, {
    async after({ h, write }) {
      await h.edit({ path: SOUL, text: LINES.replace('five', 'FIVE') });
      write(SOUL, LINES.replace('five', 'FIVE').replace('one', 'ONE'));
      write(TWO, 'by hand\n');
    },
  });
  const oid = gitIn(g.h.root, 'rev-parse', `main:${SOUL}`);
  rmSync(join(g.h.root, '.git/objects', oid.slice(0, 2), oid.slice(2)));
  assert.deepEqual(g.brings().waits, [SOUL, TWO]);
  // Nobody knows any more which of its lines are the owner's, so the owner sees all of it.
  assert.deepEqual(
    g.asked().map(([, texts]) => texts),
    [{ [SOUL]: LINES.replace('five', 'FIVE').replace('one', 'ONE'), [TWO]: 'by hand\n' }],
  );
});
