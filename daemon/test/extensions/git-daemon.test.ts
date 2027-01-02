import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import diagnostics from 'node:diagnostics_channel';
import { once } from 'node:events';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type FixtureWeb, redirect, startFixtureWeb } from '../support/fixture-web.ts';
import { until } from '../support/model-lab.ts';
import { onOneDisk } from '../support/open-folder.ts';
import { gitIn } from '../support/real-git.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import {
  HELLO,
  answer,
  blob,
  commit,
  greeting,
  lines,
  nameOf,
  packOf,
  packed,
  serveGit,
  serveMade,
  tree,
} from './git-web.ts';
import {
  TWO,
  accept,
  copies,
  ended,
  importFolder,
  lab,
  newFolder,
  put,
  readImport,
  refusal,
  said,
  shown,
  skill,
  skillsOn,
  turnOn,
  waiting,
} from './support.ts';

const AT = 'github.com/someone/garden';
const URL_OF_IT = `https://${AT}`;
const git = (more: JsonObject): JsonObject => ({ kind: 'git', url: URL_OF_IT, ...more });

/** A repository of the real git with the made-up plug-in in it, called `v1`. */
function repository(t: TestContext, web: FixtureWeb): { dir: string; save: (tag: string) => string } {
  const dir = newFolder(t);
  gitIn(dir, 'init', '-q', '-b', 'main');
  serveGit(web, AT, dir);
  const save = (tag: string): string => {
    gitIn(dir, 'add', '-A');
    gitIn(dir, 'commit', '-qm', 'change');
    gitIn(dir, 'tag', '-f', '-a', '-m', 'as it is', tag);
    return gitIn(dir, 'rev-parse', 'HEAD');
  };
  return { dir, save };
}
const nothingIsLeft = async (d: WholeDaemon): Promise<void> => {
  assert.deepEqual([copies(d), await waiting(d), await shown(d)], [[], [], []]);
  const scratch = join(d.root, 'workspaces', '.plug-ins');
  assert.deepEqual(existsSync(scratch) ? readdirSync(scratch) : [], []);
};

test('git.pinned: a version is looked up once, and the commit behind it is shown, signed and kept', async (t) => {
  const web = await startFixtureWeb(t);
  const { dir, save } = repository(t, web);
  const files = {
    ...TWO,
    '.gitattributes': '* text eol=crlf filter=theirs\n',
    '.gitconfig': '[filter "theirs"]\n\tsmudge = touch it-ran\n',
    '.gitmodules': '[submodule "x"]\n\tpath = x\n\turl = https://github.com/someone/other\n',
  };
  put(dir, files);
  const first = save('v1');
  const x = await lab(t, [], { web });
  const { d } = x;
  const { state, report } = await readImport(d, git({ version: 'v1' }));
  assert.equal(state, 'ready', JSON.stringify(report));
  assert.deepEqual(report.git, { url: URL_OF_IT, commit: first, version: 'v1' });
  const text = await accept(d, report.proposalId);
  assert.ok(text.includes(`Its repository: ${URL_OF_IT}, commit ${first}, which was called v1`), text);
  await turnOn(d, report, 'sowing', 'watering');
  assert.deepEqual((await skillsOn(d)).length, 2);

  // It is the same plug-in, byte by byte, as the folder: no filter and no end of a line was changed.
  const same = await importFolder(x, 'same', files);
  assert.match(same.report.message ?? '', /installed already, exactly as it is here/);
  assert.deepEqual(copies(d), [`garden-helper/${report.digest}`]);

  // Nobody was told who asks, and nobody else was asked.
  assert.deepEqual([...new Set(web.asked.map((a) => a.host))], ['github.com']);
  for (const { headers } of web.asked)
    for (const name of ['authorization', 'cookie', 'referer']) assert.equal(headers[name], undefined);

  // The tag means something else tomorrow. What is installed stays, and the owner reads what is new before they sign.
  put(dir, { 'skills/sowing/SKILL.md': skill('sowing', 'Sow the beans in June.\n') });
  const second = save('v1');
  const next = await readImport(d, git({ version: 'v1' }));
  assert.equal(next.state, 'ready', JSON.stringify(next.report));
  assert.equal(next.report.git?.commit, second);
  assert.deepEqual(next.report.previous, {
    ...{ digest: report.digest, git: report.git },
    changes: [{ what: 'changed', path: 'skills/sowing/SKILL.md' }],
  });
  assert.deepEqual(
    (await shown(d)).map((p) => [p.digest, p.git, p.update?.git]),
    [[report.digest, report.git, next.report.git]],
  );
  const change = await accept(d, next.report.proposalId);
  for (const line of [`commit ${second}`, `came from: ${URL_OF_IT}, commit ${first}`])
    assert.ok(change.includes(line), change);
  assert.match(change, /^ {4}-Sow the beans in May\.$/m);
  assert.match(change, /^ {4}\+Sow the beans in June\.$/m);
  assert.equal((await skillsOn(d)).length, 1, 'only what is the same stays on');
  assert.deepEqual(
    (await shown(d)).map((p) => p.git?.commit),
    [second],
  );

  // By its whole name the commit of before is there still.
  const back = await readImport(d, git({ commit: first }));
  assert.deepEqual([back.report.digest, back.report.git], [report.digest, { url: URL_OF_IT, commit: first }]);
});

