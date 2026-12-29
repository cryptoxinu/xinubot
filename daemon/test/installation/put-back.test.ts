import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { putMeta } from '../../src/backup/claim.ts';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { work } from '../../src/backup/work.ts';
import { DISK_FLOOR } from '../../src/engine/disk.ts';
import { partOf } from '../../src/installation/incoming.ts';
import { InstallationService } from '../../src/installation/service.ts';
import {
  type Copy,
  PART,
  PLACE,
  addressOf,
  asked,
  bytesIn,
  changeManifest,
  closeCopy,
  givenUp,
  handKey,
  newBot,
  openCopy,
  placeCopy,
  reasonOf,
  sendAll,
  sendFile,
  sendPart,
  sessionIn,
  startedAgain,
  stateOf,
  takenAlong,
} from '../support/copy-back.ts';
import { signs } from '../support/hosted.ts';
import { until } from '../support/model-lab.ts';
import { Refused, type ScriptedDevice } from '../support/scripted-client.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const retire = (phone: ScriptedDevice): Promise<JsonObject> =>
  phone.change('POST', '/installation/retire', {
    authority: signs(phone, { kind: 'retire', choice: 'discard' }),
  });

test('put_back.roster: an owner edit of the roster keeps this installation', async (t) => {
  // Starting the source daemon replaces the process's routes. Finish it before starting the destination.
  const c = await takenAlong(t);
  const { d, disk } = await newBot(t);
  const value = { sections: [], pinned: ['primary'], hidden: [] };
  assert.deepEqual((await d.phone.putState('roster', value))['value'], value);
  assert.equal((await stateOf(d.phone)).reason, 'data_present');
  await assert.rejects(openCopy(d.phone, c), saying('data_present'));
  d.store.tx((tx) => putMeta(tx, 'never_used', '1', 0));
  await d.stop();
  const [, phone] = await startedAgain(t, { d, disk });
  assert.equal((await stateOf(phone)).reason, 'data_present', 'old roster with a stale mark');
});

test('put_back.retired: retirement wins before placement even with a whole copy', async (t) => {
  const c = await takenAlong(t);
  const { d } = await newBot(t);
  await openCopy(d.phone, c);
  assert.equal((await sendAll(d.phone, c)).state, 'whole');
  assert.equal((await retire(d.phone))['retiring'], true);
  await assert.rejects(placeCopy(d.phone, c), { code: 'conflict' });
  assert.equal(asked(d), undefined);
});

const FORMAT = { name: 'format.json', held: 0 };
const manifestOf = (c: Copy): string => `sets/${c.set}/manifest.age`;
/** Of a refusal that a promise ends with. */
const saying =
  (reason: string) =>
  (e: unknown): boolean =>
    e instanceof Refused && reasonOf(e.answer) === reason;

/** The placement starts after commit. Join the work that checks the files and calls Xinu Host. */
async function placementEnds(d: WholeDaemon): Promise<void> {
  const installation = d.host.port('installation');
  assert.ok(installation instanceof InstallationService);
  await installation.idle();
}

