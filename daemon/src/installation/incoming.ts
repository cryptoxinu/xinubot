import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  writeSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type { OwnerBody, OwnerSigned, RestorePart, RestorePartQuery, RestoreStaging } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { installIdIn, putMeta } from '../backup/claim.ts';
import { reasonOf, trouble } from '../backup/destination.ts';
import type { Backups } from '../backup/jobs.ts';
import {
  type BackupManifest,
  isNewer,
  readClaim,
  readFormat,
  readKept,
  readManifest,
} from '../backup/manifest.ts';
import { type KeyBundle, parseBundle } from '../backup/recovery-key.ts';
import { digestOf } from '../backup/seal.ts';
import { blobName, inSet, isStoredName, readSetName } from '../backup/set.ts';
import { WorkerLink } from '../backup/worker-link.ts';
import { DISK_FLOOR } from '../engine/disk.ts';
import { XinuError, diskError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import { readCopy } from '../ledger/copy.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { takeNewestLedger } from '../restore/newest.ts';
import { dropSessions, filesIn, intoPlace, sessionAt, sessionPlace, writeAbout } from '../restore/session.ts';
import type { Store, Tx } from '../store/index.ts';
import { newestSchema } from '../store/migrate.ts';
import { NEVER_USED, type Open, isNeverUsed, openIn, placing, putOpen } from './unused.ts';

/** The key of the copy in the Keychain, beside the one in force, until Xinu Host puts all of it in place. */
export const INCOMING_KEY = 'backup.incoming';
const FORMAT_FILE = 'format.json';
/** An answer names so many files at most. The device sends them and asks again. */
const NAMED = 200;
/** The most that a manifest or the ledger holds. A larger one is not ours. */
const MOST_TEXT = 256 * 1024 * 1024;
const MOST_FORMAT = 4096;
/** Up to this size no thread is started to read a file. */
const SMALL = 4 * 1024 * 1024;
/** Xinu Host ends this process within seconds. When it has not by then, it could not. */
const PLACED_MS = 10 * 60_000;
/** A copy that nobody goes on with ends by itself. */
const UNTOUCHED_MS = 24 * 60 * 60_000;
const LOOK_MS = 60 * 60_000;
/** A part comes every second, and not each of them is worth a write. */
const TOUCH_MS = 5 * 60_000;
const FINGERPRINT = /^[0-9a-f]{16}$/;

interface Choice {
  manifestSha256: string;
  missingSha256: string;
}
const sameCopy = (said: Said, seen: Partial<Choice>): void => {
  if (
    said.manifestSha256 === undefined ||
    said.missingSha256 === undefined ||
    said.manifestSha256 !== seen.manifestSha256 ||
    said.missingSha256 !== seen.missingSha256
  )
    throw new XinuError('approval_mismatch', 'signed for another manifest or other missing files');
};

type Said = Extract<OwnerBody, { kind: 'restore' }>;

/** A part as its address describes it. `from`: of the first byte. An empty part only asks to look at what is there. */
export interface Part {
  from: number;
  length: number;
  /** Of the whole file. */
  total: number;
}
export function partOf({ from, of }: RestorePartQuery, length: number): Part {
  if (from + length > of || (length === 0 && from !== of)) throw wrongPart();
  return { from, length, total: of };
}
const wrongPart = (): XinuError =>
  new XinuError('invalid_argument', 'the address does not say which part of the file this is');

/** A file that the manifest names. */
interface StoredFile {
  name: string;
  size: number;
  sha256: string;
}
interface Wanted {
  name: string;
  size?: number;
  sha256?: string;
  mayLack?: true;
}

export interface IncomingParts {
  backups: () => Pick<Backups, 'beside'>;
  store: () => Store;
  helper: () => Helper;
  clock: Clock;
  log: Logger;
  /** The data folder. */
  root: string;
  /** Free on the volume of the data. */
  free?: () => Promise<number>;
  /** Something of it is another now. */
  changed: () => void;
  /** It was ended because nobody went on with it. */
  ended: (t: Tx) => void;
}

/**
 * The person's own copy comes back (R-725). Everything that comes in goes into a folder of its own and is checked there:
 * the sealed files in parts, against the manifest that only the person's key opens; the key itself beside the one in
 * force; and the ledger, which is compared with the one at the place of the backups. That place is only read. Until Xinu
 * Host switches to all of it at once, to end it means that the folder and the key go, and nothing else has changed.
 */
export class Incoming {
  readonly #p: IncomingParts;
  #key: { id: string; bundle: KeyBundle } | null = null;
  #manifest: { id: string; choice: Choice; m: BackupManifest; files: Map<string, StoredFile> } | null = null;
  /** Whole and checked in the folder of this session, by name. Null: nobody has looked since the start. */
  #there: { id: string; files: Map<string, number> } | null = null;
  /** Until the key of the session before is gone, no other one is taken. */
  #dropping: Promise<void> = Promise.resolve();
  readonly #workers = new Set<WorkerLink>();
  #isBusy = false;
  #isOver = false;
  #late: { cancel(): void } | null = null;
  #look: { cancel(): void } | null = null;

  constructor(p: IncomingParts) {
    this.#p = p;
  }

  // -- What the owner signs

  /** In the transaction that spends the signature. The same word once more changes nothing. */
  open(t: Tx, said: Said): void {
    const { set, fingerprint, step, without } = said;
    const name = readSetName(set);
    // How many files it lacks is known only when it is here, and is signed for then.
    if (step !== 'open' || without !== 0 || name === null || !FINGERPRINT.test(fingerprint))
      throw new XinuError('invalid_argument', 'that names no copy');
    const now = this.#p.clock.now();
    if (name.at > now)
      throw new XinuError('conflict', 'the clock of this computer is behind the copy', {
        reason: 'clock_wrong',
      });
    const open = openIn(t);
    if (open !== null) {
      if (open.set === set && open.fingerprint === fingerprint) return;
      throw new XinuError('conflict', 'another copy is on its way here', { reason: 'restore_open' });
    }
    requireNeverUsed(t);
    const id = randomBytes(8).toString('hex');
    putOpen(t, { id, set, fingerprint, isPlacing: false, touchedAt: now }, now);
  }

  /** In the transaction that spends the second signature. `seen`: what stood here just before. */
  place(t: Tx, said: Said, seen: RestoreStaging): void {
    const open = openIn(t);
    if (open === null) throw none();
    if (open.isPlacing) throw placing();
    if (said.step !== 'place' || said.set !== open.set || said.fingerprint !== open.fingerprint)
      throw new XinuError('approval_mismatch', 'signed for another copy');
    if (seen.state !== 'whole')
      throw new XinuError('conflict', 'files of the copy are still missing', { reason: 'not_whole' });
    sameCopy(said, seen);
    if (said.without !== seen.lost)
      throw new XinuError('approval_mismatch', 'signed for a copy that lacks another number of files');
    requireNeverUsed(t);
    const { id, set, fingerprint } = open;
    const now = this.#p.clock.now();
    putOpen(t, { id, set, fingerprint, isPlacing: true, touchedAt: now }, now);
  }

  /** All of it is read once more where it lies now, and then Xinu Host switches to it. It ends this process. */
  async begin(authority: OwnerSigned, said: Said): Promise<void> {
    try {
      const { root } = this.#p;
      const open = this.#mustBeOpen();
      const key = await this.#keyOf(open);
      if (key === null) throw noKey();
      this.#forgetSeen();
      await this.#recheck(open, key);
      const { m, choice } = await this.#knownFiles(open, key);
      sameCopy(said, choice);
      await this.#atThePlace(key, (there, worker) =>
        takeNewestLedger(sessionPlace({ root, id: open.id, key, worker }), there, this.#p.clock.now()),
      );
      const { set, id } = open;
      const installId = this.#p.store().tx((t) => installIdIn(t, this.#p.clock.now()));
      writeAbout(root, id, { set, installId });
      const without = (m.lost ?? []).map((l) => l.plain);
      await this.#p.helper().call('backup.place_back', { authority, without, session: id });
      this.#late = this.#p.clock.setTimer(PLACED_MS, () => this.#failed('stopped'));
    } catch (e) {
      this.#p.log.error('installation.not_placed', e);
      this.#failed(whyOf(e));
    }
  }
  #failed(reason: string): void {
    if (this.#isOver) return;
    this.#p.store().tx((t) => this.#noteFailed(t, reason));
    this.#p.changed();
  }
  #noteFailed(t: Tx, reason: string): void {
    const open = openIn(t);
    if (open?.isPlacing === true) putOpen(t, { ...open, isPlacing: false, reason }, this.#p.clock.now());
  }

  // -- Its life

  /** At a start. A copy that was being put in place and is not has come back from there: Xinu Host has left word why. */
  reconcile(t: Tx): void {
    // An earlier build could keep the mark after the owner edited their roster.
    if (isNeverUsed(t) && this.#p.store().ownerState({ key: 'roster' }).length > 0)
      putMeta(t, NEVER_USED, null, this.#p.clock.now());
    const note = join(this.#p.root, 'restore', 'given-up.json');
    this.#noteFailed(t, reasonIn(note));
    rmSync(note, { force: true });
    this.#endUntouched(t);
    dropSessions(this.#p.root, openIn(t)?.id);
  }
  /** After it, once Xinu Host answers. */
  async work(): Promise<void> {
    if (this.#p.store().readTx(openIn) === null) await this.#dropKey();
    this.#watch();
  }
  #watch(): void {
    if (this.#isOver) return;
    this.#look = this.#p.clock.setTimer(LOOK_MS, () => {
      const hasEnded = !this.#isBusy && this.#p.store().tx((t) => this.#endUntouched(t));
      if (hasEnded) this.forget();
      this.#watch();
    });
  }
  /** Whether nobody has gone on with it for a day. Then it is over, and what had come goes. */
  #endUntouched(t: Tx): boolean {
    const open = openIn(t);
    if (open === null || open.isPlacing) return false;
    const now = this.#p.clock.now();
    // The clock was set back since. It counts from now on.
    if (open.touchedAt > now) putOpen(t, { ...open, touchedAt: now }, now);
    if (now - open.touchedAt < UNTOUCHED_MS) return false;
    putOpen(t, null, now);
    this.#p.ended(t);
    return true;
  }
  #touch(t: Tx): void {
    const [open, now] = [openIn(t), this.#p.clock.now()];
    if (open !== null && Math.abs(now - open.touchedAt) > TOUCH_MS)
      putOpen(t, { ...open, touchedAt: now }, now);
  }

  /** The person does not want it any more. In the transaction that ends it. */
  closed(t: Tx): boolean {
    const open = openIn(t);
    if (open?.isPlacing === true) throw placing();
    if (this.#isBusy) throw busy();
    putOpen(t, null, this.#p.clock.now());
    return open !== null;
  }
  /** After it. */
  forget(): void {
    dropSessions(this.#p.root);
    this.#forgetSeen();
    this.#key = null;
    this.#dropping = this.#dropKey();
  }
  async #dropKey(): Promise<void> {
    try {
      await this.#p.helper().call('system.secret_delete', { name: INCOMING_KEY });
    } catch (e) {
      // It opens nothing that is here, and the next start tries again.
      this.#p.log.error('installation.key_stays', e);
    }
  }
  async stop(): Promise<void> {
    this.#isOver = true;
    this.#late?.cancel();
    this.#look?.cancel();
    await Promise.all([...this.#workers].map((w) => w.end()));
  }
  #forgetSeen(): void {
    this.#manifest = null;
    this.#there = null;
  }

  // -- The key

  /** Of a value that a device sends under the name of `INCOMING_KEY`, before it goes to the Keychain. */
  async checkKey(value: string): Promise<void> {
    await this.#dropping;
    const open = this.#mustBeOpen();
    let bundle;
    try {
      bundle = await parseBundle(value);
    } catch {
      // What was wrong with it could quote it.
      throw new XinuError('invalid_argument', 'this is no working key of a recovery key');
    }
    if (bundle.fingerprint !== open.fingerprint) throw trouble('other_key');
  }
  tookKey(t: Tx): void {
    this.#key = null;
    this.#touch(t);
  }
  /** Null: it is not here yet. */
  async #keyOf(open: Open): Promise<KeyBundle | null> {
    if (this.#key?.id === open.id) return this.#key.bundle;
    let value;
    try {
      ({ value } = await this.#p.helper().call('system.secret_get', { name: INCOMING_KEY }));
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return null;
      throw e;
    }
    const bundle = await parseBundle(value);
    // Of a copy that was closed before this one.
    if (bundle.fingerprint !== open.fingerprint) return null;
    this.#key = { id: open.id, bundle };
    return bundle;
  }

  // -- The files

  async state(): Promise<RestoreStaging> {
    const { open, isUsed } = this.#p.store().readTx((r) => ({ open: openIn(r), isUsed: !isNeverUsed(r) }));
    const nothing = { wanted: [], left: 0, leftBytes: 0, lost: 0 };
    if (open === null) return { state: 'none', ...nothing, ...(isUsed ? { reason: 'data_present' } : {}) };
    const { set, fingerprint, isPlacing } = open;
    const which = { set, fingerprint };
    const why = open.reason === undefined ? {} : { reason: open.reason };
    if (isPlacing) return { state: 'placing', ...which, ...nothing };
    try {
      const key = await this.#keyOf(open);
      const { wanted, lost, choice } = await this.#wanted(open, key);
      const needed = wanted.filter((f) => f.mayLack !== true);
      const half = this.#half(open);
      const heldOf = (name: string): number => (name === half ? this.#held(open, name) : 0);
      return {
        state: key !== null && needed.length === 0 ? 'whole' : 'open',
        ...{ ...which, left: needed.length, lost },
        ...(needed.length === 0 ? choice : {}),
        ...(key === null ? { needsKey: true } : {}),
        leftBytes: needed.reduce((sum, f) => sum + Math.max(0, (f.size ?? 0) - heldOf(f.name)), 0),
        wanted: wanted
          // What was begun goes on first, as nothing else is taken before.
          .toSorted((a, b) => Number(b.name === half) - Number(a.name === half))
          .slice(0, NAMED)
          .map(({ name, size, mayLack }) => ({
            ...{ name, held: heldOf(name) },
            ...(size === undefined ? {} : { size }),
            ...(mayLack === undefined ? {} : { mayLack }),
          })),
        ...why,
      };
    } catch (e) {
      const reason = reasonOf(e);
      if (reason === undefined) throw e;
      return { state: 'open', ...which, ...nothing, reason };
    }
  }

  /** `name`: as in the address, with `:` for each `/`. */
  async part(name: string, part: Part, bytes: AsyncIterable<Uint8Array>): Promise<RestorePart> {
    if (this.#isBusy) throw busy();
    this.#isBusy = true;
    try {
      return await this.#take(name.replaceAll(':', '/'), part, bytes);
    } catch (e) {
      throw diskError(e);
    } finally {
      this.#isBusy = false;
    }
  }

  async #take(
    name: string,
    { from, length, total }: Part,
    bytes: AsyncIterable<Uint8Array>,
  ): Promise<RestorePart> {
    const open = this.#mustBeOpen();
    if (open.isPlacing) throw placing();
    if (!isStoredName(name)) throw strange();
    const key = await this.#keyOf(open);
    const file = await this.#asked(name, open, key);
    if (file === 'there') return { held: total, whole: true };
    const most = name === FORMAT_FILE ? MOST_FORMAT : MOST_TEXT;
    if (total > (file.size ?? most) || (file.size !== undefined && total !== file.size))
      throw new XinuError('invalid_argument', 'the file of the copy has another size');
    const other = this.#half(open);
    if (other !== null && other !== name)
      throw new XinuError('conflict', 'another file was begun', { reason: 'other_file', name: other });
    const held = this.#held(open, name);
    if (from !== held)
      throw new XinuError('conflict', 'the part begins at another byte', { reason: 'offset', held });
    const path = this.#halfAt(open, name);
    if (length > 0) {
      await this.#room(total - held);
      await append(path, bytes, { from, length });
    }
    this.#p.store().tx((t) => this.#touch(t));
    if (from + length < total) return { held: from + length, whole: false };
    await this.#finish(open, key, file, path);
    this.#p.changed();
    return { held: total, whole: true };
  }

  /** All of it has come. What does not hold goes, and is sent again from the beginning. */
  async #finish(open: Open, key: KeyBundle | null, file: Wanted, path: string): Promise<void> {
    const { name } = file;
    const size = existsSync(path) ? statSync(path).size : 0;
    try {
      await this.#check(open, key, file, path);
    } catch (e) {
      const reason = reasonOf(e) ?? '';
      // Without room it is right all the same, and is looked at again.
      if (DAMAGED.includes(reason) || NEWER.includes(reason)) rmSync(path, { force: true });
      throw DAMAGED.includes(reason) ? damagedOnTheWay() : e;
    }
    intoPlace(path, join(sessionAt(this.#p.root, open.id).copy, name));
    this.#files(open).set(name, size);
  }
  async #check(open: Open, key: KeyBundle | null, file: Wanted, path: string): Promise<void> {
    const { name, sha256 } = file;
    if (sha256 !== undefined) {
      const isSmall = (file.size ?? 0) <= SMALL;
      const is = isSmall ? await digestOf(path) : await this.#with((w) => w.do('digest', { path }));
      if (is !== sha256) throw damagedOnTheWay();
      return;
    }
    if (name === FORMAT_FILE) {
      const { fingerprint } = readFormat(readFileSync(path, 'utf8'));
      if (fingerprint !== open.fingerprint) throw trouble('other_key');
      return;
    }
    if (key === null) throw noKey();
    const text = await this.#text(path, key);
    if (name === 'claim.age') readClaim(text);
    else if (name === 'ledger.age') readCopy(text);
    else if (name === inSet(open.set, 'kept.age')) readKept(text, open.set);
    else {
      const m = readManifest(text, open.set);
      // Both before anything large is sent for nothing.
      if (m.schemaVersion > newestSchema()) isNewer();
      if ((m.lost ?? []).length > 10_000) throw trouble('blob_missing');
      await this.#mayFollow(key);
      await this.#fits(open, m);
    }
  }

  /** The bot goes on with the backups at the place that is here now. One of somebody else, or under another key, stays theirs. */
  async #mayFollow(key: KeyBundle): Promise<void> {
    try {
      await this.#atThePlace(key, async (place) => {
        if ((await place.to.stat()).present) await place.checkFormat({ write: false });
      });
    } catch (e) {
      if (reasonOf(e) === 'place_other_key') throw e;
      // Whether it is there at all is asked again before the switch.
      this.#p.log.error('installation.place_unread', e);
    }
  }
  /** What lies at the place of the backups under this key. It is only read. */
  async #atThePlace<T>(
    key: KeyBundle,
    fn: (...b: [Parameters<typeof takeNewestLedger>[1], WorkerLink]) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.#p.backups().beside(key, ({ place, worker }) => fn(place, worker));
    } catch (e) {
      if (reasonOf(e) !== 'other_key') throw e;
      throw new XinuError('conflict', 'the place for backups holds those of another recovery key', {
        reason: 'place_other_key',
      });
    }
  }

  /** The manifest says how large all of it is. Opened, it lies here a second time. */
  async #fits(open: Open, m: BackupManifest): Promise<void> {
    const there = this.#files(open);
    const files = filesOf(m);
    const missing = files.reduce((sum, f) => sum + (there.get(f.name) === f.size ? 0 : f.size), 0);
    const all = files.reduce((sum, f) => sum + f.size, 0);
    const largest = files.reduce((most, f) => Math.max(most, f.size), 0);
    const needs = missing + all + largest + DISK_FLOOR;
    const free = await this.#free();
    if (free < needs) throw noRoom(free, needs);
  }
  async #room(bytes: number): Promise<void> {
    const free = await this.#free();
    if (free < bytes + DISK_FLOOR) throw noRoom(free, bytes + DISK_FLOOR);
  }
  async #free(): Promise<number> {
    if (this.#p.free !== undefined) return this.#p.free();
    const { bavail, bsize } = await statfs(this.#p.root);
    return bavail * bsize;
  }

  /** Each file as it lies on the disk now. What does not hold goes and is wanted again. */
  async #recheck(open: Open, key: KeyBundle): Promise<void> {
    const { copy } = sessionAt(this.#p.root, open.id);
    const drop = (names: readonly string[]): void => {
      if (names.length === 0) return;
      for (const name of names) rmSync(join(copy, name), { force: true });
      this.#forgetSeen();
      throw damagedOnTheWay();
    };
    const isHere = (name: string): boolean => existsSync(join(copy, name));
    const bad: string[] = [];
    for (const name of [FORMAT_FILE, inSet(open.set, 'manifest.age'), ...besideOf(open.set)].filter(isHere))
      try {
        const path = join(copy, name);
        if (name === FORMAT_FILE) readFormat(readFileSync(path, 'utf8'));
        else await this.#text(path, key);
      } catch (e) {
        if (!DAMAGED.includes(reasonOf(e) ?? '')) throw e;
        bad.push(name);
      }
    drop(bad);
    const { files } = await this.#knownFiles(open, key);
    await this.#with(async (worker) => {
      for (const { name, sha256 } of files.values())
        if ((await worker.do('digest', { path: join(copy, name) })) !== sha256) bad.push(name);
    });
    drop(bad);
  }

  /** What the copy still lacks here. The mark of its format is first, and the manifest second: only it names the rest. */
  async #wanted(
    open: Open,
    key: KeyBundle | null,
  ): Promise<{ wanted: Wanted[]; lost: number; choice?: Choice }> {
    const there = this.#files(open);
    if (!there.has(FORMAT_FILE)) return { wanted: [{ name: FORMAT_FILE }], lost: 0 };
    if (key === null) return { wanted: [], lost: 0 };
    const manifest = inSet(open.set, 'manifest.age');
    if (!there.has(manifest)) return { wanted: [{ name: manifest }], lost: 0 };
    const { m, files, choice } = await this.#knownFiles(open, key);
    const beside = besideOf(open.set).filter((name) => !there.has(name));
    return {
      // After any partial file, ask for what blocks the restore before files the device may never have had.
      wanted: [
        ...[...files.values()].filter((f) => there.get(f.name) !== f.size),
        ...beside.map((name) => ({ name, mayLack: true as const })),
      ],
      lost: (m.lost ?? []).length,
      choice,
    };
  }
  /** The file of this name as it is still to come, or that it is there. */
  async #asked(name: string, open: Open, key: KeyBundle | null): Promise<Wanted | 'there'> {
    const there = this.#files(open);
    const manifest = inSet(open.set, 'manifest.age');
    if (name === FORMAT_FILE) return there.has(name) ? 'there' : { name };
    if (!there.has(FORMAT_FILE))
      throw new XinuError('conflict', 'the mark of the format comes first', { reason: 'no_format' });
    if (key === null) throw noKey();
    if ([manifest, ...besideOf(open.set)].includes(name)) return there.has(name) ? 'there' : { name };
    if (!there.has(manifest))
      throw new XinuError('conflict', 'the manifest of the copy comes first', { reason: 'no_manifest' });
    const file = (await this.#knownFiles(open, key)).files.get(name);
    if (file === undefined) throw strange();
    return there.get(name) === file.size ? 'there' : file;
  }

  async #knownFiles(
    open: Open,
    key: KeyBundle,
  ): Promise<{ m: BackupManifest; choice: Choice; files: Map<string, StoredFile> }> {
    if (this.#manifest?.id === open.id) return this.#manifest;
    const path = join(sessionAt(this.#p.root, open.id).copy, inSet(open.set, 'manifest.age'));
    if (!existsSync(path))
      throw new XinuError('conflict', 'the manifest is missing', { reason: 'not_whole' });
    const m = readManifest(await this.#text(path, key), open.set);
    const choice = {
      manifestSha256: await digestOf(path),
      missingSha256: sha256Hex(
        (m.lost ?? [])
          .map((l) => l.plain)
          .sort()
          .join('\n'),
      ),
    };
    this.#manifest = { id: open.id, m, choice, files: new Map(filesOf(m).map((f) => [f.name, f])) };
    return this.#manifest;
  }

  // -- Here

  #mustBeOpen(): Open {
    const open = this.#p.store().readTx(openIn);
    if (open === null) throw none();
    return open;
  }
  #text(path: string, key: KeyBundle): Promise<string> {
    return this.#with((worker) => worker.do('openText', { from: path, key, most: MOST_TEXT }));
  }
  /** With a thread, which starts with its first order. */
  async #with<T>(fn: (worker: WorkerLink) => Promise<T>): Promise<T> {
    if (this.#isOver) throw trouble('stopped');
    const worker = new WorkerLink();
    this.#workers.add(worker);
    try {
      return await fn(worker);
    } finally {
      this.#workers.delete(worker);
      await worker.end();
    }
  }
  #files(open: Open): Map<string, number> {
    if (this.#there?.id !== open.id) {
      const found = filesIn(sessionAt(this.#p.root, open.id).copy);
      this.#there = { id: open.id, files: new Map(found.map((f) => [f.name, f.size])) };
    }
    return this.#there.files;
  }
  /** A name of a set holds `/`, and the file that is on its way none. */
  #halfAt(open: Open, name: string): string {
    const { half } = sessionAt(this.#p.root, open.id);
    mkdirSync(half, { recursive: true, mode: 0o700 });
    return join(half, name.replaceAll('/', ':'));
  }
  #half(open: Open): string | null {
    const { half } = sessionAt(this.#p.root, open.id);
    return existsSync(half) ? (readdirSync(half)[0]?.replaceAll(':', '/') ?? null) : null;
  }
  #held(open: Open, name: string): number {
    const path = this.#halfAt(open, name);
    return existsSync(path) ? statSync(path).size : 0;
  }
}

/** A copy can be without them. */
const besideOf = (set: string): string[] => ['claim.age', 'ledger.age', inSet(set, 'kept.age')];
const filesOf = (m: BackupManifest): StoredFile[] => [
  ...m.files.map(({ name, size, sha256 }) => ({ name: inSet(m.set, name), size, sha256 })),
  ...m.blobs.map(({ stored, size }) => ({ name: blobName(stored), size, sha256: stored })),
];
function requireNeverUsed(t: Tx): void {
  if (!isNeverUsed(t))
    throw new XinuError('conflict', 'a copy comes back only to a bot that nobody has used yet', {
      reason: 'data_present',
    });
}

/** The bytes go behind those that are there. When they are not the ones that were signed for, none of them stays. */
async function append(
  path: string,
  bytes: AsyncIterable<Uint8Array>,
  { from, length }: { from: number; length: number },
): Promise<void> {
  const file = openSync(path, 'a', 0o600);
  let size = 0;
  try {
    for await (const chunk of bytes) {
      size += chunk.length;
      for (let done = 0; done < chunk.length;) done += writeSync(file, chunk, done);
    }
    if (size !== length) throw wrongPart();
    fsyncSync(file);
  } catch (e) {
    truncateSync(path, from);
    throw e;
  } finally {
    closeSync(file);
  }
}

/** What Xinu Host has left when it brought back what was here before. */
function reasonIn(note: string): string {
  try {
    const { error } = JSON.parse(readFileSync(note, 'utf8')) as { error?: unknown };
    return typeof error === 'string' && /^[a-z_]{1,64}$/.test(error) ? error : 'stopped';
  } catch {
    // Nothing was begun there, or nobody can say more.
    return 'stopped';
  }
}
function whyOf(e: unknown): string {
  return reasonOf(e) ?? (e instanceof XinuError ? e.code : 'failed');
}

/** The file itself is wrong, and not the place or the key. */
const DAMAGED: readonly string[] = ['set_damaged', 'set_forged', 'not_as_sent'];
const NEWER: readonly string[] = ['format_newer', 'schema_newer', 'other_key'];
const damagedOnTheWay = (): XinuError =>
  new XinuError('tool_failed', 'the file is not as it was in the copy', { reason: 'not_as_sent' });
const noRoom = (free: number, needs: number): XinuError =>
  new XinuError('disk_low', 'there is no room for this copy', { reason: 'no_room', free, needs });
const none = (): XinuError => new XinuError('conflict', 'no copy is on its way here', { reason: 'not_open' });
const noKey = (): XinuError =>
  new XinuError('conflict', 'the working key of the copy is not here yet', { reason: 'needs_key' });
const busy = (): XinuError =>
  new XinuError('conflict', 'another part is still on its way', { reason: 'busy' });
const strange = (): XinuError => new XinuError('not_found', 'the copy has no such file');
