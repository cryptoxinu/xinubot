import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { OwnerBody, OwnerSigned, RestorePart, RestoreStaging } from '@xinu/proto';
import { metaOf, putMeta } from '../backup/claim.ts';
import { reasonOf, trouble } from '../backup/destination.ts';
import type { Backups } from '../backup/jobs.ts';
import { type BackupManifest, readClaim, readKept, readManifest } from '../backup/manifest.ts';
import type { SealedPlace } from '../backup/place.ts';
import type { Bringing } from '../backup/service.ts';
import { blobName, inSet, isStoredName, readSetName } from '../backup/set.ts';
import { flushFolder } from '../bots/git/objects.ts';
import { DISK_FLOOR } from '../engine/disk.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError, diskError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import { readCopy } from '../ledger/copy.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';

const KEY = 'restore_staging';
/** An answer names so many files at most. The device sends them and asks again. */
const NAMED = 200;
/** What a place for backups keeps free beside a new file. */
const SPARE = 64 * 1024 * 1024;
/** The most that a manifest or the ledger holds. A larger one is not ours. */
const MOST_TEXT = 256 * 1024 * 1024;
/** Xinu Host ends this process within seconds. When it has not by then, it could not. */
const PLACED_MS = 10 * 60_000;
const FINGERPRINT = /^[0-9a-f]{16}$/;

type Said = Extract<OwnerBody, { kind: 'restore' }>;
/** What the owner has signed for. `reason`: why the last try to put it in place did not work. */
interface Open {
  set: string;
  fingerprint: string;
  isPlacing: boolean;
  reason?: string;
}
const openIn = (r: Reader): Open | null => {
  const text = metaOf(r, KEY);
  return text === null ? null : (JSON.parse(text) as Open);
};
const putOpen = (t: Tx, open: Open | null, now: number): void =>
  putMeta(t, KEY, open === null ? null : JSON.stringify(open), now);

/** Whether a copy is on its way here. Until it is over, no backup is made and nothing is cleared at the place of them. */
export const bringsIn = (r: Reader): boolean => metaOf(r, KEY) !== null;

/** A part as its head describes it. `from`: of the first byte. An empty part only asks to look at what is there. */
export interface PartHead {
  from: number;
  length: number;
  /** Of the whole file. */
  total: number;
}
/** From `bytes 0-99/500`. A part without a byte has a star in the place of the two numbers. */
export function partHead(range: string | undefined, length: number): PartHead {
  const found = /^bytes (?:(\d{1,15})-(\d{1,15})|\*)\/(\d{1,15})$/.exec(range ?? '');
  const [first, last, total] = [found?.[1], found?.[2], Number(found?.[3])];
  if (found === null) throw wrongPart();
  if (first === undefined || last === undefined) {
    if (length !== 0) throw wrongPart();
    return { from: total, length: 0, total };
  }
  const from = Number(first);
  if (length === 0 || Number(last) - from + 1 !== length || from + length > total) throw wrongPart();
  return { from, length, total };
}
const wrongPart = (): XinuError =>
  new XinuError('invalid_argument', 'the head does not say which part of the file this is');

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
  backups: () => Pick<Backups, 'bring' | 'state' | 'begin'>;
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
}

/**
 * The person's own copy comes back (R-725): the way of `Relay` the other way round. Each sealed file goes from their device
 * to the place of the backups that the operator gave, in parts, and is checked against the manifest that only their key
 * opens. One file at most lies here on its way. What tells a set from half of one goes there last, so that nobody ever
 * takes a copy for whole that is not. Then Xinu Host begins the same restore as on a Mac of the owner's.
 */
export class Incoming {
  readonly #p: IncomingParts;
  readonly #folder: string;
  #manifest: BackupManifest | null = null;
  /** At the place of the backups, by name. Null: nobody has looked since the start. */
  #there: Map<string, number> | null = null;
  #byName: { of: BackupManifest | null; files: Map<string, Omit<StoredFile, 'name'>> } | null = null;
  #isBusy = false;
  #isOver = false;
  #late: { cancel(): void } | null = null;

