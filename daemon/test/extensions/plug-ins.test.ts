import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { until } from '../support/model-lab.ts';
import {
  TWO,
  accept,
  copies,
  fromFolder,
  importFolder,
  installed,
  lab,
  notices,
  put,
  readImport,
  refusal,
  settingOf,
  shown,
  skill,
  skillsOn,
  turnOn,
  waiting,
} from './support.ts';

const SOWING = 'skill:garden-helper:sowing';
const notBuilt = { kind: 'not_built', lane: 'L31' };

test('install.signed: the device key alone installs nothing, and what is installed does nothing yet', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const { report } = await importFolder(x, 'garden', TWO);
  const item = report.items.find((i) => i.kind === 'skill') ?? assert.fail();
  const pending = (key: string, value: JsonObject): Promise<JsonObject> =>
    refusal(d.phone.change('POST', '/policy/pending', { items: [{ kind: 'thing_setting', key, value }] }));
  // A skill cannot be turned on before its plug-in is installed.
  assert.equal((await pending(item.key, settingOf(item.digest)))['code'], 'conflict');
  const bare = await refusal(
    d.phone.change('POST', `/proposals/${report.proposalId}/resolve`, { decision: 'accept' }),
  );
  assert.equal(bare['code'], 'needs_approval');
  assert.deepEqual((await shown(d)).map((p) => p.state), ['offered']);

  await accept(d, report.proposalId);
  const [one] = await shown(d);
  assert.deepEqual([one?.state, one?.digest, one?.['files']], ['installed', report.digest, 5]);
  assert.deepEqual(one?.items.filter((i) => i['kind'] === 'skill').map((i) => i['enabled']), [false, false]);
  assert.deepEqual(d.rows("SELECT key FROM policy_items WHERE key LIKE 'skill:garden%'"), []);
  const off = await d.host.port('skills').listFor('primary', 'personal');
  assert.ok(!off.some((s) => s.origin === 'plugin'));
  assert.equal(d.rows("SELECT 1 FROM audit WHERE kind = 'extension'").length, 1);

  // Another digest than the one that is installed is no skill of it.
  assert.equal((await pending(item.key, settingOf('a'.repeat(64))))['code'], 'conflict');
  // The same files once more are nothing new.
  const again = await readImport(d, fromFolder(x, 'garden'));
  assert.deepEqual([again.state, again.report.error], ['failed', 'conflict']);
  assert.deepEqual(copies(d), [`garden-helper/${report.digest}`]);
});

test('parts.need_container: a program of a plug-in cannot be turned on, and says that it is not built', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const report = await installed(x, 'garden', TWO);
  const item = report.items.find((i) => i.kind === 'skill' && i.name === 'sowing');
  const script = report.items.find((i) => i.kind === 'script') ?? assert.fail();
  assert.ok(item?.kind === 'skill');
  const cases: [string, JsonObject | string][] = [
    [SOWING, settingOf(item.digest, { scripts: { 'scripts/count.sh': script.sha256 } })],
    [`${SOWING}/scripts/count.sh@${script.sha256}`, 'allow'],
    ['extension:garden-helper:beds', { enabled: true }],
    ['extension:garden-helper', { enabled: true }],
  ];
  for (const [key, value] of cases) {
    const items = [{ kind: 'thing_setting', key, value }];
    const said = await refusal(d.phone.change('POST', '/policy/pending', { items }));
    assert.deepEqual([said['code'], said['details']], ['unsupported', notBuilt], key);
  }
  const [one] = await shown(d);
  assert.deepEqual(one?.items.find((i) => i['kind'] === 'script')?.['unsupported'], notBuilt);
  assert.deepEqual(d.rows("SELECT key FROM policy_items WHERE key LIKE '%garden%'"), []);
});

