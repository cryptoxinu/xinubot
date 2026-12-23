import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { ALLOWABLE, ALLOWED_TRAILERS, applyAllow, scanCommits, scanText, scanTree } from '../../src/leaks.ts';
import { ROOT } from '../../src/lib.ts';
import { PRIVATE_ADDRESS, runTool, scratchRepo } from '../helpers.ts';

const rules = (text: string): string[] => scanText(text, { file: 'x' }).map((f) => f.rule);
const j = (by: string, ...parts: (string | number)[]): string => parts.join(by);

const TABLE: { rule: string; hit: string; miss: string }[] = [
  { rule: 'home-path', hit: j('/', '', 'Users', 'anna', 'code'), miss: '/Users/example/code' },
  { rule: 'home-path', hit: j('/', '', 'home', 'anna', 'code'), miss: 'GET /home/file' },
  { rule: 'home-path', hit: j('\\', 'C:', 'Users', 'anna'), miss: 'C:\\Users\\example' },
  { rule: 'private-host', hit: j('.', 'mini', 'tail1234', 'ts', 'net'), miss: 'server.example.ts.net' },
  { rule: 'private-host', hit: j('.', 'annas-mac', 'local'), miss: 'policy.localOnly' },
  { rule: 'private-ip', hit: j('.', 192, 168, 4, 20), miss: '127.0.0.1 and 192.0.2.7' },
  { rule: 'private-ip', hit: j('.', 100, 101, 2, 3), miss: '100.64.0.0/10' },
  { rule: 'private-ip', hit: j(':', 'fd12', '3456', '', '1'), miss: '2001:db8::1' },
  { rule: 'email', hit: PRIVATE_ADDRESS, miss: 'anna@example.com' },
  { rule: 'email', hit: j('@', 'anna', 'example.com.co'), miss: 'x@users.noreply.github.com' },
  { rule: 'phone', hit: `+${j(' ', 1, 415, 867, 5309)}`, miss: '+1 415 555 0123' },
  { rule: 'phone', hit: j('-', 415, 867, 5309), miss: '2026-12-23' },
  { rule: 'account-id', hit: j('', 'U', '04AB12CD'), miss: 'UNDEFINED' },
  { rule: 'team-id', hit: j('', 'XB12C', 'D34EF'), miss: 'XINU1HELLO and ABCDEFGHIJ' },
  { rule: 'device-id', hit: j('-', '0000' + '8120', '001A2B3C' + '4D5E6F70'), miss: '00008120-001A' },
  { rule: 'device-id', hit: `udid ${'0a1b2'.repeat(8)}`, miss: `commit ${'0a1b2'.repeat(8)}` },
];

test('leaks.rule_table: one hit and one near miss for every rule on contents', () => {
  for (const { rule, hit, miss } of TABLE) {
    assert.deepEqual(rules(`see ${hit} here`), [rule], `hit of ${rule}`);
    assert.deepEqual(rules(`see ${miss} here`), [], `near miss of ${rule}`);
  }
});

test('leaks.rule_table: files by name, by .gitignore, and files that cannot be read', (t) => {
  const repo = scratchRepo(t);
  repo.write('.gitignore', '/notes/\n');
  repo.write('notes/plan.md', 'x');
  repo.write('data/app.sqlite', 'x');
  repo.write('run.log', 'x');
  repo.write('keys/push.p8', 'x');
  repo.write('blob.bin', Buffer.from([1, 0, 2]));
  repo.write('icon.png', Buffer.from([1, 0, 2]));
  repo.write(`people/${PRIVATE_ADDRESS}.md`, 'x');
  repo.write('ok/database.md', 'x');
  repo.commit('feat: add');
  const expected = [
    ['database-file', 'data/app.sqlite'],
    ['email', `people/${PRIVATE_ADDRESS}.md`],
    ['ignored-path', 'notes/plan.md'],
    ['key-file', 'keys/push.p8'],
    ['log-file', 'run.log'],
    ['opaque-file', 'blob.bin'],
  ];
  const places = (list: { rule: string; file: string }[]): string[][] =>
    list.map((f) => [f.rule, f.file]).sort();
  assert.deepEqual(places(scanTree(repo.dir)), expected);
  assert.deepEqual(places(scanCommits(repo.dir, ['HEAD'])), expected);
});

test('leaks.rule_table: a file that a later commit deletes, and commit messages', (t) => {
  const repo = scratchRepo(t);
  repo.write('a.md', PRIVATE_ADDRESS);
  const first = repo.commit('feat: add');
  repo.write('a.md', 'clean');
  repo.commit(`fix: remove\n\n${ALLOWED_TRAILERS[0]}`);
  const third = repo.commit(`fix: ask ${PRIVATE_ADDRESS}`);
  assert.deepEqual(scanTree(repo.dir), []);
  assert.deepEqual(scanCommits(repo.dir, ['HEAD']), [
    { rule: 'email', file: 'a.md', line: 1, commit: first },
    { rule: 'email', file: '(commit message)', line: 1, commit: third },
  ]);
});

test('leaks.rule_table: a trailer is allowed only by exact match', (t) => {
  const repo = scratchRepo(t);
  repo.commit(`feat: a\n\n${ALLOWED_TRAILERS[0]?.replace('Opus', 'Other')}`);
  assert.equal(scanCommits(repo.dir, ['HEAD']).length, 1);
});

test('leaks.rule_table: an allow entry works only for its own rule and path', () => {
  const found = [
    { rule: 'email', file: 'a.md', line: 1 },
    { rule: 'email', file: 'b.md', line: 1 },
    { rule: 'phone', file: 'a.md', line: 1 },
    { rule: 'account-id', file: 'a.md', line: 1 },
  ];
  assert.deepEqual(applyAllow(found, [{ rule: 'email', path: 'a.md', reason: 'r' }]), found.slice(1));
  assert.equal(applyAllow(found, [{ rule: 'email', path: 'a.md', reason: ' ' }]).length, 5);
  const refused = applyAllow(found, [{ rule: 'account-id', path: 'a.md', reason: 'r' }]);
  assert.deepEqual(refused, [
    ...found,
    { rule: 'allow-entry', file: 'tools/leak-allow.json', note: 'account-id' },
  ]);
  assert.ok(!(ALLOWABLE as readonly string[]).includes('ignored-path'));
});

test('leaks.output_has_no_match: neither the match nor its line is printed', (t) => {
  const repo = scratchRepo(t);
  const canary = 'canary-of-the-line';
  repo.write('a.md', `${canary} ${PRIVATE_ADDRESS}\n`);
  repo.commit(`feat: add ${PRIVATE_ADDRESS} ${canary}`);
  const run = runTool('src/leaks.ts', [repo.dir]);
  assert.equal(run.status, 1);
  assert.match(run.output, /email a\.md:1/);
  assert.ok(!run.output.includes(canary));
  assert.ok(!run.output.includes(PRIVATE_ADDRESS));
});

test('leaks: the allow file of this repository holds only entries that count', () => {
  const allow = JSON.parse(readFileSync(join(ROOT, 'tools/leak-allow.json'), 'utf8')) as never[];
  assert.deepEqual(applyAllow([], allow), []);
});
