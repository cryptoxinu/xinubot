import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import {
  ALLOWABLE,
  ALLOWED_TRAILERS,
  applyAllow,
  cleanIn,
  digestOf,
  scanCommits,
  scanTags,
  scanText,
  scanTree,
  valuesFor,
} from '../../src/leaks.ts';
import { factMatches } from '../../src/host-facts.ts';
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
  {
    rule: 'home-path',
    hit: `HOME=${j('/', '', 'home', 'anna')}`,
    miss: 'HOME=/home/runner and /home/node/app',
  },
  { rule: 'home-path', hit: j('%2F', 'x', 'Users', 'anna'), miss: '%2FUsers%2Fexample' },
  { rule: 'home-path', hit: j('-', '', 'Users', 'anna', '-code'), miss: 'list-Users-by name' },
  { rule: 'home-path', hit: j('\\/', '', 'Users', 'anna'), miss: '\\/Users\\/example' },
  {
    rule: 'private-host',
    hit: `https://${j('.', 'annas-mac', 'tail1a2b3', 'ts', 'net')}/x`,
    miss: 'https://a.example.ts.net/',
  },
  {
    rule: 'private-host',
    hit: `wss://${j('.', 'annas-mac-mini', 'local')}:8080`,
    miss: 'https://example.com/a.local.md',
  },
  {
    rule: 'private-host',
    hit: `smb://${j('.', 'nas', 'internal')}/x`,
    miss: 'http://host.docker.internal:80 and app.internal',
  },
  { rule: 'private-host', hit: j('.', 'nas_1', 'fritz', 'box'), miss: 'storage.local and process.env.local' },
  { rule: 'private-ip', hit: j(':', 'fe80', '', '1c2b', '3d4e'), miss: 'fe80::/10' },
  {
    rule: 'private-ip',
    hit: j(':', '3c', '22', 'fb', '1a', '2b', '3c'),
    miss: '00:00:00:00:00:00 at 12:30:45',
  },
  { rule: 'email', hit: `mailto:${PRIVATE_ADDRESS}`, miss: 'git@github.com:owner/repo.git and icon@2x.png' },
  { rule: 'phone', hit: `phone=+${j('', 1, 415, 867, 5309)}`, miss: 'wa.me/14155550123' },
  {
    rule: 'account-id',
    hit: j('', 'U', '04AB12CD'),
    miss: 'UNDEFINED, BASE64DATA, UTF8STRING, AES256GCM1 and DEADBEEF01',
  },
  { rule: 'account-id', hit: j('/', '', 'archives', 'C' + '02ABCDEFG'), miss: '/archives/readme' },
  { rule: 'account-id', hit: `"chat_id": -100${7184523} `, miss: 'chat_id: 12345678 and userId: id' },
  {
    rule: 'account-id',
    hit: `arn:aws:iam::${j('', 4839, 2017, 5562)}:role/x`,
    miss: 'arn:aws:iam::123456789012:role/x',
  },
  {
    rule: 'team-id',
    hit: `DEVELOPMENT_TEAM = ${j('', 'XB12C', 'D34EF')}`,
    miss: 'DEVELOPMENT_TEAM = ABCDE12345',
  },
  {
    rule: 'team-id',
    hit: `${j('', 'XB12C', 'D34EF')}.com.maker.app`,
    miss: 'ED25519KEY, IPHONE17PM and teamId: string',
  },
  { rule: 'device-id', hit: `serial number: ${j('', 'C02XK', '1ABJG5J')}`, miss: 'serial: true' },
  {
    rule: 'device-id',
    hit: `UDID ${j('-', '3F2504E0', '4F89', '41D3', '9A0C', '0305E82C3301')}`,
    miss: 'id 3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  },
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
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const chunk = (kind: string): Buffer =>
    Buffer.concat([Buffer.from([0, 0, 0, 1]), Buffer.from(kind), Buffer.alloc(5)]);
  repo.write('icon.png', Buffer.concat([png, chunk('IHDR'), chunk('IEND')]));
  repo.write('shot.png', Buffer.concat([png, chunk('IHDR'), chunk('tEXt'), chunk('IEND')]));
  repo.write('photo.jpg', Buffer.concat([Buffer.from('ffd8ffe10010', 'hex'), Buffer.from('Exif\0\0')]));
  repo.write('fake.png', Buffer.from([1, 0, 2]));
  repo.write('.npmrc', 'x');
  repo.write('mail/a.eml', 'x');
  repo.write(`people/${PRIVATE_ADDRESS}.md`, 'x');
  repo.write('ok/database.md', 'x');
  repo.commit('feat: add');
  const expected = [
    ['database-file', 'data/app.sqlite'],
    ['email', `people/${PRIVATE_ADDRESS}.md`],
    ['ignored-path', 'notes/plan.md'],
    ['key-file', '.npmrc'],
    ['key-file', 'keys/push.p8'],
    ['log-file', 'run.log'],
    ['opaque-file', 'blob.bin'],
    ['opaque-file', 'fake.png'],
    ['personal-file', 'mail/a.eml'],
    ['picture-with-text', 'photo.jpg'],
    ['picture-with-text', 'shot.png'],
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

test('leaks.rule_table: every allowed co-author trailer carries its true name through', (t) => {
  // These trailers carry a no-reply address the email rule would otherwise catch.
  // Each exact trailer names a real author and must pass as written, so an author's
  // credit stays true rather than being altered to satisfy the check.
  for (const trailer of ALLOWED_TRAILERS) {
    const repo = scratchRepo(t);
    repo.commit(`feat: a\n\n${trailer}`);
    assert.deepEqual(scanCommits(repo.dir, ['HEAD']), [], `allowed trailer: ${trailer}`);
  }
  assert.ok(
    ALLOWED_TRAILERS.some((trailer) => trailer.includes('Claude Opus 4.8')),
    'the Opus 4.8 author is allowed',
  );
});

test('leaks.rule_table: an allow entry works only for its own rule and path', () => {
  const found = [
    { rule: 'email', file: 'a.md', line: 1 },
    { rule: 'email', file: 'b.md', line: 1 },
    { rule: 'phone', file: 'a.md', line: 1 },
    { rule: 'device-id', file: 'a.md', line: 1 },
  ];
  assert.deepEqual(applyAllow(found, [{ rule: 'email', path: 'a.md', reason: 'r' }]), found.slice(1));
  assert.equal(applyAllow(found, [{ rule: 'email', path: 'a.md', reason: ' ' }]).length, 5);
  const refused = applyAllow(found, [{ rule: 'device-id', path: 'a.md', reason: 'r' }]);
  assert.deepEqual(refused, [
    ...found,
    { rule: 'allow-entry', file: 'tools/leak-allow.json', note: 'device-id' },
  ]);
  const everywhere = [{ rule: 'email', path: '(commit message)', reason: 'r' }];
  assert.deepEqual(
    applyAllow([], everywhere).map((f) => f.rule),
    ['allow-entry'],
  );
  assert.ok(!(ALLOWABLE as readonly string[]).includes('ignored-path'));
});

test('leaks.rule_table: an allow entry for commits lifts nothing in the file as it is now', () => {
  const [old, other] = ['a'.repeat(40), 'b'.repeat(40)];
  const at = { rule: 'phone', file: 'a.md', line: 1 };
  const found = [at, { ...at, commit: old }, { ...at, commit: other }];
  const entry = { rule: 'phone', path: 'a.md', reason: 'r' };
  assert.deepEqual(applyAllow(found, [{ ...entry, commits: [old] }]), [at, found[2]]);
  for (const commits of [[], ['aaaaaaa']])
    assert.deepEqual(applyAllow(found, [{ ...entry, commits }]), [
      ...found,
      { rule: 'allow-entry', file: 'tools/leak-allow.json', note: 'phone' },
    ]);
});

test('leaks.rule_table: an allow entry with values lifts these and no new one in the same file', () => {
  const [known, other] = [j('.', 192, 168, 4, 20), j('.', 192, 168, 4, 21)];
  const found = scanText(`${known}\n${other}\n${known} ${other}`, { file: 'a.md' });
  const entry = { rule: 'private-ip', path: 'a.md', reason: 'r' };
  assert.deepEqual(
    applyAllow(found, [{ ...entry, values: [digestOf(known)] }]).map((f) => f.line),
    [2, 3],
  );
  assert.deepEqual(applyAllow(found, [{ ...entry, values: [digestOf(known), digestOf(other)] }]), []);
  assert.deepEqual(applyAllow(found, valuesFor(found, [entry])), []);
  assert.ok(!JSON.stringify(found).includes(digestOf(known)), 'a finding does not show the digest');
  for (const values of [[], ['x']])
    assert.deepEqual(applyAllow(found, [{ ...entry, values }]), [
      ...found,
      { rule: 'allow-entry', file: 'tools/leak-allow.json', note: 'private-ip' },
    ]);
});

test('leaks.host_facts: what one host, home or owner is like, and near misses', () => {
  const table: { rule: string; hits: string[]; misses: string[] }[] = [
    {
      rule: 'host-reading',
      hits: [
        'The host is a Mac with 512 GB',
        'a server, 512 GB, macOS 31.2',
        'Measured with load 7 to 9 on 99 cores',
        '| After 5 minutes, load 77 | 2 s |',
        'it stood locked with its lid closed for more than two weeks',
      ],
      misses: [
        'the host has 24 GB or more',
        'closed and locked, on mains, for 7 days of the scripted day',
        'the guest gets 8 GB and 4 cores',
        'load 3 files at once',
        'a card stays closed for a run of 30 days',
      ],
    },
    {
      rule: 'home-count',
      hits: ['99 hosts announced themselves', 'Seven smart speakers were found'],
      misses: ['Two devices race for one card', 'a house with 40 devices stays quick'],
    },
    {
      rule: 'owner-words',
      hits: [
        "the owner's word of 2020-01-02",
        'The owner said on 2020-01-02 that',
        "by the owner's answer of 2 January",
        'the owner asked that day',
      ],
      misses: ["the owner's answer decides", 'the owner said no', 'decided on 2020-01-02'],
    },
  ];
  for (const { rule, hits, misses } of table) {
    for (const line of hits) assert.deepEqual([...factMatches(line).keys()], [rule], line);
    for (const line of misses) assert.deepEqual([...factMatches(line).keys()], [], line);
  }
});

test('leaks.host_facts: only documents are read for them, and only as they are now', (t) => {
  const repo = scratchRepo(t);
  repo.write('docs/a.md', 'Fine\nThe host has 512 GB\n');
  repo.write('src/a.ts', '// The host has 512 GB\n');
  repo.commit('add');
  assert.deepEqual(scanTree(repo.dir), [{ rule: 'host-reading', file: 'docs/a.md', line: 2 }]);
  assert.deepEqual(scanCommits(repo.dir, ['HEAD']), []);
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

test('leaks: the author of a commit, and the name, message and tagger of a tag', (t) => {
  const repo = scratchRepo(t);
  const head = repo.commit('feat: a', PRIVATE_ADDRESS);
  assert.deepEqual(scanCommits(repo.dir, ['HEAD']), [
    { rule: 'author-address', file: '(commit)', commit: head },
  ]);
  repo.git('tag', PRIVATE_ADDRESS.replace('@', '-at-'));
  assert.deepEqual(scanTags(repo.dir), []);
  repo.git('-c', `user.email=${PRIVATE_ADDRESS}`, 'tag', '-a', 'v1', '-m', `for ${PRIVATE_ADDRESS}`);
  repo.git('tag', 'v2', repo.git('hash-object', '-w', '.git/HEAD'));
  assert.deepEqual(
    scanTags(repo.dir).map((f) => `${f.rule} ${f.file}`),
    ['email (tag message)', 'author-address (tag)', 'tag-without-commit (tag)'],
  );
});

test('leaks: a line that comes again is told at each place, also beside lines that were read before', (t) => {
  const repo = scratchRepo(t);
  repo.write('a.md', `first\n${PRIVATE_ADDRESS}`);
  const first = repo.commit('feat: add');
  repo.write('a.md', `first\nsecond\n${PRIVATE_ADDRESS}\nfirst\n${PRIVATE_ADDRESS}`);
  repo.write('b.md', `second\n${PRIVATE_ADDRESS}`);
  const next = repo.commit('feat: more');
  const at = (file: string, line: number, commit: string): object => ({ rule: 'email', file, line, commit });
  const expected = [at('a.md', 2, first), at('a.md', 3, next), at('a.md', 5, next), at('b.md', 2, next)];
  assert.deepEqual(scanCommits(repo.dir, ['HEAD']), expected);
  assert.deepEqual(scanCommits(repo.dir, ['HEAD']), expected, 'and again in the same process');
});

test('leaks.clean: a version is read once under the same rules, and one with a find is told each time', (t) => {
  const repo = scratchRepo(t);
  const rules = join(repo.dir, 'rules.txt');
  repo.write('rules.txt', 'one');
  repo.write('good.md', 'nothing here');
  repo.write('bad.md', PRIVATE_ADDRESS);
  repo.commit('both');
  const found = (): string[] =>
    scanCommits(repo.dir, ['HEAD'], cleanIn(repo.dir, [rules])).map((f) => `${f.rule} ${f.file}`);
  assert.deepEqual(found(), ['email bad.md']);
  assert.deepEqual(found(), ['email bad.md'], 'a find is never taken for read');
  const blob = repo.git('rev-parse', 'HEAD:good.md');
  assert.ok(cleanIn(repo.dir, [rules]).has(`${blob} good.md`));
  assert.ok(!cleanIn(repo.dir, [rules]).has(`${blob} other.md`), 'the name is part of it');
  repo.write('rules.txt', 'two');
  assert.ok(!cleanIn(repo.dir, [rules]).has(`${blob} good.md`), 'new rules read everything again');
});
