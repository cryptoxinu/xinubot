import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ExtensionShown, JsonObject } from '@xinu/proto';
import { type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { until } from '../support/model-lab.ts';
import { zipOf } from '../support/old-assistant.ts';
import { onOneDisk } from '../support/open-folder.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { blob, commit, nameOf, packOf, serveMade, tree } from './git-web.ts';
import {
  type Tree,
  TWO,
  accept,
  fromFolder,
  importFolder,
  installed,
  lab,
  put,
  readImport,
  shown,
  skill,
  touch,
  turnOn,
  upload,
  waiting,
} from './support.ts';

const AT = 'example.com/someone/garden';
/** A repository with one skill in it. Gives its commit. */
function serveSkill(web: FixtureWeb): string {
  const file = blob(skill('fetched'));
  const root = tree(['100644', 'SKILL.md', nameOf(file)]);
  const top = commit(root);
  serveMade(web, AT, { refs: { 'refs/tags/v1': nameOf(top) }, pack: () => packOf([top, root, file]) });
  return nameOf(top);
}
/** Asks until it is so. */
async function comes(what: string, isSo: () => Promise<boolean>): Promise<void> {
  const limit = performance.now() + 15_000;
  while (!(await isSo())) if (performance.now() > limit) assert.fail(`waited in vain for ${what}`);
}
const one = async (d: WholeDaemon, id: string): Promise<ExtensionShown> =>
  (await shown(d)).find((p) => p.id === id) ?? assert.fail(`${id} is not shown`);

test('shown.source: each says where it came from, in words that import the same once more', async (t) => {
  const web = await startFixtureWeb(t);
  const sha = serveSkill(web);
  const x = await lab(t, [], { web });
  const { d } = x;
  put(x.papers, {
    'near/SKILL.md': skill('near'),
    'list/marketplace.json': JSON.stringify({ name: 'List', plugins: [{ name: 'listed', source: './in' }] }),
    'list/in/SKILL.md': skill('listed'),
  });
  const zip = zipOf([{ name: 'SKILL.md', data: skill('packed') }]);
  const sources: Record<string, JsonObject> = {
    near: fromFolder(x, 'near'),
    packed: { kind: 'archive', blob: await upload(d, zip) },
    listed: { kind: 'catalogue', in: fromFolder(x, 'list'), entry: 'listed' },
    fetched: { kind: 'git', url: `https://${AT}`, version: 'v1' },
  };
  for (const [id, source] of Object.entries(sources)) {
    const { state, report } = await readImport(d, source);
    assert.equal(state, 'ready', JSON.stringify(report));
    const is = await one(d, id);
    assert.deepEqual([is.source, is.state, is.proposalId], [source, 'offered', report.proposalId]);
    assert.deepEqual([is.update, is.off], [undefined, undefined], 'its question is about itself');
    const again = await readImport(d, is.source as unknown as JsonObject);
    assert.equal(again.report.digest, report.digest);
  }
  assert.deepEqual((await one(d, 'fetched')).git, { url: `https://${AT}`, commit: sha, version: 'v1' });
});

test('shown.update: an update that waits says what it brings, what it changes, and what it takes away', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const first = await installed(x, 'garden', TWO);
  await turnOn(d, first, 'sowing', 'watering');
  const { 'hooks/hooks.json': hook, ...rest } = TWO;
  assert.ok(hook !== undefined);
  const files: Tree = {
    ...rest,
    '.claude-plugin/plugin.json': JSON.stringify({
      ...{ name: 'Garden Helper', version: '2.0.0', variables: { PLOT: 'Which bed' } },
      mcpServers: { beds: { command: 'beds', args: ['--all'] } },
    }),
    'skills/sowing/scripts/count.sh': '#!/bin/sh\necho peas\n',
    'skills/weeding/SKILL.md': skill('weeding'),
  };
  const { report } = await importFolder(x, 'garden', files);
  const now = await one(d, 'garden-helper');
  assert.deepEqual([now.digest, now.version, now.proposalId], [first.digest, '1.0.0', report.proposalId]);
  const next = now.update ?? assert.fail('no update is shown');
  assert.deepEqual(
    [next.way, next.proposalId, next.digest, next.version, next.source, next.files],
    ['update', report.proposalId, report.digest, '2.0.0', fromFolder(x, 'garden'), 5],
  );
  const row = d.rows("SELECT import_id FROM extensions WHERE state = 'offered'")[0];
  assert.equal(next.importId, row?.['import_id']);
  assert.notEqual(next.importId, now.importId);
  const scripts = [first, report].map((r) => r.items.find((i) => i.kind === 'script')?.id);
  assert.deepEqual(next.added.sort(), ['local_server:beds', 'skill:weeding', scripts[1]].sort());
  assert.deepEqual([next.changed, next.gone], [['skill:sowing'], [scripts[0]]]);
  assert.deepEqual(
    next.items.flatMap((i) => (i.kind === 'skill' ? [[i.name, i.enabled]] : [])),
    [
      ['sowing', false],
      ['watering', true],
      ['weeding', false],
    ],
    'what is the same stays as it is',
  );
  assert.deepEqual(next.variables, [{ name: 'PLOT', text: 'Which bed' }]);
  assert.deepEqual([now.unsupported.map((u) => u.kind), next.unsupported], [['hook'], []]);
  assert.deepEqual(next.differences, [
    { what: 'changed', path: '.claude-plugin/plugin.json' },
    { what: 'gone', path: 'hooks/hooks.json' },
    { what: 'changed', path: 'skills/sowing/scripts/count.sh' },
    { what: 'new', path: 'skills/weeding/SKILL.md' },
  ]);

  await accept(d, report.proposalId);
  const updated = await one(d, 'garden-helper');
  assert.deepEqual([updated.digest, updated.previousDigest], [report.digest, first.digest]);
  assert.deepEqual([updated.update, updated.proposalId], [undefined, undefined]);
  // The way back tells the same from the other end, although the import that asks for it is not that of the files.
  await readImport(d, { kind: 'previous', id: 'garden-helper' });
  const back = (await one(d, 'garden-helper')).update ?? assert.fail('no way back is shown');
  assert.deepEqual([back.way, back.digest, back.importId], ['back', first.digest, now.importId]);
  assert.deepEqual(back.gone.sort(), next.added);
  assert.deepEqual(
    back.differences?.map((f) => f.what),
    ['changed', 'new', 'changed', 'gone'],
  );
});

