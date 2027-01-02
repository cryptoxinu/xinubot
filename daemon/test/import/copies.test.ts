import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type KeyBundle, deriveBundle } from '../../src/backup/recovery-key.ts';
import { RestoreFiles } from '../../src/restore/journal.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { makeSnapshot } from '../../src/update/snapshot.ts';
import { openSet, setsIn } from '../support/backup-lab.ts';
import {
  type ImportLab,
  breaksAt,
  bringAgain,
  conflict,
  ended,
  hasArchive,
  importStart,
  isKept,
  labOn,
  linesOf,
  midway,
  purge,
  talkOf,
} from '../support/import-lab.ts';
import { newMac } from '../support/new-mac.ts';
import { PROFILE_KEY, oldFolder, oldZip } from '../support/old-assistant.ts';
import {
  byHand,
  everIn,
  homeOf,
  ofReader,
  ownInstead,
  rowsWith,
  values,
  withWork,
} from '../support/take-back-lab.ts';
import { tempRoot } from '../support/temp-store.ts';
import { pairAgain, rested, resume, resumeUnread } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const FILES = {
  'sessions/2026-06-01.jsonl': talkOf(6_000),
  'sessions/2026-05-01.jsonl': talkOf(5, 'the yard'),
};
const GONE = /has to be picked once more/;

interface Cut {
  x: ImportLab;
  zip: Buffer;
  archive: string;
  /** The list that offers the conversations, and the import that was keeping them as the program ended. */
  list: string;
  by: string;
  /** What was handed over for each of the two, as it lies in `blobs/`. */
  inputs: string[];
}
/** An archive whose conversations have come in half as the program is told to end. */
async function cutOff(t: TestContext, more: Parameters<typeof importStart>[1] = {}): Promise<Cut> {
  const x = await importStart(t, { root: tempRoot(t), isNew: true, ...more });
  const zip = oldZip(FILES);
  const archive = await x.upload(zip);
  const { id: list } = await x.bring({ archive });
  const closed = midway(t, x, () => x.d.host.port('importers').close());
  const { importId } = await x.d.phone.change('POST', `/imports/${list}/keep`, {
    ...{ proposalIds: [], conversations: true },
  });
  await closed;
  const by = importId as string;
  assert.equal(x.count("SELECT count(*) FROM imports WHERE id = ? AND state = 'reading'", by), 1);
  assert.ok(linesOf(x) > 0);
  const inputs = x.d
    .rows('SELECT source_blob AS sha FROM imports WHERE id IN (?, ?)', list, by)
    .map((r) => String(r['sha']));
  assert.equal(inputs.length, 2);
  return { x, zip, archive, list, by, inputs };
}
/** Every byte of the files in a folder. */
const bytesIn = (folder: string): string =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), 'latin1'))
    .join('\n');
/** The names and the bytes of what was handed over that such a copy holds. */
const handedOver = (c: Cut, files: readonly string[], bytes: string): string[] => [
  ...files.filter((f) => f === c.archive || c.inputs.includes(f)),
  ...(bytes.includes(c.zip.toString('latin1')) ? ['the bytes of the archive'] : []),
];
/** Such an import ends, its list is there, and nobody promises what cannot come. */
async function endsHonestly(x: ImportLab, { list, by }: Cut): Promise<void> {
  const { state, report } = await ended(x.d, by);
  assert.equal(state, 'failed');
  assert.match(String(report.message), GONE);
  const { state: now, pickAgain } = (await x.list(list)).conversations ?? assert.fail('its line is gone');
  assert.deepEqual([now, pickAgain], ['failed', true], 'the list offers what no tap can bring');
  await assert.rejects(x.keepChats(list), conflict('folder_gone'));
}

// -- A text that was pasted

