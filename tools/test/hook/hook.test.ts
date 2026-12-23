import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { installHook } from '../../src/install-hook.ts';
import { ROOT } from '../../src/lib.ts';
import { wordFinder } from '../../src/private-words.ts';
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
  push: (words?: string, ref?: string) => Run;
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
    push: (words = list, ref = 'HEAD:lane') => {
      const env = cleanEnv({ XINU_PRIVATE_WORDS: words });
      const run = spawnSync('git', ['push', 'origin', ref], { cwd: repo.dir, encoding: 'utf8', env });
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
    rule: /private-word a\.md:2 /,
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
  // The remote got this one before the word was private.
  repo.write('old.md', `${PRIVATE_WORD}\n`);
  repo.commit('docs: old');
  repo.git('push', '--quiet', '--no-verify', 'origin', 'main');
  repo.write('old.md', 'gone\n');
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

const spellings = [
  `${PRIVATE_WORD}Server`,
  `my${PRIVATE_WORD}`,
  `${PRIVATE_WORD.toLowerCase()}s-mac-mini`,
  PRIVATE_WORD.split('').join('\u00ad'),
  PRIVATE_WORD.replace('a', 'a\u0301'),
  // The letters of the wide form lie at a fixed distance.
  PRIVATE_WORD.replace(/[a-z]/gi, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)),
  'jane-quillfeather',
  'Jan\u00e9_Quillfeather',
  'janequillfeather',
  'by Jan\u0065\u0301\n  Quillfeather',
];

test('hook.private_words: a word is found in the ways people write it', () => {
  const find = wordFinder([PRIVATE_WORD, 'Jan\u00e9 Quillfeather', 'Stra\u00dfe', 'Bo']);
  for (const text of [...spellings, 'STRASSE', 'ask bo.'])
    assert.deepEqual(find(`one\nsee ${text} two`), [2], text);
  assert.deepEqual(find('Jane and Bob ate quills; strap'), []);
});

test('hook.blocks_push: tags and the names of branches', (t) => {
  const { repo, push } = setup(t);
  const refused = (ref: string, rule: RegExp): void => {
    const run = push(undefined, ref);
    assert.notEqual(run.status, 0, ref);
    assert.match(run.output, rule);
    assert.ok(!/zorblatt/i.test(run.output.replaceAll(repo.dir, '')), 'the word was printed');
    assert.ok(!run.output.includes(fakeKey()));
  };
  repo.git('tag', '-a', 'v1', '-m', `for ${PRIVATE_WORD}`);
  refused('v1', /private-word \(tag message\):1/);
  repo.git('tag', '-a', 'v2', '-m', fakeKey());
  refused('v2', /github-pat \(tag message\):1/);
  repo.git('-c', `user.email=${PRIVATE_ADDRESS}`, 'tag', '-a', 'v3', '-m', 'x');
  refused('v3', /author-address \(tag\)/);
  repo.git('tag', 'v4', repo.git('hash-object', '-w', '.git/HEAD'));
  refused('v4', /tag-without-commit/);
  refused(`HEAD:refs/heads/fix/${PRIVATE_WORD}-mac`, /private-word \(name of the branch or tag\)/);
  repo.git('tag', '-a', 'v5', '-m', 'fine');
  assert.equal(push(undefined, 'v5').status, 0);
});

test('hook.blocks_push: a remote that was moved to an empty place gets the whole history checked', (t) => {
  const { repo, push } = setup(t);
  repo.write('a.txt', fakeKey());
  repo.commit('feat: a');
  repo.git('push', '--quiet', '--no-verify', 'origin', 'main');
  const place = join(scratchDir(t), 'new.git');
  repo.git('init', '--quiet', '--bare', place);
  repo.git('remote', 'set-url', 'origin', place);
  repo.write('b.txt', 'fine');
  repo.commit('feat: b');
  assert.match(push().output, /github-pat a\.txt:1/);
});

test('hook.installed: it is there on every branch, and one without a check of its own cannot push', (t) => {
  const { repo, push } = setup(t);
  const folder = installHook(repo.dir);
  assert.equal(repo.git('config', 'core.hooksPath'), folder);
  repo.write('a.md', 'fine');
  repo.commit('docs: a');
  const run = push();
  assert.notEqual(run.status, 0);
  assert.match(run.output, /no push check/);
  repo.write('tools/hooks/pre-push', '#!/bin/sh\necho "checked $1"\n');
  chmodSync(join(repo.dir, 'tools/hooks/pre-push'), 0o755);
  repo.commit('feat: add the check');
  const checked = push();
  assert.equal(checked.status, 0, checked.output);
  assert.match(checked.output, /checked origin/);
});
