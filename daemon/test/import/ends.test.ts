import assert from 'node:assert/strict';
import { chmodSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ImportList, JsonObject } from '@xinu/proto';
import { purgeImports } from '../../src/bots/import/chats/purge.ts';
import { type ImportLab, ended, importStart, isKept, rowsOf } from '../support/import-lab.ts';
import { until } from '../support/model-lab.ts';
import { CHAT_FILES, JOBS, PROFILE_KEY, oldFolder, oldZip } from '../support/old-assistant.ts';
import { Refused } from '../support/scripted-client.ts';
import { tempRoot } from '../support/temp-store.ts';

const ROOM = Number.MAX_SAFE_INTEGER;
const DAY = 24 * 60 * 60 * 1000;
const conflict = (reason: string) => (e: unknown) =>
  e instanceof Refused && e.code === 'conflict' && JSON.stringify(e.answer.body).includes(`"${reason}"`);
/** So many jobs, each with words of its own. */
const jobs = (n: number): string =>
  JSON.stringify({
    version: 1,
    jobs: Array.from({ length: n }, (_, i) => ({
      ...{ ...JOBS[0], id: `berth-${i}`, name: `Berth ${i}` },
      payload: { kind: 'message', message: `Look at berth ${i}.` },
    })),
  });
const underWay = (x: ImportLab): string[] =>
  x.d.rows("SELECT id FROM imports WHERE state = 'reading'").map((r) => String(r['id']));
const chatsOf = async (x: ImportLab, id: string): Promise<ImportList['conversations']> =>
  (await x.list(id)).conversations;
const inputs = (x: ImportLab, id: string): number =>
  x.count('SELECT count(*) FROM imports WHERE id = ? AND source_blob IS NOT NULL', id);

/** Does something at the nth look at the disk, which is the last thing before a write. */
function atLook(what: (x: ImportLab) => void): { free: () => number; at: (n: number, x: ImportLab) => void } {
  let [left, lab] = [0, null as ImportLab | null];
  return {
    free: () => {
      if (lab !== null && --left === 0) what(lab);
      return ROOM;
    },
    at: (n, x) => void ([left, lab] = [n, x]),
  };
}
const purgesIt = (x: ImportLab): void => x.d.store.tx((tx) => purgeImports(tx, underWay(x)));

// -- A stop, a purge and a full disk

const PURGED: readonly [what: string, files: Record<string, string>, look: number, waiting: number][] = [
  ['a fact', { 'MEMORY.md': '- The gate sticks.\n' }, 1, 0],
  ['a note', { 'memory/2026-03-01.md': 'We chose the oak.\n' }, 1, 0],
  ['a routine', { 'cron/jobs.json': jobs(3) }, 2, 1],
];
for (const [what, files, look, waiting] of PURGED)
  test(`import.ends: a purge between the look at the disk and the write lets ${what} come in no more`, async (t) => {
    const { free, at } = atLook(purgesIt);
    const x = await importStart(t, { free });
    at(look, x);
    const { id, state } = await x.bring({ root: oldFolder(t, files) });
    await x.d.stop();
    assert.equal(state, 'failed');
    assert.equal(x.waiting().length, waiting);
    assert.equal(x.count('SELECT count(*) FROM import_items'), waiting);
    assert.equal(x.count("SELECT count(*) FROM imports WHERE id = ? AND report = '{}'", id), 1);
  });

test('import.ends: a full disk ends a schedule in its middle, and the jobs after it are named', async (t) => {
  let room = 5;
  const x = await importStart(t, { free: () => (room-- > 0 ? ROOM : 0) });
  const root = oldFolder(t, { 'cron/jobs.json': jobs(20) });
  const { id, state, report } = await x.bring({ root });
  assert.deepEqual([state, report.partial, report.files], ['ready', true, 1]);
  assert.deepEqual([report.totals.proposed, report.bySkip.not_reached], [5, 15]);
  assert.deepEqual(
    report.items.map((i) => i.part),
    Array.from({ length: 20 }, (_, n) => `job ${n + 1}`),
  );
  assert.equal((await x.list(id)).routines.length, 5);
  room = ROOM;
  const { report: rest } = await x.bring({ root });
  assert.deepEqual([rest.partial, rest.totals.unchanged, rest.totals.proposed], [false, 5, 15]);
});

