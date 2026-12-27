import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { readBlobs, versions } from '../../src/git.ts';
import {
  type Harmless,
  scanPieces,
  scanSecretsInCommits,
  scanSecretsInTags,
  scanSecretsInTree,
} from '../../src/secrets.ts';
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

test('secrets.shape: a find in made-up data says what stands there, and not one value', () => {
  const content = `first line\nthe word token: ${fakeKey()} and more\n`;
  const [one, ...more] = scanPieces([{ content, at: { file: 'a.txt' }, isMadeUp: true }]);
  assert.deepEqual([more, one?.rule, one?.line], [[], 'github-pat', 2]);
  assert.match(one?.note ?? '', /word token: aaa_[a0]{20,}/);
  assert.ok(!JSON.stringify(one).includes(fakeKey().slice(4, 12)));
  const [plain] = scanPieces([{ content, at: { file: 'a.txt' } }]);
  assert.equal(plain?.note, undefined);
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
  repo.write('.gitleaksignore', 'a.ts:github-pat:1\n0.ts:github-pat:1\n');
  repo.write('.gitattributes', '* -diff\n*.json binary\n');
  repo.commit('feat: add');
  repo.git('config', 'color.ui', 'always');
  assert.equal(scanSecretsInTree(repo.dir).length, 1);
  assert.equal(scanSecretsInCommits(repo.dir, ['HEAD']).length, 1);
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

test('secrets.harmless: an entry lifts one rule in one content of the history and nothing else', (t) => {
  const repo = scratchRepo(t);
  const value = filler(64, '0123456789abcdef');
  repo.write('a.json', `{"apiKey": "${value}", "x": "${fakeKey()}"}\n`);
  repo.commit('feat: add');
  const blob = repo.git('rev-parse', 'HEAD:a.json').trim();
  const rules = (harmless: Harmless[]) =>
    scanSecretsInCommits(repo.dir, ['HEAD'], harmless).map((f) => f.rule);
  const entry = { blob, rule: 'generic-api-key', reason: 'made up here' };
  assert.deepEqual(rules([]).sort(), ['generic-api-key', 'github-pat']);
  assert.deepEqual(rules([entry]), ['github-pat']);
  assert.deepEqual(rules([{ ...entry, blob: blob.slice(0, 12) }]).length, 2);
  // The same value in another version, and in the file as it is, is found.
  repo.write('a.json', `{"apiKey": "${value}"}\n`);
  repo.commit('fix: remove one');
  assert.deepEqual(rules([entry]).sort(), ['generic-api-key', 'github-pat']);
  assert.deepEqual(
    scanSecretsInTree(repo.dir).map((f) => f.rule),
    ['generic-api-key'],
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

let drawn = 0;
/**
 * Letters and digits that no service ever gave out, and the same in every run: the scanner's general rule spares a value
 * with a common word in it, which one random value in 190 has.
 */
const filler = (length: number, set = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789'): string =>
  Array.from(
    createHash('shake256', { outputLength: length }).update(`filler ${drawn++}`).digest(),
    (b) => set[b % set.length],
  ).join('');
const HEX = '0123456789abcdef';
const j = (...parts: string[]): string => parts.join('');

/** The forms in which the keys of this project's services turn up, each with a near miss. */
const FORMS: { rule: string; hit: () => string; miss: string }[] = [
  { rule: 'claude-token', hit: () => j('sk-', 'ant-', 'oat01-', filler(95)), miss: 'sk-ant-oat01-...' },
  {
    rule: 'openrouter-key',
    hit: () => j('sk-', 'or-v1-', filler(64, '0123456789abcdef')),
    miss: 'sk-or-v1-<key>',
  },
  { rule: 'xai-key', hit: () => j('xai', '-', filler(80)), miss: 'xai-grok-model' },
  { rule: 'groq-key', hit: () => j('gsk', '_', filler(52)), miss: 'gsk_live' },
  {
    rule: 'tailscale-key',
    hit: () => j('--authkey ts', 'key-auth-', filler(16), '-', filler(32)),
    miss: 'tskey-auth-XXXX',
  },
  {
    rule: 'telegram-token',
    hit: () => j('https://api.telegram.org/bot', filler(10, '123456789'), ':', 'AA', filler(33), '/getMe'),
    miss: 'https://api.telegram.org/bot<token>/getMe',
  },
  {
    rule: 'telegram-token',
    hit: () => j('new Bot("', filler(10, '123456789'), ':', 'AA', filler(33), '")'),
    miss: 'at 1234567890:0',
  },
  {
    rule: 'bearer-header',
    hit: () => j('Authorization: ', 'Bearer ', filler(64, '0123456789abcdef')),
    miss: 'authorization: `Bearer ${token}`',
  },
  {
    rule: 'password-in-address',
    hit: () => j('postgres://app:', filler(14), '@db.example.com/x'),
    miss: 'postgres://user:password@db.example.com/x and http://127.0.0.1:80/a@b',
  },
  ...['', '0123456789abcdef_', 'local_'].map((middle) => ({
    rule: 'sourcegraph-access-token',
    hit: () => j('sg', 'p_', middle, filler(40, HEX)),
    miss: `sgp_ and ${'0123456789'.repeat(4)}`,
  })),
];

test('secrets.own_rules: the keys of the services in the plan, five values each, and a near miss', () => {
  const at = (file: string) => ({ at: { file } });
  const planted = FORMS.flatMap(({ rule, hit }, i) =>
    Array.from({ length: 5 }, (_, n) => ({ rule, file: `${i}-${n}`, content: `see ${hit()} here\n` })),
  );
  const found = scanPieces(planted.map(({ content, file }) => ({ content, ...at(file) })));
  for (const { rule, file } of planted) {
    assert.ok(
      found.some((f) => f.file === file && f.rule === rule),
      `${rule} ${file}`,
    );
  }
  assert.deepEqual(
    scanPieces(FORMS.map(({ miss }, i) => ({ content: `see ${miss} here\n`, ...at(`${i}`) }))),
    [],
  );
});

/** What the scanner looks for before it reads a file at all, where it is so short that random letters have it too. */
const SHORT_BEGINNINGS = `
  4b1d _mmk _pub a3- a3t abia absk acca adobe aiza akcp akia asana asia auth cmvmd creds curl dapi dnkey eaaa eaac eaam
  etsy ext_ ezak eztk fm1 fm2_ fo1_ gho_ ghp_ ghr_ ghs_ ghu_ glc_ gldt- glft- glrt- glsa_ hf_ hvb. hvs. ico- intra jfrog
  jira live_ ltai npm_ nrak nrii- nrjs- ntn_ okta ops_ p8e- pat. plaid pmak- pnu_ pplx- pul- q~ rdme_ s. sat. sc_ sg. sgp_
  sk snyk sonar sourcegraph sumo test_ tfp_ v1.0- xapp xoxa xoxb xoxe- xoxo xoxp- xoxr xoxs xray zxlk`;

test('secrets.alone: hex, digits and letters are no key because the beginning of one stands elsewhere in the file', () => {
  const lengths = [16, 20, 24, 32, 36, 40, 43, 48, 64, 128];
  const values = [HEX, '0123456789', undefined].flatMap((set) => lengths.map((n) => filler(n, set)));
  // A kept installation is one large file, with everything in it.
  const content = `${SHORT_BEGINNINGS.replaceAll(/\s+/g, '\n')}\n\n${values.join('\n')}\n`;
  assert.deepEqual(scanPieces([{ content, at: { file: 'xinu.db' } }]), []);
  // The older form has no beginning of its own, so it needs its name.
  const older = j('SOURCEGRAPH_', 'TOKEN=', filler(40, HEX), '\n');
  assert.equal(scanPieces([{ content: older, at: { file: 'env' } }]).length, 1);
});

test('secrets.swift_key_types: the name of a CryptoKit key type is no key, a value beside it is', () => {
  const scan = (content: string) => scanPieces([{ content, at: { file: 'a.swift' } }]).map((f) => f.line);
  const types = [
    'P256.Signing.PrivateKey',
    'P256.KeyAgreement.PublicKey',
    'SecureEnclave.P256.Signing.PrivateKey',
  ];
  assert.deepEqual(scan(types.map((type) => `    private let key: ${type}\n`).join('')), []);
  assert.deepEqual(scan(`    let key: ${types[0]}\n    let apiKey = "${filler(32)}"\n`), [2]);
  assert.deepEqual(scan(`    let apiKey = "P256.Signing.${filler(24)}"\n`), [1]);
});

test('secrets.own_ids: an id of ours beside the word "key" is no key, and a longer value is', () => {
  const scan = (content: string) => scanPieces([{ content, at: { file: 'xinu.db' } }]).map((f) => f.line);
  const id = (): string => `acc_${filler(26, '0123456789ABCDEFGHJKMNPQRSTVWXYZ')}`;
  assert.deepEqual(scan(Array.from({ length: 40 }, () => `<x api_key="${id()}">\n`).join('')), []);
  assert.deepEqual(scan(`<x api_key="${id()}${filler(6)}">\n`), [1]);
});

test('secrets.everywhere: in a message, an author name, a file name, a tag, a lock file and a picture', (t) => {
  const repo = scratchRepo(t);
  repo.commit(`feat: use ${fakeKey()}`);
  repo.write(`${fakeKey()}/a.p12`, 'x');
  repo.write('pnpm-lock.yaml', fakeKey());
  repo.write('a.svg', `<svg>${fakeKey()}</svg>`);
  repo.commit('feat: files');
  repo.git('config', 'user.name', fakeKey());
  repo.commit('feat: name');
  repo.git('tag', '-a', 'v1', '-m', fakeKey());
  repo.git('tag', fakeKey());
  const places = [...scanSecretsInCommits(repo.dir, ['HEAD']), ...scanSecretsInTags(repo.dir)].map(
    (f) => f.file,
  );
  assert.deepEqual([...new Set(places)].sort(), [
    ...['(commit message)', '(commit names)', '(tag message)', '(tag name)', '(tag names)'],
    ...['a.svg', 'pnpm-lock.yaml', `${fakeKey()}/a.p12`].sort(),
  ]);
  for (const script of ['src/secrets.ts', 'src/leaks.ts']) {
    const run = runTool(script, [repo.dir]);
    assert.equal(run.status, 1);
    assert.ok(!run.output.includes(fakeKey()), script);
    assert.match(run.output, /\(hidden\)\/a\.p12/);
  }
});

test('secrets.reads_history_in_parts: every content comes whole, however small the parts', (t) => {
  const repo = scratchRepo(t);
  const texts = ['', 'a', 'two\nlines\n', 'x'.repeat(500), 'last'];
  for (const [i, text] of texts.entries()) repo.write(`f${i}.txt`, text);
  repo.commit('docs: add files');
  const list = versions(repo.dir, ['HEAD']);
  const missing = '1'.repeat(40);
  const ids = [missing, ...list.map((v) => v.blob)];
  // The middle limit is smaller than the largest content, the first smaller than any.
  for (const most of [0, 20, 1024 * 1024]) {
    const blobs = readBlobs(repo.dir, ids, most);
    assert.equal(blobs.size, ids.length);
    assert.equal(blobs.get(missing)?.length, 0);
    for (const v of list) {
      assert.equal(blobs.get(v.blob)?.toString('utf8'), texts[Number(v.path[1])], `${v.path} at ${most}`);
    }
  }
});