test('restore.staging: a copy comes in parts into a folder of its own, and nothing else changes until Xinu Host is asked', async (t) => {
  const c = await takenAlong(t);
  const { d, disk } = await newBot(t);
  // This one has a recovery key already, and the folder for its backups is still empty.
  const live = JSON.stringify(await deriveBundle(randomBytes(32)));
  d.mac.secrets.set('backup.key', live);
  assert.equal((await stateOf(d.phone)).state, 'none');
  await openCopy(d.phone, c);

  // The mark of the format needs no key, and is looked at before anything else is taken.
  const first = await stateOf(d.phone);
  assert.deepEqual([first.state, first.needsKey, first.wanted], ['open', true, [FORMAT]]);
  const early = await sendPart(d.phone, manifestOf(c), new Uint8Array(1), { from: 0, of: 1 });
  assert.equal(reasonOf(early), 'no_format');
  await sendFile(d.phone, c, FORMAT);
  const received = sessionIn(d.root);
  assert.ok(
    existsSync(join(d.root, 'restore', 'incoming', received.id, 'copy', 'format.json')),
    'separate incoming folder',
  );
  assert.deepEqual(bytesIn(disk), {});
  const marked = await stateOf(d.phone);
  assert.deepEqual([marked.state, marked.needsKey, marked.wanted, marked.left], ['open', true, [], 0]);
  const keyless = await sendPart(d.phone, manifestOf(c), new Uint8Array(1), { from: 0, of: 1 });
  assert.equal(reasonOf(keyless), 'needs_key');

  await assert.rejects(handKey(d.phone, await deriveBundle(randomBytes(32))), saying('other_key'));
  await assert.rejects(d.phone.change('POST', '/secrets/backup.incoming', { value: 'a key' }), {
    code: 'invalid_argument',
  });
  assert.ok(!d.mac.secrets.has('backup.incoming'));
  await handKey(d.phone, c.key);
  assert.ok(d.mac.secrets.get('backup.key') === live, 'the working key stays in force during transfer');
  assert.ok(d.mac.secrets.has('backup.incoming'));
  assert.deepEqual((await stateOf(d.phone)).wanted, [{ name: manifestOf(c), held: 0 }]);
  const next = await sendPart(d.phone, `sets/${c.set}/db.age`, new Uint8Array(1), { from: 0, of: 1 });
  assert.equal(reasonOf(next), 'no_manifest');
  await assert.rejects(placeCopy(d.phone, c), saying('not_whole'));

  await sendFile(d.phone, c, { name: manifestOf(c), held: 0 });
  const known = await stateOf(d.phone);
  assert.ok(known.left >= 2 && known.leftBytes > 0 && known.needsKey === undefined);
  const all = await sendAll(d.phone, c);
  assert.deepEqual([all.set, all.fingerprint], [c.set, c.key.fingerprint]);
  assert.deepEqual([all.state, all.left, all.lost], ['whole', 0, 0]);
  const at = sessionIn(d.root);
  assert.deepEqual(readdirSync(at.half), [], 'one file at most is on its way');

  await assert.rejects(placeCopy(d.phone, c, { manifestSha256: '1'.repeat(64) }), {
    code: 'approval_mismatch',
  });
  await assert.rejects(placeCopy(d.phone, c, { missingSha256: '2'.repeat(64) }), {
    code: 'approval_mismatch',
  });
  await assert.rejects(placeCopy(d.phone, c, { without: 1 }), { code: 'approval_mismatch' });
  await assert.rejects(placeCopy(d.phone, c, { step: 'open' }), { code: 'approval_mismatch' });
  assert.equal((await placeCopy(d.phone, c))['state'], 'placing');
  // From here on nothing may be kept that the switch would take along.
  await assert.rejects(retire(d.phone), saying('placing'));
  await assert.rejects(d.thread(), saying('placing'));
  await placementEnds(d);
  const { authority, without, session } = asked(d) ?? assert.fail('Xinu Host was not asked');
  assert.deepEqual([without, session], [[], at.id]);
  const signed = JSON.parse(authority.body) as JsonObject;
  assert.deepEqual([signed['step'], signed['set']], ['place', c.set]);
  for (const name of ['format.json', 'claim.age', 'ledger.age', manifestOf(c), `sets/${c.set}/db.age`])
    assert.deepEqual(readFileSync(join(at.copy, name)), readFileSync(join(c.folder, name)), name);
  const [install] = d.rows("SELECT value FROM meta WHERE key = 'install_id'");
  assert.deepEqual(JSON.parse(readFileSync(at.about, 'utf8')), {
    ...{ v: 1, set: c.set, installId: install?.['value'] },
  });
  assert.deepEqual(bytesIn(disk), {}, 'nothing has gone to the place of the backups');
  assert.equal(d.mac.secrets.get('backup.key'), live, 'the key in force is the same');
});