test('import.ends: the owner’s stop holds within a schedule, also of the last file', async (t) => {
  const lab: { x?: ImportLab; stop?: Promise<unknown> } = {};
  const x = await importStart(t, {
    free: () => {
      if (lab.x !== undefined)
        lab.stop ??= lab.x.d.phone.change('POST', `/imports/${underWay(lab.x)[0] ?? ''}/stop`);
      return ROOM;
    },
  });
  lab.x = x;
  const { id, report } = await x.bring({ root: oldFolder(t, { 'cron/jobs.json': jobs(500) }) });
  await lab.stop;
  assert.equal(report.partial, true, 'it says that it is whole');
  assert.ok(report.totals.proposed < 500);
  assert.equal(report.totals.proposed + (report.bySkip.not_reached ?? 0), 500);
  assert.equal(x.waiting().length, report.totals.proposed);
  assert.equal((await x.list(id)).routines.length, report.totals.proposed);
});

// -- What an import has said before a stop of the program

const HALF = {
  'bots/harbour/SOUL.md': 'Name: Harbour\n\nReads the log.\n',
  'bots/harbour/AGENTS.md': 'Answer in two sentences.\n',
  'bots/harbour/MEMORY.md': '- The gate sticks.\n',
  'memory/2026-03-01.md': 'We chose the oak.\n',
  'cron/jobs.json': jobs(3),
};
/** An import that a stop of the program has cut off after the second of three jobs. */
async function halfRead(t: TestContext): Promise<{ x: ImportLab; root: string; files: string; id: string }> {
  const root = tempRoot(t);
  const cut = Promise.withResolvers<void>();
  const { free, at } = atLook((lab) => {
    void lab.d.host.port('importers').close().then(cut.resolve, cut.reject);
  });
  const x = await importStart(t, { root, isNew: true, free });
  const files = oldFolder(t, HALF);
  // The bot, its memory, the note, the file of jobs, and then the second one of these.
  at(5, x);
  const { importId } = await x.d.phone.change('POST', '/imports', {
    ...{ kind: 'folder', input: { root: files, space: 'work' } },
  });
  await cut.promise;
  assert.equal(x.waiting().length, 5);
  return { x, root, files, id: importId as string };
}
const SAID = [
  'bots/harbour/AGENTS.md |  | proposed | ',
  'bots/harbour/MEMORY.md | entry 1 | proposed | fact',
  'bots/harbour/SOUL.md |  | proposed | bot',
  'cron/jobs.json | job 1 | proposed | routine',
  'cron/jobs.json | job 2 | proposed | routine',
  'memory/2026-03-01.md |  | proposed | note',
];
/** Takes something away as the owner does, on the phone. */
async function purge(x: ImportLab, ref: string): Promise<void> {
  const done = "SELECT count(*) FROM memory_audit WHERE op = 'purge_done'";
  const before = x.count(done);
  const authority = x.d.phone.own({ kind: 'purge', refs: [ref] }) as unknown as JsonObject;
  await x.d.phone.change('POST', '/memory/purge', { refs: [ref], authority });
  await until('the purge', () => x.count(done) === before + 1);
}
async function isListed(y: ImportLab, id: string): Promise<void> {
  const { bots, known, routines } = await y.list(id);
  assert.deepEqual([bots.map((b) => b.slug), routines.length], [['harbour'], 2]);
  assert.deepEqual(
    known.map((k) => [k.kind, k.source, k.part, k.bot]),
    [
      ['fact', 'bots/harbour/MEMORY.md', 'entry 1', 'harbour'],
      ['note', 'memory/2026-03-01.md', undefined, undefined],
    ],
  );
}

