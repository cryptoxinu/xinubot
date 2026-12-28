import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import { linkOf, meantBy, newestOf, readingsOf } from '../../src/mcp/extensions/git/link.ts';
import { type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { gitIn } from '../support/real-git.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { serveGit } from './git-web.ts';
import {
  TWO,
  accept,
  installed,
  lab,
  newFolder,
  put,
  readImport,
  refusal,
  rights,
  shown,
  skill,
  skillsOn,
  waiting,
} from './support.ts';

const AT = 'github.com/someone/garden';
const URL_OF_IT = `https://${AT}`;
const SHA = 'a'.repeat(40);
const meant = (link: string, version?: string): unknown =>
  meantBy(linkOf({ link, ...(version === undefined ? {} : { version }) }));
const known = (wish: JsonObject, url = URL_OF_IT): unknown => ({ is: 'known', wish: { url, ...wish } });
const path = (of: string, more: JsonObject = {}): unknown => ({
  is: 'path',
  url: URL_OF_IT,
  path: of,
  ...more,
});

test('link.reads: a link means what its site means by it, however it was copied', () => {
  const newest = { is: 'newest', url: URL_OF_IT };
  const lab = 'https://gitlab.com/group/sub/garden';
  const cases: [string, unknown][] = [
    [URL_OF_IT, newest],
    [AT, newest],
    [` ${URL_OF_IT}/ `, newest],
    [`${URL_OF_IT}?tab=readme-ov-file#install`, newest],
    [`${URL_OF_IT}/issues/7`, newest],
    [`${URL_OF_IT}/releases`, newest],
    [`${URL_OF_IT}/releases/latest`, newest],
    [`${URL_OF_IT}.git`, { is: 'newest', url: `${URL_OF_IT}.git` }],
    [`${URL_OF_IT}/tree/main`, known({ version: 'main' })],
    [`${URL_OF_IT}/tree/${SHA}/a/b`, known({ commit: SHA, subdir: 'a/b' })],
    [`${URL_OF_IT}/commit/${SHA}`, known({ commit: SHA })],
    [`${URL_OF_IT}/releases/tag/v1.2`, known({ version: 'v1.2' })],
    [`${URL_OF_IT}/releases/tag/garden/v1.2`, known({ version: 'garden/v1.2' })],
    [`${URL_OF_IT}/releases/tag/garden%2Fv1.2`, known({ version: 'garden/v1.2' })],
    [`${URL_OF_IT}/tree/feature/beans`, path('feature/beans')],
    [`${URL_OF_IT}/tree/feature%2Fbeans`, path('feature/beans')],
    [`${URL_OF_IT}/tree/refs/heads/feature/beans`, path('feature/beans')],
    [`${URL_OF_IT}/blob/main/README.md`, known({ version: 'main' })],
    [`${URL_OF_IT}/blob/main/more/deep/SKILL.md`, path('main/more/deep')],
    [`${URL_OF_IT}/blob/main/more/.claude-plugin/plugin.json`, path('main/more')],
    [lab, { is: 'newest', url: lab }],
    [`${lab}/-/tree/main?ref_type=heads`, known({ version: 'main' }, lab)],
    [`${lab}/-/releases`, { is: 'newest', url: lab }],
    ['https://codeberg.org/a/b/src/branch/main', known({ version: 'main' }, 'https://codeberg.org/a/b')],
    // A repository can be called as a page is.
    ['https://github.com/someone/tree', { is: 'newest', url: 'https://github.com/someone/tree' }],
  ];
  for (const [link, is] of cases) assert.deepEqual(meant(link), is, link);
});

test('link.chosen: a version that was chosen goes before that of the link, and tells where it ends', () => {
  assert.deepEqual(meant(URL_OF_IT, 'v1'), known({ version: 'v1' }));
  assert.deepEqual(meant(URL_OF_IT, SHA), known({ commit: SHA }));
  assert.deepEqual(meant(`${URL_OF_IT}/tree/main`, 'v1'), known({ version: 'v1' }));
  const link = `${URL_OF_IT}/tree/feature/beans/more`;
  assert.deepEqual(meant(link, 'feature/beans'), known({ version: 'feature/beans', subdir: 'more' }));
  assert.deepEqual(meant(link, 'v1'), path('feature/beans/more', { version: 'v1' }));
});

test('link.refuses: what is no public repository is refused before anybody is asked', () => {
  for (const link of [
    '',
    'garden',
    'https://github.com',
    'https://github.com/someone',
    'http://github.com/a/b',
    'file:///etc/hosts',
    'https://me:secret@example.com/a/b',
    'https://127.0.0.1/a/b',
    'https://example.local/a/b',
    'someone/garden',
    `${URL_OF_IT}/commit/abc1234`,
    `${URL_OF_IT}/tree/main%2F..%2Fb/c`,
    `${URL_OF_IT}/tree/%zz/a`,
    `${URL_OF_IT}/${'a'.repeat(3000)}`,
  ])
    assert.throws(
      () => meant(link),
      (e) => e instanceof XinuError && e.code === 'invalid_argument',
      link,
    );
  assert.throws(() => meant(URL_OF_IT, '../x'), /no name of a version/);
});

test('link.newest: the highest finished version is the newest, by its numbers', () => {
  assert.equal(newestOf(['v1.9.0', 'v1.10.0', 'v2.0.0-beta', 'nightly', '20261101', 'x-v9']), 'v1.10.0');
  assert.equal(newestOf(['1.2', 'v1']), '1.2');
  assert.equal(newestOf(['main', 'latest']), null);
  assert.deepEqual(readingsOf('a/b/c'), [
    { version: 'a', subdir: 'b/c' },
    { version: 'a/b', subdir: 'c' },
    { version: 'a/b/c', subdir: '' },
  ]);
});

const from = (link: string, version?: string): JsonObject => ({
  ...{ kind: 'link', link },
  ...(version === undefined ? {} : { version }),
});
function repository(t: TestContext, web: FixtureWeb): { dir: string; save: () => string } {
  const dir = newFolder(t);
  gitIn(dir, 'init', '-q', '-b', 'main');
  serveGit(web, AT, dir);
  const save = (): string => {
    gitIn(dir, 'add', '-A');
    gitIn(dir, 'commit', '-qm', 'change', '--allow-empty');
    return gitIn(dir, 'rev-parse', 'HEAD');
  };
  return { dir, save };
}

test('link.whole: a pasted link brings in the newest finished version, which waits for the signature', async (t) => {
  const web = await startFixtureWeb(t);
  const { dir, save } = repository(t, web);
  // From before it was a plug-in. While there is nothing newer, what the repository shows first is taken.
  put(dir, { 'README.md': 'beans' });
  save();
  gitIn(dir, 'tag', 'v0.1');
  put(dir, TWO);
  const first = save();
  const { d } = await lab(t, [], { web });
  const early = await readImport(d, from(`${AT}?tab=readme`));
  assert.equal(early.state, 'ready', JSON.stringify(early.report));
  assert.deepEqual(early.report.git, { url: URL_OF_IT, commit: first, version: 'main' });

  gitIn(dir, 'tag', '-a', '-m', 'x', 'v1.9.0');
  put(dir, { 'skills/watering/SKILL.md': skill('watering', 'Water at dawn.\n') });
  const second = save();
  gitIn(dir, 'tag', '-a', '-m', 'x', 'v1.10.0');
  put(dir, { 'skills/watering/SKILL.md': skill('watering', 'Not finished.\n') });
  save();
  gitIn(dir, 'tag', 'v2.0.0-beta');
  const { state, report } = await readImport(d, from(URL_OF_IT));
  assert.equal(state, 'ready', JSON.stringify(report));
  assert.deepEqual(report.git, { url: URL_OF_IT, commit: second, version: 'v1.10.0' });
  assert.deepEqual(report.source, { kind: 'git', url: URL_OF_IT, version: 'v1.10.0' });
  assert.deepEqual(await skillsOn(d), [], 'nothing is on, and nothing is installed yet');
  assert.equal((await waiting(d)).length, 1);
  await accept(d, report.proposalId);
  assert.deepEqual(
    (await shown(d)).map((p) => p.git?.version),
    ['v1.10.0'],
  );
  // One that was chosen goes before the newest.
  const chosen = await readImport(d, from(URL_OF_IT, 'v1.9.0'));
  assert.equal(chosen.report.git?.commit, first, JSON.stringify(chosen.report));
});

test('link.slash: a branch with a slash is found, and where two things are meant the owner is asked which', async (t) => {
  const web = await startFixtureWeb(t);
  const { dir, save } = repository(t, web);
  put(dir, { 'beans/SKILL.md': skill('early') });
  const first = save();
  gitIn(dir, 'checkout', '-qb', 'feature/beans');
  put(dir, { 'SKILL.md': skill('late') });
  const second = save();
  const { d } = await lab(t, [], { web });
  const link = `${URL_OF_IT}/tree/feature/beans`;
  const one = await readImport(d, from(link));
  assert.deepEqual([one.state, one.report.git?.commit], ['ready', second], JSON.stringify(one.report));
  assert.equal(one.report.git?.subdir, undefined);

  const inside = await readImport(d, from(`${link}/beans`));
  assert.deepEqual(
    [inside.report.name, inside.report.git],
    ['early', { url: URL_OF_IT, commit: second, version: 'feature/beans', subdir: 'beans' }],
    JSON.stringify(inside.report),
  );
  const none = await readImport(d, from(`${URL_OF_IT}/tree/other/beans`));
  assert.deepEqual([none.state, none.report.error], ['failed', 'not_found']);

  // Git keeps no branch `feature` beside `feature/beans`, and a tag of that name it does.
  gitIn(dir, 'tag', 'feature', first);
  const before = (await waiting(d)).length;
  const both = await readImport(d, from(link));
  const { meanings } = both.report as unknown as { meanings: JsonObject[] };
  assert.equal(both.state, 'ready');
  assert.deepEqual(meanings, [
    { kind: 'git', url: URL_OF_IT, version: 'feature', subdir: 'beans' },
    { kind: 'git', url: URL_OF_IT, version: 'feature/beans' },
  ]);
  assert.equal((await waiting(d)).length, before, 'nothing waits until the owner has said which');
  const [early = {}] = meanings;
  const taken = await readImport(d, early);
  assert.deepEqual([taken.report.name, taken.report.git?.commit], ['early', first]);
  // The version alone decides it as well.
  const said = await readImport(d, from(link, 'feature/beans'));
  assert.equal(said.report.git?.commit, second);
});

test('link.list: a link to a list of plug-ins shows it, and each entry can be asked for by itself', async (t) => {
  const web = await startFixtureWeb(t);
  const { dir, save } = repository(t, web);
  put(dir, {
    '.claude-plugin/marketplace.json': JSON.stringify({
      name: 'All',
      plugins: [
        { name: 'deep', source: './more/deep' },
        { name: 'far', source: { source: 'github', repo: 'someone/far', sha: SHA } },
        { name: 'moving', source: { source: 'github', repo: 'someone/far' } },
      ],
    }),
    'more/deep/SKILL.md': skill('deep'),
  });
  const commit = save();
  const { d } = await lab(t, [], { web });
  const { state, report } = await readImport(d, from(URL_OF_IT));
  const { catalogue } = report as unknown as { catalogue: { entries: JsonObject[] } };
  assert.equal(state, 'ready', JSON.stringify(report));
  assert.deepEqual(
    catalogue.entries.map((e) => e['source']),
    [
      { kind: 'git', url: URL_OF_IT, commit, subdir: 'more/deep' },
      { kind: 'git', url: 'https://github.com/someone/far', commit: SHA },
      undefined,
    ],
  );
  const deep = await readImport(d, catalogue.entries[0]?.['source'] as JsonObject);
  assert.deepEqual([deep.state, deep.report.name], ['ready', 'deep']);
});

test('link.nothing: a repository without a plug-in, or with nothing in it, is told as that', async (t) => {
  const web = await startFixtureWeb(t);
  const { dir, save } = repository(t, web);
  const x = await lab(t, [], { web });
  const empty = await readImport(x.d, from(URL_OF_IT));
  assert.deepEqual([empty.state, empty.report.error], ['failed', 'not_found'], JSON.stringify(empty.report));
  put(dir, { 'README.md': 'beans' });
  save();
  const { state, report } = await readImport(x.d, from(URL_OF_IT));
  assert.equal(state, 'failed');
  assert.match(report.message ?? '', /nothing in this repository/);
  assert.deepEqual(await shown(x.d), []);
  const key = `ghp_${'a1B2'.repeat(9)}`;
  const input = { source: from(`${URL_OF_IT}?token=${key}`) };
  const no = JSON.stringify(
    await refusal(x.d.phone.change('POST', '/imports', { kind: 'extension', input })),
  );
  assert.match(no, /looks like a key/);
  assert.ok(!no.includes(key));
  assert.equal((await installed(x, 'near', TWO)).name, 'Garden Helper', 'a folder comes in as before');
});

const asks = (args: JsonObject): Turn => ({
  events: [
    { tool_call: { name: 'tool_call', args: { op: 'call', name: 'plug_in', operation: 'add', args } } },
    { stop: 'tool_calls' },
  ],
});
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

test('link.bot: a bot brings one in from the link of the owner, and only the owner installs it', async (t) => {
  const web = await startFixtureWeb(t);
  const { dir, save } = repository(t, web);
  put(dir, TWO);
  const commit = save();
  gitIn(dir, 'tag', 'v1.0');
  const { d } = await lab(t, [asks({ link: AT }), says('It waits for you.')], { web });
  const thread = await d.thread();
  assert.equal(await d.ask(thread, `Add ${URL_OF_IT} please`), 'succeeded', d.lines.slice(-8).join(''));
  const given = JSON.stringify(d.server.calls().at(-1));
  assert.match(given, /waits/);
  assert.match(given, /only the owner installs it/);
  d.script.check();
  const [one, ...more] = await shown(d);
  assert.deepEqual([one?.state, one?.git?.commit, more.length], ['offered', commit, 0]);
  assert.deepEqual([await skillsOn(d), rights(d)], [[], []]);
  // The question stands in the chat in which it was asked for.
  const cards = d.rows("SELECT thread_id FROM cards WHERE kind = 'proposal'");
  assert.deepEqual(
    cards.map((c) => c['thread_id']),
    [thread],
  );
  await accept(d, one?.proposalId);
  assert.deepEqual(
    (await shown(d)).map((p) => p.state),
    ['installed'],
  );
  assert.deepEqual(await skillsOn(d), [], 'and nothing is on before another signature');
});