test('copies.pasted: a secret in a pasted text is in no file, not before it is read and not after a stop', async (t) => {
  const root = tempRoot(t);
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString().trim();
  const [, inside = ''] = pem.split('\n');
  const secrets = [PROFILE_KEY, inside];
  const lab: { x?: ImportLab; closed?: Promise<void> } = {};
  const x = await importStart(t, {
    ...{ root, isNew: true },
    // As it begins to read, the program is told to end.
    free: () => {
      if (lab.x !== undefined) lab.closed ??= lab.x.d.host.port('importers').close();
      return Number.MAX_SAFE_INTEGER;
    },
  });
  lab.x = x;
  const text = `The gate sticks.\nTheir key is ${PROFILE_KEY}\n${pem}\nThe van is green.`;
  const { importId } = await x.d.phone.change('POST', '/imports', {
    ...{ kind: 'folder', input: { text, space: 'work' } },
  });
  const id = importId as string;
  for (const s of secrets) assert.deepEqual(isKept(x, s), [], 'it was written down as it came');
  await x.d.host.port('importers').close();
  assert.equal(x.count("SELECT count(*) FROM imports WHERE id = ? AND state = 'reading'", id), 1);
  await x.d.stop();
  for (const s of secrets) assert.deepEqual(isKept(x, s), [], 'it lies there after the stop');

  const y = await importStart(t, { root });
  const { state, report } = await ended(y.d, id);
  assert.deepEqual([state, report.partial], ['ready', false]);
  const { known } = await y.list(id);
  assert.deepEqual(known.map((k) => k.text.replace(/\.$/, '')).sort(), [
    'The gate sticks',
    'The van is green',
  ]);
  const held = report.items.filter((i) => i.reason === 'secret_only').flatMap((i) => i.notes);
  assert.match(held.join(), /goes to the vault/);
  for (const s of secrets) assert.deepEqual(isKept(y, s), []);
  await y.d.stop();
});

// -- A backup, and the copy before an update

interface Disk {
  root: string;
  key: KeyBundle;
}
async function diskOf(t: TestContext): Promise<Disk> {
  const root = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(root);
  return { root, key: await deriveBundle(randomBytes(32)) };
}
const backupOf = ({ root, key }: Disk): { root: string; key: string } => ({ root, key: JSON.stringify(key) });
/** The owner chooses the disk, and the first set is made. */
async function firstSet({ d }: ImportLab, { key }: Disk): Promise<string> {
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set] = (await rested(d)).sets;
  await d.host.port('backupService').idle();
  return set?.name ?? assert.fail('there is no set');
}
/** A new Mac with what this set holds, and the phone of before. */
async function putBack(t: TestContext, disk: Disk, set: string, was: WholeDaemon): Promise<ImportLab> {
  const mac = newMac(t, { disk: disk.root, key: disk.key, set });
  const d = await wholeDaemon(t, [], {
    ...{ importer: true, backup: backupOf(disk) },
    again: { root: mac.root, secrets: mac.secrets },
  });
  Object.assign(d, { phone: await pairAgain(d, was.phone) });
  await resume(d.phone);
  return await labOn(d);
}

test('copies.backup: no set holds what was handed over for an import, and one that was cut off ends with that word after a restore', async (t) => {
  const disk = await diskOf(t);
  const cut = await cutOff(t, { backup: backupOf(disk) });
  const set = await firstSet(cut.x, disk);
  const opened = await openSet(t, disk.root, disk.key, set);
  const { manifest, bytes } = opened;
  assert.ok(bytes.includes('Line 1 of the log.'), 'what has come over is in the set');
  assert.deepEqual(
    handedOver(
      cut,
      manifest.blobs.map((b) => b.plain),
      bytes,
    ),
    [],
  );
  const named = 'SELECT count(*) AS n FROM imports WHERE archive IS NOT NULL OR source_blob IS NOT NULL';
  assert.deepEqual({ ...opened.db((one) => one.prepare(named).get()) }, { n: 0 });
  await cut.x.d.stop();

  const y = await putBack(t, disk, set, cut.x.d);
  const some = linesOf(y);
  assert.ok(some > 0 && some < 6_000, `${some} messages`);
  await endsHonestly(y, cut);
  // The half that came over is purged later, and the folder is picked once more.
  await purge(y, cut.by);
  assert.equal(linesOf(y), 0);
  await bringAgain(y, { root: oldFolder(t, FILES) });
  assert.equal(linesOf(y), 0, 'the next import has brought it back');
});