test('import.ends: a stop after a new start says each thing once, with its file, its part and its bot', async (t) => {
  const { x, root, id } = await halfRead(t);
  await x.d.phone.change('POST', `/imports/${id}/stop`);
  await x.d.stop();
  const y = await importStart(t, { root });
  const { state, report } = await ended(y.d, id);
  assert.deepEqual([state, report.partial], ['ready', true]);
  const rest = 'cron/jobs.json | the rest of it | skipped | not_reached';
  assert.deepEqual(rowsOf(report), [...SAID, rest].sort());
  assert.equal(report.files, Object.keys(HALF).length);
  await isListed(y, id);
  await y.d.stop();
});

test('import.ends: an import whose folder is gone after a new start keeps its list', async (t) => {
  const { x, root, files, id } = await halfRead(t);
  await x.d.stop();
  renameSync(files, `${files}-elsewhere`);
  const y = await importStart(t, { root });
  const { state, report } = await ended(y.d, id);
  assert.deepEqual([state, report.partial, report.error], ['ready', true, 'invalid_argument']);
  assert.deepEqual(rowsOf(report), SAID);
  await isListed(y, id);
  await y.d.stop();
});

test('import.ends: one that goes on after a new start still tells what it had told of a secret', async (t) => {
  const root = tempRoot(t);
  const cut = Promise.withResolvers<void>();
  const { free, at } = atLook((lab) => {
    void lab.d.host.port('importers').close().then(cut.resolve, cut.reject);
  });
  const x = await importStart(t, { root, isNew: true, free });
  at(1, x);
  const files = oldFolder(t, {
    'USER.md': `- Their key is ${PROFILE_KEY}\n`,
    'memory/2026-03-01.md': 'We chose the oak.\n',
  });
  const { importId } = await x.d.phone.change('POST', '/imports', {
    ...{ kind: 'folder', input: { root: files, space: 'work' } },
  });
  await cut.promise;
  await x.d.stop();
  const y = await importStart(t, { root });
  const { report } = await ended(y.d, importId as string);
  assert.equal(report.partial, false);
  const [secret] = report.items.filter((i) => i.source === 'USER.md');
  assert.equal(secret?.reason, 'secret_only');
  assert.match(secret?.notes.join() ?? '', /goes to the vault/);
  assert.deepEqual(isKept(y, PROFILE_KEY), []);
  await y.d.stop();
});

test('import.ends: one that the vault ends while it reads keeps the list of what it had asked for', async (t) => {
  const { free, at } = atLook((x) =>
    // As taking a value back does with every import that still reads.
    x.d.store.tx((tx) =>
      tx.prepare("UPDATE imports SET source_blob = NULL, state = 'failed' WHERE state = 'reading'").run(),
    ),
  );
  const x = await importStart(t, { free });
  at(2, x);
  const { id } = await x.bring({
    root: oldFolder(t, {
      'MEMORY.md': '- The gate sticks.\n',
      'memory/2026-03-01.md': 'We chose the oak.\n',
    }),
  });
  await until(
    'its list',
    () => x.count("SELECT count(*) FROM imports WHERE id = ? AND state = 'ready'", id) === 1,
  );
  assert.equal(x.waiting().length, 1);
  assert.deepEqual(
    (await x.list(id)).known.map((k) => k.source),
    ['MEMORY.md'],
  );
});

test('import.ends: each write adds what is new alone, and its report takes the place of all of them', async (t) => {
  const seen: { parts: number; bytes: number; report: string }[] = [];
  const { free, at } = atLook((lab) => {
    const [row] = lab.d.rows(
      `SELECT count(*) AS parts, sum(length(p.report)) AS bytes, (SELECT i.report FROM imports i) AS report FROM import_parts p`,
    );
    seen.push(row as unknown as (typeof seen)[number]);
  });
  const x = await importStart(t, { free });
  at(301, x);
  const { id, report } = await x.bring({ root: oldFolder(t, { 'cron/jobs.json': jobs(301) }) });
  assert.equal(report.totals.proposed, 301);
  const [half] = seen;
  assert.equal(half?.report, '{"items":[]}');
  assert.equal(half.parts, 300, 'one write for each job');
  const said = JSON.stringify(report.items).length;
  assert.ok(half.bytes < 2 * said, `${half.bytes} bytes were written for a list of ${said}`);
  assert.equal(x.count('SELECT count(*) FROM import_parts WHERE import_id = ?', id), 0);
});

