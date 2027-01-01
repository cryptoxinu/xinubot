import assert from 'node:assert/strict';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AttachmentBlock, LibraryFilesPage } from '@xinu/proto';
import { noteLetGo } from '../../src/backup/known.ts';
import type { Tx } from '../../src/store/index.ts';
import type { FakeGateway } from '../support/fake-gateway.ts';
import { paired } from '../support/paired.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const page = async (d: ScriptedDevice, query: string): Promise<LibraryFilesPage> =>
  (await d.call('GET', `/library/files?${query}`)) as unknown as LibraryFilesPage;

function file(g: FakeGateway, tx: Tx, name: string): AttachmentBlock {
  const about = { mediaType: 'text/plain', origin: 'agent', labels: NO_LABELS } as const;
  const { sha256, size } = g.host.port('blobs').putIn(tx, Buffer.from(name), about);
  return { type: 'attachment', name, blob: sha256, mediaType: about.mediaType, size };
}

function show(tx: Tx, threadId: string, { blob, name, lost }: AttachmentBlock): void {
  const body = { blob, name, ...(lost === true ? { lost } : {}) };
  tx.putCard({ threadId, kind: 'file', body, labels: NO_LABELS, createdBy: 'bot' });
}

test('library: both kinds of file are scoped before search and only the private device sees its own', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const threadId = g.thread();
  const other = g.thread();
  const home = g.thread({ space: 'personal' });
  const hidden = g.thread({ privateTo: phone.id });
  const { shared, secret } = g.host.store.tx((tx) => {
    tx.prepare("UPDATE threads SET bot = 'ada' WHERE id = ?").run([other]);
    const shared = file(g, tx, 'Rates_10%.txt');
    const secret = file(g, tx, 'Private.txt');
    tx.putMessage({ threadId, role: 'bot', source: 'bot', origin: 'agent', blocks: [shared] });
    tx.putMessage({ threadId: hidden, role: 'bot', source: 'bot', origin: 'agent', blocks: [secret] });
    show(tx, hidden, { ...shared, name: 'Private copy.txt' });
    show(tx, other, file(g, tx, 'Rates-100.txt'));
    show(tx, home, file(g, tx, 'Rates_10%.csv'));
    return { shared, secret };
  });
  const names = async (d: ScriptedDevice, query: string): Promise<string[]> =>
    (await page(d, query)).files.map((f) => f.name).sort();
  assert.deepEqual(await names(mac, 'bot=primary'), ['Rates_10%.csv', shared.name]);
  assert.deepEqual(await names(mac, 'space=work'), ['Rates-100.txt', shared.name]);
  assert.deepEqual(await names(phone, 'space=work&q=private'), ['Private copy.txt', secret.name]);
  assert.deepEqual(await names(mac, 'space=work&q=private'), []);
  assert.deepEqual(await names(mac, 'space=personal&bot=ada'), []);
  const { blob, name, mediaType, size } = shared;
  assert.deepEqual(await page(mac, 'space=work&q=rATES_10%25'), {
    files: [
      { blob, name, mediaType, size, threadId, bot: 'primary', space: 'work', createdAt: g.clock.now() },
    ],
  });
  assert.equal((await mac.raw('GET', `/blobs/${secret.blob}`)).status, 404);
  assert.equal((await phone.raw('GET', `/blobs/${secret.blob}`)).status, 200);
  assert.equal((await mac.raw('GET', `/blobs/${shared.blob}`)).status, 200);
  await assert.rejects(page(mac, 'q=rates'), { code: 'invalid_argument' });
  await assert.rejects(page(mac, 'space=work&after=oops'), { code: 'invalid_argument' });
});

test('library: only the displayed name can match, and its newest visible copy wins', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const threadId = g.thread();
  const later = g.thread();
  const hidden = g.thread({ privateTo: phone.id });
  const report = g.host.store.tx((tx) => {
    const report = file(g, tx, 'old/Résumé_10%.pdf');
    tx.putMessage({ threadId, role: 'bot', source: 'bot', origin: 'agent', blocks: [report] });
    show(tx, threadId, { ...report, name: 'old\\RésuméX100.pdf' });
    show(tx, threadId, file(g, tx, 'old:.hidden'));
    show(tx, threadId, { ...report, name: '' });
    show(tx, threadId, { ...report, name: '/:\\' });
    show(tx, threadId, { ...report, name: 'old\0notes.txt/' });
    return report;
  });
  await g.clock.advance(1);
  g.host.store.tx((tx) => show(tx, later, { ...report, name: 'Résumé_10%.pdf' }));
  await g.clock.advance(1);
  g.host.store.tx((tx) => show(tx, hidden, { ...report, name: 'private/Résumé_10%.pdf' }));
  const search = async (q: string) => (await page(mac, 'space=work&q=' + encodeURIComponent(q))).files;
  assert.deepEqual((await search('')).map((f) => f.name).sort(), [
    'File',
    'File',
    'RésuméX100.pdf',
    'Résumé_10%.pdf',
    'notes.txt',
  ]);
  assert.deepEqual(
    (await search('RE\u0301SUMÉ_10%')).map((f) => f.threadId),
    [later],
  );
  assert.deepEqual(
    (await search('file')).map((f) => f.name),
    ['File', 'File'],
  );
  assert.deepEqual(await search('old'), []);
  assert.deepEqual(await search('hidden'), []);
});