test('shown.update: a long list of differences is cut, and says how much is missing', async (t) => {
  const x = await lab(t);
  await installed(x, 'many', { 'SKILL.md': skill('many') });
  const more = Object.fromEntries(Array.from({ length: 310 }, (_, n) => [`notes/${n}.md`, `${n}`]));
  const { report } = await importFolder(x, 'many', { 'SKILL.md': skill('many'), ...more });
  const { update } = await one(x.d, 'many');
  assert.deepEqual([update?.differences?.length, update?.moreDifferences], [300, 10]);
  assert.equal(report.previous?.changes?.length, 310);
});

/** Starts the daemon once more on the same data. */
async function again(t: TestContext, d: WholeDaemon, web?: FixtureWeb): Promise<WholeDaemon> {
  await d.stop();
  const next = await wholeDaemon(t, [], {
    ...{ root: d.root, swap: onOneDisk },
    ...(web === undefined ? {} : { web }),
  });
  assert.equal(await next.host.need('extensions'), 'ready', next.lines.slice(-8).join(''));
  return next;
}

test('shown.off: a plug-in that is off says since when, and what became of its source', async (t) => {
  const x = await lab(t);
  const names = ['asked', 'refused', 'other', 'lost'];
  const { digest } = await installed(x, 'fine', { 'SKILL.md': skill('fine') });
  const reports = [];
  for (const name of names) reports.push(await installed(x, name, { 'SKILL.md': skill(name) }));
  // Only now, since each signature has the sources of what is off looked at once more.
  for (const report of reports) touch(x.d, report, 'SKILL.md');
  const off = async (d: WholeDaemon): Promise<string[]> =>
    (await shown(d)).map((p) => `${p.id} ${p.off?.found ?? 'on'}`);
  // It is seen at the first look, and nobody has been at the folder since.
  assert.deepEqual(await off(x.d), ['asked not_looked', 'fine on', ...others('not_looked')]);
  const since = x.d.rows("SELECT changed_at FROM extensions WHERE id = 'lost'")[0]?.['changed_at'];
  assert.deepEqual([typeof since, (await one(x.d, 'lost')).off?.since], ['number', since]);

  put(x.papers, { 'other/more.md': 'Something else.' });
  rmSync(join(x.papers, 'lost'), { recursive: true });
  let d = await again(t, x.d);
  await comes('all were looked for', async () => !(await off(d)).join().includes('not_looked'));
  assert.deepEqual(await off(d), [
    ...['asked offered', 'fine on', 'lost unreachable', 'other other_files', 'refused offered'],
  ]);
  const asked = await one(d, 'refused');
  assert.equal(asked.update, undefined, 'the question is about the very files that it had');
  await d.phone.change('POST', `/proposals/${asked.proposalId ?? ''}/resolve`, { decision: 'reject' });
  assert.equal((await one(d, 'refused')).off?.found, 'same_files');
  // A no stays one after a start, and the source is still what it was.
  d = await again(t, d);
  await comes('it was looked for', async () => (await one(d, 'refused')).off?.found !== 'not_looked');
  assert.deepEqual((await one(d, 'refused')).off, { ...asked.off, found: 'same_files' });

  await accept(d, (await one(d, 'asked')).proposalId);
  const back = await one(d, 'asked');
  assert.deepEqual([back.state, back.off], ['installed', undefined]);
  assert.equal((await one(d, 'fine')).digest, digest);
});
const others = (found: string): string[] => ['lost', 'other', 'refused'].map((id) => `${id} ${found}`);

test('shown.off: one from a repository is looking for it while it is fetched, and says when nobody answers', async (t) => {
  const web = await startFixtureWeb(t);
  serveSkill(web);
  const { d } = await lab(t, [], { web });
  const { report } = await readImport(d, { kind: 'git', url: `https://${AT}`, version: 'v1' });
  await accept(d, report.proposalId);
  touch(d, report, 'SKILL.md');
  assert.equal((await one(d, 'fetched')).off?.found, 'not_looked');
  web.set(`${AT}/info/refs`, { stall: 'start' });
  web.asked.length = 0;
  const slow = await again(t, d, web);
  await until('it is asked', () => web.asked.length > 0);
  assert.equal((await one(slow, 'fetched')).off?.found, 'looking');
  web.set(`${AT}/info/refs`, { status: 404 });
  const gone = await again(t, slow, web);
  await comes('it was told', async () => (await one(gone, 'fetched')).off?.found === 'unreachable');
  serveSkill(web);
  const there = await again(t, gone, web);
  await comes('it is offered', async () => (await one(there, 'fetched')).off?.found === 'offered');
  assert.deepEqual(
    (await waiting(there)).map((p) => p.id),
    [(await one(there, 'fetched')).proposalId],
  );
});
