import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { ApprovalCard, JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { sha256 } from '../../src/tools/files/hash.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import type { DaemonModule } from '../../src/host.ts';
import { coreToolsModule } from '../../src/tools/core-tools.ts';
import { ownerRoot } from '../support/folders.ts';
import { oneDisk } from '../support/mac-disk.ts';
import { until } from '../support/model-lab.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

/** What the owner does in the app: names a folder and signs that bots may write in it. */
async function openFolder(d: WholeDaemon, path: string, signs: JsonObject = {}): Promise<void> {
  const item = { kind: 'folder', path, access: 'write', space: 'personal', label: 'Papers' };
  const said = await d.phone.change('POST', '/policy/pending', { items: [item] });
  const [row] = d.rows(
    "SELECT json_extract(source, '$.item.folderId') AS id FROM proposals WHERE id = ?",
    said['pendingId'] as string,
  );
  const key = d.phone.approve ?? assert.fail('this phone cannot approve');
  const body = canonicalJson({
    ...{ v: 1, kind: 'folder', folderId: String(row?.['id']), path, access: 'write', space: 'personal' },
    ...{ expiresAt: d.host.clock.now() + 60_000, deviceId: d.phone.id, nonce: d.phone.nonce() },
    epoch: Number(d.rows("SELECT value FROM meta WHERE key = 'epoch'")[0]?.['value'] ?? 0),
    ...signs,
  });
  await d.phone.change('POST', '/policy/confirm', {
    authority: { body, keyId: key.keyId, signature: key.sign(body) },
  });
}

const writes = (args: JsonObject): Turn => ({
  events: [{ tool_call: { name: 'files_write', args: { op: 'write', ...args } } }, { stop: 'tool_calls' }],
});
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const notices = (d: WholeDaemon, code: string) =>
  d.rows(
    "SELECT id, state, body FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ? ORDER BY id",
    code,
  );
const approvals = (d: WholeDaemon) =>
  d.rows("SELECT state, body FROM cards WHERE kind = 'approval' ORDER BY id");
const undoes = async (d: WholeDaemon): Promise<void> => {
  const id = String(notices(d, 'files_changed').at(-1)?.['id']);
  await d.phone.change('POST', `/cards/${id}/answer`, { answer: { action: 'undo' } });
  await until('the file is put back', () => notices(d, 'files_put_back').length > 0);
};
function plan(t: TestContext) {
  const folder = join(ownerRoot(t), 'papers');
  mkdirSync(folder);
  const path = join(folder, 'plan.md');
  writeFileSync(path, 'old\n');
  const change = { path, content: 'new\n', expectedSha256: sha256(Buffer.from('old\n')) };
  return { folder, path, change, text: () => readFileSync(path, 'utf8') };
}

/** Every other part is the one that ships; only the list of disks is that of a Mac. */
const onOneDisk = (m: DaemonModule, root: string): DaemonModule =>
  m.name === 'core-tools' ? coreToolsModule({ folder: root, volumes: oneDisk() }) : m;
const calls = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});

test('kept.daemon_untrusted: with the words of others in the chat an edit of a document is free, and more is not', async (t) => {
  const { folder, path, text } = plan(t);
  writeFileSync(path, 'old\nline\n');
  const page = join(folder, 'data.json');
  const edits = [{ find: 'old', replace: 'new' }];
  const d = await wholeDaemon(
    t,
    [
      calls('files', { op: 'read', path }),
      calls('files_write', { op: 'edit', path, edits, expectedSha256: sha256(Buffer.from('old\nline\n')) }),
      says('It is done.'),
      writes({ path: page, content: '{}' }),
      says('No.'),
    ],
    { swap: onOneDisk },
  );
  assert.equal(await d.host.need('core-tools'), 'ready');
  await openFolder(d, folder);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Bring my plan up to date.'), 'succeeded');
  assert.equal(
    d.rows("SELECT json_extract(labels, '$.untrusted') AS n FROM threads WHERE id = ?", thread)[0]?.['n'],
    1,
  );
  assert.deepEqual([text(), approvals(d)], ['new\nline\n', []]);
  const inbox = d.rows(
    "SELECT json_extract(payload, '$.counts') AS counts FROM events WHERE type = 'inbox.changed' ORDER BY seq DESC LIMIT 1",
  );
  assert.equal(inbox[0]?.['counts'], '{}', 'and nothing waits for the owner');

  // The owner says "OK", and has second thoughts.
  const id = String(notices(d, 'files_changed')[0]?.['id']);
  await d.phone.change('POST', `/cards/${id}/answer`, { answer: { action: 'ack' } });
  assert.equal(notices(d, 'files_changed')[0]?.['state'], 'resolved');
  await undoes(d);
  assert.equal(text(), 'old\nline\n');

  assert.equal(await d.ask(thread, 'And the data.'), 'needs_owner');
  assert.deepEqual([existsSync(page), approvals(d).length], [false, 1]);
});

