import assert from 'node:assert/strict';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { type Clean, blobId, cleanIn, contentKey, digestOf, isRemembering } from '../../src/clean-memory.ts';
import { toolPath } from '../../src/fetch-tools.ts';
import { PROGRAM as LEAKS, scanCommits, scanTags, scanTree } from '../../src/leaks.ts';
import { type Finding, ROOT } from '../../src/lib.ts';
import {
  PROGRAM as SECRETS,
  scanSecretsInCommits,
  scanSecretsInTags,
  scanSecretsInTree,
} from '../../src/secrets.ts';
import { PRIVATE_ADDRESS, type Repo, cleanEnv, fakeKey, runTool, scratchRepo } from '../helpers.ts';

const leaks = (dir: string, clean?: Clean): Finding[] => [
  ...scanTree(dir, clean),
  ...scanCommits(dir, ['HEAD'], clean),
  ...scanTags(dir),
];
const secrets = (dir: string, clean?: Clean): Finding[] => [
  ...scanSecretsInCommits(dir, ['HEAD'], [], clean),
  ...scanSecretsInTree(dir, clean),
  ...scanSecretsInTags(dir),
];
const SECRET_PROGRAM = [...SECRETS, toolPath('gitleaks')];

/** The memory as the check opens it, anew each time. */
const CHECKS = [
  { name: 'leaks', scan: leaks, bad: PRIVATE_ADDRESS, open: (dir: string) => cleanIn(dir, 'leaks', LEAKS) },
  {
    name: 'secrets',
    scan: secrets,
    bad: fakeKey(),
    open: (dir: string) => cleanIn(dir, 'secrets', SECRET_PROGRAM),
  },
] as const;

const FACT = 'The host has 8 cores and 24 GB.';
const memoryFile = (repo: Repo): string => {
  const folder = join(repo.dir, '.git/xinu-clean');
  const [file = '', ...more] = readdirSync(folder);
  assert.deepEqual(more, [], 'one file, and no half of one beside it');
  return join(folder, file);
};

function planted(repo: Repo): void {
  repo.write('good.md', 'nothing here\n');
  repo.write('docs/plan.md', 'a plan\n');
  repo.commit('feat: good');
}

for (const { name, scan, bad, open } of CHECKS) {
  test(`remembered.${name}: with a full memory everything planted is found, wherever it is`, (t) => {
    const repo = scratchRepo(t);
    planted(repo);
    assert.deepEqual(scan(repo.dir, open(repo.dir)), []);
    const same = (what: string, least: number): void => {
      const found = scan(repo.dir);
      assert.ok(found.length >= least, `${what}: ${String(found.length)} without a memory`);
      assert.deepEqual(scan(repo.dir, open(repo.dir)), found, what);
      assert.deepEqual(scan(repo.dir, open(repo.dir)), found, `${what}, and again: a find is not remembered`);
    };
    repo.write('good.md', `nothing here\n${bad}\n`);
    same('in a file that is not committed', 1);
    repo.commit('feat: more');
    same('in the file and in the history', 2);
    repo.write('good.md', 'nothing here\n');
    repo.commit(`fix: ${bad}`);
    same('in the history and in a message', 2);
    repo.write(`${bad}.md`, 'nothing here\n');
    same('in the name of a file with a known content', 3);
    repo.git('tag', '-a', 'v1', '-m', bad);
    same('in a tag', 4);
    // The memory holds no place of a find and nothing of it.
    const kept = readFileSync(memoryFile(repo), 'utf8');
    assert.ok(!kept.includes(bad));
    assert.ok(!open(repo.dir).has(contentKey(blobId(Buffer.from(`nothing here\n${bad}\n`)), 'good.md')));
    // Nor any name in words, of whatever kind of key.
    assert.match(kept, /^[0-9a-f]{64}\n[0-9a-f]{32}(\0[0-9a-f]{32})*$/);
  });

  test(`remembered.${name}: a memory that is broken in any way counts as none`, (t) => {
    const repo = scratchRepo(t);
    planted(repo);
    const known = contentKey(repo.git('rev-parse', 'HEAD:good.md'), 'good.md');
    const fill = (): string => {
      scan(repo.dir, open(repo.dir));
      assert.ok(open(repo.dir).has(known));
      return readFileSync(memoryFile(repo), 'utf8');
    };
    const whole = fill();
    repo.write('bad.md', bad);
    const forged = contentKey(blobId(Buffer.from(bad)), 'bad.md');
    const broken = {
      'cut off': whole.slice(0, -9),
      'one letter changed': whole.replace(/.$/, (last) => (last === '0' ? '1' : '0')),
      'a line added': `${whole}\0${digestOf(forged)}`,
      'without a sum': whole.slice(whole.indexOf('\n') + 1),
      empty: '',
    };
    for (const [how, text] of Object.entries(broken)) {
      const file = memoryFile(repo);
      writeFileSync(file, text);
      assert.ok(!open(repo.dir).has(known), how);
      assert.ok(!open(repo.dir).has(forged), how);
      assert.ok(scan(repo.dir, open(repo.dir)).length > 0, how);
      fill();
    }
  });

  test(`remembered.${name}: on GitHub everything is read, though the memory calls it clean`, (t) => {
    const repo = scratchRepo(t);
    repo.write('bad.md', bad);
    repo.commit('feat: add');
    // Nothing writes such a line. It shows which of the two runs looks into the memory.
    open(repo.dir).add([contentKey(repo.git('rev-parse', 'HEAD:bad.md'), 'bad.md')]);
    const env = cleanEnv();
    for (const key of ['CI', 'GITHUB_ACTIONS']) Reflect.deleteProperty(env, key);
    const run = (more: Record<string, string>) => runTool(`src/${name}.ts`, [repo.dir], { ...env, ...more });
    assert.equal(run({}).status, 0);
    assert.match(run({ CI: 'true' }).output, /bad\.md:1/);
    assert.match(run({ GITHUB_ACTIONS: 'true' }).output, /bad\.md:1/);
  });
}

