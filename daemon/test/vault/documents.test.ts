import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { folderOf } from '../../src/bots/recipe.ts';
import { starter, starters } from '../../src/bots/starters.ts';
import { valuesIn } from '../../src/vault/file-text.ts';
import { isListed } from '../../src/vault/listed.ts';
import { recognise } from '../../src/vault/recognise.ts';

const none = { isKept: () => false };
const PASSWORD = 'Quill#Mast77x';
const inFile = (path: string, text: string): string[] =>
  valuesIn(none, path, text).map((f) => text.slice(f.start, f.end));
const NOTE = 'bots/ada/notes/one.md';
const SKILL = 'skills/deploy/SKILL.md';

test('documents.values: marks of Markdown hide no value', () => {
  for (const [text, ...values] of [
    [`# House\n\nThe wifi password is **${PASSWORD}**.\n`, PASSWORD],
    [`# House\n\n- Wi-Fi password: \`${PASSWORD}\`\n- Bins on Tuesday\n`, PASSWORD],
    ['# House\n\nPassword: `juniper`\n\nBins on Tuesday.\n', 'juniper'],
    ['# House\n\n- The alarm code is 447182\n- The gate opens with 9034\n', '447182', '9034'],
    [`| Site | User | Password |\n|---|---|---|\n| Shop | ana | ${PASSWORD} |\n`, PASSWORD],
    ['| What | Value |\n|---|---|\n| Alarm code | 447182 |\n', '447182'],
    [`## Logins\n\nana@example.com / ${PASSWORD}\n`, PASSWORD],
    ['# Cards\n\n4111 1111 1111 1111\n', '4111 1111 1111 1111'],
  ] as const) {
    assert.deepEqual(inFile(NOTE, text), values, text);
    assert.deepEqual(
      recognise(text)
        .filter((f) => f.field !== 'user' && f.field !== 'network')
        .map((f) => text.slice(f.start, f.end)),
      values,
      `as a message: ${text}`,
    );
  }
});

test('documents.nothing: tables, names of programs, headings and ids are no values', () => {
  for (const text of [
    '| Code | Meaning |\n|---|---|\n| 429 | Too many |\n| `rate_limit` | Slow down |\n',
    '| Lane | Needs | Unblocks |\n|---|---|---|\n| L12 | L03, L04 | L20a, L31b |\n',
    '# Keys\n\n- **Key pattern:** one row for each\n- `initialState` / `finalState` in `store.ts`\n',
    '---\nname: tidy\n---\n\nThe tests must pass `--strict`. A pass finds base64url and Wi-Fi.\n',
    '# Costs\n\nStorage / $200K+/year, or $15M–$80M across 10–50 sites.\n',
    '# Naming\n\n[SUPPLY-CHAIN-DEEP](docs/SUPPLY-CHAIN-DEEP.md) and MAPLE-TEST-0300\n',
  ])
    assert.deepEqual(inFile(NOTE, text), [], text);
  const accounts = 'accounts:\n  - id: acc_01JAMMYDTR0000000000000AXX\n    label: Work\n';
  assert.deepEqual(inFile('spaces/work/accounts.yaml', accounts), []);
});

test('documents.program: in a skill a real key is found, and an example or a variable is none', () => {
  const key = ['ghp', 'a1B2c3D4e5F6a7B8c9D0e1F2a3B4c5D6e7F8'].join('_');
  assert.deepEqual(inFile(SKILL, `Use \`${key}\` for it.\n`), [key]);
  assert.deepEqual(inFile(SKILL, `password=${PASSWORD}\n`), [PASSWORD]);
  for (const line of [
    'POSTGRES_PASSWORD: postgres',
    'password: ${DB_PASSWORD}',
    'let token = store.currentHistoryToken',
    "'password' => Hash::make('x')",
    'const privateKey = P256.Signing.PrivateKey()',
    `Authorization: ${'Bear' + 'er'} eyJhbGciOiJIUzI1NiIs...`,
    'The alarm code is 447182',
  ])
    assert.deepEqual(inFile(SKILL, `# Deploy\n\n\`\`\`sh\n${line}\n\`\`\`\n${line}\n`), [], line);
});

