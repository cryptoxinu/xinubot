import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { countFetch, currentOf } from '../../src/mcp/extensions/rows.ts';
import { type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { until } from '../support/model-lab.ts';
import { newMac } from '../support/new-mac.ts';
import { zipOf } from '../support/old-assistant.ts';
import { onOneDisk, openFolder } from '../support/open-folder.ts';
import { gitIn } from '../support/real-git.ts';
import { tempRoot } from '../support/temp-store.ts';
import { pairAgain, rested, resume } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { HELLO, answer, behindEmptyBlocks, greeting, packOf, packed, serveGit } from './git-web.ts';
import {
  type Lab,
  TWO,
  type Tree,
  accept,
  copies,
  fromFolder,
  importFolder,
  installed,
  lab,
  newFolder,
  notices,
  openNotices,
  purge,
  put,
  readImport,
  rights,
  shown,
  skill,
  skillsOn,
  touch,
  turnOn,
  upload,
  waiting,
} from './support.ts';

const named = (name: string, more: Tree = {}): Tree => ({
  'plugin.json': JSON.stringify({ name }),
  [`skills/${name}/SKILL.md`]: skill(name),
  ...more,
});

/** Does something with plug-ins, makes a real set of it, and starts the daemon of a new Mac from that set. */
async function onNewMac(t: TestContext, uses: (x: Lab) => Promise<void>, web?: FixtureWeb): Promise<Lab> {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const net = web === undefined ? {} : { web };
  const options = { backup: { root: disk, key: JSON.stringify(key) }, appVersion: '1.2.0', ...net };
  const old = await lab(t, [], options);
  await uses(old);
  await old.d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set = ''] = (await rested(old.d)).sets.map((s) => s.name);
  await old.d.host.port('backupService').idle();
  await old.d.stop();
  const mac = newMac(t, { disk, key, set });
  const next = await wholeDaemon(t, [], {
    ...{ backup: { root: mac.backup.root, key: mac.secrets['backup.key'] ?? '' }, swap: onOneDisk },
    again: { root: mac.root, secrets: mac.secrets },
    ...net,
  });
  assert.equal(await next.host.need('extensions'), 'ready', next.lines.slice(-8).join(''));
  const phone = await pairAgain(next, old.d.phone);
  return { ...old, d: { ...next, phone } };
}
const states = async (d: WholeDaemon): Promise<string[]> =>
  (await shown(d)).map((p) => `${p.id} ${p.state}${p.proposalId === undefined ? '' : ' asked'}`);
const targets = (d: WholeDaemon): string[] =>
  d
    .rows("SELECT target FROM proposals WHERE kind = 'extension' AND state = 'open' ORDER BY target")
    .map((r) => String(r['target']));

