import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { checkReleased } from '../../src/released/check.ts';
import { filesOfRelease, releasesIn } from '../../src/released/folder.ts';
import {
  type Edit,
  cleanEdition,
  editsOfNothing,
  filesOf,
  findingsIn,
  type Source,
} from '../../src/publish.ts';
import { type Phrases, withoutCodes, withoutCodesInComments } from '../../src/publish/codes.ts';
import { theyFor, theyInComments } from '../../src/publish/people.ts';
import { ROOT } from '../../src/lib.ts';
import { scratchDir, scratchRepo } from '../helpers.ts';

const PHRASES: Phrases = {
  lanes: { L06: ['the policy engine', 'policy'], L45: ['documents', 'documents'], L45a: ['reading', 'read'] },
  rules: { 'R-101': 'the start' },
};
const clean = (text: string): string => withoutCodes(text, PHRASES).text;
const file = (path: string, text: string): Source => ({ path, mode: '100644', content: Buffer.from(text) });

test('publish.codes: a code goes from a comment, and the sentence still reads', () => {
  const table: [string, string][] = [
    ['/** Read once (R-311). */', '/** Read once. */'],
    ['/** Read once (R-311, point 2, and SEC-040). */', '/** Read once. */'],
    [' * Read once (R-311,\n * step 2): then kept.', ' * Read once: then kept.'],
    ['/** SEC-171: claimed first. */', '/** Claimed first. */'],
    ["test('SEC-129: cut off', () => {", "test('Cut off', () => {"],
    ['// L06 does that. L06 is asked.', '// The policy engine does that. The policy engine is asked.'],
    ['/** Asks lane L06, as in R-101. */', '/** Asks the policy engine, as in the start. */'],
    ["lane: 'L45', other: 'L45a'", "lane: 'documents', other: 'read'"],
    ['// Each lane adds its own.', '// Each part adds its own.'],
    ['const x = 1; // R-018', 'const x = 1;'],
    ['/** Which it changes (rule 12 of the lane). */', '/** Which it changes. */'],
    ['/** Set aside whole (R-546, BR-4). */', '/** Set aside whole. */'],
    ['  /// BR-25: the database is gone.', '  /// The database is gone.'],
    ["test('a.b: only the plan is billed (A7)', () => {", "test('a.b: only the plan is billed', () => {"],
    ['// Read by a person first (CHANGES 318 and 423).', '// Read by a person first.'],
    ['/** Read back (audit LN-5, LN-6). */', '/** Read back. */'],
    ['/** Stored whole (K90-41). */', '/** Stored whole. */'],
    ['    [1, 2], // A5', '    [1, 2],'],
    ['// LN-4 (rest): kept across runs.', '// Kept across runs.'],
    ['  // N10: two are never one.', '  // Two are never one.'],
    ["test('audit N7: nothing is no answer', () => {", "test('Nothing is no answer', () => {"],
    ['// Told to the L06 rows.', '// Told to the policy engine rows.'],
  ];
  for (const [from, to] of table) assert.equal(clean(from), to);
});

test('publish.codes: what only looks like a code stays', () => {
  for (const line of [
    "['the machine shows code E18'],",
    "cell('(D12)') + '(E5)'",
    "lane: 'native', // the native lane",
    'const path = "/x/L06/y";',
    'https://example.com/R-101',
    'const lane = pick(lanes);',
    'test(`contract.${lane}: it runs`, () => {',
    "test('a sum: =SUM(A1) and door entry 66', () => {",
  ])
    assert.equal(clean(line), line);
});

test('publish.codes: where a lane is a way to run, the word stays', () => {
  const line = '// The lane is chosen by the model (LN-5).';
  assert.equal(withoutCodes(line, PHRASES, false, true).text, '// The lane is chosen by the model.');
});

test('publish.codes: among sentences that a test reads only comments and names of tests change', () => {
  const text = "// Kept (R-101).\n['L06 is my seat'],\ntest('a.b: taken (TK-28)', () => {";
  assert.equal(
    withoutCodesInComments(text, PHRASES).text,
    "// Kept.\n['L06 is my seat'],\ntest('a.b: taken', () => {",
  );
});

test('publish.codes: a code without words of its own is told with its line', () => {
  const { left } = withoutCodes('one\n// As R-999 says.\n// By rule 7.\n', PHRASES);
  assert.deepEqual(
    left.map((l) => l.line),
    [2, 3],
  );
});

test('publish.people: the owner is they, in comments and names of tests alone', () => {
  assert.equal(
    theyFor('He taps it, and he has his own: it is his.'),
    'They tap it, and they have their own: it is theirs.',
  );
  assert.equal(theyFor('what he once called a thing of his'), 'what they once called a thing of theirs');
  assert.equal(theyInComments("say('he waits'); // he waits"), "say('he waits'); // they wait");
  assert.equal(theyInComments('// "his boat" is not his'), '// "his boat" is not theirs');
});

