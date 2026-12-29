import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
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
  search: (...more: string[]) => Run;
}

function setup(t: TestContext): Setup {
  const repo = scratchRepo(t);
  const list = join(scratchDir(t), 'words.txt');
  writeFileSync(list, `# mine\n${PRIVATE_WORD}\n`);
  repo.write('a.txt', 'nothing here\n');
  repo.commit('feat: start');
  return {
    repo,
    search: (...more) =>
      runTool('src/clean-check.ts', [repo.dir, ...more], cleanEnv({ XINU_PRIVATE_WORDS: list })),
  };
}

const PLANTS: { name: string; rule: RegExp; hidden: string; plant: (r: Repo) => void }[] = [
  {
    name: 'a word in a file that a later commit took away',
    rule: /private-word b\.txt:1 commit/,
    hidden: PRIVATE_WORD,
    plant: (r) => {
      r.write('b.txt', `by ${PRIVATE_WORD}\n`);
      r.commit('feat: b');
      r.write('b.txt', '');
      r.commit('feat: c');
    },
  },
  {
    name: 'a word in a file that nobody committed yet',
    rule: /private-word new\.txt:2$/m,
    hidden: PRIVATE_WORD,
    plant: (r) => r.write('new.txt', `one\n${PRIVATE_WORD}\n`),
  },
  {
    name: 'a word on another branch',
    rule: /private-word b\.txt:1 commit/,
    hidden: PRIVATE_WORD,
    plant: (r) => {
      r.git('checkout', '--quiet', '-b', 'other');
      r.write('b.txt', PRIVATE_WORD);
      r.commit('feat: b');
      r.git('checkout', '--quiet', 'main');
    },
  },
  {
    name: 'a word in the name of a branch',
    rule: /private-word \(name of a branch or tag\)/,
    hidden: PRIVATE_WORD,
    plant: (r) => r.git('branch', `for-${PRIVATE_WORD}`),
  },
  {
    name: 'a word in the name of a file',
    rule: /private-word \(hidden\) \(in the file name\)/,
    hidden: PRIVATE_WORD,
    plant: (r) => {
      r.write(`${PRIVATE_WORD}.txt`, 'x');
      r.commit('feat: b');
    },
  },
  {
    name: 'a word in a message',
    rule: /private-word \(commit message\):1/,
    hidden: PRIVATE_WORD,
    plant: (r) => r.commit(`feat: for ${PRIVATE_WORD}`),
  },
  {
    name: 'a word in the message of a tag',
    rule: /private-word \(tag message\):1/,
    hidden: PRIVATE_WORD,
    plant: (r) => r.git('tag', '-a', 'v1', '-m', `for ${PRIVATE_WORD}`),
  },
  {
    name: 'the address of an author',
    rule: /author-address \(commit\)/,
    hidden: PRIVATE_ADDRESS,
    plant: (r) => r.commit('feat: b', PRIVATE_ADDRESS),
  },
  {
    name: 'a key that a later commit took away',
    rule: /github-pat b\.txt:1 commit/,
    hidden: fakeKey(),
    plant: (r) => {
      r.write('b.txt', fakeKey());
      r.commit('feat: b');
      r.write('b.txt', '');
      r.commit('feat: c');
    },
  },
  {
    name: 'a word in a commit that another one stands in for',
    rule: /private-word b\.txt:1 commit/,
    hidden: PRIVATE_WORD,
    plant: (r) => {
      const before = r.git('rev-parse', 'HEAD');
      r.write('b.txt', PRIVATE_WORD);
      const bad = r.commit('feat: b');
      r.write('b.txt', '');
      r.commit('feat: c');
      r.git('replace', bad, before);
    },
  },
];

for (const { name, rule, hidden, plant } of PLANTS) {
  test(`the search of a finished repository finds ${name}, and does not repeat it`, (t) => {
    const { repo, search } = setup(t);
    plant(repo);
    const { status, output } = search();
    assert.equal(status, 1, output);
    assert.match(output, rule);
    assert.ok(!output.toLowerCase().includes(hidden.toLowerCase()), 'it prints what it found');
  });
}

test('a clean repository passes, and without the list the search says what it left out', (t) => {
  const { repo, search } = setup(t);
  const { status, output } = search();
  assert.equal(status, 0, output);
  assert.match(output, /check:clean: clean\n.*1 commits, 1 files/);
  assert.doesNotMatch(output, /NOT SEARCHED/);
  const without = runTool('src/clean-check.ts', [repo.dir, '--without-words'], cleanEnv());
  assert.equal(without.status, 0, without.output);
  assert.match(without.output, /NOT SEARCHED for private words/);
});

test('a folder that cannot be searched whole is refused, and so is a missing list', (t) => {
  const { repo, search } = setup(t);
  repo.write('inner/b.txt', 'x');
  repo.commit('feat: b');
  const run = (folder: string, env = cleanEnv()): Run =>
    runTool('src/clean-check.ts', [folder, '--without-words'], env);
  assert.deepEqual(
    [run(join(repo.dir, 'inner')), run(scratchDir(t))].map((r) => [
      r.status,
      /Nothing was searched/.test(r.output),
    ]),
    [
      [2, true],
      [2, true],
    ],
  );
  const part = join(scratchDir(t), 'part');
  repo.git('clone', '--quiet', '--depth=1', `file://${repo.dir}`, part);
  assert.match(run(part).output, /only a part of its history/);
  assert.equal(search('--words', join(repo.dir, 'none.txt')).status, 2);
});