test('copies.update: the copy before an update holds nothing of it either, and after the way back the import ends with that word', async (t) => {
  const cut = await cutOff(t);
  const { d } = cut.x;
  await makeSnapshot({
    ...{ root: d.root, blobs: dataDir(d.root).blobs, store: d.store, now: Date.now() },
    ...{ version: '1.0.0', history: (commit) => d.host.port('homeRepo').exportAt(commit) },
  });
  const copy = join(d.root, 'previous');
  assert.deepEqual(handedOver(cut, readdirSync(join(copy, 'snapshot', 'blobs')), bytesIn(copy)), []);
  await d.stop();

  const back = { v: 1, kind: 'rollback', set: 'before 2.0.0', minEpoch: 2, startedAt: 5 } as const;
  new RestoreFiles(d.root).write({ ...back, step: 'begun', accounts: [] });
  const after = await wholeDaemon(t, [], {
    ...{ importer: true, again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets) } },
  });
  const { sign, approve, id, daemonPub } = d.phone;
  Object.assign(after.phone, { sign, approve, id, daemonPub });
  await after.phone.snapshot();
  await resumeUnread(after.phone);
  await endsHonestly(await labOn(after), cut);
});

test('copies.older_backup: what was purged after a set does not come back with it, not with the next import and not from one that was cut off', async (t) => {
  const disk = await diskOf(t);
  const cut = await cutOff(t, { backup: backupOf(disk) });
  const { root } = cut.x.d;
  // The set knows the half of one import, and nothing at all of the two after it.
  const set = await firstSet(cut.x, disk);
  await cut.x.d.stop();

  const y = await importStart(t, { root, backup: backupOf(disk) });
  assert.equal((await ended(y.d, cut.by)).state, 'ready');
  assert.equal(linesOf(y), 6_000);
  await purge(y, cut.by);
  const quay = oldFolder(t, { 'sessions/2026-04-01.jsonl': talkOf(450, 'the quay') });
  const pier = oldFolder(t, { 'sessions/2026-03-01.jsonl': talkOf(10, 'the pier') });
  await y.keepChats((await y.bring({ root: quay })).id);
  await y.keepChats((await y.bring({ root: pier })).id);
  assert.deepEqual([linesOf(y, 'the quay'), linesOf(y, 'the pier')], [450, 10]);
  const [whole] = y.d.rows("SELECT import_id AS id FROM imported_chats WHERE text = 'Line 0 of the quay.'");
  const [one] = y.d.rows("SELECT id FROM imported_chats WHERE text = 'Line 3 of the pier.'");
  await purge(y, String(whole?.['id']));
  await purge(y, String(one?.['id']));
  await y.d.host.port('backupService').idle();
  // The disk with the older set and the lines, before the next set takes its place.
  const older = { ...disk, root: join(dirname(disk.root), 'older') };
  cpSync(disk.root, older.root, { recursive: true });
  assert.ok(setsIn(older.root).includes(set));
  await y.d.stop();

  const z = await putBack(t, older, set, cut.x.d);
  assert.equal(linesOf(z), 0, 'the half of it that the set knew is back');
  for (const root of [quay, pier, oldFolder(t, FILES)]) await bringAgain(z, { root });
  assert.deepEqual(
    ['the log', 'the quay', 'the pier'].map((words) => linesOf(z, words)),
    [0, 0, 9],
    'an import after the restore has brought back what was purged',
  );
  assert.equal(z.count("SELECT count(*) FROM imported_chats WHERE text = 'Line 3 of the pier.'"), 0);
});