test('git.newer: once a day the version is looked up, what is new waits for a signature, and a no is not asked again', async (t) => {
  const web = await startFixtureWeb(t);
  const { dir, save } = repository(t, web);
  put(dir, TWO);
  const first = save('v1');
  const x = await lab(t, [], { web });
  const { d } = x;
  const { report } = await readImport(d, git({ version: 'v1' }));
  await accept(d, report.proposalId);
  await turnOn(d, report, 'sowing', 'watering');
  const imports = (): number => Number(d.rows('SELECT count(*) AS n FROM imports')[0]?.['n']);
  const plugIns = d.host.port('extensions');
  /** One look of the night, and the imports that it has begun. */
  const look = async (): Promise<number> => {
    const before = imports();
    await plugIns.lookForNewer();
    const row = d.rows('SELECT id FROM imports ORDER BY rowid DESC LIMIT 1')[0];
    await ended(d, String(row?.['id']));
    return imports() - before;
  };
  assert.equal(await look(), 0, 'nothing is new');

  put(dir, { 'skills/sowing/SKILL.md': skill('sowing', 'Sow the beans in June.\n') });
  const second = save('v1');
  assert.equal(await look(), 1);
  const [now] = await shown(d);
  assert.deepEqual([now?.git?.commit, now?.update?.git?.commit], [first, second]);
  assert.equal((await skillsOn(d)).length, 2, 'what the owner signed goes on as it is');
  const [ask] = await waiting(d);
  assert.match(ask?.diff ?? '', /^ {4}\+Sow the beans in June\.$/m);
  assert.equal(await look(), 0, 'it waits already');

  await d.phone.change('POST', `/proposals/${ask?.id ?? ''}/resolve`, { decision: 'reject' });
  assert.equal(await look(), 0, 'the owner has said no to this commit');
  assert.deepEqual(await waiting(d), []);
  put(dir, { 'skills/sowing/SKILL.md': skill('sowing', 'Sow the beans in July.\n') });
  save('v1');
  assert.equal(await look(), 1, 'the next one is another question');
  assert.match((await waiting(d))[0]?.diff ?? '', /^ {4}-Sow the beans in May\.$/m);
});