test('restore.offered_again: after a restore from a real set every plug-in is off, none is half there, and one notice says so', async (t) => {
  const digests = new Map<string, string>();
  const x = await onNewMac(t, async (x) => {
    for (const name of ['calm', 'busy', 'known', 'secret', 'moved']) {
      const report = await installed(x, name, named(name));
      digests.set(name, report.digest);
      if (name !== 'calm') await turnOn(x.d, report, name);
    }
    const changed = (id: string): void =>
      touch(x.d, { id, digest: digests.get(id) ?? '' }, `skills/${id}/SKILL.md`);
    // One change was found before the set was made, and of another nobody knew.
    changed('known');
    assert.deepEqual((await skillsOn(x.d)).length, 3);
    assert.equal(openNotices(x.d).length, 1);
    // One has a version before and an update that waits, and another waits for the first time.
    await accept(x.d, (await importFolder(x, 'calm', named('calm', { 'a.md': 'A' }))).report.proposalId);
    digests.set(
      'calm',
      String(
        x.d.rows("SELECT digest FROM extensions WHERE id = 'calm' AND state = 'installed'")[0]?.['digest'],
      ),
    );
    await importFolder(x, 'busy', named('busy', { 'b.md': 'B' }));
    await importFolder(x, 'new', named('new'));
    // The folder of this one holds something else since, so that nobody can bring back what was signed.
    rmSync(join(x.papers, 'busy/b.md'));
    await importFolder(x, 'moved', named('moved', { 'c.md': 'C' }));
    changed('secret');
  });
  const { d } = x;
  const off = ['busy', 'calm', 'known', 'moved', 'secret'];
  assert.deepEqual(
    await states(d),
    off.map((id) => `${id} files_changed`),
  );
  assert.deepEqual([copies(d), targets(d), rights(d, ''), await skillsOn(d)], [[], [], [], []]);
  const [notice = '', ...more] = openNotices(d);
  assert.equal(more.length, 0, 'one notice in all');
  assert.match(notice, /^5 plug-ins are off: "busy", "calm", "known", "moved" and "secret"\./);

  // Once the owner has opened the folder anew, each whose files are still there is asked for once more.
  await resume(d.phone);
  await openFolder(d, x.papers);
  const again = ['busy', 'calm', 'known', 'secret'];
  await until('they are offered', () => targets(d).length === again.length);
  assert.deepEqual(
    targets(d),
    again.map((id) => `extensions/${id}`),
  );
  await until('nothing half is left', () => copies(d).length === again.length);
  assert.deepEqual(
    copies(d).sort(),
    again.map((id) => `${id}/${digests.get(id) ?? ''}`),
  );
  assert.equal(openNotices(d).length, 1);
  // It lies there as a plug-in and as nothing else: no other reader of that folder has it.
  const all = await d.host.port('skills').states('primary', 'personal');
  assert.deepEqual(
    all.map((s) => s.qualifiedName).filter((name) => name.startsWith('busy:')),
    [],
  );

  for (const p of await waiting(d)) if (p.kind === 'extension') await accept(d, p.id);
  assert.deepEqual(
    await states(d),
    off.map((id) => `${id} ${id === 'moved' ? 'files_changed' : 'installed'}`),
  );
  assert.deepEqual([await skillsOn(d), rights(d, '')], [[], []]);
  await d.phone.change('DELETE', '/extensions/moved', {});
  assert.deepEqual(openNotices(d), [], 'none is off any more');
});

test('restore.offered_again: a purge after a restore finds the copy that was brought back, and a skill at its top is its own', async (t) => {
  const x = await onNewMac(t, async (x) => {
    await installed(x, 'one', { 'SKILL.md': skill('one') });
  });
  const { d } = x;
  await resume(d.phone);
  await openFolder(d, x.papers);
  await until('it is offered', () => targets(d).length === 1);
  await until('its copy is there', () => copies(d).length === 1);
  const seen = await d.host.port('skills').states('primary', 'personal');
  assert.ok(!seen.some((s) => s.qualifiedName.startsWith('one:')), JSON.stringify(seen));

  const refs = d.rows("SELECT id FROM imports WHERE kind = 'extension'").map((r) => String(r['id']));
  await purge(d, ...refs);
  await until('its files are gone', () => copies(d).length === 0);
  assert.deepEqual([await shown(d), targets(d)], [[], []]);
});

test('restore.offered_again: no set holds an archive that was handed over, so its plug-in waits until the owner chooses it again', async (t) => {
  const archive = zipOf(Object.entries(TWO).map(([name, data]) => ({ name, data })));
  const read = async (d: WholeDaemon) =>
    await readImport(d, { kind: 'archive', blob: await upload(d, archive) });
  const { d } = await onNewMac(t, async (x) => {
    await accept(x.d, (await read(x.d)).report.proposalId);
  });
  await resume(d.phone);
  // Behind the look that follows a resume, as both write files.
  const { state, report } = await read(d);
  assert.equal(state, 'ready', JSON.stringify(report));
  assert.deepEqual(targets(d), ['extensions/garden-helper']);
  assert.ok(
    !d.lines.some((l) => l.includes('plug_ins.not_offered') && l.includes('"error"')),
    'it is no fault',
  );
  await accept(d, report.proposalId);
  assert.deepEqual([await states(d), openNotices(d)], [['garden-helper installed'], []]);
});

