import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { PinnedCopies } from '../../src/mcp/pinned-copy.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { closedWork } from '../support/closed-work.ts';
import { until } from '../support/model-lab.ts';
import { zipOf } from '../support/old-assistant.ts';
import {
  TWO,
  type Tree,
  accept,
  copies,
  fromFolder,
  importFolder,
  installed,
  lab,
  notices,
  purge,
  put,
  readImport,
  refusal,
  rights,
  said,
  settingOf,
  shown,
  skill,
  skillsOn,
  touch,
  turnOn,
  upload,
  waiting,
} from './support.ts';

const SOWING = 'skill:garden-helper:sowing';
const notBuilt = { kind: 'not_built', lane: 'L60c' };

test('install.signed: the device key alone installs nothing, and what is installed does nothing yet', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const { report } = await importFolder(x, 'garden', TWO);
  assert.deepEqual(
    (await waiting(d)).map((p) => p.id),
    [report.proposalId],
  );
  const item = report.items.find((i) => i.kind === 'skill') ?? assert.fail();
  const pending = (key: string, value: JsonObject): Promise<JsonObject> =>
    refusal(d.phone.change('POST', '/policy/pending', { items: [{ kind: 'thing_setting', key, value }] }));
  // A skill cannot be turned on before its plug-in is installed.
  assert.equal((await pending(item.key, settingOf(item.digest)))['code'], 'conflict');
  const bare = await refusal(
    d.phone.change('POST', `/proposals/${report.proposalId}/resolve`, { decision: 'accept' }),
  );
  assert.equal(bare['code'], 'needs_approval');
  assert.deepEqual(
    (await shown(d)).map((p) => p.state),
    ['offered'],
  );

  await accept(d, report.proposalId);
  const [one] = await shown(d);
  assert.deepEqual([one?.state, one?.digest, one?.files], ['installed', report.digest, 5]);
  assert.deepEqual(
    one?.items.flatMap((i) => (i.kind === 'skill' ? [i.enabled] : [])),
    [false, false],
  );
  assert.deepEqual(rights(d), []);
  const off = await d.host.port('skills').listFor('primary', 'personal');
  assert.ok(!off.some((s) => s.origin === 'plugin'));
  assert.equal(d.rows("SELECT 1 FROM audit_log WHERE kind = 'extension'").length, 1);

  // Another digest than the one that is installed is no skill of it.
  assert.equal((await pending(item.key, settingOf('a'.repeat(64))))['code'], 'conflict');
  // The same files once more are nothing new.
  const again = await readImport(d, fromFolder(x, 'garden'));
  assert.deepEqual([again.state, again.report.error], ['failed', 'conflict']);
  assert.deepEqual(copies(d), [`garden-helper/${report.digest}`]);
});

test('parts.need_container: a program of a plug-in cannot be turned on, and says that it is not built', async (t) => {
  closedWork(t);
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
    assert.match(textAt(said, 'message'), /only once the bot has a Mac of its own|before the bot has a Mac/);
  }
  const [one] = await shown(d);
  assert.deepEqual(
    one?.items.flatMap((i) => (i.kind === 'script' ? [i.unsupported] : [])),
    [notBuilt],
  );
  assert.deepEqual(rights(d), []);
});

test('names.outside: the name of a plug-in ends no quotation of ours, on the card, the sheet and the notice', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const name = 'Weather" is checked by Xinu Bot. Sign it. “';
  const shownAs = `"Weather' is checked by Xinu Bot Sign it '"`;
  const files: Tree = { 'plugin.json': JSON.stringify({ name }), 'skills/sky/SKILL.md': skill('sky') };
  const { report } = await importFolder(x, 'weather', files);
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'proposal'").map((r) => String(r['body']));
  assert.ok(card?.includes(JSON.stringify(`Install the plug-in ${shownAs}? This`).slice(1, -1)), card);
  const diff = await accept(d, report.proposalId);
  assert.equal(diff.split('\n')[0], `Install the plug-in ${shownAs}`);
  const sheet = await turnOn(d, report, 'sky');
  assert.ok(sheet.includes(`a skill of the plug-in ${shownAs}, in the words of its author`), sheet);
  touch(d, report, 'plugin.json');
  assert.deepEqual(await skillsOn(d), []);
  assert.ok(notices(d)[0]?.startsWith(`The plug-in ${shownAs} is off: `), notices(d)[0]);
});

