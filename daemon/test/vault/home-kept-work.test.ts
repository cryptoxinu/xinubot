import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { Home } from '../../src/bots/home-repo.ts';
import { faultPoints, watchFaults } from '../../src/engine/fault.ts';
import { idMaker } from '../../src/ids.ts';
import { dataDir } from '../../src/store/datadir.ts';
import {
  type HomeLab,
  PASSWORD,
  SEALED,
  SOUL,
  TELLS,
  commitByHand,
  homeLab,
  nowhere,
} from '../support/home-lab.ts';
import { gitIn } from '../support/real-git.ts';
import { tempStore } from '../support/temp-store.ts';

/*
 * What the owner commits and stages in `home/` by hand is theirs. It is there after every later look, and after a
 * password that has the history written anew (R-311, point 7).
 */

const NOTE = 'bots/primary/notes/plan.md';
const SECOND = 'Fjord#Lamp31q';
const TELLS_AGAIN = `Brief.\nThe wifi password is ${SECOND}\nKind.\n`;
const MOVED = 'I moved a password from Chief of staff’s notes to the vault.';
const STAYS = ' An older commit in the history of home/ still holds it.';

/** The text of a file in the one commit with this subject that some name leads to, and the subject before it. */
function found(home: string, subject: string, path = SOUL): { text: string; before: string } {
  const all = gitIn(home, 'log', '--all', '--format=%H|%P|%s')
    .split('\n')
    .map((row) => row.split('|'));
  const mine = all.filter((c) => c[2] === subject);
  assert.equal(mine.length, 1, `${subject}: ${mine.length} of them`);
  const [oid = '', parent = ''] = mine[0] ?? [];
  return {
    text: gitIn(home, 'show', `${oid}:${path}`),
    before: all.find((c) => c[0] === parent)?.[2] ?? '',
  };
}
/** Both drafts, one after the other, as they were written. */
function draftsAreThere(home: string): void {
  assert.deepEqual(found(home, 'draft two'), { text: 'Draft two.', before: 'draft one' });
  assert.equal(found(home, 'draft one').text, 'Draft one.');
  assert.equal(gitIn(home, 'fsck', '--strict', '--no-dangling'), '');
}
function drafts(x: HomeLab): void {
  commitByHand(x, 'Draft one.\n', 'draft one');
  commitByHand(x, 'Draft two.\n', 'draft two');
}
/** Stages a text and goes on writing in the file. */
function stage(x: HomeLab): void {
  mkdirSync(join(x.home, dirname(NOTE)), { recursive: true });
  x.write('First thought.\n', NOTE);
  gitIn(x.home, 'add', '--', NOTE);
  x.write('Second thought.\n', NOTE);
}
const thoughtIsThere = (home: string): void =>
  assert.equal(found(home, 'staged by hand', NOTE).text, 'First thought.');
/** Commits a file without what else is staged. */
function commitOnly(x: HomeLab, text: string, message: string): void {
  x.write(text);
  gitIn(x.home, 'commit', '-qm', message, '--only', '--', SOUL);
}

for (const isAccepted of [false, true])
  test(`home.kept_work: two commits by hand, an ordinary look, then a password${isAccepted ? ', with the proposal accepted between them' : ''}`, async (t) => {
    const x = await homeLab(t);
    drafts(x);
    await x.look();
    draftsAreThere(x.home);
    if (isAccepted) {
      const [p] = await x.waiting();
      await x.phone.change('POST', `/proposals/${p?.['id'] as string}/resolve`, { decision: 'accept' });
      assert.equal(await x.inForce(), 'Draft two.\n');
    }
    commitByHand(x, TELLS, 'with it');
    await x.look();
    assert.equal(x.lines_()[0]?.body.text, MOVED);
    assert.equal(x.disk(), SEALED);
    nowhere(x, PASSWORD);
    draftsAreThere(x.home);
    assert.equal(found(x.home, 'with it').text, SEALED.trim());
    // And through every look from then on, also when the history is written anew once more.
    await x.look();
    commitByHand(x, TELLS_AGAIN, 'with another');
    await x.look();
    await x.look();
    nowhere(x, SECOND);
    draftsAreThere(x.home);
    assert.equal(found(x.home, 'with it').text, SEALED.trim());
    assert.deepEqual(x.notices('vault_in_git'), []);
  });

