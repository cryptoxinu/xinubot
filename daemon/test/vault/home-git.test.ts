import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import {
  type HomeLab,
  PASSWORD,
  SEALED,
  SOUL,
  TELLS,
  commitByHand as commit,
  homeLab,
  nowhere,
} from '../support/home-lab.ts';
import { gitIn } from '../support/real-git.ts';

const OLD = ' An older commit in the history of home/ still holds it.';
const MOVED = 'I moved a password from Chief of staff’s notes to the vault.';

const objects = (x: HomeLab): string => gitIn(x.home, 'cat-file', '--batch-all-objects', '--batch');

/** What the owner has in `home/.git` beside `main`, and how it is found again. */
const WORK: Record<string, (x: HomeLab) => () => void> = {
  'a branch': (x) => {
    gitIn(x.home, 'checkout', '-qb', 'idea');
    const mine = commit(x, 'An idea of mine.\n', 'idea');
    gitIn(x.home, 'checkout', '-q', 'main');
    return () => assert.equal(gitIn(x.home, 'rev-parse', 'idea'), mine);
  },
  'a tag': (x) => {
    gitIn(x.home, 'checkout', '-q', '--detach');
    const mine = commit(x, 'As it was in spring.\n', 'spring');
    gitIn(x.home, 'tag', '-am', 'spring', 'spring');
    gitIn(x.home, 'checkout', '-q', 'main');
    return () => assert.equal(gitIn(x.home, 'rev-parse', 'spring^{commit}'), mine);
  },
  'a stash': (x) => {
    x.write('Half a thought.\n');
    gitIn(x.home, 'stash', '-q');
    return () => assert.equal(gitIn(x.home, 'show', `stash@{0}:${SOUL}`), 'Half a thought.');
  },
  'a worktree': (x) => {
    const at = join(x.root, 'beside');
    gitIn(x.home, 'worktree', 'add', '-q', '--detach', at);
    return () => assert.equal(gitIn(at, 'rev-parse', '--is-inside-work-tree'), 'true');
  },
  'a staged text that stands in no file': (x) => {
    const note = 'bots/primary/notes/plan.md';
    mkdirSync(join(x.home, 'bots/primary/notes'), { recursive: true });
    x.write('First thought.\n', note);
    gitIn(x.home, 'add', '--', note);
    const blob = gitIn(x.home, 'rev-parse', `:${note}`);
    x.write('Second thought.\n', note);
    return () => assert.equal(gitIn(x.home, 'cat-file', '-p', blob), 'First thought.');
  },
};
for (const [name, make] of Object.entries(WORK))
  test(`home.owners_work: with ${name} no history is written anew, and the line says that a commit holds the value`, async (t) => {
    const x = await homeLab(t);
    const isThere = make(x);
    const isStaged = name.startsWith('a staged');
    if (isStaged) {
      // Committed without what is staged.
      x.write(TELLS);
      gitIn(x.home, 'commit', '-qm', 'mine', '--only', '--', SOUL);
    } else commit(x, TELLS);
    const mine = gitIn(x.home, 'rev-parse', 'HEAD');
    await x.look();
    isThere();
    assert.equal(x.lines_()[0]?.body.text, MOVED + OLD);
    assert.equal(x.disk(), SEALED);
    assert.equal(gitIn(x.home, 'cat-file', '-t', mine), 'commit', 'the commit of the owner stays too');
    const asked = await x.waiting();
    assert.ok(asked.some((p) => JSON.stringify(p).includes('[vault: Wi-Fi]')));
    // The commit stays, and the next look neither seals it again nor tells of it again.
    await x.look();
    isThere();
    assert.deepEqual([x.values(), x.lines_().length], [[{ password: PASSWORD }], 1]);
    assert.deepEqual(x.notices('vault_in_git'), []);
  });