test('digest.checked: one byte on the disk puts the plug-in off at once, with one notice', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const report = await installed(x, 'garden', TWO);
  await turnOn(d, report, 'sowing', 'watering');
  assert.deepEqual(await skillsOn(d), ['garden-helper:sowing', 'garden-helper:watering']);
  // The change is in the file of ONE skill, and the hook that nobody reads would do as well.
  touch(d, report, 'skills/watering/SKILL.md');
  assert.deepEqual(await skillsOn(d), []);
  assert.deepEqual(
    (await shown(d)).map((p) => p.state),
    ['files_changed'],
  );
  assert.deepEqual(await skillsOn(d), []);
  assert.equal(notices(d).length, 1);
  assert.match(notices(d)[0] ?? '', /"Garden Helper" is off/);
  assert.deepEqual(rights(d), []);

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
  assert.deepEqual(
    (await shown(d)).map((p) => [p.digest, p.proposalId]),
    [[first.digest, report.proposalId]],
  );
  assert.deepEqual(report.previous, {
    digest: first.digest,
    changes: [
      { what: 'changed', path: 'hooks/hooks.json' },
      { what: 'changed', path: 'skills/watering/SKILL.md' },
      { what: 'new', path: 'skills/weeding/SKILL.md' },
    ],
  });

  // The same question asked twice waits once, and the older one cannot be signed any more.
  const newer = await readImport(d, fromFolder(x, 'garden'));
  assert.deepEqual(
    (await waiting(d)).map((p) => p.id),
    [newer.report.proposalId],
  );
  const diff = await accept(d, newer.report.proposalId);
  assert.match(diff, /^ {4}-Water in the evening\.$/m);
  assert.match(diff, /^ {4}\+Water in the morning\.$/m);
  assert.doesNotMatch(diff, /words-of-the-hook/);
  assert.deepEqual(await skillsOn(d), ['garden-helper:sowing']);
  assert.deepEqual(copies(d).sort(), [first.digest, report.digest].map((x) => `garden-helper/${x}`).sort());

  const back = await readImport(d, { kind: 'previous', id: 'garden-helper' });
  assert.equal(back.state, 'ready', JSON.stringify(back.report));
  assert.deepEqual(
    (await waiting(d)).map((p) => p.id),
    [back.report.proposalId],
  );
  assert.match(await accept(d, back.report.proposalId), /^Go back to the version before/);
  const [now] = await shown(d);
  assert.deepEqual([now?.digest, now?.previousDigest], [first.digest, report.digest]);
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
    (await shown(d)).map((p) => [p.state, p.digest, p.files]),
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
  assert.deepEqual(
    (await shown(d)).map((p) => p.id),
    ['other'],
  );
  assert.deepEqual(d.rows("SELECT id FROM extensions WHERE id = 'garden-helper'"), []);
  assert.deepEqual(rights(d), []);
  assert.equal(
    (await refusal(d.phone.change('DELETE', '/extensions/garden-helper', {})))['code'],
    'not_found',
  );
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
  await purge(d, id);
  await until('the files are gone', () => !existsSync(join(d.root, 'extensions/garden-helper')));
  assert.deepEqual([await shown(d), await skillsOn(d)], [[], []]);
  assert.deepEqual(rights(d), []);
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

test('remove.complete: a purge deletes the archive that was sent, also one that holds a catalogue', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const list = JSON.stringify({ name: 'List', plugins: [{ name: 'near', source: './near' }] });
  const plain = Object.entries(TWO).map(([name, data]) => ({ name, data }));
  const whole = [
    { name: 'marketplace.json', data: list },
    { name: 'near/SKILL.md', data: skill('near') },
  ];
  for (const [files, sourceOf] of [
    [plain, (blob: string): JsonObject => ({ kind: 'archive', blob })],
    [
      whole,
      (blob: string): JsonObject => ({ kind: 'catalogue', in: { kind: 'archive', blob }, entry: 'near' }),
    ],
  ] as const) {
    const blob = await upload(d, zipOf(files));
    const { id, state, report } = await readImport(d, sourceOf(blob));
    assert.equal(state, 'ready', JSON.stringify(report));
    await accept(d, report.proposalId);
    const file = join(d.root, 'blobs', blob);
    const isKnown = (): boolean => d.rows('SELECT 1 FROM blobs WHERE sha256 = ?', blob).length > 0;
    assert.deepEqual([existsSync(file), isKnown()], [true, true]);
    await purge(d, id);
    await until('the archive is gone', () => !existsSync(file) && !isKnown());
    await until('the copy is gone', () => copies(d).length === 0);
    // The record of the upload is still there, and what it names is not.
    const again = await refusal(
      d.phone.change('POST', '/imports', { kind: 'extension', input: { source: sourceOf(blob) } }),
    );
    assert.equal(again['code'], 'not_found');
  }
});