test('restore.staging: a part that is wrong changes nothing, and the next one goes on after what is held', async (t) => {
  const c = await takenAlong(t);
  const { d, disk } = await newBot(t);
  await openCopy(d.phone, c);
  await sendFile(d.phone, c, FORMAT);
  await handKey(d.phone, c.key);
  const manifest = manifestOf(c);
  const whole = readFileSync(join(c.folder, manifest));
  const [of, half] = [whole.length, Math.floor(whole.length / 2)];
  const begins = whole.subarray(0, half);

  const forged = await sendPart(d.phone, manifest, begins, { from: 0, of }, { signedBody: 'ab'.repeat(32) });
  assert.equal(forged.body['code'], 'bad_signature');
  // Which bytes these are is signed too: nobody on the way can say that they are others.
  for (const [from, size] of [
    [1, of],
    [0, of + 1],
  ] as const) {
    const signedPath = `/v1${addressOf(manifest, 0, of)}`;
    const moved = await sendPart(d.phone, manifest, begins, { from, of: size }, { signedPath });
    assert.equal(moved.body['code'], 'bad_signature');
  }
  const bare = `${PLACE}/${manifest.replaceAll('/', ':')}`;
  for (const query of ['', '?from=0', `?from=0&of=${of}&more=1`, '?from=-1&of=9', `?from=0&of=${half - 1}`]) {
    const got = await d.phone.raw('PUT', `${bare}${query}`, begins);
    assert.equal(got.body['code'], 'invalid_argument', query);
  }
  assert.equal((await stateOf(d.phone)).wanted[0]?.held, 0, 'none of it stays');

  assert.equal((await sendPart(d.phone, manifest, begins, { from: 0, of })).status, 200);
  assert.equal((await stateOf(d.phone)).wanted[0]?.held, half);
  const again = await sendPart(d.phone, manifest, begins, { from: 0, of });
  assert.deepEqual([reasonOf(again), (again.body['details'] as JsonObject)['held']], ['offset', half]);
  const other = await sendPart(d.phone, 'claim.age', new Uint8Array(4), { from: 0, of: 4 });
  assert.equal(reasonOf(other), 'other_file');

  // The rest is of another file: the seal does not hold, and it begins anew.
  const bad = await sendPart(d.phone, manifest, new Uint8Array(of - half), { from: half, of });
  assert.equal(reasonOf(bad), 'not_as_sent');
  assert.equal((await stateOf(d.phone)).wanted[0]?.held, 0);

  await sendFile(d.phone, c, { name: manifest, held: 0 });
  const db = `sets/${c.set}/db.age`;
  const { length } = readFileSync(join(c.folder, db));
  const large = await sendPart(d.phone, db, new Uint8Array(1), { from: 0, of: length + 1 });
  assert.equal(large.body['code'], 'invalid_argument');
  for (let from = 0; from < length; from += PART) {
    const part = new Uint8Array(Math.min(PART, length - from));
    const got = await sendPart(d.phone, db, part, { from, of: length });
    assert.equal(reasonOf(got), from + part.length === length ? 'not_as_sent' : undefined);
  }
  const { copy } = sessionIn(d.root);
  assert.ok(!existsSync(join(copy, db)), 'nothing that is damaged is counted as there');
  for (const name of ['blobs/../x.age', `blobs/${'0'.repeat(64)}.age`])
    assert.equal(
      (await sendPart(d.phone, name, new Uint8Array(1), { from: 0, of: 1 })).body['code'],
      'not_found',
      name,
    );
  assert.equal((await sendAll(d.phone, c)).state, 'whole');

  // The disk has changed a file since, and it is as long as before. Its name and its size prove nothing.
  const path = join(copy, db);
  writeFileSync(path, readFileSync(path).fill(7, length - 9));
  await placeCopy(d.phone, c);
  await placementEnds(d);
  const found = await stateOf(d.phone);
  assert.deepEqual([found.state, found.reason, found.left], ['open', 'not_as_sent', 1]);
  assert.deepEqual(found.wanted[0], { name: db, held: 0, size: length });
  assert.ok(found.wanted.some((f) => f.name === `sets/${c.set}/kept.age` && f.mayLack === true));
  assert.ok(!existsSync(path), 'the damaged file must come again from the beginning');
  assert.deepEqual(readFileSync(join(copy, manifest)), whole, 'the verified manifest stays');
  assert.ok(asked(d) === undefined, 'Xinu Host hears nothing of it');
  assert.deepEqual(bytesIn(disk), {});
  assert.equal((await sendAll(d.phone, c)).state, 'whole');
  assert.deepEqual(readFileSync(path), readFileSync(join(c.folder, db)));
  assert.ok(asked(d) === undefined, 'placing the repaired copy needs another signature');
  assert.deepEqual(bytesIn(disk), {});
});