test('restore.offered_again: a no is the last word, and leaves no copy', async (t) => {
  const x = await lab(t);
  const report = await installed(x, 'one', named('one'));
  await x.d.stop();
  touch(x.d, report, 'plugin.json');
  const again = async (): Promise<WholeDaemon> => {
    const d = await wholeDaemon(t, [], { root: x.d.root, swap: onOneDisk });
    assert.equal(await d.host.need('extensions'), 'ready');
    return d;
  };
  const d = await again();
  const [asked] = await waiting(d);
  assert.deepEqual(copies(d), [`one/${report.digest}`]);
  await d.phone.change('POST', `/proposals/${asked?.id ?? ''}/resolve`, { decision: 'reject' });
  await until('its copy is gone', () => copies(d).length === 0);
  assert.deepEqual(await states(d), ['one files_changed']);
  await d.stop();
  const next = await again();
  assert.deepEqual([await waiting(next), copies(next), await states(next)], [[], [], ['one files_changed']]);
  assert.equal(openNotices(next).length, 1);
  // The owner can still have it by asking for it.
  const { state } = await readImport(next, fromFolder(x, 'one'));
  assert.equal(state, 'ready');
});

test('restore.offered_again: one from a repository is fetched at the commit that was signed, once Xinu Bot goes on', async (t) => {
  const web = await startFixtureWeb(t);
  const at = 'github.com/someone/garden';
  const dir = newFolder(t);
  gitIn(dir, 'init', '-q', '-b', 'main');
  serveGit(web, at, dir);
  const save = (): string => {
    gitIn(dir, 'add', '-A');
    gitIn(dir, 'commit', '-qm', 'change');
    return gitIn(dir, 'rev-parse', 'HEAD');
  };
  let digest = '';
  let first = '';
  const { d } = await onNewMac(
    t,
    async (x) => {
      put(dir, named('beds'));
      first = save();
      const { report } = await readImport(x.d, { kind: 'git', url: `https://${at}`, version: 'main' });
      await accept(x.d, report.proposalId);
      digest = report.digest;
      // The branch goes on, and what was signed does not go with it.
      put(dir, named('beds', { 'more.md': 'More.' }));
      save();
      web.asked.length = 0;
    },
    web,
  );
  assert.deepEqual([await states(d), copies(d)], [['beds files_changed'], []]);
  assert.equal(web.asked.length, 0, 'while it is paused nobody is asked');
  await resume(d.phone);
  await until('it is offered', () => targets(d).length === 1);
  assert.deepEqual(copies(d), [`beds/${digest}`]);
  assert.ok(web.asked.some((a) => a.body.includes(`want ${first}`)));
  assert.ok(!web.asked.some((a) => a.body.includes('ls-refs')), 'the name is not looked up again');
  for (const p of await waiting(d)) if (p.kind === 'extension') await accept(d, p.id);
  assert.deepEqual([await states(d), openNotices(d)], [['beds installed'], []]);
});

/** A plug-in from a repository is installed, and somebody changes its files on this Mac while Xinu Bot does not run. */
async function spoiled(
  t: TestContext,
  versions: readonly Tree[],
): Promise<{ x: Lab; web: FixtureWeb; dir: string; commit: string }> {
  const web = await startFixtureWeb(t);
  const dir = newFolder(t);
  gitIn(dir, 'init', '-q', '-b', 'main');
  serveGit(web, GARDEN, dir);
  const x = await lab(t, [], { web });
  let commit = '';
  for (const [n, files] of versions.entries()) {
    put(dir, files);
    gitIn(dir, 'add', '-A');
    gitIn(dir, 'commit', '-qm', 'change');
    commit = gitIn(dir, 'rev-parse', 'HEAD');
    const { report } = await readImport(x.d, { kind: 'git', url: `https://${GARDEN}`, version: 'main' });
    await accept(x.d, report.proposalId);
    assert.equal(report.previous !== undefined, n > 0);
    if (n < versions.length - 1) continue;
    await x.d.stop();
    touch(x.d, report, 'plugin.json');
  }
  return { x, web, dir, commit };
}
const GARDEN = 'github.com/someone/garden';
async function startAgain(t: TestContext, x: Lab, web: FixtureWeb): Promise<Lab> {
  const d = await wholeDaemon(t, [], { root: x.d.root, swap: onOneDisk, web });
  assert.equal(await d.host.need('extensions'), 'ready', d.lines.slice(-8).join(''));
  return { ...x, d };
}