test('git.runs_nothing: no program is started for it, whatever the repository holds', async (t) => {
  const web = await startFixtureWeb(t);
  const files = Object.entries({
    'SKILL.md': skill('small'),
    '.gitattributes': '* filter=lfs diff=lfs merge=lfs\n',
  }).map(([name, text]) => ({ name, object: blob(text) }));
  const root = tree(...files.map((f): [string, string, string] => ['100644', f.name, nameOf(f.object)]));
  const top = commit(root);
  serveMade(web, AT, {
    refs: { 'refs/heads/main': nameOf(top) },
    pack: () => packOf([top, root, ...files.map((f) => f.object)]),
  });
  const { d } = await lab(t, [], { web });
  const started: unknown[] = [];
  const saw = (m: unknown): void => void started.push(m);
  diagnostics.subscribe('child_process', saw);
  t.after(() => diagnostics.unsubscribe('child_process', saw));
  const { state, report } = await readImport(d, git({ version: 'main' }));
  assert.deepEqual([state, report.name], ['ready', 'small'], JSON.stringify(report));
  assert.deepEqual(started, [], 'no process was started');
  await once(spawn(process.execPath, ['--version'], { stdio: 'ignore' }), 'close');
  assert.equal(started.length, 1, 'one that is started would have been seen');
});

test('git.hostile: whatever a server answers, a failed import leaves a report and no file', async (t) => {
  const web = await startFixtureWeb(t);
  const { net } = web;
  net.names.set('inside.example.com', ['127.0.0.1']);
  const file = blob(skill('small'));
  const root = tree(['100644', 'SKILL.md', nameOf(file)]);
  const top = commit(root);
  const other = commit(tree());
  const link = tree(['120000', 'SKILL.md', nameOf(blob('/etc/hosts'))]);
  const linked = commit(link);
  const serve = (name: string, ...entries: Parameters<typeof packOf>[0]): void =>
    serveMade(web, `github.com/bad/${name}`, { pack: () => packOf(entries) });
  serve('other', other, tree());
  serve('part', top, root);
  serve('link', linked, link, blob('/etc/hosts'));
  serve('broken', { raw: Buffer.from('nonsense') });
  const greets = (name: string, a: Parameters<FixtureWeb['set']>[1]): void =>
    web.set(`github.com/bad/${name}/info/refs`, a);
  greets('moved', redirect('https://127.0.0.1/a/info/refs'));
  greets('moved.git', redirect('https://github.com/bad/other'));
  greets('private', { status: 401 });
  greets('page', { body: '<html>git</html>' });
  greets('old', greeting(lines(`${nameOf(top)} HEAD\0multi_ack\n`)));
  greets('large', greeting(Buffer.concat([HELLO, Buffer.alloc(1_100_000)])));
  greets('cut', { ...greeting(HELLO), stall: 'cut' });
  greets('error', greeting(HELLO));
  web.set('github.com/bad/error/git-upload-pack', answer(lines('ERR the-words-of-the-server')));
  greets('heavy', greeting(HELLO));
  web.set('github.com/bad/heavy/git-upload-pack', () => answer(packed(Buffer.alloc(52_000_000))));

  const { d } = await lab(t, [], { web });
  const name = nameOf(top);
  const cases: [string, JsonObject, RegExp][] = [
    ['other', { commit: name }, /no such commit/],
    ['part', { commit: name }, /damaged/],
    ['link', { commit: nameOf(linked) }, /holds a link/],
    ['broken', { commit: name }, /damaged|unpacked/],
    ['moved', { commit: name }, /has moved/],
    ['private', { commit: name }, /everybody can read/],
    ['none', { commit: name }, /everybody can read/],
    ['page', { commit: name }, /as git does/],
    ['old', { commit: name }, /too old/],
    ['large', { commit: name }, /larger than/],
    ['cut', { commit: name }, /broke off/],
    ['error', { commit: name }, /does not give out/],
    ['heavy', { commit: name }, /larger than/],
    ['other', { version: 'v9' }, /no tag and no branch/],
  ];
  for (const [at, more, why] of cases) {
    const url = `https://github.com/bad/${at}`;
    const { state, report } = await readImport(d, { kind: 'git', url, ...more });
    assert.deepEqual([state, why.test(report.message ?? '')], ['failed', true], `${at}: ${report.message}`);
    assert.ok(!JSON.stringify(report).includes('the-words-of-the-server'));
  }
  // A name of the web that leads into the home.
  const inside = await readImport(d, { kind: 'git', url: 'https://inside.example.com/a/b', commit: name });
  assert.deepEqual([inside.state, inside.report.error], ['failed', 'policy_blocked']);
  assert.ok(!net.opened.some((a) => a.startsWith('127.')), net.opened.join());
  // What is no address of the web, or is not pinned, is asked of nobody.
  const asked = web.asked.length;
  for (const source of [
    { url: 'https://127.0.0.1/a/b', commit: name },
    { url: 'https://me:secret@example.com/a/b', commit: name },
    { url: URL_OF_IT, commit: 'abc1234' },
    { url: URL_OF_IT },
  ]) {
    const no = await refusal(
      d.phone.change('POST', '/imports', {
        kind: 'extension',
        input: { source: { kind: 'git', ...source } },
      }),
    );
    assert.equal(no['code'], 'invalid_argument');
  }
  assert.equal(web.asked.length, asked);
  await nothingIsLeft(d);
});

