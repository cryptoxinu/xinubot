import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { type HandWork, bringHandWork } from '../../src/bots/hand-work.ts';
import { importInto } from '../../src/bots/home-repo.ts';
import { type HomeTest, homeStart } from '../support/home-start.ts';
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