test('digest.checked: one byte on the disk puts the plug-in off at once, with one notice', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const report = await installed(x, 'garden', TWO);
  await turnOn(d, report, 'sowing', 'watering');
  assert.deepEqual(await skillsOn(d), ['garden-helper:sowing', 'garden-helper:watering']);
  // The change is in the file of ONE skill, and the hook that nobody reads would do as well.
  appendFileSync(join(d.root, 'extensions/garden-helper', report.digest, 'skills/watering/SKILL.md'), 'x');
  assert.deepEqual(await skillsOn(d), []);
  assert.deepEqual((await shown(d)).map((p) => p.state), ['files_changed']);
  assert.deepEqual(await skillsOn(d), []);
  assert.equal(notices(d).length, 1);
  assert.match(notices(d)[0] ?? '', /"Garden Helper" is off/);
  assert.deepEqual(d.rows("SELECT key FROM policy_items WHERE key LIKE 'skill:garden%' AND value <> 'null'"), []);

  // The owner installs it again, and turns each on again.
  const { report: next } = await readImport(d, fromFolder(x, 'garden'));
  const diff = await accept(d, next.proposalId);
  assert.match(diff, /^Install the plug-in "Garden Helper" again/);
  assert.deepEqual([(await shown(d))[0]?.state, await skillsOn(d)], ['installed', []]);
  await turnOn(d, next, 'sowing');
  assert.deepEqual(await skillsOn(d), ['garden-helper:sowing']);
});

test('update.blocks_new: what is the same stays on, what is new or changed is off, and one signature goes back', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const first = await installed(x, 'garden', TWO);
  await turnOn(d, first, 'sowing', 'watering');
  const files = {
    ...TWO,
    'skills/watering/SKILL.md': skill('watering', 'Water in the morning.\n'),
    'skills/weeding/SKILL.md': skill('weeding'),
    'hooks/hooks.json': '{"other-words-of-the-hook":1}',
  };
  const { state, report } = await importFolder(x, 'garden', files);
  assert.equal(state, 'ready', JSON.stringify(report));
  assert.equal(report.id, first.id);
  // Until the signature the version before is the one in use.
  assert.deepEqual(await skillsOn(d), ['garden-helper:sowing', 'garden-helper:watering']);
  assert.deepEqual((await shown(d)).map((p) => [p.digest, p['proposalId']]), [[first.digest, report.proposalId]]);
  assert.deepEqual(report.previous, {
    digest: first.digest,
    diff: 'changed: hooks/hooks.json\nchanged: skills/watering/SKILL.md\nnew: skills/weeding/SKILL.md',
  });

  // The same question asked twice waits once, and the older one cannot be signed any more.
  const newer = await readImport(d, fromFolder(x, 'garden'));
  assert.deepEqual((await waiting(d)).map((p) => p.id), [newer.report.proposalId]);
  const diff = await accept(d, newer.report.proposalId);
  assert.match(diff, /^ {4}-Water in the evening\.$/m);
  assert.match(diff, /^ {4}\+Water in the morning\.$/m);
  assert.doesNotMatch(diff, /words-of-the-hook/);
  assert.deepEqual(await skillsOn(d), ['garden-helper:sowing']);
  assert.deepEqual(copies(d).sort(), [first.digest, report.digest].map((x) => `garden-helper/${x}`).sort());

  const back = await readImport(d, { kind: 'previous', id: 'garden-helper' });
  assert.equal(back.state, 'ready', JSON.stringify(back.report));
  assert.match(await accept(d, back.report.proposalId), /^Go back to the version before/);
  const [now] = await shown(d);
  assert.deepEqual([now?.digest, now?.['previousDigest']], [first.digest, report.digest]);
  assert.deepEqual(await skillsOn(d), ['garden-helper:sowing']);
});

test('update.blocks_new: two folders of one source, the second one signed: no notice, and the page shows its digest', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const one = await importFolder(x, 'one', TWO);
  const two = await importFolder(x, 'two', { ...TWO, 'notes.md': 'More.' });
  assert.notEqual(one.report.digest, two.report.digest);
  const lapsed = await refusal(
    d.phone.change('POST', `/proposals/${one.report.proposalId}/resolve`, { decision: 'reject' }),
  );
  assert.ok(typeof lapsed['code'] === 'string');
  await accept(d, two.report.proposalId);
  assert.deepEqual(
    (await shown(d)).map((p) => [p.state, p.digest, p['files']]),
    [['installed', two.report.digest, 6]],
  );
  await until('the copy of the first is gone', () => copies(d).length === 1);
  assert.deepEqual(notices(d), []);
});