test('restore.staging: only a bot that nobody has used takes one, for the key that was signed for, while there is room', async (t) => {
  const c = await takenAlong(t);
  let free = 1e12;
  const { d, disk } = await newBot(t, { freeForCopy: () => Promise.resolve(free) });
  const closed = await sendPart(d.phone, 'format.json', new Uint8Array(1), { from: 0, of: 1 });
  assert.equal(reasonOf(closed), 'not_open');
  await assert.rejects(handKey(d.phone, c.key), saying('not_open'));
  await assert.rejects(openCopy(d.phone, c, { set: 'a-set' }), { code: 'invalid_argument' });
  await assert.rejects(openCopy(d.phone, c, { without: 1 }), { code: 'invalid_argument' });
  await assert.rejects(openCopy(d.phone, c, { set: '29990115T030000Z-e1-s12' }), saying('clock_wrong'));
  await openCopy(d.phone, c);
  await openCopy(d.phone, c);
  await assert.rejects(openCopy(d.phone, c, { fingerprint: '0'.repeat(16) }), saying('restore_open'));
  await sendFile(d.phone, c, FORMAT);
  await handKey(d.phone, c.key);

  const name = manifestOf(c);
  const whole = readFileSync(join(c.folder, name));
  const of = whole.length;
  free = DISK_FLOOR;
  const none = await sendPart(d.phone, name, whole, { from: 0, of });
  assert.deepEqual([none.body['code'], reasonOf(none)], ['disk_low', 'no_room']);
  assert.equal((await stateOf(d.phone)).wanted[0]?.held, 0);
  // There is room for the manifest, and it says that there is none for the rest.
  free = DISK_FLOOR + of;
  const full = await sendPart(d.phone, name, whole, { from: 0, of });
  assert.deepEqual([full.body['code'], reasonOf(full)], ['disk_low', 'no_room']);
  assert.equal((await stateOf(d.phone)).wanted[0]?.held, of, 'it is there, and is looked at again');
  free = 1e12;
  const looked = await sendPart(d.phone, name, new Uint8Array(0), { from: of, of });
  assert.deepEqual(looked.body, { held: of, whole: true });

  // Closing leaves nothing behind.
  assert.equal((await closeCopy(d.phone))['state'], 'none');
  assert.ok(!existsSync(join(d.root, 'restore', 'incoming')));
  await until('its key has gone', () => !d.mac.secrets.has('backup.incoming'));
  assert.deepEqual(bytesIn(disk), {});
  assert.equal((await stateOf(d.phone)).reason, undefined);
  // A talk without a word in it is use as well.
  await d.thread();
  assert.deepEqual(
    [(await stateOf(d.phone)).state, (await stateOf(d.phone)).reason],
    ['none', 'data_present'],
  );
  await assert.rejects(openCopy(d.phone, c), saying('data_present'));
});