test('home.kept_work: a text that is staged, over two passwords', async (t) => {
  const x = await homeLab(t);
  stage(x);
  commitOnly(x, TELLS, 'with it');
  await x.look();
  // What is staged is work of the owner's, so the first one stays in its commit, and the line says so.
  assert.equal(x.lines_()[0]?.body.text, MOVED + STAYS);
  thoughtIsThere(x.home);
  commitOnly(x, TELLS_AGAIN, 'with another');
  await x.look();
  assert.equal(x.lines_().at(-1)?.body.text, MOVED);
  thoughtIsThere(x.home);
  assert.equal(x.disk(NOTE), 'Second thought.\n');
  // The first is in the vault since, so nothing is lost when it goes from its commit now.
  assert.equal(x.values().length, 2);
  nowhere(x, SECOND);
  nowhere(x, PASSWORD);
  assert.equal(found(x.home, 'with it').text, 'Brief.\nThe wifi password is a password\nKind.');
});

test('home.kept_work: what is staged in an index that we cannot read is there after an edit and a password', async (t) => {
  const x = await homeLab(t);
  stage(x);
  gitIn(x.home, 'update-index', '--index-version', '4');
  await x.edit('From the app.\n');
  commitOnly(x, TELLS, 'with it');
  await x.look();
  assert.equal(x.lines_()[0]?.body.text, MOVED + STAYS);
  const git = join(x.home, '.git');
  const [aside, ...others] = readdirSync(git).filter((name) => name.startsWith('index.kept-'));
  assert.ok(aside !== undefined && others.length === 0);
  cpSync(join(git, aside), join(git, 'index'));
  assert.equal(gitIn(x.home, 'show', `:${NOTE}`), 'First thought.');
});

test('home.kept_work: a password that only an old commit holds is in no vault, so it stays there', async (t) => {
  const x = await homeLab(t);
  commitByHand(x, TELLS_AGAIN, 'with another');
  commitByHand(x, 'Brief.\n', 'without it');
  await x.look();
  commitByHand(x, TELLS, 'with it');
  await x.look();
  await x.look();
  nowhere(x, PASSWORD);
  assert.deepEqual(x.values(), [{ password: PASSWORD }]);
  assert.equal(found(x.home, 'with another').text, TELLS_AGAIN.trim());
  // Nothing before it has changed, so the copy is the same commit, and the line that was told of it is still true.
  const now = gitIn(x.home, 'log', '--all', '--format=%H', '--grep=^with another$');
  const told = x.notices('vault_in_git');
  assert.equal(told.length, 1);
  assert.ok(told[0]?.includes(now.slice(0, 10)));
});