test('git.waits: a slow server keeps no other import waiting, and a stop in the middle goes on at the next start', async (t) => {
  const web = await startFixtureWeb(t);
  const { dir, save } = repository(t, web);
  put(dir, TWO);
  const first = save('v1');
  web.set(`${AT}/info/refs`, { stall: 'start' });
  const x = await lab(t, [], { web });
  const post = await x.d.phone.change('POST', '/imports', {
    ...{ kind: 'extension', input: { source: git({ version: 'v1' }) } },
  });
  const id = said(post, 'importId');
  await until('it is asked', () => web.hits(`${AT}/info/refs`) > 0);
  const near = await importFolder(x, 'near', { 'SKILL.md': skill('near') });
  assert.equal(near.state, 'ready', JSON.stringify(near.report));
  assert.equal((await x.d.phone.call('GET', `/imports/${id}`))['state'], 'reading');
  await x.d.stop();

  serveGit(web, AT, dir);
  const d = await wholeDaemon(t, [], { root: x.d.root, swap: onOneDisk, web });
  assert.equal(await d.host.need('extensions'), 'ready', d.lines.slice(-8).join(''));
  const { state, report } = await ended(d, id);
  assert.deepEqual([state, report.git?.commit], ['ready', first], JSON.stringify(report));
  assert.deepEqual((await waiting(d)).map((p) => p.id).sort(), [
    ...[near.report.proposalId ?? '', report.proposalId ?? ''].sort(),
  ]);
});

test('git.one_at_a_time: a repository waits for the one before, a folder does not, and a stop ends one that waits', async (t) => {
  const web = await startFixtureWeb(t);
  const at = (name: string): string => `github.com/someone/${name}`;
  const made = new Map(
    ['one', 'two', 'three'].map((name) => {
      const file = blob(skill(name));
      const root = tree(['100644', 'SKILL.md', nameOf(file)]);
      const top = commit(root);
      serveMade(web, at(name), { pack: () => packOf([top, root, file]) });
      return [name, nameOf(top)];
    }),
  );
  web.set(`${at('one')}/info/refs`, { stall: 'start' });
  const x = await lab(t, [], { web });
  const { phone } = x.d;
  const begin = async (name: string): Promise<string> => {
    const source = { kind: 'git', url: `https://${at(name)}`, commit: made.get(name) ?? '' };
    return said(await phone.change('POST', '/imports', { kind: 'extension', input: { source } }), 'importId');
  };
  const hits = (name: string): number => web.hits(`${at(name)}/info/refs`);
  const stopped = async (id: string): Promise<void> => {
    await phone.change('POST', `/imports/${id}/stop`);
    const { state, report } = await ended(x.d, id);
    assert.deepEqual([state, /stopped/.test(report.message ?? '')], ['failed', true], JSON.stringify(report));
  };
  const one = await begin('one');
  await until('the first is asked', () => hits('one') > 0);
  const [two, three] = [await begin('two'), await begin('three')];
  const near = await importFolder(x, 'near', { 'SKILL.md': skill('near') });
  assert.equal(near.state, 'ready', JSON.stringify(near.report));
  await stopped(two);
  assert.deepEqual([hits('two'), hits('three')], [0, 0]);
  await stopped(one);
  const last = await ended(x.d, three);
  assert.deepEqual([last.state, last.report.name], ['ready', 'three'], JSON.stringify(last.report));
  assert.equal(hits('two'), 0);
});