test('publish.tree: the plan stays out, edits are applied once, and one without its place is told', () => {
  const sources = [
    file('docs/plan/README.md', 'the plan'),
    file('docs/plan/dependencies.md', '# Dependencies'),
    file('a.ts', '// As rule 7 says.\n// docs/plan/dependencies.md\n'),
    file('tools/leak-allow.json', JSON.stringify([{ rule: 'email', path: 'gone.ts', reason: 'r' }])),
  ];
  const edits = [
    { path: 'a.ts', from: 'As rule 7 says.', to: 'As always.' },
    { path: 'a.ts', from: 'not there', to: '' },
  ];
  const { files, toRead } = cleanEdition(
    sources.concat(file('docs/plan/07-contracts.md', '\n## 1. A\n\n## 13. B')),
    PHRASES,
    edits,
  );
  const text = (path: string): string | undefined => files.find((f) => f.path === path)?.content.toString();
  assert.deepEqual(files.map((f) => f.path).sort(), [
    'a.ts',
    'docs/contracts.md',
    'docs/dependencies.md',
    'tools/leak-allow.json',
  ]);
  assert.equal(text('a.ts'), '// As always.\n// docs/dependencies.md\n');
  assert.equal(text('tools/leak-allow.json'), '[]\n');
  assert.ok(toRead.some((r) => r.file === 'a.ts' && r.text.includes('not there')));
});

test('publish.edits: each edit names a file that is there, by its path in the clean edition', () => {
  const edit = (path: string): Edit => ({ path, from: 'a', to: 'b' });
  const some = ['a.ts', 'gone.ts', 'docs/contracts.md', 'docs/dependencies.md', 'gone.ts'].map(edit);
  assert.deepEqual(editsOfNothing(['a.ts', 'docs/plan/07-contracts.md'], some), [
    'gone.ts',
    'docs/dependencies.md',
  ]);
  const paths = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 2 ** 26 });
  const edits = JSON.parse(readFileSync(join(ROOT, 'tools/src/publish/edits.json'), 'utf8')) as Edit[];
  assert.deepEqual(editsOfNothing(paths.split('\0'), edits), [], 'take the edit out with its file');
});

test('publish.bytes: a file in an older encoding stays as it is, byte for byte', () => {
  const content = Buffer.from('Closing Date\xa0,Fund (R-101)\n', 'latin1');
  const { files } = cleanEdition([{ path: 'banks.csv', mode: '100644', content }], PHRASES, []);
  assert.deepEqual(files.find((f) => f.path === 'banks.csv')?.content, content);
});

test('publish.pages: a page for outsiders stands word for word in the place of one of the same path', () => {
  const { files } = cleanEdition(
    [
      file('README.md', 'today'),
      file('tools/src/publish/pages/README.md', 'He said R-101.'),
      file('tools/src/publish/pages/docs/new.md', 'new'),
      file('docs/plan/07-contracts.md', '\n## 1. A\n\n## 13. B'),
    ],
    PHRASES,
    [],
  );
  assert.deepEqual(files.map((f) => f.path).sort(), ['README.md', 'docs/contracts.md', 'docs/new.md']);
  assert.equal(files.find((f) => f.path === 'README.md')?.content.toString(), 'He said R-101.');
});

test('publish.findings: a dead link, a mention of the plan, a code in a name and a private word', () => {
  const found = findingsIn(
    [
      file('README.md', '[a](docs/a.md) [b](docs/b.md) [c](https://example.com)'),
      file('docs/a.md', 'see docs/plan/README.md'),
      file('lanes/L06-policy.ts', 'zebra'),
    ],
    (text) => (text.includes('zebra') ? [1] : []),
  );
  assert.deepEqual(
    found.map((f) => `${f.rule} ${f.file}`),
    [
      'dead-link README.md',
      'plan-mention docs/a.md',
      'code-in-name lanes/L06-policy.ts',
      'private-word lanes/L06-policy.ts',
    ],
  );
});

test('publish.files: they are read from the commit, with their modes', (t) => {
  const repo = scratchRepo(t);
  repo.write('a b.txt', 'first\n');
  repo.write('empty', '');
  const commit = repo.commit('feat: add');
  repo.write('a b.txt', 'second\n');
  assert.deepEqual(
    filesOf(repo.dir, commit).map((f) => [f.path, f.mode, f.content.toString()]),
    [
      ['a b.txt', '100644', 'first\n'],
      ['empty', '100644', ''],
    ],
  );
});

test('publish.releases: what a release left behind stays here, and the edition passes its own check', (t) => {
  const root = scratchDir(t);
  const at = 'releases/0.1.0';
  const kept = [...filesOfRelease(ROOT, 'a'.repeat(40), Buffer.from('an installation'))];
  const sources = filesOf(ROOT, 'HEAD').filter(({ path }) =>
    /^(?:proto\/|recipes\/|docs\/plan\/|evals\/|daemon\/src\/(?:store\/migrations|features)\/)/.test(path),
  );
  const { files } = cleanEdition(
    [
      ...sources,
      ...kept.map(([name, content]): Source => ({ path: `${at}/${name}`, mode: '100644', content })),
      file(`${at}/notes.json`, '[{"for":"owner","text":"As R-101 says."}]\n'),
      file('releases/next/one.md', 'for: owner\n\nYou can ask for a table of trips.\n'),
    ],
    PHRASES,
    [],
  );
  for (const { path, content } of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  assert.deepEqual([releasesIn(root), checkReleased(root)], [[], []]);
  assert.ok(files.some((f) => f.path === 'releases/next/one.md'));
});