test('kept.daemon_address: an address that was read goes into a document, and one with more in it asks', async (t) => {
  const { folder, path } = plan(t);
  const shop = 'https://shop.example/x';
  writeFileSync(path, `The shop is ${shop}.`);
  const [good, bad] = [join(folder, 'good.md'), join(folder, 'bad.md')];
  const d = await wholeDaemon(
    t,
    [
      calls('files', { op: 'read', path }),
      writes({ path: good, content: `[Shop](${shop})` }),
      writes({ path: bad, content: `[Shop](${shop}?q=private)` }),
      says('It is done.'),
    ],
    { swap: onOneDisk },
  );
  assert.equal(await d.host.need('core-tools'), 'ready');
  assert.equal(await d.host.need('web'), 'ready');
  await openFolder(d, folder);
  assert.equal(await d.ask(await d.thread(), 'Make a list of the shops.'), 'needs_owner');
  assert.deepEqual([existsSync(good), existsSync(bad), approvals(d).length], [true, false, 1]);
});

test('kept.daemon_copied: in a folder that iCloud copies the owner is asked, unless the owner signed that it is not wanted', async (t) => {
  const { folder, path, change, text } = plan(t);
  const d = await wholeDaemon(
    t,
    [writes(change), writes({ ...change, path: join(folder, 'mine/plan.md') }), says('It is done.')],
    {
      swap: onOneDisk,
      fixtures: { 'system.file_place': { copiedBy: 'iCloud', shared: false, othersRead: false } },
    },
  );
  assert.equal(await d.host.need('core-tools'), 'ready');
  await openFolder(d, folder, { copiedBy: 'iCloud' });
  assert.equal(await d.ask(await d.thread(), 'Bring my plan up to date.'), 'needs_owner');
  assert.deepEqual([text(), approvals(d).length], ['old\n', 1]);

  const inner = join(folder, 'mine');
  mkdirSync(inner);
  await openFolder(d, inner, { copiedBy: 'iCloud', editsCopied: true });
  const file = join(inner, 'plan.md');
  writeFileSync(file, 'old\n');
  assert.equal(await d.ask(await d.thread(), 'Bring my other plan up to date.'), 'succeeded');
  assert.deepEqual(
    [readFileSync(file, 'utf8'), readFileSync(path, 'utf8'), approvals(d).length],
    ['new\n', 'old\n', 1],
  );
});

test('kept.daemon_approved: what the owner said yes to goes back with Undo as well', async (t) => {
  const { folder } = plan(t);
  const path = join(folder, 'tidy.sh');
  writeFileSync(path, 'echo old\n');
  const change = { path, content: 'echo new\n', expectedSha256: sha256(Buffer.from('echo old\n')) };
  const d = await wholeDaemon(t, [writes(change), says('It is done.')], { swap: onOneDisk });
  assert.equal(await d.host.need('core-tools'), 'ready');
  await openFolder(d, folder);
  assert.equal(await d.ask(await d.thread(), 'Bring my script up to date.'), 'needs_owner');
  assert.deepEqual([readFileSync(path, 'utf8'), notices(d, 'files_changed')], ['echo old\n', []]);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded');
  assert.equal(readFileSync(path, 'utf8'), 'echo new\n');
  await undoes(d);
  assert.equal(readFileSync(path, 'utf8'), 'echo old\n');
});

test('kept.daemon_undo_killed: a daemon that dies as it puts a file back goes on by itself when it starts', async (t) => {
  for (const point of ['file_after_temp', 'file_after_rename', 'kept_after_restore', 'kept_before_told'])
    await t.test(point, async (t) => {
      const { folder, change, text } = plan(t);
      const d = await wholeDaemon(t, [writes(change), says('It is done.')], { swap: onOneDisk });
      assert.equal(await d.host.need('core-tools'), 'ready');
      await openFolder(d, folder);
      assert.equal(await d.ask(await d.thread(), 'Bring my plan up to date.'), 'succeeded');
      const id = String(notices(d, 'files_changed')[0]?.['id']);
      await d.phone.snapshot();
      const see = screen(d.phone);

      d.phone.drop();
      const first = await d.asProcess({ XINU_FAULT: `${point}:1` });
      // The daemon may die before it has answered.
      await d.phone.answer(id, { action: 'undo' }).catch(() => undefined);
      assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
      assert.deepEqual(notices(d, 'files_put_back'), []);

      d.phone.drop();
      const second = await d.asProcess();
      await see.shows('how the undo went', () => see.cards('notice', 'files_put_back').length === 1);
      assert.deepEqual([text(), readdirSync(folder)], ['old\n', ['plan.md']]);
      await second.helper.call('daemon.shutdown', {});
      await second.ended;
      assert.equal(notices(d, 'files_put_back').length, 1);
    });
});

