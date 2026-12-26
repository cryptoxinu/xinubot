import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ApprovalCard, JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { WHY } from '../support/automations.ts';
import { ownerRoot } from '../support/folders.ts';
import { until } from '../support/model-lab.ts';
import { onOneDisk } from '../support/open-folder.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const calls = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const files = (args: JsonObject): Turn => calls('files_write', args);
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const approvals = (d: WholeDaemon): number => d.rows("SELECT id FROM cards WHERE kind = 'approval'").length;

/** Signs a body as the phone of the owner does and confirms it over HTTP. */
async function sign(d: WholeDaemon, given: JsonObject): Promise<void> {
  const key = d.phone.approve ?? assert.fail('this phone cannot approve');
  const body = canonicalJson({
    ...{ v: 1, ...given, expiresAt: d.host.clock.now() + 60_000 },
    ...{ deviceId: d.phone.id, nonce: d.phone.nonce() },
    epoch: Number(d.rows("SELECT value FROM meta WHERE key = 'epoch'")[0]?.['value'] ?? 0),
  });
  await d.phone.change('POST', '/policy/confirm', {
    authority: { body, keyId: key.keyId, signature: key.sign(body) },
  });
}
async function openFolder(d: WholeDaemon, path: string): Promise<void> {
  const item = { kind: 'folder', path, access: 'write', space: 'personal', label: 'Papers' };
  const said = await d.phone.change('POST', '/policy/pending', { items: [item] });
  const [row] = d.rows(
    "SELECT json_extract(source, '$.item.folderId') AS id FROM proposals WHERE id = ?",
    said['pendingId'] as string,
  );
  await sign(d, { kind: 'folder', folderId: String(row?.['id']), path, access: 'write', space: 'personal' });
}
const choose = (d: WholeDaemon, value: JsonObject | string): Promise<JsonObject> =>
  d.phone.change('POST', '/policy/pending', {
    items: [{ kind: 'thing_setting', key: 'full_access', value }],
  });
/** The one signature: the sheet is shown, and what is signed is its digest. */
async function turnOn(d: WholeDaemon): Promise<string> {
  const { fullAccess } = (await d.phone.call('GET', '/policy')) as { fullAccess: { manifest: string } };
  const shown = await choose(d, { choice: 'on', manifest: fullAccess.manifest });
  const { pendingId, diffDigest, policyVersion } = shown as Record<string, string | number>;
  assert.equal(sha256Hex(shown['diff'] as string), diffDigest);
  await sign(d, { kind: 'policy', pendingId, diffDigest, policyVersion } as JsonObject);
  return shown['diff'] as string;
}
function folder(t: TestContext): string {
  const path = join(ownerRoot(t), 'papers');
  mkdirSync(path);
  return path;
}
const script = (path: string, n: number): JsonObject => ({ op: 'write', path, content: `echo ${n}\n` });

test('access.day_a: the bot looks at the folder, reads and searches it, then tidies it, with 0 questions', async (t) => {
  const at = folder(t);
  const path = (name: string): string => join(at, name);
  writeFileSync(path('list.sh'), 'echo 1\n');
  writeFileSync(path('old.txt'), 'of last year\n');
  const d = await wholeDaemon(
    t,
    [
      calls('files', { op: 'list', path: at }),
      calls('files', { op: 'read', path: path('list.sh') }),
      calls('files', { op: 'search', path: at, query: 'last year' }),
      files({ ...script(path('list.sh'), 2), expectedSha256: sha256Hex('echo 1\n') }),
      files({ op: 'move', from: path('list.sh'), to: path('tools/list.sh') }),
      files({ op: 'trash', paths: [path('old.txt')] }),
      says('It is done.'),
    ],
    { swap: onOneDisk },
  );
  assert.equal(await d.host.need('core-tools'), 'ready');
  await openFolder(d, at);
  await turnOn(d);
  assert.equal(await d.ask(await d.thread(), 'Tidy my papers.'), 'succeeded');
  assert.equal(approvals(d), 0);
  assert.deepEqual([readdirSync(at), readFileSync(path('tools/list.sh'), 'utf8')], [['tools'], 'echo 2\n']);

  // One press on the button of the notice, over HTTP, and all three are as they were.
  const [notice] = d.rows(
    "SELECT id, body FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = 'files_changed'",
  );
  assert.match(String(notice?.['body']), /"actions":\["undo","ack"\]/);
  await d.phone.change('POST', `/cards/${String(notice?.['id'])}/answer`, { answer: { action: 'undo' } });
  await until('the files are back', () => existsSync(path('old.txt')) && existsSync(path('list.sh')));
  await until('the first version, too', () => readFileSync(path('list.sh'), 'utf8') === 'echo 1\n');
});