// -- Conversations

test('chats.ends: those that were removed while they came in are not offered again, and their archive goes', async (t) => {
  const { free, at } = atLook(purgesIt);
  const x = await importStart(t, { free });
  const archive = await x.upload(oldZip(CHAT_FILES));
  const { id } = await x.bring({ archive });
  at(2, x);
  const by = await x.keepChats(id);
  assert.equal(by.state, 'failed');
  const isThere = (): number => x.count('SELECT count(*) FROM blobs WHERE sha256 = ?', archive);
  await until('the archive goes', () => isThere() === 0);
  assert.equal(await chatsOf(x, id), undefined, 'the list offers them once more');
  await assert.rejects(x.keepChats(id), conflict('conversations_removed'));
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 0);
  assert.equal(inputs(x, id), 0, 'the list still names the archive');
});

test('chats.ends: those that were removed after they came in are not offered by their list again', async (t) => {
  const x = await importStart(t);
  const { id } = await x.bring({ root: oldFolder(t, CHAT_FILES) });
  const by = await x.keepChats(id);
  await purge(x, by.id);
  assert.equal(await chatsOf(x, id), undefined);
  await assert.rejects(x.keepChats(id), conflict('conversations_removed'));
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 0);
});

test('chats.ends: a full disk names each file that was not read', async (t) => {
  let room = ROOM;
  const x = await importStart(t, { free: () => (room-- > 0 ? ROOM : 0) });
  const { id } = await x.bring({ root: oldFolder(t, CHAT_FILES) });
  room = 2;
  const { report } = await x.keepChats(id);
  assert.equal(report.partial, true);
  assert.deepEqual(report.items.map((i) => i.source).sort(), Object.keys(CHAT_FILES).sort());
  assert.equal(report.bySkip.not_reached, Object.keys(CHAT_FILES).length - 2);
});

test('chats.ends: a file that could not be kept this time says how much of it is here, and comes with the next tap', async (t) => {
  const x = await importStart(t);
  const talk = Array.from({ length: 500 }, (_, n) =>
    JSON.stringify({ role: n % 2 === 0 ? 'user' : 'assistant', content: `Line ${n} of the log.` }),
  ).join('\n');
  const long = 'sessions/2026-06-01.jsonl';
  const { id } = await x.bring({ root: oldFolder(t, { ...CHAT_FILES, [long]: talk }) });
  // Its first four hundred messages are written, and then something goes wrong.
  const indexer = x.d.host.port('indexer');
  const put = indexer.put.bind(indexer);
  let isBroken = true;
  t.mock.method(indexer, 'put', (...[tx, all]: Parameters<typeof put>) => {
    if (isBroken && all.some(({ source }) => source.id.endsWith('.400'))) {
      isBroken = false;
      throw new Error('a fault that is there once');
    }
    put(tx, all);
  });
  const cut = await x.keepChats(id);
  assert.deepEqual([cut.state, cut.report.partial], ['ready', true], 'it says that all of them are here');
  const item = cut.report.items.find((i) => i.source === long);
  assert.equal(item?.reason, 'unreadable');
  assert.match(item?.notes.join() ?? '', /400 of its 500 messages are here/);
  assert.equal((await chatsOf(x, id))?.state, 'failed');

  const whole = await x.keepChats(id);
  assert.notEqual(whole.id, cut.id);
  assert.equal(whole.report.partial, false);
  assert.equal((await chatsOf(x, id))?.state, 'kept');
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text LIKE 'Line % of the log.'"), 500);
});