test('copies.older_backup: a purge of the first half takes that half alone, also where the set knows of no other', async (t) => {
  const disk = await diskOf(t);
  const x = await importStart(t, { root: tempRoot(t), isNew: true, backup: backupOf(disk) });
  const log = 'sessions/2026-06-01.jsonl';
  const root = oldFolder(t, { [log]: talkOf(500) });
  const { id } = await x.bring({ root });
  breaksAt(t, x, 400);
  const first = await x.keepChats(id);
  assert.equal(linesOf(x), 400);
  const set = await firstSet(x, disk);
  await x.keepChats(id);
  await purge(x, first.id);
  assert.equal(linesOf(x), 100);
  await x.d.host.port('backupService').idle();
  const older = { ...disk, root: join(dirname(disk.root), 'older') };
  cpSync(disk.root, older.root, { recursive: true });
  await x.d.stop();

  const y = await putBack(t, older, set, x.d);
  assert.equal(linesOf(y), 0);
  await bringAgain(y, { root });
  assert.equal(linesOf(y), 100, 'the ledger names a half, and the whole of it stays away');
  writeFileSync(join(root, log), talkOf(520));
  await bringAgain(y, { root });
  assert.equal(linesOf(y), 120, 'what was said later stays away');
  assert.equal(y.count("SELECT count(*) FROM imported_chats WHERE text = 'Line 399 of the log.'"), 0);
});

// -- An archive

/** One conversation, one thing that it knew, one note and one routine. */
const OF_EACH = {
  'MEMORY.md': '- The gate sticks.\n',
  'memory/2026-03-01.md': 'We chose the oak.\n',
  'cron/jobs.json': JSON.stringify({
    version: 1,
    jobs: [
      {
        ...{ id: 'morning', name: 'Morning', enabled: true },
        schedule: { kind: 'cron', expr: '0 8 * * *', tz: 'Europe/Berlin' },
        payload: { kind: 'message', message: 'List what is due today.' },
      },
    ],
  }),
  'sessions/2026-06-01.jsonl': talkOf(4),
};
const idOf = (x: ImportLab, sql: string): string => String(x.d.rows(sql)[0]?.['id']);
const SINGLE: readonly [what: string, ref: (x: ImportLab, list: string) => Promise<string>][] = [
  ['fact', (x) => Promise.resolve(idOf(x, "SELECT id FROM facts WHERE origin = 'imported'"))],
  [
    'note',
    (x) =>
      Promise.resolve(
        idOf(x, "SELECT id FROM chunks WHERE kind IN ('note', 'journal') AND text LIKE '%oak%'"),
      ),
  ],
  ['routine', async (x, list) => (await x.list(list)).routines[0]?.proposalId ?? assert.fail('no routine')],
];
for (const [what, refOf] of SINGLE)
  test(`copies.archive: a purge of one ${what} deletes the archive that it came in, and the list says to pick the folder again`, async (t) => {
    const x = await importStart(t);
    const archive = await x.upload(oldZip(OF_EACH));
    const { id } = await x.bring({ archive });
    const { known } = await x.list(id);
    assert.equal(known.length, 2);
    await x.keep(
      id,
      known.map((k) => k.proposalId),
    );
    const ref = await refOf(x, id);
    assert.match(ref, /^[a-z]+_/);
    assert.deepEqual(hasArchive(x, archive), [1, true]);
    await purge(x, ref);
    assert.deepEqual(hasArchive(x, archive), [0, false], 'the archive is still there');
    const { report } = await ended(x.d, id);
    const line = report.items.find((i) => i.kind === 'conversation');
    assert.match(line?.notes.join() ?? '', GONE);
    assert.equal((await x.list(id)).conversations?.pickAgain, true, 'the list still offers them');
    await assert.rejects(x.keepChats(id), conflict('folder_gone'));
    // From the folder itself they come all the same.
    await bringAgain(x, { root: oldFolder(t, OF_EACH) });
    assert.equal(linesOf(x), 4);
  });

