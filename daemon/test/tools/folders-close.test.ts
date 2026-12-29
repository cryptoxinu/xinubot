import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Json, JsonObject, MandateChangeAnswer, MandateOffer } from '@xinu/proto';
import { sha256 } from '../../src/tools/files/hash.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { type CoreTools, coreTools, said, words } from '../support/core-tools.ts';
import { until } from '../support/model-lab.ts';
import { signSheet } from '../support/mandates.ts';
import { stage } from '../support/policy-changes.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';

// The owner takes a folder back: at once, for whatever is at work in it, and for good until they sign again.

const close = (x: CoreTools, id: string): Promise<JsonObject> =>
  x.p.route('POST /folders/{id}/close', { params: { id }, body: { clientOpId: 'op' } });
const listed = async (x: CoreTools): Promise<unknown[]> =>
  ((await x.p.route('GET /policy'))['folders'] as JsonObject[]).map((f) => f['folderId']);
const rowsOf = (x: CoreTools, id: string): JsonObject[] =>
  x.p
    .auditRows('policy')
    .map((r) => r.body)
    .filter((b) => b['folderId'] === id);

test('folders.taken_back: the next look into it asks, a repeat changes nothing, and the log says who did it', async (t) => {
  const x = await coreTools(t);
  const plan = x.put('papers/plan.txt', 'the plan\n');
  const id = await x.addFolder(join(x.owner, 'papers'), 'write');
  const w = await x.p.atWork();
  const read = () => x.call(w, 'files', { op: 'read', path: plan });
  assert.match(words(await read()), /the plan/);

  assert.deepEqual(await close(x, id), { folderId: id });
  assert.deepEqual(await listed(x), []);
  const change = { op: 'write', path: plan, content: 'x', expectedSha256: sha256(readFileSync(plan)) };
  const asks = await x.call(await x.p.atWork(), 'files_write', change);
  assert.equal(asks.wait?.needs, 'approval', words(asks));
  assert.equal(readFileSync(plan, 'utf8'), 'the plan\n');
  assert.doesNotMatch(words(await read()), /the plan/);
  assert.deepEqual(await close(x, id), { folderId: id });
  assert.deepEqual(rowsOf(x, id).slice(1), [{ folderId: id, closed: true, deviceId: x.p.phone.deviceId }]);
  await assert.rejects(close(x, 'fld_none'), { code: 'not_found' });
});

test('folders.taken_back: a folder in an open one stays closed until it is signed again', async (t) => {
  const x = await coreTools(t);
  const file = x.put('papers/private/diary.txt', 'a secret\n');
  const [papers, inner] = [join(x.owner, 'papers'), join(x.owner, 'papers/private')];
  const outer = await x.addFolder(papers, 'write');
  const w = await x.p.atWork();
  const zone = (): string => x.p.port('pathGuard').resolve(file, w.run.id).zone;
  const isClosed = (): void => {
    assert.throws(zone, { code: 'policy_blocked' });
    assert.ok(
      x.p
        .port('folders')
        .layers('work')
        .some((l) => l.path === inner && l.folder === null),
    );
  };
  // One for another space, and one that was open to read only: without it the outer one would decide.
  for (const o of [{ space: 'home' }, { space: 'work' }]) {
    const id = await x.addFolder(inner, 'read', o);
    const held = x.p.port('folders').hold('work', [outer]);
    await close(x, id);
    isClosed();
    assert.equal(held.signal.aborted, o.space === 'work');
    held.release();
  }
  assert.equal(x.p.port('pathGuard').resolve(x.put('papers/a.txt', 'a'), w.run.id).zone, 'folder_write');
  await x.addFolder(inner, 'read');
  assert.equal(zone(), 'folder_read');
});

test('folders.taken_back: files on their way out of a folder stop where they are', async (t) => {
  const x = await coreTools(t);
  const paths = ['a', 'b', 'c'].map((name) => x.put(`papers/${name}.txt`, name));
  const id = await x.addFolder(join(x.owner, 'papers'), 'write');
  const w = await x.p.atWork();
  let gone = 0;
  x.beforeTrash = async () => {
    if (++gone === 2) await close(x, id);
  };
  const c = await x.call(w, 'files_write', { op: 'trash', paths });
  const r = c.wait === undefined ? c : await x.answer(w, c);
  assert.deepEqual([gone, (said(r)['trashed'] as unknown[]).length], [2, 2], words(r));
  assert.deepEqual(
    paths.map((path) => existsSync(path)),
    [false, false, true],
  );
  assert.match(words(r), /not open to you any more/);
});

test('folders.held: whoever has a folder loses it, by whatever way it is closed', async (t) => {
  const x = await coreTools(t);
  const [one, two] = [x.put('one/a.txt', 'a'), x.put('two/b.txt', 'b')].map((f) => join(f, '..'));
  assert.ok(one !== undefined && two !== undefined);
  const [first, second] = [await x.addFolder(one), await x.addFolder(two)];
  const folders = x.p.port('folders');
  const both = folders.hold('work', [first, second, first]);
  const other = folders.hold('work', [second]);
  const gone = folders.hold('work', [first]);
  gone.release();
  await close(x, first);
  assert.deepEqual(
    [both, other, gone].map((h) => h.signal.aborted),
    [true, false, false],
  );
  assert.throws(() => folders.hold('work', [first]), { code: 'not_found' });
  assert.throws(() => folders.hold('home', [second]), { code: 'not_found' });
  assert.equal(folders.hold('work', []).signal.aborted, false);

  // A part of it that is for another space only is closed to whoever has the whole.
  x.put('two/inner/c.txt', 'c');
  await x.addFolder(join(two, 'inner'), 'read', { space: 'home' });
  folders.changed();
  assert.equal(other.signal.aborted, true);
});