/** Free on a Mac alone: only there the daemon can find out that a disk is its own. */
test(
  'kept.daemon: a message changes a document unasked, a script waits for the yes, and Undo puts the document back',
  ON_MAC,
  async (t) => {
    const { folder, change, text } = plan(t);
    const script = join(folder, 'tidy.sh');
    const d = await wholeDaemon(t, [
      writes(change),
      says('It is done.'),
      writes({ path: script, content: 'echo tidy\n' }),
      says('The script is there.'),
    ]);
    assert.equal(await d.host.need('core-tools'), 'ready');
    await openFolder(d, folder);
    const thread = await d.thread();
    assert.equal(await d.ask(thread, 'Bring my plan up to date.'), 'succeeded');
    assert.deepEqual([text(), approvals(d)], ['new\n', []]);

    assert.equal(await d.ask(thread, 'Make me a script that tidies up.'), 'needs_owner');
    assert.deepEqual([existsSync(script), approvals(d).length], [false, 1]);
    assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded');
    assert.equal(readFileSync(script, 'utf8'), 'echo tidy\n');

    await undoes(d);
    assert.equal(text(), 'old\n');
    d.script.check();
  },
);

/** What the phone knows of the cards and the runs, from the events that it fetches. */
function screen(phone: ScriptedDevice) {
  const last = new Map<string, JsonObject>();
  const states = new Map<string, string>();
  const look = async (): Promise<void> => {
    await phone.sync();
    for (const { type, payload } of phone.applied() as unknown as { type: string; payload: JsonObject }[]) {
      if (type === 'run.state') states.set(textAt(payload, 'runId'), textAt(payload, 'state'));
      const card = payload['card'] as JsonObject | undefined;
      if (card !== undefined) last.set(textAt(card, 'id'), card);
    }
  };
  const cards = (kind: string, code?: string): { id: string; body: JsonObject }[] =>
    [...last.values()]
      .filter((c) => c['kind'] === kind)
      .map((c) => ({ id: textAt(c, 'id'), body: c['body'] as JsonObject }))
      .filter((c) => code === undefined || c.body['code'] === code);
  return {
    ...{ cards, states },
    async shows(what: string, fn: () => boolean): Promise<void> {
      const end = performance.now() + 60_000;
      for (await look(); !fn(); await look()) {
        if (performance.now() > end) throw new Error(`the phone never showed ${what}`);
        await wait(50);
      }
    },
  };
}

test('kept.daemon_killed: a daemon that dies as it writes finds out, tells of it once and can still undo', async (t) => {
  const { folder, change, text } = plan(t);
  const d = await wholeDaemon(t, [writes(change), says('It is done.')]);
  assert.equal(await d.host.need('core-tools'), 'ready');
  await openFolder(d, folder);
  const thread = await d.thread();
  const { phone } = d;
  await phone.snapshot();
  const see = screen(phone);

  phone.drop();
  const first = await d.asProcess({ XINU_FAULT: 'file_after_rename:1' });
  const runId = textAt(await phone.send(thread, 'Bring my plan up to date.'), 'runId');
  // Elsewhere nobody can say whose disk it is, so the owner is asked. The version before is kept all the same.
  if (process.platform !== 'darwin') {
    await see.shows('the question', () => see.cards('approval').length === 1);
    // The daemon may die before it has answered.
    await d.approve(see.cards('approval')[0]?.body as unknown as ApprovalCard).catch(() => undefined);
  }
  assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
  assert.deepEqual([text(), notices(d, 'files_changed')], ['new\n', []]);

  phone.drop();
  const second = await d.asProcess();
  await see.shows('the end of the run', () => see.states.get(runId) === 'succeeded');
  await see.shows('what was changed', () => see.cards('notice', 'files_changed').length === 1);
  assert.equal(see.cards('approval').length, process.platform === 'darwin' ? 0 : 1);
  await phone.answer(see.cards('notice', 'files_changed')[0]?.id ?? '', { action: 'undo' });
  await see.shows('how the undo went', () => see.cards('notice', 'files_put_back').length === 1);
  assert.equal(text(), 'old\n');

  await second.helper.call('daemon.shutdown', {});
  await second.ended;
  const actions = d.rows("SELECT state FROM actions WHERE tool = 'files_write'").map((a) => a['state']);
  assert.deepEqual(actions, ['confirmed'], 'it was not done twice');
  assert.equal(notices(d, 'files_changed').length, 1);
  d.script.check();
});