test('restore.import_again: a catalogue archive is gone but the owner can review its saved commit', async (t) => {
  const web = await startFixtureWeb(t);
  const dir = newFolder(t);
  gitIn(dir, 'init', '-q', '-b', 'main');
  serveGit(web, GARDEN, dir);
  const url = `https://${GARDEN}`;
  const subdir = 'more/beds';
  put(dir, { [`${subdir}/SKILL.md`]: skill('beds') });
  gitIn(dir, 'add', subdir);
  gitIn(dir, 'commit', '-qm', 'beds');
  const commit = gitIn(dir, 'rev-parse', 'HEAD');
  const plugins = [{ name: 'beds', source: { source: 'git-subdir', url, path: subdir, sha: commit } }];
  const archive = zipOf([{ name: 'marketplace.json', data: JSON.stringify({ name: 'List', plugins }) }]);
  const { d } = await onNewMac(
    t,
    async ({ d }) => {
      const file = { kind: 'archive', blob: await upload(d, archive) };
      const { report } = await readImport(d, { kind: 'catalogue', in: file, entry: 'beds' });
      await accept(d, report.proposalId);
      web.asked.length = 0;
    },
    web,
  );
  // Leave the same two unfinished fetches as git.crash, before the restored daemon resumes.
  d.store.tx((x) => {
    const part = currentOf(x, 'beds') ?? assert.fail('no restored plug-in');
    assert.equal(part.state, 'files_changed');
    assert.ok(countFetch(x, part, 1));
    assert.ok(countFetch(x, part, 1));
  });
  await resume(d.phone);
  await until('automatic recovery stopped', () => d.lines.some((l) => l.includes('ended_twice')));
  const [one] = await shown(d);
  assert.ok(one);
  assert.equal(one.off?.found, 'import_again');
  assert.deepEqual([web.asked.length, await waiting(d)], [0, []]);
  assert.deepEqual(one.source, { kind: 'git', url, commit, subdir });
  const { state, report } = await readImport(d, one.source as unknown as JsonObject);
  assert.equal(state, 'ready', JSON.stringify(report));
  assert.equal(report.digest, one.digest);
  assert.deepEqual(await states(d), ['beds files_changed asked']);
  const review = await accept(d, report.proposalId);
  assert.ok(review.includes(`${url}, commit ${commit}, the folder ${subdir}`));
  assert.deepEqual(await states(d), ['beds installed']);
});

test('restore.tried_later: a source that was away is looked at again after an hour, after six and then daily, without a word', async (t) => {
  const HOUR = 60 * 60_000;
  const MINUTE = 60_000;
  const { x, web, dir, commit } = await spoiled(t, [named('beds'), named('beds', { 'more.md': 'More.' })]);
  const refs = `${GARDEN}/info/refs`;
  web.set(refs, { status: 503 });
  const { d } = await startAgain(t, x, web);
  const looked = (): number => d.lines.filter((l) => l.includes('plug_ins.not_fetched')).length;
  await until('it was asked for', () => looked() === 1);
  for (const [n, hours] of [1, 6, 24, 24].entries()) {
    const hits = web.hits(refs);
    await d.waited(hours * HOUR - MINUTE);
    assert.equal(web.hits(refs), hits, `before ${hours} hours`);
    await d.waited(2 * MINUTE);
    await until(`it is asked for again after ${hours} hours`, () => looked() === n + 2);
  }
  assert.deepEqual([targets(d), openNotices(d).length, notices(d).length], [[], 1, 1]);
  serveGit(web, GARDEN, dir);
  await d.waited(24 * HOUR);
  await until('it is offered', () => targets(d).length === 1);
  const [asked] = await waiting(d);
  const text = await accept(d, asked?.id);
  // The sheet names the version that was signed, and not the one that it had once replaced.
  assert.ok(text.includes(`commit ${commit}`), text);
  assert.ok(!text.includes('came from'), text);
  assert.deepEqual([await states(d), openNotices(d)], [['beds installed'], []]);
});

