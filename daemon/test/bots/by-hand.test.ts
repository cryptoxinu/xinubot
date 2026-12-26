import assert from 'node:assert/strict';
import fs, { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { type BotsTest, botsStart } from '../support/bots-start.ts';
import { rest } from '../support/engine-start.ts';
import { type HomeTest, homeStart } from '../support/home-start.ts';
import { gitIn } from '../support/real-git.ts';
import { codeIs } from '../support/temp-store.ts';

const SOUL = 'bots/ada/SOUL.md';
const NOTE = 'bots/ada/notes/one.md';
const LINES = 'one\ntwo\nthree\nfour\nfive\n';

/** The owner commits other texts with git and puts the files back as they were. */
function commitsByHand(root: string, texts: Record<string, string>): string {
  const was = new Map(Object.keys(texts).map((path) => [path, textAt(root, path)]));
  for (const [path, text] of Object.entries(texts)) writeFileSync(join(root, path), text);
  gitIn(root, 'add', '--', ...Object.keys(texts));
  gitIn(root, '-c', 'user.name=x', '-c', 'user.email=x@x.example', 'commit', '-qm', 'mine');
  for (const [path, text] of was) if (text !== null) writeFileSync(join(root, path), text);
  return gitIn(root, 'rev-parse', 'HEAD');
}
const textAt = (root: string, path: string): string | null =>
  existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null;
const namesIn = (root: string, folder: string): string[] =>
  gitIn(root, 'for-each-ref', '--format=%(refname:lstrip=3)', `refs/xinu/${folder}`)
    .split('\n')
    .filter(Boolean);
/** The commits that somebody has to be asked about. */
const keptIn = (root: string): string[] => namesIn(root, 'kept');
const wanted = (h: HomeTest) => h.home.outside().edits.map((e) => [e.path, e.text]);

test('home.kept_commit: a change of ours moves the branch, and the commit made by hand has a name', async (t) => {
  const h = homeStart(t);
  await h.edit({ path: SOUL, text: LINES }, { path: NOTE, text: 'note\n' });
  const mine = commitsByHand(h.root, { [SOUL]: LINES.replace('one', 'ONE') });
  await h.edit({ path: NOTE, text: 'ours\n' });
  assert.equal(gitIn(h.root, 'rev-parse', `refs/xinu/kept/${mine}`), mine);
  gitIn(h.root, 'gc', '--quiet', '--prune=now');

  // The change of ours is not taken for undone, and what came into the same file stands in the text too.
  assert.deepEqual(wanted(h), [[SOUL, LINES.replace('one', 'ONE')]]);
  await h.edit({ path: SOUL, text: LINES.replace('five', 'FIVE') });
  h.again();
  assert.deepEqual(wanted(h), [[SOUL, LINES.replace('one', 'ONE').replace('five', 'FIVE')]]);
  h.home.forget(h.home.outside().edits);
  assert.deepEqual([keptIn(h.root), wanted(h)], [[], []], 'also from the list that git has packed');
  assert.deepEqual(namesIn(h.root, 'done'), [mine], 'the commit itself keeps a name for good');
});

test('home.kept_commit: also one beside the branch, two in a row, and what of one is left over', async (t) => {
  const h = homeStart(t);
  await h.edit({ path: SOUL, text: LINES }, { path: NOTE, text: 'note\n' });
  gitIn(h.root, 'checkout', '-q', '--detach');
  commitsByHand(h.root, { [SOUL]: 'beside\n' });
  await h.edit({ path: NOTE, text: 'ours\n' });
  commitsByHand(h.root, { [SOUL]: 'second\n', [NOTE]: 'second\n' });
  await h.edit({ path: 'skills/a/SKILL.md', text: 's' });
  assert.deepEqual(
    wanted(h).sort((a, b) => String(a).localeCompare(String(b))),
    [
      [NOTE, 'second\n'],
      [SOUL, 'beside\n'],
      [SOUL, 'second\n'],
    ],
  );
  h.home.forget(h.home.outside().edits.filter((e) => e.path === SOUL));
  assert.deepEqual([wanted(h), keptIn(h.root).length], [[[NOTE, 'second\n']], 1]);
});

test('home.kept_commit: a purge takes it along without the text that goes', async (t) => {
  const h = homeStart(t);
  await h.edit({ path: SOUL, text: 'soul\nthe pomegranate\n' }, { path: NOTE, text: 'note\n' });
  commitsByHand(h.root, { [SOUL]: 'my soul\nthe pomegranate\n' });
  await h.home.rebuildHistory((_, __, text) => text.replaceAll('pomegranate', 'fruit'));
  assert.deepEqual(wanted(h), [[SOUL, 'my soul\nthe fruit\n']]);
  assert.ok(!gitIn(h.root, 'cat-file', '--batch-all-objects', '--batch').includes('pomegranate'));
});

/** What git does while ours are at the point of moving the branch. */
function atTheMove(t: TestContext, root: string, fn: () => void): void {
  const real = fs.renameSync;
  const back = (): void => {
    fs.renameSync = real;
    syncBuiltinESMExports();
  };
  fs.renameSync = (a, b) => {
    if (String(b) === join(root, '.git/refs/heads/main')) {
      back();
      fn();
    }
    real(a, b);
  };
  syncBuiltinESMExports();
  t.after(back);
}

test('home.commit_in_the_gap: git waits while the branch moves, and we wait while git commits', async (t) => {
  const h = homeStart(t);
  await h.edit({ path: SOUL, text: LINES }, { path: NOTE, text: 'note\n' });
  const branch = join(h.root, '.git/refs/heads/main');
  let refused = '';
  atTheMove(t, h.root, () => {
    try {
      commitsByHand(h.root, { [SOUL]: 'mine\n' });
    } catch (e) {
      refused = String((e as { stderr?: unknown }).stderr ?? e);
    }
  });
  await h.edit({ path: NOTE, text: 'ours\n' });
  assert.match(refused, /main\.lock/, 'git says so, and nobody loses a commit that he believes in');
  gitIn(h.root, 'checkout', '-q', '--', '.');

  // Git has the lock, and gets its commit into its place after ours.
  const mine = commitsByHand(h.root, { [SOUL]: 'mine\n' });
  gitIn(h.root, 'update-ref', 'refs/heads/main', `${mine}~1`);
  writeFileSync(`${branch}.lock`, `${mine}\n`);
  await h.edit({ path: NOTE, text: 'ours again\n' });
  assert.equal(readFileSync(`${branch}.lock`, 'utf8'), `${mine}\n`, 'a lock of git is not ours to take');
  assert.equal(gitIn(h.root, 'rev-parse', 'main'), gitIn(h.root, 'rev-parse', `${mine}~1`));
  fs.renameSync(`${branch}.lock`, branch);
  assert.deepEqual(wanted(h), [[SOUL, 'mine\n']]);
  h.home.takeBranch();
  assert.equal(gitIn(h.root, 'show', 'main:' + NOTE), 'ours again');
  assert.deepEqual(wanted(h), [[SOUL, 'mine\n']]);
});

test('home.amended_commit: what we wrote ourselves since is not asked for', async (t) => {
  const h = homeStart(t);
  await h.edit({ path: SOUL, text: LINES }, { path: NOTE, text: 'n1\n' });
  await h.edit({ path: NOTE, text: 'n2\n' });
  writeFileSync(join(h.root, SOUL), 'mine\n');
  gitIn(h.root, 'commit', '-qa', '--amend', '-m', 'mine');
  writeFileSync(join(h.root, SOUL), LINES);
  await h.edit({ path: NOTE, text: 'n3\n' });
  assert.deepEqual(wanted(h), [[SOUL, 'mine\n']]);
});

test('home.branch_names: a commit on a branch of any name is found', async (t) => {
  const h = homeStart(t);
  await h.edit({ path: SOUL, text: LINES }, { path: NOTE, text: 'note\n' });
  for (const [i, name] of ['a+b', 'grün/über', 'x@y#1'].entries()) {
    gitIn(h.root, 'checkout', '-q', '-b', name);
    commitsByHand(h.root, { [SOUL]: `${i}\n` });
    await h.edit({ path: NOTE, text: `note ${i}\n` });
    assert.deepEqual(wanted(h), [[SOUL, `${i}\n`]], name);
    h.home.forget(h.home.outside().edits);
  }
});

test('home.branch_unborn: a new branch without a commit keeps HEAD and what is staged for it', async (t) => {
  const h = homeStart(t);
  await h.edit({ path: SOUL, text: LINES }, { path: NOTE, text: 'note\n' });
  gitIn(h.root, 'checkout', '-q', '--orphan', 'idea');
  writeFileSync(join(h.root, SOUL), 'an idea\n');
  gitIn(h.root, 'add', '--', SOUL);
  writeFileSync(join(h.root, SOUL), LINES);
  const { commit } = await h.edit({ path: NOTE, text: 'ours\n' });
  h.home.takeBranch();
  const git = (...args: string[]): string => gitIn(h.root, ...args);
  assert.equal(git('symbolic-ref', 'HEAD'), 'refs/heads/idea');
  assert.equal(git('rev-parse', 'main'), commit);
  assert.equal(git('show', `:${SOUL}`), 'an idea');

  // Its first commit is found as any other, and then HEAD goes back.
  git('-c', 'user.name=x', '-c', 'user.email=x@x.example', 'commit', '-qm', 'first');
  const first = git('rev-parse', 'idea');
  assert.deepEqual(wanted(h), [[SOUL, 'an idea\n']]);
  await h.edit({ path: NOTE, text: 'ours again\n' });
  assert.equal(git('symbolic-ref', 'HEAD'), 'refs/heads/main');
  assert.deepEqual([git('rev-parse', 'idea'), git('status', '--porcelain')], [first, '']);
});

/** The disk does nothing more after a file was moved out of the way, as when the process ends there. */
function endsAfterMove(t: TestContext, path: string, fn: () => void): void {
  const real = fs.linkSync;
  fs.linkSync = (a, b) => {
    if (String(b) === path) throw new Error('the process ends');
    real(a, b);
  };
  syncBuiltinESMExports();
  const back = (): void => {
    fs.linkSync = real;
    syncBuiltinESMExports();
  };
  t.after(back);
  assert.throws(fn, /the process ends/);
  back();
}

test('home.put_back_cut_off: it is no removal, and a removal is one', async (t) => {
  const h = homeStart(t);
  await h.edit({ path: SOUL, text: 'soul\n' });
  writeFileSync(join(h.root, SOUL), 'not wanted\n');
  endsAfterMove(t, join(h.root, SOUL), () => h.home.putBack(SOUL, 'not wanted\n'));
  assert.equal(textAt(h.root, SOUL), null);
  h.again();
  assert.deepEqual([wanted(h), textAt(h.root, SOUL)], [[], 'soul\n']);

  // Put back whole, and then the owner takes the file away before anybody looks.
  writeFileSync(join(h.root, SOUL), 'not wanted\n');
  h.home.putBack(SOUL, 'not wanted\n');
  fs.rmSync(join(h.root, SOUL));
  h.again();
  assert.deepEqual(wanted(h), [[SOUL, null]]);
});

const withClient = (t: TestContext): Promise<BotsTest> =>
  botsStart(t, (h) =>
    h.provide('presence', {
      active: () => [{ deviceId: 'dev', canApprove: true, since: 0 }],
      connected: () => true,
    }),
  );
const look = async (b: BotsTest): Promise<void> => {
  await b.clock.advance(61_000);
  await rest();
};

test('home.commit_is_asked_for: over a change of ours, a start and an account with another label', async (t) => {
  const b = await withClient(t);
  await b.made('ada');
  commitsByHand(b.root, { [SOUL]: 'Ada is brief.\n' });
  b.tx((x) => x.prepare("UPDATE accounts SET label = 'Another label'").run([]));
  await b.crash();
  const asked = () => b.proposals('home_edit').filter((p) => p.target === SOUL);
  assert.equal(asked().length, 1);
  await look(b);
  assert.deepEqual([asked().length, keptIn(b.root)], [1, []]);

  // The same lines are changed before the answer: it is asked for anew, over the text of now.
  const [first] = asked();
  await b.edit(SOUL, 'The owner wrote this.\n');
  const [second, ...others] = asked();
  assert.ok(second !== undefined && second.id !== first?.id && others.length === 0);
  assert.match(second.diff, /-The owner wrote this\.\n\+Ada is brief\./);
  await b.accept(second.id, { plain: true });
  assert.equal(b.text(SOUL), 'Ada is brief.\n');
});

test('home.removal_is_signed: who a bot is does not go with a plain yes', async (t) => {
  const b = await withClient(t);
  await b.made('ada');
  fs.rmSync(join(b.root, SOUL));
  fs.rmSync(join(b.root, 'bots/ada/BOT.yaml'));
  await look(b);
  const [p, ...others] = b.proposals('home_edit');
  assert.deepEqual([p?.target, others], [SOUL, []], 'the bot itself is removed in the app');
  await assert.rejects(b.accept(p?.id ?? '', { plain: true }));
  assert.ok(b.text(SOUL) !== null);
  await b.accept(p?.id ?? '');
  assert.equal(b.text(SOUL), null);
});

test('proposal.overtaken: what nobody can accept any more waits for nobody, and is asked for again', async (t) => {
  const b = await withClient(t);
  await b.made('ada');
  const w = await b.atWork({ thread: b.thread('work', 'ada') });
  const ask = async (newText: string): Promise<string> => {
    const args = {
      bot: 'ada',
      path: 'SOUL.md',
      newText,
      reason: 'You said so',
      baseCommit: b.commitOf(SOUL),
    };
    return (await b.admin(w, 'propose_edit', args)).proposalId;
  };
  const isOpen = (id: string): boolean => b.proposals().some((p) => p.id === id);
  await b.edit(SOUL, LINES);
  const first = await ask(LINES.replace('one', 'ONE'));

  await t.test('a change elsewhere in the file leaves it, and the wish is the same', async () => {
    await b.edit(SOUL, LINES.replace('five', 'FIVE'));
    assert.ok(isOpen(first));
    assert.equal(await ask(LINES.replace('one', 'ONE').replace('five', 'FIVE')), first);
  });
  await t.test('one of its own lines ends it, and the wish on the new line is another', async () => {
    await b.edit(SOUL, LINES.replace('one', 'uno'));
    assert.ok(!isOpen(first));
    assert.equal(b.cards('proposal').find((c) => c.body['proposalId'] === first)?.state, 'superseded');
    const second = await ask(LINES.replace('one', 'ONE'));
    assert.notEqual(second, first);
    await b.reject(second);
  });
  await t.test('a no holds for the same text on the same lines, and for no other', async () => {
    await assert.rejects(ask(LINES.replace('one', 'ONE')), codeIs('conflict'));
    await b.edit(SOUL, LINES.replace('one', 'eins'));
    await b.accept(await ask(LINES.replace('one', 'ONE')), { plain: true });
    assert.equal(b.text(SOUL), LINES.replace('one', 'ONE'));
  });
  await t.test('and so does one that the owner has made', async () => {
    const id = await ask(LINES.replace('one', '1'));
    await b.edit(SOUL, LINES.replace('one', '1'));
    assert.ok(!isOpen(id));
  });
});

test('proposal.signed_bytes: a script is taken as it was signed, or asked for again', async (t) => {
  const b = await withClient(t);
  await b.made('ada');
  const path = 'bots/ada/skills/count/scripts/run.sh';
  await b.edit(path, LINES, '');
  b.write(path, LINES.replace('one', 'ONE'));
  await look(b);
  const [first] = b.proposals('home_edit');
  assert.equal(first?.target, path);
  await b.edit(path, LINES.replace('five', 'FIVE'));
  await assert.rejects(b.accept(first.id), codeIs('conflict'));
  await look(b);
  const [second] = b.proposals('home_edit');
  assert.ok(second !== undefined && second.id !== first.id);
  await b.accept(second.id);
  assert.equal(b.text(path), LINES.replace('one', 'ONE'));
});