test('documents.starters: no file that ships with the bots holds a find', () => {
  for (const slug of starters()) {
    const spaces = ['work', 'personal'];
    const { bot } = folderOf(starter(slug), { slug: 'primary', spaces, check: () => undefined });
    for (const f of bot.files) assert.deepEqual(inFile(f.path, f.text ?? ''), [], `${slug}: ${f.path}`);
  }
});

test('documents.entries: the number of a line in a list is no code, and that of a building is one', () => {
  const ways = (said: string, value: string): string[] => [
    said,
    `# House\n\n${said}.\n\nBins on Tuesday.\n`,
    `| What | Told |\n|---|---|\n| Kim | ${said} |\n`,
    `| What | Value |\n|---|---|\n| Entry | ${value} |\n`,
  ];
  const found = (text: string): string[] => recognise(text).map((f) => text.slice(f.start, f.end));
  for (const said of [
    'the entry code is 4821',
    'entry: 4821',
    'building entry 4821',
    'the entry is 4821',
    'door entry 4821',
    'the flat at the back (entry 4821)',
    'we get in from entry 4821',
  ])
    for (const text of ways(said, '4821')) {
      assert.deepEqual(found(text), ['4821'], text);
      assert.deepEqual(inFile(NOTE, text), ['4821'], text);
    }
  for (const said of [
    'see entry 1048',
    'See entry no. 1048 for more',
    'nobody provides it (`CHANGES.md`, entry 1030)',
    'the hint beside the message (entries 938 and 1036)',
    'the lines of the three nearest (entry 1036, 1134)',
    'another program uses the data (entry 1135)',
    'Everything is asked again (CHANGES entry 1032)',
    'the rules under entry 1048',
    'nothing is kept (`CHANGES.md`, entry 471), and code takes the one it can',
    'the log entry 5120 tells more',
    'it closes the sockets with code 4401 within a second',
    'a range that shares no version gets the error frame and the close code 4426',
    'the account keeps it, the top folder is 0700',
    'the account has a folder of mode 0750',
    'the connection closed with code 4408',
    'the code is right for the vectors of RFC 6238',
  ])
    for (const text of ways(said, '').slice(0, 3)) {
      assert.deepEqual(found(text), [], text);
      assert.deepEqual(inFile(NOTE, text), [], text);
    }
  // In doubt it is taken: what closes is a gate, the entries are doors, and the figures are of a card.
  for (const [said, value] of [
    ['the gate closes with code 4401', '4401'],
    ['the gate closes with code 4401, the connection to the camera is bad', '4401'],
    ['the connection to my bank closed, code 4401', '4401'],
    ['the door code for both entries 4821', '4821'],
    ['the door code of the entries 4821 and 4822', '4821'],
    ['see entry 4821 for the door', '4821'],
    ['the door at the back, see entry no. 4821', '4821'],
    ['My card PIN is 0427, it is also in the file on my desk', '0427'],
    ['My card PIN is 0700, it is also in the file on my desk', '0700'],
    ['The PIN of my bank account is 0700, the folder is on my desk', '0700'],
    ['My bank account PIN is in the folder 0700', '0700'],
  ] as const) {
    const start = said.indexOf(value);
    for (const kind of ['code', 'bank'] as const)
      assert.equal(isListed(said, { start, end: start + value.length, kind }), false, `${kind}: ${said}`);
    assert.ok(
      found(said).some((v) => v.includes(value)),
      said,
    );
  }
});

/** The plan of this repository: tables, codes, ids and names of keys, and no secret but its examples. */
test('documents.manuals: the briefs of this repository can be notes', () => {
  const lanes = join(import.meta.dirname, '../../../docs/plan/lanes');
  const names = readdirSync(lanes).filter((n) => n.endsWith('.md') && !/L80|L81|L82/.test(n));
  assert.ok(names.length > 50);
  const hit = names.flatMap((n) =>
    inFile(NOTE, readFileSync(join(lanes, n), 'utf8')).map((v) => `${n}: ${v}`),
  );
  assert.ok(hit.length <= names.length / 5, hit.join('\n'));
});