test('library: a lost digest hides unmarked references until backup confirms recovery', async (t) => {
  const { g, phone } = await paired(t);
  const threadId = g.thread();
  const lost = g.host.store.tx((tx) => {
    const attachment = file(g, tx, 'letter.txt');
    tx.putMessage({ threadId, role: 'bot', source: 'bot', origin: 'agent', blocks: [attachment] });
    show(tx, threadId, { ...attachment, name: 'copy.txt' });
    show(tx, threadId, file(g, tx, 'safe.txt'));
    return attachment;
  });
  unlinkSync(join(g.dir.blobs, lost.blob));
  g.host.store.tx((tx) => noteLetGo(tx, [lost.blob], g.clock.now()));
  const names = async () => (await page(phone, 'bot=primary')).files.map((f) => f.name).sort();
  assert.deepEqual(await names(), ['safe.txt']);
  g.host.store.tx((tx) => file(g, tx, lost.name));
  g.host.store.tx((tx) => noteLetGo(tx, [], g.clock.now()));
  assert.deepEqual(await names(), ['copy.txt', 'letter.txt', 'safe.txt']);
  const download = await phone.raw('GET', '/blobs/' + lost.blob);
  assert.equal(download.status, 200);
  assert.equal(download.bytes.toString(), lost.name);
});

test('library: the owner finds a file of theirs that came with words for a model which never answered', async (t) => {
  const { g, phone } = await paired(t);
  const threadId = g.thread();
  g.host.store.tx((tx) => {
    const attachment = { ...file(g, tx, 'letter.txt'), inputKind: 'attached' as const };
    const { messageId, runId } = tx.acceptOwnerMessage({
      ...{ deviceId: phone.id, clientOpId: 'op_of_the_letter', threadId },
      blocks: [{ type: 'text', text: 'Use opus for this.', inputKind: 'typed' }, attachment],
    });
    tx.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([runId, messageId]);
    const named = JSON.stringify([messageId]);
    tx.prepare("UPDATE runs SET state = 'failed', named = ? WHERE id = ?").run([named, runId]);
  });
  assert.deepEqual(
    (await page(phone, 'bot=primary&q=letter')).files.map((f) => f.name),
    ['letter.txt'],
  );
});

test('library: an attachment forgotten by the owner is no longer searchable', async (t) => {
  const { g, phone } = await paired(t);
  const threadId = g.thread();
  const id = 'msg_00000000000000000000000001';
  g.host.store.tx((tx) => {
    const attachment = file(g, tx, 'letter.txt');
    tx.putMessage({ id, threadId, role: 'bot', source: 'bot', origin: 'agent', blocks: [attachment] });
  });
  const query = 'bot=primary&q=letter';
  assert.equal((await page(phone, query)).files.length, 1);
  g.host.store.tx((tx) => {
    tx.prepare(
      `INSERT INTO tombstones (id, kind, match, reason, mode, created_at)
       VALUES (?, 'item', ?, '', 'suppress', ?)`,
    ).run(['tmb_00000000000000000000000001', JSON.stringify({ refs: [id] }), g.clock.now()]);
  });
  assert.deepEqual(await page(phone, query), { files: [] });
});

test('library: lost files disappear and the newest visible copy wins for each name and digest', async (t) => {
  const { g, phone } = await paired(t);
  const threadId = g.thread();
  const later = g.thread();
  const shared = g.host.store.tx((tx) => {
    const good = file(g, tx, 'one.txt');
    const lost = file(g, tx, 'lost.txt');
    const id = 'msg_00000000000000000000000001';
    tx.putMessage({ id, threadId, role: 'bot', source: 'bot', origin: 'agent', blocks: [lost, good] });
    tx.rewriteMessage(id, [{ ...lost, lost: true }, good]);
    show(tx, threadId, { ...lost, name: 'also lost.txt', lost: true });
    show(tx, threadId, { ...good, name: 'two.txt' });
    show(tx, threadId, { ...file(g, tx, 'different'), name: good.name });
    return good;
  });
  await g.clock.advance(1);
  g.host.store.tx((tx) => show(tx, later, shared));
  const { files } = await page(phone, 'bot=primary&space=work');
  assert.equal(files[0]?.threadId, later);
  assert.deepEqual(files.map((f) => f.name).sort(), ['one.txt', 'one.txt', 'two.txt']);
  assert.equal(files.filter((f) => f.blob === shared.blob).length, 2);
});

test('library: equal times and repeated names across the page boundary neither skip nor repeat a file', async (t) => {
  const { g, phone } = await paired(t);
  const threadId = g.thread();
  const expected = g.host.store.tx((tx) => {
    const same = file(g, tx, 'original');
    const blocks = Array.from({ length: 53 }, (_, i) => ({ ...same, name: `letter-${i}.txt` }));
    tx.putMessage({ threadId, role: 'bot', source: 'bot', origin: 'agent', blocks });
    for (const block of blocks) show(tx, threadId, { ...block, name: 'old/' + block.name });
    show(tx, threadId, same);
    return blocks.map((f) => f.name).sort();
  });
  const query = 'space=work&q=letter';
  const first = await page(phone, query);
  assert.equal(first.files.length, 50);
  assert.ok(first.next);
  await g.clock.advance(1);
  g.host.store.tx((tx) => show(tx, threadId, file(g, tx, 'letter-new.txt')));
  const last = await page(phone, `${query}&after=${encodeURIComponent(first.next)}`);
  assert.equal(last.next, undefined);
  assert.deepEqual([...first.files, ...last.files].map((f) => f.name).sort(), expected);
});