test('restore.staging: a copy of a newer version is told before anything large is sent', async (t) => {
  const c = await takenAlong(t);
  const { d } = await newBot(t);
  await openCopy(d.phone, c);
  const format = readFileSync(join(c.folder, 'format.json'));
  const newer = Buffer.from(JSON.stringify({ ...(JSON.parse(format.toString()) as object), v: 2 }));
  const got = await sendPart(d.phone, 'format.json', newer, { from: 0, of: newer.length });
  assert.equal(reasonOf(got), 'format_newer');
  assert.deepEqual((await stateOf(d.phone)).wanted, [FORMAT], 'nothing of it stays');
  await sendFile(d.phone, c, FORMAT);
  await handKey(d.phone, c.key);

  await changeManifest(c, (m) => ({ schemaVersion: m.schemaVersion + 10_000 }));
  const name = manifestOf(c);
  const text = readFileSync(join(c.folder, name));
  const said = await sendPart(d.phone, name, text, { from: 0, of: text.length });
  assert.equal(reasonOf(said), 'schema_newer');
  assert.deepEqual((await stateOf(d.phone)).wanted, [{ name, held: 0 }]);
});

test('restore.staging: backups go on while a copy comes, and a place under another key is told with the manifest', async (t) => {
  const c = await takenAlong(t);
  const bot = await newBot(t);
  const { d, disk } = bot;
  await openCopy(d.phone, c);
  await sendFile(d.phone, c, FORMAT);
  await handKey(d.phone, c.key);
  const own = await deriveBundle(randomBytes(32));
  await bot.backsUp(own);
  assert.equal(d.host.port('backupService').state(), 'ok', 'a copy that is on its way stops no backup');
  const was = bytesIn(disk);
  assert.ok(Object.keys(was).length > 3);

  const name = manifestOf(c);
  const text = readFileSync(join(c.folder, name));
  const got = await sendPart(d.phone, name, text, { from: 0, of: text.length });
  assert.equal(reasonOf(got), 'place_other_key');
  await closeCopy(d.phone);
  assert.deepEqual(bytesIn(disk), was);
  assert.equal(d.mac.secrets.get('backup.key'), JSON.stringify(own));
});

test('restore.staging: it goes on after a stop, and what could not be put in place is as it was', async (t) => {
  const c = await takenAlong(t);
  const { d, disk } = await newBot(t);
  await openCopy(d.phone, c);
  await sendFile(d.phone, c, FORMAT);
  await handKey(d.phone, c.key);
  await sendFile(d.phone, c, { name: manifestOf(c), held: 0 });
  const db = `sets/${c.set}/db.age`;
  const whole = readFileSync(join(c.folder, db));
  await sendPart(d.phone, db, whole.subarray(0, PART), { from: 0, of: whole.length });
  await d.stop();

  const refuses = { 'backup.place_back': { error: 'conflict' } } as const;
  const [second, phone] = await startedAgain(t, { d, disk }, { fixtures: refuses });
  assert.deepEqual((await stateOf(phone)).wanted[0], { name: db, held: PART, size: whole.length });
  assert.equal((await sendAll(phone, c)).state, 'whole');
  await placeCopy(phone, c);
  await placementEnds(second);
  assert.deepEqual([(await stateOf(phone)).state, (await stateOf(phone)).reason], ['whole', 'conflict']);
  await second.stop();

  // Xinu Host has tried it, and has brought back what was here.
  const [third, at] = await startedAgain(t, { d, disk });
  await placeCopy(at, c);
  await placementEnds(third);
  assert.ok(asked(third), 'Xinu Host was asked after the restart');
  await third.stop();
  givenUp(d.root, 'set_damaged');
  const [fourth, last] = await startedAgain(t, { d, disk });
  assert.deepEqual([(await stateOf(last)).state, (await stateOf(last)).reason], ['whole', 'set_damaged']);
  await closeCopy(last);
  assert.ok(!existsSync(join(d.root, 'restore', 'incoming')));
  await until('its key has gone', () => !fourth.mac.secrets.has('backup.incoming'));
  assert.deepEqual(bytesIn(disk), {}, 'nothing of it was ever at the place of the backups');
});

