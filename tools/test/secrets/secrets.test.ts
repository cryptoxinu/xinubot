import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanSecretsInCommits, scanSecretsInTree } from '../../src/secrets.ts';
import { fakeKey, runTool, scratchRepo } from '../helpers.ts';

test('secrets.finds_planted_key: the scan fails and does not show the key', (t) => {
  const repo = scratchRepo(t);
  repo.write('notes/setup.md', `line one\ntoken: ${fakeKey()}\n`);
  repo.commit('docs: add notes');
  const run = runTool('src/secrets.ts', [repo.dir]);
  assert.equal(run.status, 1);
  assert.match(run.output, /github-pat notes\/setup\.md:2 commit [0-9a-f]{12}/);
  assert.ok(!run.output.includes(fakeKey()));
  assert.ok(!run.output.includes(fakeKey().slice(4, 16)));
});

test('secrets.finds_planted_key: a clean repository passes', (t) => {
  const repo = scratchRepo(t);
  repo.write('readme.md', 'nothing here\n');
  repo.commit('docs: add readme');
  const run = runTool('src/secrets.ts', [repo.dir]);
  assert.equal(run.status, 0, run.output);
});

test('secrets.finds_planted_key: in other encodings and file types', (t) => {
  const repo = scratchRepo(t);
  const key = Buffer.from(`token = "${fakeKey()}"`);
  repo.write('a.json', JSON.stringify({ value: key.toString('base64') }));
  repo.write('b.txt', key.toString('hex'));
  repo.write(
    'c.sh',
    `curl "https://api.example.com/?x=${[...key].map((b) => `%${b.toString(16)}`).join('')}"\n`,
  );
  repo.write('d.swift', `let token = "${fakeKey()}"\n`);
  const files = new Set(scanSecretsInTree(repo.dir).map((f) => f.file));
  assert.deepEqual([...files].sort(), ['a.json', 'b.txt', 'c.sh', 'd.swift']);
});

test('secrets.finds_planted_key: the scanned repository cannot switch the scan off', (t) => {
  const repo = scratchRepo(t);
  repo.write('a.ts', `const a = '${fakeKey()}'; // gitleaks:allow\n`);
  repo.write('.gitleaks.toml', '[allowlist]\npaths = [".*"]\n');
  assert.equal(scanSecretsInTree(repo.dir).length, 1);
  repo.write('.gitleaksignore', 'a.ts:github-pat:1\n');
  assert.deepEqual(scanSecretsInTree(repo.dir), [{ rule: 'scanner-ignore-file', file: '.gitleaksignore' }]);
});

test('secrets.finds_key_in_history: a key that a later commit deletes still fails', (t) => {
  const repo = scratchRepo(t);
  repo.write('a.txt', fakeKey());
  const bad = repo.commit('feat: add');
  repo.write('a.txt', 'gone');
  repo.commit('fix: remove');
  assert.deepEqual(scanSecretsInTree(repo.dir), []);
  const found = scanSecretsInCommits(repo.dir, ['HEAD']);
  assert.deepEqual(
    found.map((f) => f.commit),
    [bad],
  );
});

test('secrets.finds_key_in_history: a key that only a merge commit brings in', (t) => {
  const repo = scratchRepo(t);
  repo.commit('feat: start');
  repo.git('checkout', '--quiet', '-b', 'side');
  repo.write('side.txt', 'side');
  repo.commit('feat: side');
  repo.git('checkout', '--quiet', 'main');
  repo.git('merge', '--quiet', '--no-ff', '--no-commit', 'side');
  repo.write('merged.txt', fakeKey());
  repo.commit('feat: merge');
  assert.ok(scanSecretsInCommits(repo.dir, ['HEAD']).length > 0);
});