  constructor(p: IncomingParts) {
    this.#p = p;
    this.#folder = join(p.root, 'restore', 'incoming');
  }

  // -- What the owner signs

  /** In the transaction that spends the signature. The same word once more changes nothing. */
  open(t: Tx, said: Said): void {
    const { set, fingerprint, step } = said;
    const name = readSetName(set);
    if (step !== 'open' || name === null || !FINGERPRINT.test(fingerprint))
      throw new XinuError('invalid_argument', 'that names no copy');
    if (name.at > this.#p.clock.now())
      throw new XinuError('conflict', 'the clock of this computer is behind the copy', {
        reason: 'clock_wrong',
      });
    const open = openIn(t);
    if (open !== null) {
      if (open.set === set && open.fingerprint === fingerprint) return;
      throw new XinuError('conflict', 'another copy is on its way here', { reason: 'restore_open' });
    }
    if (hasLived(t))
      throw new XinuError('conflict', 'a copy comes back only to a bot that is still empty', {
        reason: 'data_present',
      });
    putOpen(t, { set, fingerprint, isPlacing: false }, this.#p.clock.now());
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
    if (said.without !== seen.lost)
      throw new XinuError('approval_mismatch', 'signed for a copy that lacks another number of files');
    if (hasLived(t))
      throw new XinuError('conflict', 'this bot is not empty any more', { reason: 'data_present' });
    const { set, fingerprint } = open;
    putOpen(t, { set, fingerprint, isPlacing: true }, this.#p.clock.now());
  }

  /** The files that make a set whole go there, and then Xinu Host takes over. It ends this process. */
  async begin(authority: OwnerSigned): Promise<void> {
    try {
      const without = await this.#bring(async (b, open) => {
        const m = await this.#known(b, open);
        await b.place.checkFormat({ write: true });
        for (const name of lastOf(open.set)) await this.#putLast(b, name);
        return (m.lost ?? []).map((l) => l.plain);
      });
      await this.#p.helper().call('backup.place_back', { authority, without });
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
    if (open !== null) putOpen(t, { ...open, isPlacing: false, reason }, this.#p.clock.now());
  }

  /** At a start. A copy that was being put in place and is not has come back from there: Xinu Host has left word why. */
  reconcile(t: Tx): void {
    const open = openIn(t);
    if (open === null) {
      rmSync(this.#folder, { recursive: true, force: true });
      return;
    }
    const note = join(this.#p.root, 'restore', 'given-up.json');
    if (open.isPlacing) this.#noteFailed(t, reasonIn(note));
    rmSync(note, { force: true });
  }
  stop(): void {
    this.#isOver = true;
    this.#late?.cancel();
  }

  // -- The files

  async state(): Promise<RestoreStaging> {
    const { open, isUsed } = this.#p.store().readTx((r) => ({ open: openIn(r), isUsed: hasLived(r) }));
    const nothing = { wanted: [], left: 0, leftBytes: 0, lost: 0 };
    if (open === null) return { state: 'none', ...nothing, ...(isUsed ? { reason: 'data_present' } : {}) };
    const { set, fingerprint, isPlacing } = open;
    const which = { set, fingerprint };
    const why = open.reason === undefined ? {} : { reason: open.reason };
    if (isPlacing) return { state: 'placing', ...which, ...nothing };
    // The operator has given no place yet, or the key is not here.
    if (this.#p.backups().state() === 'not_configured')
      return { state: 'open', ...which, ...nothing, reason: 'not_configured' };
    try {
      const { wanted, lost } = await this.#bring((b) => this.#wanted(b, open));
      const needed = wanted.filter((f) => f.mayLack !== true);
      const half = this.#half();
      const heldOf = (name: string): number => (name === half ? this.#held(name) : 0);
      return {
        state: needed.length === 0 ? 'whole' : 'open',
        ...{ ...which, left: needed.length, lost },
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
  async part(name: string, head: PartHead, bytes: AsyncIterable<Uint8Array>): Promise<RestorePart> {
    if (this.#isBusy) throw busy();
    this.#isBusy = true;
    try {
      return await this.#take(name.replaceAll(':', '/'), head, bytes);
    } catch (e) {
      throw diskError(e);
    } finally {
      this.#isBusy = false;
    }
  }

  async #take(
    name: string,
    { from, length, total }: PartHead,
    bytes: AsyncIterable<Uint8Array>,
  ): Promise<RestorePart> {
    const open = this.#p.store().readTx(openIn);
    if (open === null) throw none();
    if (open.isPlacing) throw placing();
    if (!isStoredName(name)) throw strange();
    const file = await this.#asked(name, open);
    if (file === 'there') return { held: total, whole: true };
    if (total > (file.size ?? MOST_TEXT) || (file.size !== undefined && total !== file.size))
      throw new XinuError('invalid_argument', 'the file of the copy has another size');
    const other = this.#half();
    if (other !== null && other !== name)
      throw new XinuError('conflict', 'another file was begun', { reason: 'other_file', name: other });
    const held = this.#held(name);
    if (from !== held)
      throw new XinuError('conflict', 'the part begins at another byte', { reason: 'offset', held });
    const path = this.#at('half', name);
    if (length > 0) {
      await this.#room(total - held);
      await append(path, bytes, { from, length });
    }
    if (from + length < total) return { held: from + length, whole: false };
    await this.#bring((b) => this.#finish(b, open, file, path));
    this.#p.changed();
    return { held: total, whole: true };
  }

  /** All of it has come. What does not hold goes, and is sent again from the beginning. */
  async #finish(b: Bringing, open: Open, file: Wanted, path: string): Promise<void> {
    const { place, worker, key } = b;
    const { name } = file;
    const size = existsSync(path) ? statSync(path).size : 0;
    try {
      if (file.sha256 !== undefined) {
        const { sha256 } = file;
        if ((await worker.do('digest', { path })) !== sha256) throw damagedOnTheWay();
        await this.#hasRoom(place, size);
        await send(b, name, path, sha256);
        this.#there?.set(name, size);
        rmSync(path, { force: true });
        return;
      }
      const text = await worker.do('openText', { from: path, key, most: MOST_TEXT });
      if (name === 'claim.age') readClaim(text);
      else if (name === 'ledger.age') readCopy(text);
      else if (name === inSet(open.set, 'kept.age')) readKept(text, open.set);
      else await this.#fits(place, readManifest(text, open.set));
    } catch (e) {
      if (DAMAGED.includes(reasonOf(e) ?? '')) {
        rmSync(path, { force: true });
        throw damagedOnTheWay();
      }
      throw e;
    }
    const whole = this.#at('whole', name);
    renameSync(path, whole);
    flushFolder(dirname(whole));
  }

  /** The manifest says how large all of it is. Before anything large is sent for nothing. */
  async #fits(place: SealedPlace, m: BackupManifest): Promise<void> {
    if ((m.lost ?? []).length > 10_000) throw trouble('blob_missing');
    const there = await this.#look(place);
    const files = filesOf(m);
    const missing = files.reduce((sum, f) => sum + (there.get(f.name) === f.size ? 0 : f.size), 0);
    const all = files.reduce((sum, f) => sum + f.size, 0);
    const largest = files.reduce((most, f) => Math.max(most, f.size), 0);
    // Opened, all of it lies here, and each file is there twice for a moment: sealed and open.
    const here = all + 2 * largest + DISK_FLOOR;
    const { freeBytes, sameVolumeAsData } = await place.to.stat();
    const free = await this.#free();
    const isShort = (free: number, needs: number): void => {
      if (free < needs) throw noRoom(free, needs);
    };
    isShort(free, here + (sameVolumeAsData ? missing : 0));
    if (freeBytes !== null) isShort(freeBytes, missing + SPARE + (sameVolumeAsData ? here : 0));
    this.#manifest = m;
  }
  async #hasRoom(place: SealedPlace, size: number): Promise<void> {
    const { present, freeBytes } = await place.to.stat();
    if (!present) throw trouble('destination_missing');
    if (freeBytes !== null && freeBytes < size + SPARE) throw noRoom(freeBytes, size + SPARE);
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

  /** What the copy still lacks here, the manifest first: what else belongs to it is known only from there. */
  async #wanted(b: Bringing, open: Open): Promise<{ wanted: Wanted[]; lost: number }> {
    const manifest = inSet(open.set, 'manifest.age');
    if (!this.#isWhole(manifest)) return { wanted: [{ name: manifest }], lost: 0 };
    const m = await this.#known(b, open);
    const there = await this.#look(b.place);
    const beside = besideOf(open.set).filter((name) => !this.#isWhole(name));
    return {
      wanted: [
        ...beside.map((name) => ({ name, mayLack: true as const })),
        ...filesOf(m).filter((f) => there.get(f.name) !== f.size),
      ],
      lost: (m.lost ?? []).length,
    };
  }
  /** The file of this name as it is still to come, or that it is there. */
  async #asked(name: string, open: Open): Promise<Wanted | 'there'> {
    if (lastOf(open.set).includes(name)) return this.#isWhole(name) ? 'there' : { name };
    if (!this.#isWhole(inSet(open.set, 'manifest.age')))
      throw new XinuError('conflict', 'the manifest of the copy comes first', { reason: 'no_manifest' });
    // A large file has a thousand parts, and only the first after a start looks at the place of the backups.
    const known = this.#manifest?.set === open.set && this.#there !== null;
    if (!known)
      await this.#bring(async (b) => {
        await this.#known(b, open);
        await this.#look(b.place);
      });
    const file = this.#files().get(name);
    if (file === undefined) throw strange();
    return this.#there?.get(name) === file.size ? 'there' : { name, ...file };
  }

  /** By name. */
  #files(): Map<string, Omit<StoredFile, 'name'>> {
    const m = this.#manifest;
    if (this.#byName?.of !== m)
      this.#byName = {
        of: m,
        files: new Map(m === null ? [] : filesOf(m).map(({ name, ...f }) => [name, f])),
      };
    return this.#byName.files;
  }
  async #known({ worker, key }: Bringing, open: Open): Promise<BackupManifest> {
    if (this.#manifest?.set === open.set) return this.#manifest;
    const path = this.#at('whole', inSet(open.set, 'manifest.age'));
    if (!existsSync(path))
      throw new XinuError('conflict', 'the manifest is missing', { reason: 'not_whole' });
    const text = await worker.do('openText', { from: path, key, most: MOST_TEXT });
    this.#manifest = readManifest(text, open.set);
    return this.#manifest;
  }
  async #look(place: SealedPlace): Promise<Map<string, number>> {
    if (this.#there !== null) return this.#there;
    const found = [...(await place.to.list('blobs/')), ...(await place.to.list('sets/'))];
    this.#there = new Map(found.map((f) => [f.name, f.size]));
    // A kill can come between the last copy and the moment when the file goes from here.
    const half = this.#half();
    if (half !== null && this.#there.get(half) === this.#held(half))
      rmSync(this.#at('half', half), { force: true });
    return this.#there;
  }

  /** What lay there under the same name is kept until the end, so that it can come back. */
  async #putLast(b: Bringing, name: string): Promise<void> {
    const path = this.#at('whole', name);
    if (!existsSync(path)) return;
    const note = this.#at('put', name);
    if (!existsSync(note)) {
      const before = this.#at('before', name);
      rmSync(before, { force: true });
      await b.place.raw(name, before);
      writeFileSync(note, '', { mode: 0o600, flush: true });
      flushFolder(dirname(note));
    }
    await send(b, name, path);
  }

  // -- The end without it

  /**
   * The person does not want it any more. What tells a set from half of one goes, or is again what lay there before. The
   * other files belong to no set then, and the next backup clears them away like those of a run that was cut.
   */
  async close(): Promise<void> {
    const open = this.#p.store().readTx(openIn);
    if (open === null) return;
    if (open.isPlacing) throw placing();
    if (this.#isBusy) throw busy();
    const put = this.#names('put');
    if (put.length === 0) return;
    this.#isBusy = true;
    try {
      await this.#bring(async (b) => {
        // The manifest first.
        for (const name of lastOf(open.set)
          .toReversed()
          .filter((n) => put.includes(n))) {
          const before = this.#at('before', name);
          if (existsSync(before)) await send(b, name, before);
          else await b.place.to.remove(name);
          rmSync(this.#at('put', name), { force: true });
        }
      });
    } finally {
      this.#isBusy = false;
    }
  }
  /** In the transaction that ends it. */
  closed(t: Tx): boolean {
    const open = openIn(t);
    if (open?.isPlacing === true) throw placing();
    putOpen(t, null, this.#p.clock.now());
    return open !== null;
  }
  /** After it. Backups begin again. */
  forget(): void {
    rmSync(this.#folder, { recursive: true, force: true });
    this.#manifest = null;
    this.#there = null;
  }

  // -- Here

  #bring<T>(fn: (b: Bringing, open: Open) => Promise<T>): Promise<T> {
    const open = this.#p.store().readTx(openIn);
    if (open === null) throw none();
    return this.#p.backups().bring((b) => {
      if (b.key.fingerprint !== open.fingerprint) throw trouble('other_key');
      return fn(b, open);
    });
  }
  /** A name of a set holds `/`, and a file here none. */
  #at(folder: 'half' | 'whole' | 'before' | 'put', name: string): string {
    const at = join(this.#folder, folder);
    mkdirSync(at, { recursive: true, mode: 0o700 });
    return join(at, name.replaceAll('/', ':'));
  }
  #names(folder: 'half' | 'put'): string[] {
    const at = join(this.#folder, folder);
    return existsSync(at) ? readdirSync(at).map((name) => name.replaceAll(':', '/')) : [];
  }
  #half(): string | null {
    return this.#names('half')[0] ?? null;
  }
  #held(name: string): number {
    const path = this.#at('half', name);
    return existsSync(path) ? statSync(path).size : 0;
  }
  #isWhole(name: string): boolean {
    return existsSync(this.#at('whole', name));
  }
}

/** Those that tell a set from half of one, in the order in which they go to the place of the backups. */
const besideOf = (set: string): string[] => ['claim.age', 'ledger.age', inSet(set, 'kept.age')];
const lastOf = (set: string): string[] => [...besideOf(set), inSet(set, 'manifest.age')];
const filesOf = (m: BackupManifest): StoredFile[] => [
  ...m.files.map(({ name, size, sha256 }) => ({ name: inSet(m.set, name), size, sha256 })),
  ...m.blobs.map(({ stored, size }) => ({ name: blobName(stored), size, sha256: stored })),
];
/** The person has said something here. What a new bot says by itself is nothing that could be lost. */
const hasLived = (r: Reader): boolean =>
  r.prepare("SELECT 1 FROM messages WHERE source = 'owner' LIMIT 1").get() !== undefined;

/** A copy of the file goes, and the file stays until it is there. */
async function send({ place, worker }: Bringing, name: string, path: string, known?: string): Promise<void> {
  const sha256 = known ?? (await worker.do('digest', { path }));
  if (sha256 === null) throw trouble('stopped');
  const out = place.outbox(name);
  linkSync(path, out);
  await place.put(name, { sha256, size: statSync(path).size }, out);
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
const damagedOnTheWay = (): XinuError =>
  new XinuError('tool_failed', 'the file did not arrive as it was in the copy', { reason: 'not_as_sent' });
const noRoom = (free: number, needs: number): XinuError =>
  new XinuError('disk_low', 'there is no room for this copy', { reason: 'no_room', free, needs });
const none = (): XinuError => new XinuError('conflict', 'no copy is on its way here', { reason: 'not_open' });
const placing = (): XinuError =>
  new XinuError('conflict', 'the copy is being put in place now', { reason: 'placing' });
const busy = (): XinuError =>
  new XinuError('conflict', 'another part is still on its way', { reason: 'busy' });
const strange = (): XinuError => new XinuError('not_found', 'the copy has no such file');