test('access.daemon: one signature and the bot works without a question; one tap and it asks again', async (t) => {
  const at = folder(t);
  const path = (name: string): string => join(at, name);
  const d = await wholeDaemon(
    t,
    [
      files(script(path('one.sh'), 1)),
      files(script(path('two.sh'), 2)),
      files({ op: 'move', from: path('two.sh'), to: path('tidy.sh') }),
      files({ op: 'write', path: path('notes.md'), content: 'All is tidy.\n' }),
      says('It is done.'),
      files(script(path('three.sh'), 3)),
      says('The script is there.'),
    ],
    { swap: onOneDisk },
  );
  assert.equal(await d.host.need('core-tools'), 'ready');
  await openFolder(d, at);
  assert.equal(await d.ask(await d.thread(), 'Make me a script.'), 'needs_owner', 'before the choice');
  assert.equal(approvals(d), 1);

  const sheet = await turnOn(d);
  assert.match(sheet, /^• Write and change files in the folders you opened for writing, also scripts/m);
  assert.match(sheet, /^• Spending real money$/m);
  assert.equal(await d.ask(await d.thread(), 'Make me a script and tidy up.'), 'succeeded');
  assert.equal(approvals(d), 1, 'three steps and no question');
  assert.deepEqual(readdirSync(at).sort(), ['notes.md', 'tidy.sh']);

  assert.equal((await choose(d, 'ask_first'))['inForce'], true, 'taken back with no signature');
  assert.equal(await d.ask(await d.thread(), 'One more script.'), 'needs_owner');
  assert.deepEqual([existsSync(path('three.sh')), approvals(d)], [false, 2]);
  const [open] = d.rows(
    "SELECT body FROM cards WHERE kind = 'approval' AND state = 'open' ORDER BY id DESC LIMIT 1",
  );
  await d.approve(JSON.parse(String(open?.['body'])) as ApprovalCard);
  await until('the script is there', () => existsSync(path('three.sh')));
});

const schedule = (operation: string, args: JsonObject): Turn =>
  calls('tool_call', { op: 'call', name: 'schedule', operation, args });

test('access.planning: what costs each time it starts by itself is signed for, also under full access', async (t) => {
  const cron = (expr: string): JsonObject => ({ kind: 'cron', expr, tz: 'owner' });
  const page = (prompt: string): JsonObject => ({
    ...{ name: 'Evening page', slug: 'evening', prompt, why: WHY, trigger: cron('0 21 * * *') },
  });
  const tide: JsonObject = {
    ...{ name: 'Tide', slug: 'tide', trigger: cron('0 8 * * *') },
    script: { language: 'sh', source: 'true' },
  };
  const d = await wholeDaemon(t, [
    schedule('create', { automation: tide }),
    schedule('create', { automation: page('Write three lines about the day.') }),
    says('Both are there.'),
    schedule('disable', { slug: 'evening' }),
    schedule('enable', { slug: 'evening' }),
    says('It is on again.'),
    schedule('update', { slug: 'evening', automation: page('Write thirty lines about the day.') }),
  ]);
  assert.equal(await d.host.need('scheduler'), 'ready');
  await turnOn(d);
  const isOn = (slug: string): unknown =>
    d.rows('SELECT enabled FROM automations WHERE slug = ?', slug)[0]?.['enabled'];
  assert.equal(await d.ask(await d.thread(), 'Set these up.'), 'needs_owner');
  assert.deepEqual([isOn('tide'), isOn('evening'), approvals(d)], [1, undefined, 1], 'the free one is there');
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded');
  assert.equal(await d.ask(await d.thread(), 'Off, and on again.'), 'needs_owner');
  assert.deepEqual([isOn('evening'), approvals(d)], [0, 2]);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded');
  assert.equal(await d.ask(await d.thread(), 'Make it longer.'), 'needs_owner');
  assert.deepEqual([isOn('evening'), approvals(d)], [1, 3]);
});

// The daemon in a process of its own asks macOS whose disk a folder is on. Elsewhere nobody can say, so it asks the owner.
test(
  'access.daemon_killed: the choice holds after a kill in the middle of what it let go, and nothing is done twice',
  ON_MAC,
  async (t) => {
    for (const point of ['file_after_temp', 'file_after_rename'])
      await t.test(point, async (t) => {
        const at = folder(t);
        const path = join(at, 'one.sh');
        const d = await wholeDaemon(
          t,
          [files(script(path, 1)), files(script(join(at, 'two.sh'), 2)), says('It is done.')],
          { swap: onOneDisk },
        );
        assert.equal(await d.host.need('core-tools'), 'ready');
        await openFolder(d, at);
        await turnOn(d);
        const thread = await d.thread();
        d.phone.drop();
        const first = await d.asProcess({ XINU_FAULT: `${point}:1` });
        await d.phone.send(thread, 'Make me two scripts.').catch(() => undefined);
        assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
        if (existsSync(path)) assert.equal(readFileSync(path, 'utf8'), 'echo 1\n', 'a whole file or none');

        d.phone.drop();
        const second = await d.asProcess();
        await until('the run went on, and unasked', () => existsSync(join(at, 'two.sh')));
        await second.helper.call('daemon.shutdown', {});
        await second.ended;
        const [item] = d.rows("SELECT value, signature FROM policy_items WHERE key = 'full_access'");
        assert.match(String(item?.['value']), /"choice":"on"/);
        assert.equal(approvals(d), 0);
        const sent = d.rows(
          "SELECT digest FROM actions WHERE state IN ('dispatched', 'confirmed', 'unconfirmed')",
        );
        assert.equal(new Set(sent.map((r) => r['digest'])).size, sent.length, 'each effect once');
      });
  },
);