test('remembered: a change of any file of the program, or of what is allowed, drops the memory', (t) => {
  const repo = scratchRepo(t);
  const program = ['rules.ts', 'allow.json'].map((f) => join(repo.dir, f));
  repo.write('rules.ts', 'one');
  repo.write('allow.json', '[]');
  const open = (check = 'leaks'): Clean => cleanIn(repo.dir, check, program);
  open().add(['a']);
  assert.ok(open().has('a'));
  assert.ok(!open('secrets').has('a'), 'each check has its own');
  for (const file of ['rules.ts', 'allow.json']) {
    const before = readFileSync(join(repo.dir, file), 'utf8');
    repo.write(file, `${before} `);
    assert.ok(!open().has('a'), file);
    repo.write(file, before);
    assert.ok(open().has('a'), `${file} as it was`);
  }
});

test('remembered: every file that a check runs is part of its program', () => {
  const reached = (start: string): string[] => {
    const seen = new Set<string>();
    const walk = (file: string): void => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const [, path = ''] of readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g))
        walk(resolve(dirname(file), path));
    };
    walk(join(ROOT, 'tools/src', start));
    return [...seen].sort();
  };
  assert.deepEqual([...SECRETS].map((f) => resolve(f)).sort(), reached('secrets.ts'));
  const allow = join(ROOT, 'tools/leak-allow.json');
  assert.deepEqual([...LEAKS].map((f) => resolve(f)).sort(), [...reached('leaks.ts'), allow].sort());
});

test('remembered.leaks: a fact in a document is told, also in a content that was read under another name', (t) => {
  const repo = scratchRepo(t);
  const { open } = CHECKS[0];
  repo.write('notes.md', FACT);
  repo.commit('feat: add');
  assert.deepEqual(leaks(repo.dir, open(repo.dir)), []);
  repo.write('docs/notes.md', FACT);
  const found = leaks(repo.dir);
  assert.ok(found.some((f) => f.rule === 'host-reading'));
  for (const time of ['first', 'second']) assert.deepEqual(leaks(repo.dir, open(repo.dir)), found, time);
});

test('remembered: a content that git could not give is not taken for read', (t) => {
  for (const { name, scan, bad, open } of CHECKS) {
    const repo = scratchRepo(t);
    repo.write('bad.md', bad);
    repo.commit('feat: add');
    const blob = repo.git('rev-parse', 'HEAD:bad.md');
    rmSync(join(repo.dir, 'bad.md'));
    const object = join(repo.dir, '.git/objects', blob.slice(0, 2), blob.slice(2));
    const content = readFileSync(object);
    rmSync(object);
    scan(repo.dir, open(repo.dir));
    writeFileSync(object, content);
    assert.equal(scan(repo.dir, open(repo.dir)).length, 1, name);
  }
});

test('remembered: two runs beside each other lose nothing that was there before', (t) => {
  const repo = scratchRepo(t);
  repo.write('rules.ts', 'one');
  const open = (): Clean => cleanIn(repo.dir, 'leaks', [join(repo.dir, 'rules.ts')]);
  const [first, second] = [open(), open()];
  first.add(['a']);
  second.add(['b']);
  assert.ok(open().has('a') && open().has('b'));
  assert.ok(isRemembering({}) && !isRemembering({ CI: '' }));
});