test('home.kept_work: a rebase that stopped halfway goes on where it was, and all of it is there', async (t) => {
  const x = await homeLab(t);
  mkdirSync(join(x.home, dirname(NOTE)), { recursive: true });
  commitByHand(x, 'Draft one.\n', 'draft one', NOTE);
  commitByHand(x, 'Draft two.\n', 'draft two', 'bots/primary/notes/two.md');
  assert.throws(() => gitIn(x.home, 'rebase', '-q', '--exec', 'false', 'HEAD~2'));
  commitByHand(x, TELLS, 'with it');
  await x.look();
  assert.equal(x.lines_()[0]?.body.text, MOVED + STAYS);
  assert.equal(x.disk(), SEALED);
  // The file has other words since, and git goes on with what was committed.
  gitIn(x.home, 'commit', '-qam', 'without it');
  assert.throws(() => gitIn(x.home, '-c', 'core.editor=true', 'rebase', '--continue'));
  gitIn(x.home, '-c', 'core.editor=true', 'rebase', '--continue');
  assert.equal(gitIn(x.home, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.deepEqual(gitIn(x.home, 'log', '-4', '--format=%s').split('\n'), [
    'draft two',
    'without it',
    'with it',
    'draft one',
  ]);
  await x.look();
  commitByHand(x, TELLS_AGAIN, 'with another');
  await x.look();
  assert.equal(x.lines_().at(-1)?.body.text, MOVED);
  nowhere(x, SECOND);
  nowhere(x, PASSWORD);
  const subjects = gitIn(x.home, 'log', '--all', '--format=%s').split('\n');
  for (const s of ['draft one', 'draft two', 'with it', 'without it', 'with another'])
    assert.ok(subjects.includes(s), s);
  assert.equal(gitIn(x.home, 'fsck', '--strict', '--no-dangling'), '');
});

test('home.kept_work: a merge with a conflict stays one while the owner is at it', async (t) => {
  const x = await homeLab(t);
  gitIn(x.home, 'checkout', '-qb', 'idea');
  commitByHand(x, 'An idea.\n', 'idea');
  gitIn(x.home, 'checkout', '-q', 'main');
  commitByHand(x, 'Another one.\n', 'another');
  assert.throws(() => gitIn(x.home, 'merge', 'idea'));
  await x.look();
  assert.equal(gitIn(x.home, 'diff', '--name-only', '--diff-filter=U'), SOUL);
  commitByHand(x, 'Both ideas.\n', 'both');
  assert.equal(gitIn(x.home, 'log', '-1', '--format=%P').split(' ').length, 2);
  await x.look();
  assert.ok((await x.waiting()).some((p) => JSON.stringify(p).includes('Both ideas.')));
});

test('home.kept_work: killed at any step of the new history, all of it is there at the next start', async (t) => {
  const x = await homeLab(t);
  drafts(x);
  stage(x);
  commitOnly(x, 'Draft three.\n', 'draft three');
  await x.look();
  await x.edit('Brief.\n');
  commitByHand(x, TELLS, 'with it');
  const points = faultPoints().filter((p) => p.startsWith('rewrite_'));
  const copyAt = (point: string): string => join(dirname(x.root), `killed-${point}`, 'data');
  // What lies on the disk at this moment is what a kill leaves.
  watchFaults((point) => {
    if (points.includes(point)) cpSync(x.root, copyAt(point), { recursive: true });
  });
  t.after(() => watchFaults(null));
  await x.look();
  watchFaults(null);
  assert.ok(points.length >= 7);
  for (const point of points) {
    const root = copyAt(point);
    assert.ok(existsSync(root), `${point} was not reached`);
    const s = tempStore(t, { dir: dataDir(root) });
    const home = new Home({
      ...{ store: () => s.store, clock: s.clock, newId: idMaker(s.clock) },
      ...{ root: join(root, 'home'), room: () => true },
    });
    // Once the vault has the password, the file does not say it again, or it would be sealed a second time.
    const isSealed = !['rewrite_objects', 'rewrite_recorded'].includes(point);
    const says = home.outside().edits.some((e) => e.text?.includes(PASSWORD));
    assert.equal(says, !isSealed, point);
    home.takeBranch();
    draftsAreThere(join(root, 'home'));
    assert.equal(found(join(root, 'home'), 'draft three').before, 'draft two');
    thoughtIsThere(join(root, 'home'));
    assert.ok(!readdirSync(join(root, 'home')).some((n) => n.startsWith('.git.')), point);
    s.close();
  }
  nowhere(x, PASSWORD);
});

test('home.kept_work: a commit that cannot be copied stops the new history, and one line says which', async (t) => {
  const x = await homeLab(t);
  const mine = commitByHand(x, 'Draft one.\n', 'draft one');
  const blob = gitIn(x.home, 'rev-parse', `${mine}:${SOUL}`);
  await x.look();
  await x.edit('Brief.\n');
  rmSync(join(x.home, '.git/objects', blob.slice(0, 2), blob.slice(2)));
  for (const [text, message] of [
    [TELLS, 'with it'],
    [TELLS_AGAIN, 'with another'],
  ] as const) {
    commitByHand(x, text, message);
    await x.look();
    assert.equal(x.lines_().at(-1)?.body.text, MOVED + STAYS);
  }
  assert.equal(gitIn(x.home, 'cat-file', '-t', mine), 'commit');
  assert.deepEqual(x.notices('vault_in_git'), [
    `The commit ${mine.slice(0, 10)} in the git history of home/ holds something that git has lost or that is too large, so I cannot copy it, and the history stays as it is, with the values that it holds. It stays so until you remove that commit with git.`,
  ]);
});

test('home.kept_work: a repository inside home/ stays a link to its commit', async (t) => {
  const x = await homeLab(t);
  const inner = join(x.home, 'bots/primary/tools');
  mkdirSync(inner, { recursive: true });
  gitIn(inner, 'init', '-q');
  gitIn(inner, 'commit', '-q', '--allow-empty', '-m', 'inner');
  gitIn(x.home, 'add', 'bots/primary/tools');
  commitByHand(x, TELLS, 'with it');
  await x.look();
  nowhere(x, PASSWORD);
  const mine = gitIn(x.home, 'log', '--all', '--format=%H', '--grep=^with it$');
  assert.match(gitIn(x.home, 'ls-tree', mine, 'bots/primary/tools'), /^160000 commit /);
  assert.equal(gitIn(x.home, 'fsck', '--strict', '--no-dangling'), '');
});