test('git.no_key: an address with something in it that looks like a key is refused in plain words, and asked nowhere', async (t) => {
  const web = await startFixtureWeb(t);
  const x = await lab(t, [], { web });
  const key = `ghp_${'a1B2'.repeat(9)}`;
  const sha = 'a'.repeat(40);
  const url = `https://github.com/${key}/garden`;
  for (const source of [
    { url, commit: sha },
    git({ version: key }),
    git({ commit: sha, subdir: `a/${key}` }),
  ]) {
    const no = JSON.stringify(
      await refusal(
        x.d.phone.change('POST', '/imports', {
          kind: 'extension',
          input: { source: { kind: 'git', ...source } },
        }),
      ),
    );
    assert.match(no, /invalid_argument.*looks like a key/);
    assert.ok(!no.includes(key));
  }
  assert.deepEqual(x.d.rows("SELECT id FROM imports WHERE kind = 'extension'"), []);
  // An entry of a catalogue can name such an address as well, which nobody has typed.
  const plugins = [{ name: 'keyed', source: { source: 'url', url, sha } }];
  put(x.papers, { 'list/marketplace.json': JSON.stringify({ name: 'List', plugins }) });
  const inside = { kind: 'folder', place: { folderId: x.folderId, relPath: 'list' } };
  const { state, report } = await readImport(x.d, { kind: 'catalogue', in: inside, entry: 'keyed' });
  assert.equal(state, 'failed');
  assert.match(report.message ?? '', /looks like a key/);
  assert.equal(web.asked.length, 0);
});

test('git.catalogue: an entry that names a commit is fetched, and the folder in a repository can be the plug-in', async (t) => {
  const web = await startFixtureWeb(t);
  const { dir, save } = repository(t, web);
  put(dir, {
    'marketplace.json': JSON.stringify({ name: 'All', plugins: [{ name: 'deep', source: './more/deep' }] }),
    'more/deep/SKILL.md': skill('deep'),
  });
  const sha = save('v1');
  const x = await lab(t, [], { web });
  const plugins = [
    { name: 'pinned', source: { source: 'git-subdir', url: URL_OF_IT, path: 'more/deep', sha } },
    { name: 'whole', source: { source: 'github', repo: 'someone/garden', sha } },
    { name: 'moving', source: { source: 'github', repo: 'someone/garden', ref: 'main' } },
    { name: 'by key', source: { source: 'url', url: 'ssh://git@example.com/someone/garden', sha } },
  ];
  put(x.papers, { 'list/marketplace.json': JSON.stringify({ name: 'List', plugins }) });
  const from = (entry?: string): JsonObject => ({
    ...{ kind: 'catalogue', in: { kind: 'folder', place: { folderId: x.folderId, relPath: 'list' } } },
    ...(entry === undefined ? {} : { entry }),
  });
  const list = (await readImport(x.d, from())).report as unknown as { catalogue: { entries: JsonObject[] } };
  assert.deepEqual(
    list.catalogue.entries.map((e) => `${said(e, 'name')}: ${said(e, 'state')}`),
    ['pinned: can_import', 'whole: can_import', 'moving: not_pinned', 'by key: later'],
  );
  assert.equal(web.asked.length, 0, 'to read a catalogue asks nobody');

  const { state, report } = await readImport(x.d, from('pinned'));
  assert.deepEqual([state, report.name], ['ready', 'deep'], JSON.stringify(report));
  assert.deepEqual(report.git, { url: URL_OF_IT, commit: sha, subdir: 'more/deep' });
  const whole = await readImport(x.d, from('whole'));
  assert.match(whole.report.message ?? '', /name the folder of one of its plug-ins/);
  assert.match((await readImport(x.d, from('by key'))).report.message ?? '', /does not fetch/);
  const none = await readImport(x.d, git({ commit: sha, subdir: 'more/none' }));
  assert.match(none.report.message ?? '', /no such folder/);
});