test('remove.complete: Remove leaves no file, no skill, no right and no question', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const report = await installed(x, 'garden', TWO);
  await turnOn(d, report, 'sowing', 'watering');
  // An update waits, and an own folder of the same name stays what it is.
  await importFolder(x, 'garden', { ...TWO, 'notes.md': 'More.' });
  const other = await installed(x, 'other', { 'SKILL.md': skill('other') });
  await turnOn(d, other, 'other');
  assert.deepEqual(await d.phone.change('DELETE', '/extensions/garden-helper', {}), { id: 'garden-helper' });
  assert.ok(!existsSync(join(d.root, 'extensions/garden-helper')));
  assert.deepEqual([await skillsOn(d), await waiting(d)], [['other:other'], []]);
  assert.deepEqual((await shown(d)).map((p) => p.id), ['other']);
  assert.deepEqual(d.rows("SELECT id FROM extensions WHERE id = 'garden-helper'"), []);
  assert.deepEqual(d.rows("SELECT key FROM policy_items WHERE key LIKE 'skill:garden%' AND value <> 'null'"), []);
  assert.equal((await refusal(d.phone.change('DELETE', '/extensions/garden-helper', {})))['code'], 'not_found');
  // It can come again, and is as new.
  const again = await installed(x, 'garden', TWO);
  assert.deepEqual([again.digest, await skillsOn(d)], [report.digest, ['other:other']]);
});

test('remove.complete: a purge of the import takes the plug-in, its files and its rights with it', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const { id, report } = await importFolder(x, 'garden', TWO);
  await accept(d, report.proposalId);
  await turnOn(d, report, 'sowing');
  const refs = [id];
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await until('the files are gone', () => !existsSync(join(d.root, 'extensions/garden-helper')));
  assert.deepEqual([await shown(d), await skillsOn(d)], [[], []]);
  assert.deepEqual(d.rows("SELECT key FROM policy_items WHERE key LIKE 'skill:garden%' AND value <> 'null'"), []);
});

test('import: what the owner says no to is not asked again, and names that others have are not taken', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const bot = await importFolder(x, 'bot', { 'SKILL.md': skill('bot') });
  const builtin = await importFolder(x, 'builtin', { 'SKILL.md': skill('builtin') });
  assert.deepEqual([bot.report.id, builtin.report.id], ['bot-2', 'builtin-2']);
  // Two authors that chose one name in two ways of writing are two plug-ins.
  const a = await installed(x, 'a', { 'plugin.json': '{"name":"Same name"}', 'SKILL.md': skill('a') });
  const b = await importFolder(x, 'b', { 'plugin.json': '{"name":"same-name"}', 'SKILL.md': skill('b') });
  assert.deepEqual([a.id, b.report.id], ['same-name', 'same-name-2']);
  // Nothing useful is in this one, and a folder of nothing is none.
  const none = await importFolder(x, 'none', { 'README.md': 'Hello.' });
  assert.equal(none.report.items.length, 0);
  assert.ok(readdirSync(join(d.root, 'extensions')).length > 0);
  rmSync(join(x.papers, 'none'), { recursive: true });
  put(x.papers, { 'one.md': 'x' });
  assert.equal((await readImport(d, fromFolder(x, 'none'))).state, 'failed');
  assert.equal((await readImport(d, fromFolder(x, 'one.md'))).state, 'failed');
  // The folder of the owner is as it was.
  writeFileSync(join(x.papers, 'a/SKILL.md'), 'changed');
  assert.match(readFileSync(join(d.root, 'extensions/same-name', a.digest, 'SKILL.md'), 'utf8'), /name: a/);
});