test('restore.owners_question: what is offered by itself never takes away a question that the owner has asked for', async (t) => {
  const { x, web, dir } = await spoiled(t, [named('beds')]);
  const gate = Promise.withResolvers<void>();
  serveGit(web, GARDEN, dir, () => gate.promise);
  const y = await startAgain(t, x, web);
  const { d } = y;
  const files = `${GARDEN}/git-upload-pack`;
  await until('its files are asked for', () => web.hits(files) > 0);
  // The owner brings a newer version themselves while the old one is on its way.
  const own = await importFolder(y, 'beds', named('beds', { 'new.md': 'New.' }));
  assert.equal(own.state, 'ready', JSON.stringify(own.report));
  gate.resolve();
  const refuse = async (id: string | undefined): Promise<void> =>
    void (await d.phone.change('POST', `/proposals/${id ?? ''}/resolve`, { decision: 'reject' }));
  // Each answer to another question has Xinu Bot look again, and each import comes behind that look.
  for (const name of ['one', 'two'])
    await refuse((await importFolder(y, name, named(name))).report.proposalId);
  await importFolder(y, 'three', named('three'));
  assert.ok(
    (await waiting(d)).some((p) => p.id === own.report.proposalId),
    'the question of the owner stands',
  );
  await refuse(own.report.proposalId);
  await until('the signed one is offered', () => targets(d).includes('extensions/beds'));
  const again = (await waiting(d)).find((p) => p.diff.includes('Its name here: beds'));
  assert.match(again?.diff ?? '', /^Install the plug-in "beds" again/);
});

test('restore.owners_question: a question of the owner outlives a start at which the version before is found changed', async (t) => {
  const x = await lab(t);
  const first = await installed(x, 'one', named('one'));
  const newer = await importFolder(x, 'one', named('one', { 'new.md': 'New.' }));
  assert.equal(newer.state, 'ready', JSON.stringify(newer.report));
  const asked = (await waiting(x.d)).map((p) => p.id);
  assert.deepEqual(asked, [newer.report.proposalId]);
  await x.d.stop();
  touch(x.d, first, 'plugin.json');

  const d = await wholeDaemon(t, [], { root: x.d.root, swap: onOneDisk });
  assert.equal(await d.host.need('extensions'), 'ready', d.lines.slice(-8).join(''));
  // What has changed is told beside it, and the copy that it is about is whole.
  assert.deepEqual(
    (await waiting(d)).map((p) => p.id),
    asked,
  );
  assert.deepEqual(copies(d), [`one/${newer.report.digest}`]);
  const [told = '', ...more] = openNotices(d);
  assert.ok(told.includes('The plug-in "one" is off') && more.length === 0, told);
  const [page] = await shown(d);
  assert.deepEqual(
    [page?.state, page?.digest, page?.update?.digest],
    [...['files_changed', first.digest, newer.report.digest]],
  );
  await accept(d, newer.report.proposalId);
  assert.deepEqual([await states(d), openNotices(d)], [['one installed'], []]);
  assert.equal((await shown(d))[0]?.digest, newer.report.digest);
});

test('restore.damaged: what a repository gives out damaged is fetched once, and not with every answer of the owner', async (t) => {
  await damaged(t, packed(packOf([behindEmptyBlocks(5_000)])));
});

test('restore.damaged: a complete answer with broken packet framing waits for the timer too', async (t) => {
  await damaged(t, Buffer.from('000dpackfile\n0006\x01x0003'));
});

async function damaged(t: TestContext, body: Buffer): Promise<void> {
  const { x, web } = await spoiled(t, [named('beds')]);
  web.set(`${GARDEN}/info/refs`, greeting(HELLO));
  web.set(`${GARDEN}/git-upload-pack`, answer(body));
  const files = `${GARDEN}/git-upload-pack`;
  const before = web.hits(files);
  const y = await startAgain(t, x, web);
  const { d } = y;
  const looked = (): number => d.lines.filter((l) => l.includes('plug_ins.not_fetched')).length;
  await until('it was judged', () => looked() === 1);
  for (const name of ['one', 'two']) {
    const { report } = await importFolder(y, name, named(name));
    await d.phone.change('POST', `/proposals/${report.proposalId ?? ''}/resolve`, { decision: 'reject' });
  }
  // Each import comes behind the look that the answer before it has asked for.
  await importFolder(y, 'three', named('three'));
  assert.deepEqual([web.hits(files) - before, looked()], [1, 1]);
  // One day the server may give it out whole.
  await d.waited(61 * 60_000);
  await until('the timer looks', () => looked() === 2);
}