const HOUR = 60 * 60_000;
test('restore.staging: a copy that nobody goes on with for a day ends by itself, whatever the clock does', async (t) => {
  const c = await takenAlong(t);
  const { d, disk } = await newBot(t);
  const begin = async (phone: ScriptedDevice): Promise<void> => {
    await openCopy(phone, c);
    await sendFile(phone, c, FORMAT);
    await handKey(phone, c.key);
  };
  await begin(d.phone);
  await d.waited(23 * HOUR);
  assert.equal((await stateOf(d.phone)).state, 'open');
  // Whoever goes on with it has another day.
  await sendFile(d.phone, c, { name: manifestOf(c), held: 0 });
  await d.waited(23 * HOUR);
  assert.equal((await stateOf(d.phone)).state, 'open');
  await d.waited(2 * HOUR);
  assert.equal((await stateOf(d.phone)).state, 'none');
  assert.ok(!existsSync(join(d.root, 'restore', 'incoming')));
  await until('its key has gone', () => !d.mac.secrets.has('backup.incoming'));
  const closed = d.rows("SELECT body FROM audit_log WHERE kind = 'restore.closed'");
  assert.deepEqual(
    closed.map((r) => JSON.parse(String(r['body'])) as unknown),
    [{ why: 'untouched' }],
  );

  // The clock goes back by two days. That makes nobody wait for three.
  await begin(d.phone);
  d.setClock(-48 * HOUR);
  await d.waited(2 * HOUR);
  assert.equal((await stateOf(d.phone)).state, 'open');
  await d.waited(25 * HOUR);
  assert.equal((await stateOf(d.phone)).state, 'none');

  // Over a time in which the computer was off.
  await begin(d.phone);
  await d.stop();
  const [next, phone] = await startedAgain(t, { d, disk }, { clockOff: 5 * 24 * HOUR });
  assert.equal((await stateOf(phone)).state, 'none');
  assert.ok(!existsSync(join(d.root, 'restore', 'incoming')));
  await until('its key has gone', () => !next.mac.secrets.has('backup.incoming'));
});

/** Set it to 9 for the size that R-725 names. That needs 30 GB of room, and a quarter of an hour. */
const COPY_GB = Number(process.env['XINU_COPY_GB'] ?? 0.0625);
const MB = 1024 * 1024;
/** As large as a part of the app. */
const PIECE = 8 * MB;
/** The memory that a copy of any size may cost. */
const MOST_MEMORY = 700 * MB;

