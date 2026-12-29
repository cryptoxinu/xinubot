import assert from 'node:assert/strict';
import {
  linkSync,
  symlinkSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ApprovalCard, JsonObject } from '@xinu/proto';
import { sha256 } from '../../src/tools/files/hash.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { ownerRoot } from '../support/folders.ts';
import { onOneDisk, openFolder, trashIn } from '../support/open-folder.ts';
import { until } from '../support/model-lab.ts';
import { screen } from '../support/screen.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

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
const undoes = async (d: WholeDaemon, times = 1): Promise<void> => {
  const id = String(notices(d, 'files_changed').at(-1)?.['id']);
  await d.phone.change('POST', `/cards/${id}/answer`, { answer: { action: 'undo' } });
  await until('the file is put back', () => notices(d, 'files_put_back').length >= times);
};
function plan(t: TestContext) {
  const folder = join(ownerRoot(t), 'papers');
  mkdirSync(folder);
  const path = join(folder, 'plan.md');
  writeFileSync(path, 'old\n');
  const change = { path, content: 'new\n', expectedSha256: sha256(Buffer.from('old\n')) };
  return { folder, path, change, text: () => readFileSync(path, 'utf8') };
}

const calls = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});

test('kept.daemon_untrusted: with the words of others in the chat an edit of a document is free, and more is not', async (t) => {
  const { folder, path, text } = plan(t);
  writeFileSync(path, 'old\nline\n');
  const script = join(folder, 'start.command');
  const edits = [{ find: 'old', replace: 'new' }];
  const d = await wholeDaemon(
    t,
    [
      calls('files', { op: 'read', path }),
      calls('files_write', { op: 'edit', path, edits, expectedSha256: sha256(Buffer.from('old\nline\n')) }),
      says('It is done.'),
      writes({ path: script, content: 'echo ready' }),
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
  assert.equal(inbox[0]?.['counts'] ?? '{}', '{}', 'and nothing waits for the owner');

  // The owner says "OK", and has second thoughts.
  const id = String(notices(d, 'files_changed')[0]?.['id']);
  await d.phone.change('POST', `/cards/${id}/answer`, { answer: { action: 'ack' } });
  assert.equal(notices(d, 'files_changed')[0]?.['state'], 'resolved');
  await undoes(d);
  assert.equal(text(), 'old\nline\n');

  assert.equal(await d.ask(thread, 'And the script.'), 'needs_owner');
  assert.deepEqual([existsSync(script), approvals(d).length], [false, 1]);
});

test('kept.daemon_address: an address that was read goes into a document, and one with more in it asks', async (t) => {
  const { folder, path } = plan(t);
  const shop = 'https://shop.example/x';
  writeFileSync(path, `The shop is ${shop}.`);
  const [good, bad] = [join(folder, 'good.md'), join(folder, 'bad.md')];
  // A new file goes again with Undo. This one stands there already.
  writeFileSync(bad, 'old');
  const expectedSha256 = sha256(Buffer.from('old'));
  const d = await wholeDaemon(
    t,
    [
      calls('files', { op: 'read', path }),
      writes({ path: good, content: `[Shop](${shop})` }),
      writes({ path: bad, content: `[Shop](${shop}?q=private)`, expectedSha256 }),
      says('It is done.'),
    ],
    { swap: onOneDisk },
  );
  assert.equal(await d.host.need('core-tools'), 'ready');
  assert.equal(await d.host.need('web'), 'ready');
  await openFolder(d, folder);
  assert.equal(await d.ask(await d.thread(), 'Make a list of the shops.'), 'needs_owner');
  assert.deepEqual([existsSync(good), readFileSync(bad, 'utf8'), approvals(d).length], [true, 'old', 1]);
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
  await openFolder(d, folder);
  assert.equal(await d.ask(await d.thread(), 'Bring my plan up to date.'), 'needs_owner');
  assert.deepEqual([text(), approvals(d).length], ['old\n', 1]);

  const inner = join(folder, 'mine');
  mkdirSync(inner);
  await openFolder(d, inner, { editsCopied: true });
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
  'kept.daemon: a message changes a document unasked, a script waits for the yes, and Undo puts back both',
  ON_MAC,
  async (t) => {
    const { folder, change, text } = plan(t);
    const script = join(folder, 'tidy.sh');
    writeFileSync(script, 'echo before\n');
    const d = await wholeDaemon(t, [
      writes(change),
      says('It is done.'),
      writes({ path: script, content: 'echo tidy\n', expectedSha256: sha256(Buffer.from('echo before\n')) }),
      says('The script is there.'),
    ]);
    assert.equal(await d.host.need('core-tools'), 'ready');
    await openFolder(d, folder);
    const thread = await d.thread();
    assert.equal(await d.ask(thread, 'Bring my plan up to date.'), 'succeeded');
    assert.deepEqual([text(), approvals(d)], ['new\n', []]);

    assert.equal(await d.ask(thread, 'Make me a script that tidies up.'), 'needs_owner');
    assert.deepEqual([readFileSync(script, 'utf8'), approvals(d).length], ['echo before\n', 1]);
    assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded');
    assert.equal(readFileSync(script, 'utf8'), 'echo tidy\n');

    // The last run first, also when the owner said yes to it.
    await undoes(d);
    assert.deepEqual([readFileSync(script, 'utf8'), text()], ['echo before\n', 'new\n']);
    await undoes(d, 2);
    assert.equal(text(), 'old\n');
    d.script.check();
  },
);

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

test('files.rename: forty scans in one move and one Undo, conflicting names stay put', async (t) => {
  const { folder } = plan(t);
  const pairs = Array.from({ length: 40 }, (_, n) => ({
    from: join(folder, `scan-${n}.pdf`),
    to: join(folder, `date-${n}.pdf`),
  }));
  for (const [i, pair] of pairs.entries()) writeFileSync(pair.from, String(i));
  const clash = pairs.slice(0, 2).map((pair) => ({ ...pair, to: join(folder, 'same.pdf') }));
  const d = await wholeDaemon(
    t,
    [
      calls('files_write', {
        op: 'move',
        pairs: clash.map((pair, i) => ({ ...pair, to: join(folder, 'new', i ? 'child' : '') })),
      }),
      says('A file cannot hold a file.'),
      calls('files_write', { op: 'move', pairs: clash }),
      says('Two files want the same name.'),
      calls('files_write', { op: 'move', pairs }),
      says('Done.'),
    ],
    { swap: onOneDisk },
  );
  await d.host.need('core-tools');
  await openFolder(d, folder);
  const thread = await d.thread();
  await d.ask(thread, 'Move these two into new.');
  assert.ok(!existsSync(join(folder, 'new')));
  await d.ask(thread, 'Rename the first two scans.');
  assert.ok(pairs.every((pair) => existsSync(pair.from)));
  assert.ok(!existsSync(join(folder, 'same.pdf')));
  assert.equal(await d.ask(thread, 'Rename the scans by date.'), 'succeeded');
  assert.deepEqual(approvals(d), []);
  for (const [i, pair] of pairs.entries()) assert.equal(readFileSync(pair.to, 'utf8'), String(i));
  assert.equal(notices(d, 'files_changed').length, 1);
  await undoes(d);
  for (const [i, pair] of pairs.entries()) assert.equal(readFileSync(pair.from, 'utf8'), String(i));
});

test('folder mentions need the signed space, the same file version and a current grant', async (t) => {
  const { folder, path } = plan(t);
  const d = await wholeDaemon(t, [], { swap: onOneDisk });
  await d.host.need('core-tools');
  await openFolder(d, folder);
  const other = join(folder, 'other.txt');
  writeFileSync(other, 'two');
  linkSync(other, join(folder, 'twin'));
  writeFileSync(join(folder, 'private.pem'), 'unavailable');
  symlinkSync(path, join(folder, 'alias'));
  const list = async (space: string) =>
    (await d.phone.call('GET', '/folders?space=' + space))['files'] as JsonObject[];
  assert.deepEqual(await list('work'), []);
  const names = await list('personal');
  assert.deepEqual(
    names.map((n) => n['file']),
    ['plan.md'],
  );
  const id = names[0]?.['folderId'];
  assert.ok(typeof id === 'string' && typeof names[0]?.['version'] === 'string');
  const q = '/folders?space=personal&folderId=' + id + '&version=' + names[0]['version'] + '&file=';
  const get = () => d.phone.call('GET', q + 'plan.md');
  assert.equal((await get())['chunk'], Buffer.from('old\n').toString('base64'));
  await assert.rejects(d.phone.call('GET', q + 'alias'));
  writeFileSync(path, 'new bytes');
  await assert.rejects(get());
  await d.phone.change('POST', '/folders/' + id + '/close', {});
  assert.deepEqual(await list('personal'), []);
});

test('folder choice and signature both count, including for edits and Undo', async (t) => {
  const { folder, path, change, text } = plan(t);
  const { hostOfFiles, oneDisk } = await import('../support/mac-disk.ts');
  const { coreToolsModule } = await import('../../src/tools/core-tools.ts');
  const folderId = 'fld_0123456789ABCDEFGHJKMNPQRS';
  let live = true;
  let writesMade = 0;
  const helper = hostOfFiles({
    'files.list': ({ place }) =>
      place
        ? { entries: [{ path: 'plan.md', size: 4, modifiedAt: 1, kind: 'file' }] }
        : { folders: live ? [{ path: folder, folderId, access: 'write' }] : [] },
    'files.stat': () => ({ kind: 'file', size: 4, modifiedAt: 1, mode: 0o600 }),
    'files.read': ({ place }) => {
      assert.deepEqual(place, { folderId, relPath: 'plan.md' });
      const data = readFileSync(path);
      return { data: data.toString('base64'), size: data.length, sha256: sha256(data) };
    },
    'files.write': ({ place, data, expectedSha256 }) => {
      assert.deepEqual(place, { folderId, relPath: 'plan.md' });
      assert.equal(expectedSha256, sha256(readFileSync(path)));
      writeFileSync(path, Buffer.from(data, 'base64'));
      writesMade++;
      return { created: false, sha256: sha256(readFileSync(path)) };
    },
  });
  const d = await wholeDaemon(t, [writes(change), says('Done.')], {
    swap: (m, root) =>
      m.name === 'core-tools'
        ? coreToolsModule({ folder: root, volumes: oneDisk(), helper, toTrash: trashIn(root) })
        : m,
  });
  await d.host.need('core-tools');
  const list = async () => (await d.phone.call('GET', '/folders?space=personal'))['files'] as JsonObject[];
  assert.deepEqual(await list(), []);
  await openFolder(d, folder);
  const [choice] = await list();
  assert.ok(typeof choice?.['folderId'] === 'string' && typeof choice['version'] === 'string');
  const q =
    '/folders?space=personal&folderId=' +
    choice['folderId'] +
    '&version=' +
    choice['version'] +
    '&file=plan.md';
  assert.equal((await d.phone.call('GET', q))['chunk'], Buffer.from('old\n').toString('base64'));
  const files = d.host.port('fileParts');
  const { folderFile } = await import('../../src/documents/files.ts');
  const { readAt } = await import('../../src/tools/files/host-folder.ts');
  await assert.rejects(
    readAt({ real: path, zone: 'folder_write', hostChoice: folderId, relPath: 'plan.md' }, undefined),
    /Host/,
  );
  const doc = await folderFile(files, 'personal', { folderId: choice['folderId'], relPath: 'plan.md' });
  assert.ok(doc);
  assert.equal(await d.ask(await d.thread(), 'Bring my plan up to date.'), 'succeeded');
  assert.equal(text(), 'new\n');
  await undoes(d);
  assert.equal(text(), 'old\n');
  assert.equal(writesMade, 2);
  live = false;
  await assert.rejects(doc.copy(join(folder, 'withdrawn.txt')));
  assert.ok(!existsSync(join(folder, 'withdrawn.txt')));
  await assert.rejects(d.phone.call('GET', q));
  assert.deepEqual(await list(), []);
});

test('files.rename: a stopped batch reports the moved, failed and untried names and can be undone', async (t) => {
  const { folder } = plan(t);
  const { hostOfFiles, oneDisk } = await import('../support/mac-disk.ts');
  const { coreToolsModule } = await import('../../src/tools/core-tools.ts');
  const folderId = 'fld_0123456789ABCDEFGHJKMNPQRS';
  const pairs = ['one', 'two', 'three'].map((name) => ({
    from: join(folder, name + '.pdf'),
    to: join(folder, name + '-new.pdf'),
  }));
  for (const pair of pairs) writeFileSync(pair.from, 'scan');
  const tried: string[] = [];
  const helper = hostOfFiles({
    'files.list': () => ({ folders: [{ path: folder, folderId, access: 'write' }] }),
    'files.stat': () => ({ kind: 'file', size: 4, modifiedAt: 1, mode: 0o600 }),
    'files.move': ({ from, to }) => {
      tried.push(from.relPath);
      if (from.relPath === 'two.pdf') throw new Error('The disk is full.');
      renameSync(join(folder, from.relPath), join(folder, to.relPath));
      return { ok: true };
    },
  });
  const d = await wholeDaemon(t, [calls('files_write', { op: 'move', pairs }), says('One scan moved.')], {
    swap: (m, root) =>
      m.name === 'core-tools'
        ? coreToolsModule({ folder: root, volumes: oneDisk(), helper, toTrash: trashIn(root) })
        : m,
  });
  await d.host.need('core-tools');
  await openFolder(d, folder);
  assert.equal(await d.ask(await d.thread(), 'Rename these scans.'), 'succeeded');
  assert.deepEqual(tried, ['one.pdf', 'two.pdf']);
  assert.deepEqual(
    pairs.map((p) => existsSync(p.from)),
    [false, true, true],
  );
  const [result] = d.rows(`SELECT receipt ->> '$.ref.moved[0].from' AS moved,
    receipt ->> '$.ref.failed[0].from' AS failed, receipt ->> '$.ref.failed[1].why' AS untried
    FROM actions WHERE tool='files_write' AND operation='move'`);
  assert.equal(result?.['moved'], pairs[0]?.from);
  assert.equal(result?.['failed'], pairs[1]?.from);
  assert.equal(result?.['untried'], 'Not tried');
  const { recoverMoves } = await import('../../src/tools/files/move-pairs.ts');
  const { readAction } = await import('../../src/engine/rows.ts');
  const action = d.store.readTx((r) =>
    readAction(r, String(r.prepare("SELECT id FROM actions WHERE tool='files_write'").get()?.['id'])),
  );
  const recovered = await recoverMoves(
    d.host.port('fileParts'),
    action,
    action.target['pairs'] as JsonObject[],
  );
  assert.ok(typeof recovered === 'object' && recovered.state === 'applied');
  assert.deepEqual(recovered.ref?.['moved'], pairs.slice(0, 1));
  assert.deepEqual(recovered.ref?.['untouched'], pairs.slice(1));
  // The second name was created just before Undo was interrupted.
  const done = pairs[0] ?? assert.fail('missing first scan');
  linkSync(done.to, done.from);
  await undoes(d);
  for (const pair of pairs) {
    assert.equal(readFileSync(pair.from, 'utf8'), 'scan');
    assert.ok(!existsSync(pair.to));
  }
});

test('files.host: the Host alone can see and attach this choice when the audience lookup fails', async (t) => {
  const folder = join(ownerRoot(t), 'only-on-host');
  const folderId = 'fld_0123456789ABCDEFGHJKMNPQRS';
  const { hostOfFiles, oneDisk } = await import('../support/mac-disk.ts');
  const { coreToolsModule } = await import('../../src/tools/core-tools.ts');
  const bytes = Buffer.from('Host');
  let stored = bytes;
  const path = join(folder, 'plan.md');
  let available = true;
  const helper = hostOfFiles({
    'system.file_place': () => {
      throw new Error('No answer about sharing');
    },
    'files.list': ({ place }) => {
      if (!available) throw new Error('Offline');
      return place
        ? { entries: [{ path: 'plan.md', size: 4, modifiedAt: 5, kind: 'file' }] }
        : { folders: [{ path: folder, folderId, access: 'write' }] };
    },
    'files.stat': () => ({ kind: 'file', size: 4, modifiedAt: 5, mode: 0o600 }),
    'files.read': () => ({ size: 4, data: stored.toString('base64'), sha256: sha256(stored) }),
    'files.write': ({ data, expectedSha256 }) => {
      assert.equal(expectedSha256, sha256(stored));
      stored = Buffer.from(data, 'base64');
      return { created: false, sha256: sha256(stored) };
    },
  });
  const d = await wholeDaemon(
    t,
    [
      calls('files', { op: 'read', path }),
      calls('send_card', { op: 'file', path }),
      calls('files_write', { op: 'move', from: path, to: 'local.md' }),
      calls('files', { op: 'read', path: 'local.md' }),
      says('I read it.'),
      writes({ path, content: 'Next', expectedSha256: sha256(bytes) }),
      says('Done.'),
    ],
    {
      swap: (m, root) =>
        m.name === 'core-tools'
          ? coreToolsModule({ folder: root, helper, toTrash: trashIn(root), volumes: oneDisk() })
          : m,
    },
  );
  await d.host.need('core-tools');
  await openFolder(d, folder, {}, folderId);
  const folders = d.host.port('folders');
  const [one] = folders.list('personal');
  assert.ok(one?.hostChoice === folderId);
  const page = await d.phone.call('GET', '/folders?space=personal');
  assert.equal((page['files'] as JsonObject[])[0]?.['file'], 'plan.md');
  const url = '/folders?space=personal&folderId=' + one.id + '&file=plan.md&version=';
  await assert.rejects(d.phone.call('GET', url + '4-6'));
  const chunk = await d.phone.call('GET', url + '4-5');
  assert.equal(chunk['chunk'], bytes.toString('base64'));
  assert.equal(chunk['sha256'], sha256(bytes));
  const files = d.host.port('fileParts');
  const { folderFile } = await import('../../src/documents/files.ts');
  const ref = { folderId: one.id, relPath: 'plan.md' };
  const doc = await folderFile(files, 'personal', ref);
  assert.ok(doc);
  const dest = join(ownerRoot(t), 'preview.md');
  assert.equal((await doc.copy(dest)).tag, sha256(bytes));
  const threadId = await d.thread();
  await d.ask(threadId, 'Read my plan.');
  const { textOf } = await import('../support/loop-lab.ts');
  assert.match(textOf(d.script.seen[1]), /Host/);
  assert.match(textOf(d.script.seen[2]), new RegExp(sha256(bytes)));
  assert.match(textOf(d.script.seen[4]), /Host/);
  const runId = String(d.rows('SELECT id FROM runs LIMIT 1')[0]?.['id']);
  const { asked, asker } = await import('../support/find-lab.ts');
  const { folderSources } = await import('../../src/find/folder-source.ts');
  const { inFolders } = await import('../../src/tools/schedule/watched-places.ts');
  const job = { ...asker, runId, threadId };
  const [source] = folderSources(
    {
      clock: d.host.clock,
      files: () => files,
      helper: () => helper,
      flagsOf: () => Promise.reject(new Error('Only Host can inspect this folder.')),
      blobs: () => d.host.port('blobs'),
      saying: () => Promise.resolve([]),
    },
    job,
  );
  assert.ok(source);
  const signal = new AbortController().signal;
  const found = await source.search(asked(['plan']), { signal, limit: 10 });
  assert.equal(found.hits[0]?.ref, 'plan.md');
  const expected = await source.check('plan.md', signal);
  assert.ok(typeof expected === 'object');
  assert.equal((await source.fetch('plan.md', { expected, maxBytes: 100, signal })).blob, sha256(bytes));
  assert.deepEqual(inFolders(files, { kind: 'file', path: path as never }, job), { kind: 'file', path: ref });
  const state = await d.ask(threadId, 'Change the plan.');
  if (state === 'needs_owner') await d.settled(await d.approve(), 'needs_owner');
  assert.equal(stored.toString(), 'Next');
  await undoes(d);
  assert.equal(stored.toString(), 'Host');
  assert.ok(!existsSync(folder));
  available = false;
  await folders.refresh?.();
  assert.ok(folders.isAway(one.id));
  assert.deepEqual(folders.list('personal'), []);
  available = true;
  await folders.refresh?.();
  assert.deepEqual(folders.list('personal'), [one]);
});

test('files.rename: recovery counts deliveries from the workspace journalled as made', async (t) => {
  const { folder } = plan(t);
  const pairs = ['one', 'two'].map((name) => ({ from: name + '.txt', to: join(folder, name + '.txt') }));
  const d = await wholeDaemon(
    t,
    [
      writes({ path: 'one.txt', content: 'first' }),
      writes({ path: 'two.txt', content: 'second' }),
      calls('files_write', { op: 'move', pairs }),
      says('Done.'),
    ],
    { swap: onOneDisk },
  );
  await d.host.need('core-tools');
  await openFolder(d, folder);
  const state = await d.ask(await d.thread(), 'Make two documents in the workspace and move both to Papers.');
  if (state === 'needs_owner') await d.settled(await d.approve(), 'needs_owner');
  const { readAction } = await import('../../src/engine/rows.ts');
  const { recoverMoves } = await import('../../src/tools/files/move-pairs.ts');
  const action = d.store.readTx((r) =>
    readAction(r, String(r.prepare("SELECT id FROM actions WHERE operation='move'").get()?.['id'])),
  );
  const [first, second] = action.target['pairs'] as JsonObject[];
  assert.ok(first && second);
  assert.equal(readFileSync(textAt(first, 'to'), 'utf8'), 'first');
  assert.equal(d.rows("SELECT kind FROM kept_files WHERE kind='made'").length, 2);
  const recovered = await recoverMoves(d.host.port('fileParts'), action, [first, second]);
  assert.ok(typeof recovered === 'object' && recovered.state === 'applied');
  assert.deepEqual(
    recovered.ref?.['moved'],
    [first, second].map(({ from, to }) => ({ from, to })),
  );
});

test('files.rename: Undo leaves replacements and edits under the new capitals', async (t) => {
  const { folder } = plan(t);
  const pairs = ['first', 'second'].map((name) => ({
    from: join(folder, name + '.pdf'),
    to: join(folder, name.toUpperCase() + '.pdf'),
  }));
  for (const pair of pairs) writeFileSync(pair.from, 'scan');
  const d = await wholeDaemon(t, [calls('files_write', { op: 'move', pairs }), says('Done.')], {
    swap: onOneDisk,
  });
  await d.host.need('core-tools');
  await openFolder(d, folder);
  const state = await d.ask(await d.thread(), 'Rename the scans.');
  if (state === 'needs_owner') await d.settled(await d.approve(), 'needs_owner');
  const other = join(folder, 'replacement');
  writeFileSync(other, 'scan');
  renameSync(other, join(folder, 'FIRST.pdf'));
  writeFileSync(join(folder, 'SECOND.pdf'), 'edit');
  await undoes(d);
  assert.ok(readdirSync(folder).includes('FIRST.pdf'));
  assert.ok(readdirSync(folder).includes('SECOND.pdf'));
  assert.equal(readFileSync(join(folder, 'SECOND.pdf'), 'utf8'), 'edit');
});

test('files.rename: change capitals and deliver between two chosen disks, then undo both', async (t) => {
  const { folder } = plan(t);
  const other = join(ownerRoot(t), 'second');
  mkdirSync(other);
  const { hostOfFiles, oneDisk } = await import('../support/mac-disk.ts');
  const { coreToolsModule } = await import('../../src/tools/core-tools.ts');
  const choices = [folder, other].map((path, i) => ({
    path,
    folderId: 'fld_0123456789ABCDEFGHJKMNPQR' + String(i),
    access: 'write' as const,
  }));
  const pairs = [
    { from: join(folder, 'lower.pdf'), to: join(folder, 'LOWER.pdf') },
    { from: join(folder, 'other.pdf'), to: join(other, 'other.pdf') },
  ];
  for (const pair of pairs) writeFileSync(pair.from, 'scan');
  const helper = hostOfFiles({
    'files.list': () => ({ folders: choices }),
    'files.stat': () => ({ kind: 'file', size: 4, modifiedAt: 1, mode: 0o600 }),
    'files.move': ({ from, to }) => {
      assert.equal(from.folderId, to.folderId, 'a rename cannot cross volumes');
      renameSync(join(folder, from.relPath), join(folder, to.relPath));
      return { ok: true };
    },
  });
  const volumes = {
    ...oneDisk(),
    deviceOf: (name: string) => Promise.resolve(name.startsWith(other) ? 2 : 1),
  };
  const d = await wholeDaemon(t, [calls('files_write', { op: 'move', pairs }), says('Done.')], {
    swap: (m, root) =>
      m.name === 'core-tools'
        ? coreToolsModule({ folder: root, helper, toTrash: trashIn(root), volumes })
        : m,
  });
  await d.host.need('core-tools');
  await openFolder(d, folder);
  await openFolder(d, other);
  const state = await d.ask(await d.thread(), 'Rename these scans and move the other one.');
  if (state === 'needs_owner') await d.settled(await d.approve(), 'needs_owner');
  assert.ok(readdirSync(folder).includes('LOWER.pdf'));
  assert.equal(readFileSync(join(other, 'other.pdf'), 'utf8'), 'scan');
  await undoes(d);
  for (const pair of pairs) assert.equal(readFileSync(pair.from, 'utf8'), 'scan');
});

test(
  'files.rename: two kills, first in the batch and then in its Undo, leave one exact account',
  { timeout: 130_000 },
  async (t) => {
    const { folder } = plan(t);
    const pairs = ['a', 'b', 'c'].map((name) => ({
      from: join(folder, name + '.pdf'),
      to: join(folder, name + '-new.pdf'),
    }));
    for (const pair of pairs) writeFileSync(pair.from, pair.from);
    const d = await wholeDaemon(t, [calls('files_write', { op: 'move', pairs }), says('Two files moved.')]);
    await d.host.need('core-tools');
    await openFolder(d, folder);
    const thread = await d.thread();
    const { phone } = d;
    await phone.snapshot();
    const see = screen(phone);
    phone.drop();
    const first = await d.asProcess({ XINU_FAULT: 'move_after_name:2' });
    await phone.send(thread, 'Rename all three scans.');
    if (process.platform !== 'darwin') {
      await see.shows('the question', () => see.cards('approval').length === 1);
      await d.approve(see.cards('approval')[0]?.body as unknown as ApprovalCard).catch(() => undefined);
    }
    assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
    assert.deepEqual(
      pairs.map((p) => existsSync(p.to)),
      [true, true, false],
    );

    phone.drop();
    const second = await d.asProcess({ XINU_FAULT: 'move_after_name:1' });
    await see.shows('which scans moved', () => see.cards('notice', 'outcome_not_done').length > 0);
    const words = textAt(see.cards('notice', 'outcome_not_done')[0]?.body ?? {}, 'text');
    assert.match(words, /Moved \(2\)[\s\S]*a-new\.pdf[\s\S]*b-new\.pdf[\s\S]*Not moved \(1\)[\s\S]*c\.pdf/);
    await see.shows('one undo', () => see.cards('notice', 'files_changed').length === 1);
    await phone
      .answer(see.cards('notice', 'files_changed')[0]?.id ?? '', { action: 'undo' })
      .catch(() => undefined);
    assert.deepEqual(await second.ended, { code: null, signal: 'SIGKILL' });

    phone.drop();
    const third = await d.asProcess();
    await see.shows('the result of Undo', () => see.cards('notice', 'files_put_back').length === 1);
    for (const pair of pairs) {
      assert.equal(readFileSync(pair.from, 'utf8'), pair.from);
      assert.ok(!existsSync(pair.to));
    }
    await third.helper.call('daemon.shutdown', {});
    await third.ended;
    const [receipt] = d.rows(
      "SELECT receipt ->> '$.ref.moved[1].to' AS last, receipt ->> '$.ref.untouched[0].from' AS left_at FROM actions WHERE tool='files_write'",
    );
    assert.equal(receipt?.['last'], pairs[1]?.to);
    assert.equal(receipt?.['left_at'], pairs[2]?.from);
  },
);