test('folders.held: the end of the device that signed ends it as well', async (t) => {
  const x = await coreTools(t);
  const mac = x.p.device('The Mac');
  x.put('one/a.txt', 'a');
  const id = await x.addFolder(join(x.owner, 'one'), 'read', { by: mac });
  assert.equal(await x.p.f.host?.need('core-tools'), 'ready');
  const held = x.p.port('folders').hold('work', [id]);
  x.p.port('devices').dropApproval(mac.deviceId, mac.keyId, x.p.phone.deviceId);
  assert.equal(held.signal.aborted, true);
});

test('folders.changed_by_one_signature: a folder that is signed again has the new rule alone', async (t) => {
  const x = await coreTools(t);
  const plan = x.put('papers/plan.txt', 'the plan\n');
  const papers = join(x.owner, 'papers');
  const before = await x.addFolder(papers, 'read');
  const there = { kind: 'folder', path: papers, access: 'write', space: 'work', label: 'Papers' };
  assert.match((await stage(x.p, there)).diff, /to read and to write\nUntil now: to read$/);
  const held = x.p.port('folders').hold('work', [before]);
  const now = await x.addFolder(papers, 'write');
  assert.deepEqual(await listed(x), [now]);
  assert.equal(held.signal.aborted, true);
  assert.deepEqual(rowsOf(x, now)[0]?.['inPlaceOf'], [before]);
  const w = await x.p.atWork();
  assert.equal(x.p.port('pathGuard').resolve(plan, w.run.id).zone, 'folder_write');

  // For another space it is a choice of its own.
  await x.addFolder(papers, 'read', { space: 'home' });
  assert.equal((await listed(x)).length, 2);
});

test('folders.permission: one for a folder that was taken back says so, and is turned on again for the same place', async (t) => {
  const x = await coreTools(t);
  x.put('papers/plan.txt', 'the plan\n');
  const papers = join(x.owner, 'papers');
  const before = await x.addFolder(papers, 'write');
  let mandateId: string | undefined;
  /** Signs a sheet with a term for this folder, in the place of the terms `remove`. */
  const allow = async (folderId: string, ...remove: string[]): Promise<string> => {
    const draft = {
      ...{ bot: 'primary', space: 'work', remove },
      ...(mandateId === undefined ? { everyday: true } : { mandateId }),
      add: [{ tool: 'files_write', operation: 'write', subject: { kind: 'folder', folderId } }],
    };
    const offer = await x.p.route<MandateOffer>('POST /mandates/pending', {
      body: { clientOpId: `op-${folderId}`, draft },
    });
    assert.equal(offer.terms.length, 1, 'one for a closed folder does not stay on a sheet');
    const selections = [signSheet(x.p.phone, offer, { now: x.p.clock.now() })];
    const { mandates } = await x.p.route<{ mandates: MandateChangeAnswer[] }>('POST /mandates/confirm', {
      body: { clientOpId: `ok-${folderId}`, selections },
    });
    mandateId = mandates[0]?.mandateId;
    return offer.terms[0]?.grant.grantId ?? '';
  };
  const shown = async (): Promise<Json[]> =>
    ((await x.p.route('GET /policy'))['grants'] as JsonObject[]).map(({ id, counts, why, folder }) => ({
      ...{ id: id ?? null, counts: counts ?? null },
      ...(why !== undefined && { why }),
      ...(folder !== undefined && { folder }),
    }));
  const old = await allow(before);
  assert.deepEqual(await shown(), [{ id: old, counts: true }]);
  await close(x, before);
  const stopped = { id: old, counts: false, why: 'folder_closed' };
  assert.deepEqual(await shown(), [{ ...stopped, folder: { label: 'Papers' } }]);
  // To read alone it would give less than was allowed there.
  await x.addFolder(papers, 'read');
  assert.deepEqual(await shown(), [{ ...stopped, folder: { label: 'Papers' } }]);
  const now = await x.addFolder(papers, 'write');
  assert.deepEqual(await shown(), [{ ...stopped, folder: { label: 'Papers', now } }]);
  const newer = await allow(now, old);
  assert.deepEqual(await shown(), [{ id: newer, counts: true }], 'the old one is over');
});

test('folders.taken_back: a command that reads there is stopped at once', ON_MAC, async (t) => {
  const x = await coreTools(t);
  x.put('papers/plan.txt', 'the plan\n');
  const papers = join(x.owner, 'papers');
  const [id, other] = [await x.addFolder(papers), await x.addFolder(x.trash)];
  const w = await x.p.atWork();
  const run = (command: string, folders: string[]) => x.call(w, 'shell', { op: 'run', command, folders });
  const began = Date.now();
  let isOver = false;
  const reads = run(`cat '${papers}/plan.txt' > on; sleep 60`, [id]).finally(() => (isOver = true));
  await until('it reads', () => existsSync(x.ws(w, 'on')));
  // Of another folder it needs to know nothing.
  await close(x, other);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(isOver, false);
  await close(x, id);
  const stopped = await reads;
  assert.ok(Date.now() - began < 40_000);
  assert.equal(said(stopped)['status'], 'cancelled');
  assert.match(textAt(said(stopped), 'hint'), /not open to you any more/);
  assert.equal(x.p.run(w.run.id).state, 'running');
});