test('chats.ends: a file that cannot be read makes the import partial only when it was counted before', async (t) => {
  if (process.getuid?.() === 0) return t.skip('nothing is closed to root');
  const x = await importStart(t);
  const root = oldFolder(t, CHAT_FILES);
  const [never, later] = ['sessions/2026-02-01.jsonl', 'conversations/export.json'];
  chmodSync(join(root, never), 0);
  const { id, report } = await x.bring({ root });
  assert.equal(report.items.find((i) => i.source === never)?.reason, 'unreadable');
  chmodSync(join(root, later), 0);
  assert.equal((await x.keepChats(id)).report.partial, true);
  chmodSync(join(root, later), 0o600);
  assert.equal((await x.keepChats(id)).report.partial, false, 'no tap would ever bring all of them');
  assert.equal((await chatsOf(x, id))?.state, 'kept');
});

test('chats.ends: the name of the folder goes once its conversations are kept, or after a day', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, CHAT_FILES);
  const { id: kept } = await x.bring({ root });
  const { id: other } = await x.bring({ root });
  assert.deepEqual([inputs(x, kept), inputs(x, other)], [1, 1]);
  const by = await x.keepChats(kept);
  assert.deepEqual([inputs(x, kept), inputs(x, other)], [0, 1]);
  assert.equal((await x.keepChats(kept)).id, by.id, 'the same tap once more');

  const importers = x.d.host.port('importers');
  importers.tidy('folder');
  assert.equal(inputs(x, other), 1, 'it went before its day was over');
  x.d.later(DAY + 1_000);
  importers.tidy('folder');
  assert.equal(inputs(x, other), 0);
  await assert.rejects(x.keepChats(other), conflict('folder_gone'));
});

// -- The archive

const HAS: readonly [
  what: string,
  input: JsonObject,
  room: number,
  ref: (x: ImportLab, id: string) => string,
][] = [
  ['that was only looked at', { dryRun: true }, ROOM, (_, id) => id],
  ['whose conversations wait for the tap', {}, ROOM, (_, id) => id],
  [
    'whose conversations have come in half',
    {},
    2,
    (x) => String(x.d.rows('SELECT DISTINCT import_id AS id FROM imported_chats')[0]?.['id']),
  ],
  [
    'of which one conversation is taken away',
    {},
    2,
    (x) => `och:${String(x.d.rows('SELECT chat FROM imported_chats')[0]?.['chat'])}`,
  ],
];
for (const [what, input, left, refOf] of HAS)
  test(`import.ends: a purge deletes the archive of an import at once, of one ${what}`, async (t) => {
    let room = ROOM;
    const x = await importStart(t, { free: () => (room-- > 0 ? ROOM : 0) });
    const archive = await x.upload(oldZip(CHAT_FILES));
    const { id } = await x.bring({ archive, ...input });
    if (left !== ROOM) {
      room = left;
      assert.equal((await x.keepChats(id)).report.partial, true);
    }
    const file = join(x.d.root, 'blobs', archive);
    const isThere = (): number => x.count('SELECT count(*) FROM blobs WHERE sha256 = ?', archive);
    assert.deepEqual([isThere(), existsSync(file)], [1, true], 'it went before anybody asked');
    await purge(x, refOf(x, id));
    assert.deepEqual([isThere(), existsSync(file)], [0, false], 'the archive is still there');
    assert.equal(x.count('SELECT count(*) FROM imports WHERE archive IS NOT NULL'), 0);
  });

test('import.ends: a purge leaves an archive that the owner has sent in a chat too', async (t) => {
  const x = await importStart(t);
  const archive = await x.upload(oldZip(CHAT_FILES));
  const { id } = await x.bring({ archive });
  x.d.store.tx((tx) => x.d.host.port('blobs').addRef(tx, archive));
  await purge(x, id);
  assert.equal(x.count('SELECT refs FROM blobs WHERE sha256 = ?', archive), 1);
});