test('copies.older_backup: an import that was taken back whole stays away, with all that the owner had kept of it', async (t) => {
  const disk = await diskOf(t);
  const x = await importStart(t, { root: tempRoot(t), isNew: true, backup: backupOf(disk) });
  const root = oldFolder(t, OF_EACH);
  const { id } = await x.bring({ root });
  const { known, routines } = await x.list(id);
  const jobs = (y: ImportLab): number => y.count('SELECT count(*) FROM automations');
  const own = jobs(x);
  await x.accept(routines[0]?.proposalId ?? '', { signed: true });
  await x.keepChats(
    id,
    known.map((k) => k.proposalId),
  );
  const notes = (y: ImportLab): string[] =>
    y.d.store.readTx((r) => {
      const view = y.d.host.port('homeRepo').view(r);
      return [...(view?.list('') ?? [])].filter((p) =>
        /We chose the oak|what is due/.test(view?.read(p) ?? ''),
      );
    });
  const facts = (y: ImportLab): number => y.count("SELECT count(*) FROM facts WHERE origin = 'imported'");
  assert.deepEqual([facts(x), notes(x).length, linesOf(x), jobs(x)], [1, 2, 4, own + 1]);
  const set = await firstSet(x, disk);
  await purge(x, id);
  assert.deepEqual([facts(x), notes(x), linesOf(x)], [0, [], 0]);
  await x.d.host.port('backupService').idle();
  const older = { ...disk, root: join(dirname(disk.root), 'older') };
  cpSync(disk.root, older.root, { recursive: true });
  await x.d.stop();

  const y = await putBack(t, older, set, x.d);
  assert.deepEqual(
    [facts(y), notes(y), linesOf(y), y.waiting()],
    [0, [], 0, []],
    'the set has brought it back',
  );
  assert.equal(jobs(y), own);
});

test('copies.older_backup: what the owner made under the names of an import that was taken back stays, also in a set from before', async (t) => {
  const disk = await diskOf(t);
  const x = await importStart(t, { root: tempRoot(t), isNew: true, backup: backupOf(disk) });
  const { id, files } = await withWork(t, x);
  const own = await ownInstead(x, files);
  const jobs = (y: ImportLab): number => y.count("SELECT count(*) FROM automations WHERE bot = 'reader'");
  const set = await firstSet(x, disk);
  await purge(x, id);
  assert.deepEqual([ofReader(x), jobs(x)], [own, 1]);
  assert.deepEqual(rowsWith(x, 'Summarise the log.'), []);
  assert.deepEqual(isKept(x, 'Summarise the log.'), []);
  await x.d.host.port('backupService').idle();
  const older = { ...disk, root: join(dirname(disk.root), 'older') };
  cpSync(disk.root, older.root, { recursive: true });
  await x.d.stop();

  const y = await putBack(t, older, set, x.d);
  assert.deepEqual([ofReader(y), jobs(y)], [own, 1]);
  assert.deepEqual(rowsWith(y, 'Summarise the log.'), []);
  assert.deepEqual(isKept(y, 'Summarise the log.'), []);
});

