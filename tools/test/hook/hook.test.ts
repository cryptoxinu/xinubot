import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import {
  type Repo,
  type Run,
  PRIVATE_ADDRESS,
  PRIVATE_WORD,
  cleanEnv,
  fakeKey,
  runTool,
  scratchDir,
  scratchRepo,
} from '../helpers.ts';

interface Setup {
  repo: Repo;
  push: (words?: string) => Run;
}

/** A repository with one pushed commit, our hook, and a bare repository on this machine to push to. */
function setup(t: TestContext): Setup {
  const repo = scratchRepo(t);
  const outside = scratchDir(t);
  const list = join(outside, 'words.txt');
  writeFileSync(list, `# mine\n${PRIVATE_WORD}\n`);
  repo.git('init', '--quiet', '--bare', join(outside, 'remote.git'));
  repo.git('remote', 'add', 'origin', join(outside, 'remote.git'));
  repo.write('.gitignore', '/private/\n');
  repo.commit('feat: start');
  repo.git('push', '--quiet', 'origin', 'main');
  repo.git('config', 'core.hooksPath', join(ROOT, 'tools/hooks'));
  return {
    repo,
    push: (words = list) => {
      const env = cleanEnv({ XINU_PRIVATE_WORDS: words });
      const run = spawnSync('git', ['push', 'origin', 'HEAD:lane'], { cwd: repo.dir, encoding: 'utf8', env });
      return { status: run.status ?? 1, output: run.stdout + run.stderr };
    },
  };
}

const blocked: { name: string; rule: RegExp; hidden: string; plant: (r: Repo) => void }[] = [
  {
    name: 'a key',
    rule: /github-pat a\.txt:1/,
    hidden: fakeKey(),
    plant: (r) => {
      r.write('a.txt', fakeKey());
      r.commit('feat: a');
    },
  },
  {
    name: 'a key that a later commit deletes',
    rule: /github-pat a\.txt:1/,
    hidden: fakeKey(),
    plant: (r) => {
      r.write('a.txt', fakeKey());
      r.commit('feat: a');
      r.write('a.txt', '');
      r.commit('feat: b');
    },
  },
  {
    name: 'an ignored note',
    rule: /ignored-path private\/note\.md/,
    hidden: 'words of the note',
    plant: (r) => {
      r.write('private/note.md', 'words of the note');
      r.commit('docs: a');
    },
  },
  {
    name: 'a database',
    rule: /database-file a\.db/,
    hidden: 'rows of the database',
    plant: (r) => {
      r.write('a.db', 'rows of the database');
      r.commit('feat: a');
    },
  },
  {
    name: 'a private word',
    rule: /private-word a\.md:2/,
    hidden: PRIVATE_WORD,
    plant: (r) => {
      r.write('a.md', `x\nfor ${PRIVATE_WORD.toUpperCase()}.\n`);
      r.commit('docs: a');
    },
  },
  {
    name: 'a private word in the author name',
    rule: /private-word \(author or committer name\)/,
    hidden: PRIVATE_WORD,
    plant: (r) => {
      r.git('config', 'user.name', PRIVATE_WORD);
      r.commit('docs: a');
    },
  },
  {
    name: 'a private author address',
    rule: /author-address/,
    hidden: PRIVATE_ADDRESS,
    plant: (r) => {
      r.commit('docs: a', PRIVATE_ADDRESS);
    },
  },
];

for (const { name, rule, hidden, plant } of blocked) {
  test(`hook.blocks_push: ${name}`, (t) => {
    const { repo, push } = setup(t);
    plant(repo);
    const run = push();
    assert.notEqual(run.status, 0);
    assert.match(run.output, rule);
    assert.ok(!run.output.toLowerCase().includes(hidden.toLowerCase()), 'the value was printed');
    assert.equal(repo.git('ls-remote', 'origin', 'lane'), '');
  });
}

test('hook.blocks_push: a clean commit goes through, and what the remote has is not checked again', (t) => {
  const { repo, push } = setup(t);
  repo.write('a.md', 'fine\n');
  const head = repo.commit('docs: a');
  const run = push();
  assert.equal(run.status, 0, run.output);
  assert.match(repo.git('ls-remote', 'origin', 'lane'), new RegExp(`^${head}`));
});

test('hook.missing_word_list: the push stops and says how to create the list', (t) => {
  const { repo, push } = setup(t);
  const missing = join(repo.dir, 'no-such-list.txt');
  const run = push(missing);
  assert.notEqual(run.status, 0);
  assert.match(run.output, /missing or empty/);
  assert.match(run.output, /one word or phrase a line/);
  writeFileSync(missing, '# only a comment\n\n');
  assert.notEqual(push(missing).status, 0);
});

test('ci.scan_fixture: the commands of the history job fail on the same faults without printing a value', (t) => {
  const repo = scratchRepo(t);
  repo.write('.gitignore', '/private/\n');
  for (const { plant } of blocked) plant(repo);
  const secrets = runTool('src/secrets.ts', [repo.dir]);
  const leaks = runTool('src/leaks.ts', [repo.dir]);
  assert.equal(secrets.status, 1);
  assert.equal(leaks.status, 1);
  assert.match(leaks.output, /ignored-path private\/note\.md/);
  assert.match(leaks.output, /database-file a\.db/);
  const output = (secrets.output + leaks.output).toLowerCase();
  for (const { hidden } of blocked) assert.ok(!output.includes(hidden.toLowerCase()), 'a value was printed');
});