test('home.owners_work: what the owner has set in git stays as it was, and so do both commits', async (t) => {
  const x = await homeLab(t);
  const git = join(x.home, '.git');
  gitIn(x.home, 'config', 'alias.last', 'log -1');
  writeFileSync(join(git, 'info', 'exclude'), 'mine/\n');
  mkdirSync(join(git, 'hooks'), { recursive: true });
  writeFileSync(join(git, 'hooks', 'pre-commit'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(git, 'hooks', 'pre-commit'), 0o755);
  const was = readFileSync(join(git, 'config'), 'utf8');
  commit(x, `First.\n${TELLS}`, `the wifi password is ${PASSWORD}`);
  commit(x, `Second.\n${TELLS}`, 'second');
  const ours = Number(gitIn(x.home, 'rev-list', '--count', 'main~2'));
  await x.look();
  assert.equal(x.lines_()[0]?.body.text, MOVED);
  nowhere(x, PASSWORD);
  assert.equal(readFileSync(join(git, 'config'), 'utf8'), was);
  assert.equal(readFileSync(join(git, 'info', 'exclude'), 'utf8'), 'mine/\n');
  assert.equal(statSync(join(git, 'hooks', 'pre-commit')).mode & 0o777, 0o755);
  assert.equal(Number(gitIn(x.home, 'rev-list', '--count', 'main')), ours);
  // Each commit made by hand is there with its own message, its author and its text, without the value.
  const all = gitIn(x.home, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname) %(objecttype)')
    .split('\n')
    .filter((row) => row.endsWith(' commit'))
    .map((row) => gitIn(x.home, 'log', '-1', '--format=%an|%s', row.slice(0, 40)));
  assert.ok(all.includes('A|second'));
  assert.ok(all.some((s) => /^A\|the wifi password is \[vault: /.test(s)));
  assert.match(objects(x), /^First\.\nBrief\.\nThe wifi password is \[vault: /m);
});

test('home.owners_work: a merge goes along with both of its sides', async (t) => {
  const x = await homeLab(t);
  gitIn(x.home, 'checkout', '-qb', 'idea');
  commit(x, 'An idea.\n', 'idea', 'bots/primary/notes/idea.md');
  gitIn(x.home, 'checkout', '-q', 'main');
  commit(x, TELLS);
  gitIn(x.home, 'merge', '-qm', 'both', 'idea');
  gitIn(x.home, 'branch', '-qD', 'idea');
  await x.look();
  assert.equal(x.lines_()[0]?.body.text, MOVED);
  nowhere(x, PASSWORD);
  const both = gitIn(x.home, 'log', '--all', '--format=%H', '--grep=^both$');
  assert.equal(gitIn(x.home, 'log', '-1', '--format=%s', `${both}^1`), 'mine');
  assert.equal(gitIn(x.home, 'show', `${both}^2:bots/primary/notes/idea.md`), 'An idea.');
});

const named = (oid: string): string =>
  `The commit ${oid.slice(0, 10)} in the git history of home/ still holds a password. I leave your own commits as they are, so it stays until you remove it with git.`;

test('home.still_in_git: a value that went again in a second commit is told once, with its commit', async (t) => {
  const x = await homeLab(t);
  const first = commit(x, TELLS);
  commit(x, 'Brief.\nKind.\n', 'without it');
  await x.look();
  await x.look();
  assert.deepEqual([x.values(), x.lines_()], [[], []]);
  assert.deepEqual(x.notices('vault_in_git'), [named(first)]);
  assert.ok(!x.lines.join('').includes(PASSWORD));
});

test('home.still_in_git: the line about more than one names each of them, and a tag that says one is told', async (t) => {
  const x = await homeLab(t);
  const first = commit(x, TELLS);
  const second = commit(x, `Longer.\n${TELLS}`, 'again');
  commit(x, 'Brief.\n', 'without it');
  await x.look();
  assert.deepEqual(x.notices('vault_in_git'), [
    `The commits ${second.slice(0, 10)}, ${first.slice(0, 10)} in the git history of home/ still hold a password. I leave your own commits as they are, so it stays until you remove it with git.`,
  ]);
  gitIn(x.home, 'tag', '-am', `the wifi password is ${PASSWORD}`, 'spring', 'main');
  await x.look();
  assert.deepEqual(x.notices('vault_in_git')[1], named(gitIn(x.home, 'rev-parse', 'spring')));
});

test('home.still_in_git: also on a branch, in a stash, in a message and in what is staged', async (t) => {
  const told = async (t2: TestContext, make: (x: HomeLab) => string): Promise<void> => {
    const x = await homeLab(t2);
    const line = make(x);
    await x.look();
    await x.look();
    assert.deepEqual(x.notices('vault_in_git'), [line]);
  };
  await t.test('a branch', (t2) =>
    told(t2, (x) => {
      gitIn(x.home, 'checkout', '-qb', 'idea');
      const oid = commit(x, TELLS);
      gitIn(x.home, 'checkout', '-q', 'main');
      return named(oid);
    }),
  );
  await t.test('a stash', (t2) =>
    told(t2, (x) => {
      x.write(TELLS);
      gitIn(x.home, 'stash', '-q');
      return named(gitIn(x.home, 'rev-parse', 'refs/stash'));
    }),
  );
  await t.test('a message', (t2) =>
    told(t2, (x) => named(commit(x, 'Brief.\n', `the wifi password is ${PASSWORD}`))),
  );
  await t.test('what is staged', (t2) =>
    told(t2, (x) => {
      const was = x.disk();
      x.write(TELLS);
      gitIn(x.home, 'add', '--', SOUL);
      x.write(was);
      return 'What is staged in git in home/ still holds a password. It stays there until you stage the file again.';
    }),
  );
});

test('home.still_in_git: a password of plain words goes from the message of its commit too', async (t) => {
  const x = await homeLab(t);
  commit(x, 'Brief.\nThe wifi password is marmaladejar\n', 'the wifi password is marmaladejar');
  await x.look();
  assert.equal(x.lines_()[0]?.body.text, MOVED);
  nowhere(x, 'marmaladejar');
});

test('home.still_in_git: a file outside the folders of home/, committed beside one of ours, is told too', async (t) => {
  const x = await homeLab(t);
  x.write(TELLS, 'mine.md');
  gitIn(x.home, 'add', '--', 'mine.md');
  const both = commit(x, 'Shorter.\n');
  await x.look();
  await x.look();
  assert.deepEqual(x.notices('vault_in_git'), [named(both)]);
  assert.equal(readFileSync(join(x.home, 'mine.md'), 'utf8'), TELLS);
});

test('home.still_in_git: with a tag and a stash made after a kill the owner has both, and is told of the commit', async (t) => {
  const x = await homeLab(t);
  const mine = commit(x, TELLS);
  // The database has the new history, and the folder has the old one yet.
  const killed = await x.asProcess({ XINU_FAULT: 'rewrite_committed:1' });
  assert.equal((await killed.ended).signal, 'SIGKILL');
  gitIn(x.home, 'tag', 'spring', mine);
  x.write('Half a thought.\n');
  gitIn(x.home, 'stash', '-q');
  const stash = gitIn(x.home, 'rev-parse', 'refs/stash');

  x.phone.drop();
  const next = await x.asProcess();
  // The daemon looks at the folder while an app is open. It keeps its database to itself, so the phone sees the line.
  await x.phone.connect();
  x.phone.presence('active');
  const isTold = (): boolean => JSON.stringify(x.phone.applied()).includes('"vault_in_git"');
  for (const end = performance.now() + 90_000; !isTold(); await wait(50))
    assert.ok(performance.now() < end, 'the phone never showed the line about the commit');
  await next.helper.call('daemon.shutdown', {});
  await next.ended;
  assert.equal(gitIn(x.home, 'rev-parse', 'spring'), mine);
  assert.equal(gitIn(x.home, 'rev-parse', 'refs/stash'), stash);
  assert.equal(gitIn(x.home, 'show', `stash@{0}:${SOUL}`), 'Half a thought.');
  const [line, ...more] = x.notices('vault_in_git');
  assert.ok(line?.includes(mine.slice(0, 10)), line);
  assert.deepEqual(more, []);
  assert.ok(![...killed.lines(), ...next.lines()].join('').includes(PASSWORD));
  // What was sealed before the kill is not sealed a second time.
  assert.equal(x.disk(), SEALED);
  assert.deepEqual(
    [x.rows('SELECT id FROM vault_items').length, x.lines_().map((l) => l.body.text)],
    [1, [MOVED]],
  );
});

test('home.still_in_git: ordinary work in git is nobody told of', async (t) => {
  const x = await homeLab(t);
  WORK['a branch']?.(x);
  WORK['a stash']?.(x);
  commit(x, 'Shorter.\n', 'shorter');
  await x.look();
  assert.deepEqual([x.notices('vault_in_git'), x.lines_()], [[], []]);
  assert.ok(existsSync(join(x.home, '.git')) && !readdirSync(x.home).some((n) => n.startsWith('.git.')));
});