test('copies.older_backup: an import can be taken back after an older set was put back', async (t) => {
  const disk = await diskOf(t);
  const x = await importStart(t, { root: tempRoot(t), isNew: true, backup: backupOf(disk) });
  await x.knew('Pet: a grey cat');
  const had = values(x);
  const { id } = await x.bring({ root: oldFolder(t, OF_EACH) });
  const { known, routines } = await x.list(id);
  await x.accept(routines[0]?.proposalId ?? '', { signed: true });
  await x.keepChats(
    id,
    known.map((k) => k.proposalId),
  );
  const [[note = '', text = ''] = []] = Object.entries(homeOf(x, /\/notes\/|\/journal\//));
  assert.match(text, /We chose the oak/);
  await byHand(x, { [note]: `${text.trimEnd()}\n\nI painted it myself.\n` });
  const set = await firstSet(x, disk);
  const older = { ...disk, root: join(dirname(disk.root), 'older') };
  cpSync(disk.root, older.root, { recursive: true });
  await x.d.stop();

  const y = await putBack(t, older, set, x.d);
  assert.deepEqual([linesOf(y), values(y).length], [4, had.length + 1]);
  await purge(y, id);
  assert.deepEqual([linesOf(y), values(y), y.waiting()], [0, had, []]);
  assert.deepEqual(await everIn(y, 'List what is due today.'), []);
  const left = homeOf(y, /\/notes\/|\/journal\//);
  assert.deepEqual(Object.keys(left), [note]);
  assert.match(left[note] ?? '', /I painted it myself/);
  assert.doesNotMatch(left[note] ?? '', /oak/);
});

test('copies.archive: one that went to a chat too stays there after a purge of its import, and goes with the message', async (t) => {
  const x = await importStart(t);
  const zip = oldZip(OF_EACH);
  const archive = await x.upload(zip);
  const { id } = await x.bring({ archive });
  const { thread } = await x.d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const about = { name: 'old.zip', mediaType: 'application/zip', size: zip.length, inputKind: 'attached' };
  const { runId } = await x.d.phone.change('POST', `/threads/${(thread as { id: string }).id}/messages`, {
    blocks: [{ type: 'attachment', blob: archive, ...about }] as unknown as JsonObject[],
  });
  await x.d.settled(runId as string);
  await purge(x, id);
  assert.deepEqual(hasArchive(x, archive), [1, true], 'the message has lost its file');
  assert.equal(x.count('SELECT count(*) FROM imports WHERE archive IS NOT NULL'), 0);
  await purge(x, idOf(x, "SELECT id FROM messages WHERE role = 'owner'"));
  assert.deepEqual(hasArchive(x, archive), [0, false], 'the import still holds it');
});

/** Changes the database of a daemon that has ended, into what an earlier version had left there. */
function asBefore(x: ImportLab, sql: string): void {
  const db = new DatabaseSync(dataDir(x.d.root).database);
  try {
    assert.equal(Number(db.prepare(sql).run().changes), 1);
  } finally {
    db.close();
  }
}
/** An import whose list still waits, as the program ended. */
async function waits(t: TestContext): Promise<{ x: ImportLab; root: string; archive: string; id: string }> {
  const root = tempRoot(t);
  const x = await importStart(t, { root, isNew: true });
  const archive = await x.upload(oldZip(OF_EACH));
  const { id } = await x.bring({ archive });
  await x.d.stop();
  assert.deepEqual(hasArchive(x, archive), [1, true]);
  return { x, root, archive, id };
}

test('copies.start: an archive that nobody waits for any more goes at the next start', async (t) => {
  const { x, root, archive } = await waits(t);
  // The import let go of the folder, and the program ended before the archive went too.
  asBefore(x, 'UPDATE imports SET source_blob = NULL');
  const y = await importStart(t, { root });
  assert.deepEqual(hasArchive(y, archive), [0, false], 'the archive is still there');
  await y.d.stop();
});

test('copies.start: an import from before its archive was written down has it after the next start, so that a purge finds it', async (t) => {
  const { x, root, archive, id } = await waits(t);
  asBefore(x, 'UPDATE imports SET archive = NULL');
  const y = await importStart(t, { root });
  assert.deepEqual(hasArchive(y, archive), [1, true], 'its list still offers what is in it');
  await purge(y, id);
  assert.deepEqual(hasArchive(y, archive), [0, false], 'the archive is still there');
  await y.d.stop();
});

test('copies.start: one of which nobody can say any more what it was given says so at the tap', async (t) => {
  const { x, root, id } = await waits(t);
  const [input] = x.d.rows('SELECT source_blob AS sha FROM imports WHERE id = ?', id);
  asBefore(x, 'UPDATE imports SET archive = NULL');
  writeFileSync(join(root, 'blobs', String(input?.['sha'])), 'this is nothing that can be read');
  const y = await importStart(t, { root });
  const { state, pickAgain } = (await y.list(id)).conversations ?? assert.fail('its line is gone');
  assert.deepEqual([state, pickAgain], ['open', true], 'the list offers what no tap can bring');
  await assert.rejects(y.keepChats(id), conflict('folder_gone'));
  assert.equal(y.count('SELECT count(*) FROM imports WHERE source_blob IS NOT NULL'), 0);
  await y.d.stop();
});