/** Files of the copy that nobody has to keep: any part of them is made again from its place. */
class MadeFile {
  static readonly #base = randomBytes(PIECE);
  readonly #salt = randomBytes(8);
  readonly size: number;
  readonly sha256: string;
  constructor(size: number) {
    this.size = size;
    const hash = createHash('sha256');
    for (let from = 0; from < size; from += PIECE) hash.update(this.part(from));
    this.sha256 = hash.digest('hex');
  }
  get name(): string {
    return `blobs/${this.sha256}.age`;
  }
  part(from: number): Buffer {
    const bytes = Buffer.from(MadeFile.#base.subarray(0, Math.min(PIECE, this.size - from)));
    bytes.set(this.#salt);
    bytes.writeBigUInt64BE(BigInt(from), 8);
    return bytes;
  }
}

/** The same copy with these files in its manifest. */
const withFiles = (c: Copy, files: readonly MadeFile[]): Promise<void> =>
  changeManifest(c, (m) => ({
    blobs: [
      ...m.blobs,
      ...files.map((f) => ({ plain: randomBytes(32).toString('hex'), stored: f.sha256, size: f.size })),
    ],
  }));

/** From where the computer says that it stands, as the app does it: without an answer it asks again. `stopAt`: no further. */
async function sendMade(
  phone: ScriptedDevice,
  f: MadeFile,
  { stopAt = Infinity, sent = () => undefined }: { stopAt?: number; sent?: () => void } = {},
): Promise<void> {
  let held = (await stateOf(phone)).wanted.find((w) => w.name === f.name)?.held ?? f.size;
  for (let quiet = 0; held < stopAt;) {
    const part = held < f.size ? f.part(held) : new Uint8Array(0);
    const got = await sendPart(phone, f.name, part, { from: held, of: f.size }).catch(() => null);
    sent();
    if (got?.status === 200) {
      const { held: now, whole } = got.body as unknown as { held: number; whole: boolean };
      if (whole) return;
      held = now;
      quiet = 0;
      continue;
    }
    // It reads the whole file once more, and that can take longer than an answer may.
    assert.ok(got === null || ['busy', 'offset'].includes(String(reasonOf(got))), got?.bytes.toString());
    assert.ok(++quiet < 600, 'it never answers');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    held = (await stateOf(phone)).wanted.find((w) => w.name === f.name)?.held ?? f.size;
  }
}

test('copy.carried: a copy of many gigabytes comes back in parts, over a stop, and costs no memory', async (t) => {
  const c = await takenAlong(t);
  const whole = COPY_GB * 1024 * MB;
  // The first of nine gigabytes is longer than 32 bits can count.
  const files = [2, 4, 4].map((n) => new MadeFile(Math.ceil(whole / n / (2 * PIECE)) * 2 * PIECE));
  const [large, ...others] = files as [MadeFile, ...MadeFile[]];
  await withFiles(c, files);
  const { d, disk } = await newBot(t);
  await openCopy(d.phone, c);
  await sendFile(d.phone, c, FORMAT);
  await handKey(d.phone, c.key);
  const before = process.memoryUsage.rss();
  let most = 0;
  const sent = (): void => {
    most = Math.max(most, process.memoryUsage.rss() - before);
  };
  const began = Date.now();
  await sendFile(d.phone, c, { name: manifestOf(c), held: 0 });
  assert.ok((await stateOf(d.phone)).leftBytes > files.reduce((sum, f) => sum + f.size, 0));
  await sendMade(d.phone, large, { stopAt: large.size / 2, sent });
  await d.stop();

  const [, phone] = await startedAgain(t, { d, disk });
  assert.deepEqual((await stateOf(phone)).wanted[0], {
    ...{ name: large.name, held: large.size / 2, size: large.size },
  });
  await sendMade(phone, large, { sent });
  for (const f of others) await sendMade(phone, f, { sent });
  assert.equal((await sendAll(phone, c)).state, 'whole');
  const { copy, half } = sessionIn(d.root);
  for (const f of files) {
    assert.equal(statSync(join(copy, f.name)).size, f.size);
    assert.equal(await work.digest({ path: join(copy, f.name) }), f.sha256);
  }
  assert.deepEqual(readdirSync(half), []);
  t.diagnostic(
    `${COPY_GB} GB in ${Math.round((Date.now() - began) / 1000)} s, ${Math.round(most / MB)} MB more memory`,
  );
  assert.ok(most < MOST_MEMORY, `${Math.round(most / MB)} MB more memory`);
});

test('restore.staging: on a computer of the own there is no such way', async (t) => {
  const d = await wholeDaemon(t, []);
  await assert.rejects(d.phone.call('GET', PLACE), { code: 'unsupported' });
  const got = await sendPart(d.phone, 'claim.age', new Uint8Array(1), { from: 0, of: 1 });
  assert.equal(got.body['code'], 'unsupported');
  await assert.rejects(handKey(d.phone, await deriveBundle(randomBytes(32))), { code: 'unsupported' });
});

test('restore.staging: the address says which part it is, and one that cannot be is none', () => {
  assert.deepEqual(partOf({ from: 0, of: 20 }, 10), { from: 0, length: 10, total: 20 });
  assert.deepEqual(partOf({ from: 10, of: 20 }, 10), { from: 10, length: 10, total: 20 });
  assert.deepEqual(partOf({ from: 20, of: 20 }, 0), { from: 20, length: 0, total: 20 });
  for (const [from, of, length] of [
    [15, 20, 10],
    [20, 20, 1],
    [0, 20, 0],
    [21, 20, 0],
  ] as const)
    assert.throws(() => partOf({ from, of }, length), { code: 'invalid_argument' }, `${from} of ${of}`);
});