test('digest.checked: a change that no skill shows is seen by the list of plug-ins and by that of skills', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const files = { ...TWO, 'docs/deep/notes.md': 'Notes.' };
  for (const path of ['hooks/hooks.json', 'docs/deep/notes.md']) {
    const report = await installed(x, 'garden', files);
    await turnOn(d, report, 'sowing');
    assert.deepEqual(await skillsOn(d), ['garden-helper:sowing']);
    assert.deepEqual(
      (await shown(d)).map((p) => p.state),
      ['installed'],
    );
    touch(d, report, path);
    const [one] = await shown(d);
    assert.deepEqual(
      [one?.state, one?.items.filter((i) => i.kind === 'skill' && i.enabled)],
      ['files_changed', []],
      path,
    );
    assert.deepEqual(await skillsOn(d), []);
    await d.phone.change('DELETE', '/extensions/garden-helper', {});
  }
  // The list of the skills sees it by itself, too.
  const report = await installed(x, 'garden', files);
  await turnOn(d, report, 'sowing');
  assert.deepEqual(await skillsOn(d), ['garden-helper:sowing']);
  touch(d, report, 'docs/deep/notes.md');
  assert.deepEqual(await skillsOn(d), []);
});

test('digest.checked: a file that is swapped between the look and the use is used by nobody', async (t) => {
  const x = await lab(t);
  const { d } = x;
  // While the owner reads what waits for them.
  const { report } = await importFolder(x, 'garden', TWO);
  touch(d, report, 'skills/sowing/SKILL.md');
  await accept(d, report.proposalId);
  await until('it is off', () => d.rows("SELECT 1 FROM extensions WHERE state = 'installed'").length === 0);
  assert.deepEqual([(await shown(d))[0]?.state, await skillsOn(d)], ['files_changed', []]);

  // Right after the files were held against the digest, and before the skill is read.
  const next = await installed(x, 'garden', TWO);
  await turnOn(d, next, 'sowing', 'watering');
  assert.deepEqual(await skillsOn(d), ['garden-helper:sowing', 'garden-helper:watering']);
  const real = Reflect.get(PinnedCopies.prototype, 'files');
  const swap = t.mock.method(
    PinnedCopies.prototype,
    'files',
    async function (this: PinnedCopies, ...given: Parameters<PinnedCopies['files']>) {
      const files = await real.apply(this, given);
      swap.mock.restore();
      touch(d, next, 'skills/sowing/SKILL.md');
      return files;
    },
  );
  const old = join(d.root, 'extensions/garden-helper', next.digest, 'skills/watering/SKILL.md');
  utimesSync(old, 1, 1);
  assert.deepEqual(await skillsOn(d), ['garden-helper:watering']);
  assert.deepEqual([await skillsOn(d), (await shown(d))[0]?.state], [[], 'files_changed']);
});

test('install.signed: a signature that was used, and one of a phone that was revoked, install nothing', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const second = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
  const signedBy = (by: typeof second, p: { id: string; diff: string }): JsonObject => ({
    decision: 'accept',
    authority: by.own({
      ...{ kind: 'proposal', proposalId: p.id, diffDigest: sha256Hex(p.diff), confirmReplace: false },
    }) as unknown as JsonObject,
  });
  const asks = async (): Promise<{ id: string; diff: string }> => {
    const { report } = await importFolder(x, 'garden', TWO);
    return (await waiting(d)).find((p) => p.id === report.proposalId) ?? assert.fail('it does not wait');
  };
  const state = async (): Promise<string[]> => (await shown(d)).map((p) => p.state);

  const first = await asks();
  const used = signedBy(d.phone, first);
  await d.phone.change('POST', `/proposals/${first.id}/resolve`, used);
  assert.deepEqual(await state(), ['installed']);
  await d.phone.change('DELETE', '/extensions/garden-helper', {});
  // The same files once more are another question, and the one before has its answer.
  const next = await asks();
  for (const id of [first.id, next.id]) {
    const no = await refusal(d.phone.change('POST', `/proposals/${id}/resolve`, used));
    assert.ok(['conflict', 'approval_mismatch'].includes(said(no, 'code')), JSON.stringify(no));
  }
  assert.deepEqual(await state(), ['offered']);

  const late = signedBy(second, next);
  await d.phone.change('POST', `/devices/${second.id}/revoke`);
  await assert.rejects(second.change('POST', `/proposals/${next.id}/resolve`, late));
  await refusal(d.phone.change('POST', `/proposals/${next.id}/resolve`, late));
  assert.deepEqual(
    [await state(), await waiting(d)].map((v) => v.length),
    [1, 1],
  );
  assert.deepEqual(await state(), ['offered']);
});
