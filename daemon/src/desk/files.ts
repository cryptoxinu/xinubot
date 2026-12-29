import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Labels, VmFileEntry, VmFileWhole } from '@xinu/proto';
import { kindOf } from '../browser/files.ts';
import type { QuarantinedFile } from '../browser/types.ts';
import type { Computers } from '../computers/index.ts';
import { type Downloads, MOST_OF_A_FILE, tooLarge } from '../engine/downloads.ts';
import { findRun, isActive } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import type { GuestNode } from './guest-node.ts';
import type { MacLife } from './lifecycle.ts';
import { type Holder, Names } from './names.ts';
import { macId } from './source.ts';

/** Where a file lies on its way, below `run/`. Xinu Host knows the place by itself, and a message only names the file. */
export const HANDS = 'mac-files';
const RUN = /^run_[0-9A-Z]{26}$/;
/** What `randomUUID` gives: the name of a file on its way. */
const HAND = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const NAME_BYTES = 255;
const PIECE = 1024 * 1024;
/** Beginning of a file, for its kind. */
const HEAD = 4096;

/** For which run. Its space, its thread and whether it holds the Mac are read from the store, whatever a caller says of them. */
export interface GuestOrder {
  runId: string;
}
export interface GuestFile {
  name: string;
  bytes: number;
}
/** What lies in `~/Xinu`. All of it is the guest's own word, so names and sizes are untrusted. */
export interface GuestFolder {
  /** The number of the control under which it was seen. `put` names it. */
  gen: number;
  /** What this run laid down there, what has come since it holds the Mac, and what runs left whose thread it may see. */
  files: GuestFile[];
  /** Folders, links, devices and names that no file of ours could have. They are counted and never taken. */
  others: number;
  /** For the names, as for each file. */
  labels: Labels;
}
/** A file in the quarantine. Whoever puts it into a workspace hands on its labels; without them it is refused there. */
export type FileOfMac = QuarantinedFile & { labels: Labels };
type Why = (by: 'owner' | 'away') => XinuError;

export interface GuestFilesParts {
  life: () => Pick<MacLife, 'act' | 'attempt' | 'facts' | 'state'>;
  store: () => Store;
  clock: Clock;
  log: () => Logger;
  /** The view: its gate says whether a bot may look or act now. */
  computers: () => Pick<Computers, 'get'> | null;
  node: GuestNode;
  /** What a run may still bring in, together with what comes from pages. */
  allowance: () => Downloads | null;
  /** The data folder. */
  folder: string;
  /** Throws while the disk has no room for more. */
  room(): void;
}

/** A name of one file in one folder: no way to another place, nothing that cannot be seen, and none that hides itself. */
export const isPlainName = (name: string): boolean =>
  name !== '' &&
  !name.startsWith('.') &&
  !/[/\\:\p{C}\p{Zl}\p{Zp}]/u.test(name) &&
  name === name.trim() &&
  Buffer.byteLength(name) <= NAME_BYTES;

const notThere = (): XinuError => new XinuError('not_found', 'there is no such file for this run');
const badName = (): XinuError =>
  new XinuError('invalid_argument', 'this is no name of a file in the folder Xinu of the Mac');
const gone = (): XinuError => new XinuError('node_offline', "the bot's Mac is not awake");
const cutOff: Why = (by) =>
  by === 'owner' ? new XinuError('owner_in_control', 'the owner has this computer') : gone();
const isUnknown: Why = () =>
  new XinuError('outcome_unknown', 'the Mac was taken or went to sleep while this was under way');

const labelsOf = (space: string): Labels => ({
  ...{ spaces: [space], private: true, untrusted: true, privateSources: [`computer:${macId(space)}`] },
});

/**
 * The one folder of the bot's own Mac, `~/Xinu` (L60, rule 32). A file that comes out was made by whatever runs in there, so
 * nothing that the guest says of it is believed: its name, that it is a file at all, its size, its kind and its digest are
 * looked at here, on a copy that nobody else can write to. It lies in the quarantine and is never opened.
 */
export class GuestFiles {
  readonly #p: GuestFilesParts;
  readonly #cuts = new Set<(by: 'owner' | 'away') => void>();
  readonly #names: Names;
  /** One at a time, so that what a run has taken is counted before the next one comes. */
  #line: Promise<unknown> = Promise.resolve();

  constructor(p: GuestFilesParts) {
    this.#p = p;
    this.#names = new Names({ store: p.store, folder: () => this.#hands });
  }

  get isBusy(): boolean {
    return this.#cuts.size > 0;
  }
  /** The owner takes the computer, or it is not awake any more: nobody waits for what is on its way, and it is thrown away. */
  cut(by: 'owner' | 'away'): void {
    for (const cut of this.#cuts) cut(by);
  }
  /** What an earlier process has left on its way. The first file may be on its way before it is asked for this. */
  tidy(): Promise<void> {
    return this.#next(() => this.#clear());
  }
  async #clear(): Promise<void> {
    const left = await readdir(this.#hands).catch(() => []);
    for (const name of left)
      if (HAND.test(name)) await rm(join(this.#hands, name), { recursive: true, force: true });
  }

  list(o: GuestOrder): Promise<GuestFolder> {
    return this.#next(async () => {
      const { gate, who } = this.#gate(o);
      const { gen, value } = await gate.agentObserve(() =>
        this.#act(cutOff, (attempt) => this.#look(attempt, who)),
      );
      return { gen, ...value, labels: labelsOf(who.space) };
    });
  }

  /** Brings one file into the quarantine. The workspace takes it from there with these labels, and never without them. */
  get(o: GuestOrder, name: string): Promise<FileOfMac> {
    return this.#next(async () => {
      if (!isPlainName(name)) throw badName();
      const { gate, who } = this.#gate(o);
      this.#p.room();
      const allowance = this.#p.allowance();
      if (allowance === null) throw new XinuError('unsupported', 'there is no place for the files of a run');
      return allowance.take(o.runId, (most) =>
        this.#withHand(async ({ hand, path, sent }) => {
          const { value: said } = await gate.agentObserve(() =>
            this.#act(cutOff, async (attempt, isOn) => {
              const { files } = await this.#look(attempt, who);
              // What it may not see is not there for it.
              if (!files.some((f) => f.name === name)) throw notThere();
              if (!isOn()) throw gone();
              return sent(this.#p.node.fetch(attempt, name, hand, most));
            }),
          );
          if (said.bytes > most) throw tooLarge();
          this.#stillHolds(who);
          const may = await this.#names.may(who, name);
          // A run for one device alone was inside meanwhile, and these are not the bytes of before.
          if (may === 'no' || (may !== 'yes' && may.onlyIf !== said.sha256)) {
            await this.#names.changed(who, name);
            throw notThere();
          }
          const file = await keep(path, { ...allowance.place(o.runId, 'mac'), name, most, said });
          await this.#names.got(who, name, { bytes: file.size, sha256: file.sha256 });
          return { ...file, labels: labelsOf(who.space) };
        }),
      );
    });
  }

  /**
   * Lays one file into the guest: the bytes that the owner's yes was for, by their digest. `gen`: of the look on which it
   * rests. A name that is taken there is a `conflict`. One that was cut off may be there or not, and nobody sends it again.
   */
  put(o: GuestOrder, gen: number, file: { name: string; data: Uint8Array; sha256: string }): Promise<void> {
    return this.#next(async () => {
      if (!isPlainName(file.name)) throw badName();
      if (file.data.byteLength > MOST_OF_A_FILE) throw tooLarge();
      if (createHash('sha256').update(file.data).digest('hex') !== file.sha256)
        throw new XinuError('approval_mismatch', 'this is another file than the one that was asked about');
      const { gate, who } = this.#gate(o);
      this.#p.room();
      await this.#withHand(async ({ hand, path, sent }) => {
        await writeFile(path, file.data, { mode: 0o600, flag: 'wx' });
        const whole = { bytes: file.data.byteLength, sha256: file.sha256 };
        await gate.agentAct(gen, () =>
          this.#act(isUnknown, (attempt) => sent(this.#p.node.lay(attempt, file.name, hand, whole))),
        );
        // It lies there, whoever holds the Mac by now, and it is this run's.
        await this.#names.laid(who, file.name, whole);
        try {
          this.#stillHolds(who);
        } catch {
          throw isUnknown('away');
        }
      });
    });
  }

  async #look(attempt: number, who: Holder): Promise<Pick<GuestFolder, 'files' | 'others'>> {
    const all = await this.#p.node.files(attempt);
    const plain = all.filter((e: VmFileEntry) => e.kind === 'file' && isPlainName(e.name));
    const seen = await this.#names.seen(who, plain);
    return {
      files: plain.filter((e) => seen.has(e.name)).map(({ name, bytes }) => ({ name, bytes })),
      others: all.length - plain.length,
    };
  }

  // -- Whether it may be

  #gate({ runId }: GuestOrder): { gate: ReturnType<Computers['get']>['gate']; who: Holder } {
    if (!RUN.test(runId)) throw new XinuError('invalid_argument', 'this is no run');
    const there = this.#p.life().facts?.guestSpace ?? null;
    if (there === null) throw new XinuError('unsupported', 'there is no Mac of the bots here');
    const who = this.#holder(runId, there);
    const computers = this.#p.computers();
    // Without the view nobody could take the Mac away from a bot, so no bot gets at it.
    if (computers === null) throw new XinuError('unsupported', 'the view of the computers is not there');
    return { gate: computers.get(macId(there)).gate, who };
  }
  /** The run as the store knows it: at work, of the space of this Mac, and the only one that holds it. */
  #holder(runId: string, there: string): Holder {
    return this.#p.store().readTx((r) => {
      const run = findRun(r, runId);
      if (run === null) throw new XinuError('not_found', 'no such run');
      if (run.space !== there) throw new XinuError('policy_blocked', 'this Mac was made for another space');
      if (!isActive(run.state)) throw new XinuError('conflict', 'this run has ended');
      const leases = r
        .prepare(
          "SELECT id, run_id FROM leases WHERE kind = 'vm' AND resource = ? AND expires_at > ? ORDER BY rowid",
        )
        .all([`vm:${there}`, this.#p.clock.now()]);
      const [lease] = leases;
      if (lease === undefined || leases.some((l) => l['run_id'] !== runId))
        throw new XinuError('conflict', 'this run does not hold the Mac');
      return { runId, space: there, lease: String(lease['id']) };
    });
  }
  /** A file may take minutes, and a run may end or lose the Mac meanwhile. Then nothing of it is that run's any more. */
  #stillHolds(who: Holder): void {
    if (this.#holder(who.runId, who.space).lease !== who.lease)
      throw new XinuError('conflict', 'this run does not hold the Mac any more');
  }
  /**
   * One act in the guest. It holds up a rest and an end, and `cut` ends the waiting for it. Its answer counts only while the
   * same guest is awake still.
   */
  async #act<T>(why: Why, act: (attempt: number, isOn: () => boolean) => Promise<T>): Promise<T> {
    const life = this.#p.life();
    const attempt = life.attempt;
    const done = life.act();
    if (done === null || attempt === null) {
      done?.();
      throw gone();
    }
    const over = Promise.withResolvers<never>();
    let isOn = true;
    const cut = (by: 'owner' | 'away'): void => {
      isOn = false;
      over.reject(why(by));
    };
    this.#cuts.add(cut);
    try {
      const value = await Promise.race([act(attempt.id, () => isOn), over.promise]);
      const now = this.#p.life();
      if (now.state !== 'awake' || now.attempt?.id !== attempt.id) throw why('away');
      return value;
    } finally {
      this.#cuts.delete(cut);
      done();
    }
  }
  #next<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.#line.then(work);
    this.#line = mine.catch(() => undefined);
    return mine;
  }

  // -- On the disk of the host

  get #hands(): string {
    return join(this.#p.folder, 'run', HANDS);
  }
  async #withHand<T>(
    work: (o: { hand: string; path: string; sent: <R>(call: Promise<R>) => Promise<R> }) => Promise<T>,
  ): Promise<T> {
    const hand = randomUUID();
    const path = join(this.#hands, hand);
    const isAway = (): Promise<void> => rm(path, { recursive: true, force: true });
    let going: Promise<unknown> = Promise.resolve();
    const sent = <R>(call: Promise<R>): Promise<R> => {
      going = call;
      return call;
    };
    // Only one is on its way at a time.
    await this.#clear();
    await mkdir(this.#hands, { recursive: true, mode: 0o700 });
    try {
      return await work({ hand, path, sent });
    } finally {
      await isAway();
      // Of one that was cut off Xinu Host may write on until its call ends.
      const later = going.then(isAway, isAway);
      later.catch((e: unknown) => this.#p.log().error('desk.files', e));
    }
  }
}

/** Out of the hands and into the quarantine, once its size and its digest are those that Xinu Host has counted. */
export async function keep(
  from: string,
  o: { name: string; unfinished: string; path: string; most: number; said: VmFileWhole },
): Promise<QuarantinedFile> {
  const file = await openPlain(from);
  const { unfinished, path } = o;
  try {
    const { size } = await file.stat();
    if (size > o.most) throw tooLarge();
    if (size !== o.said.bytes) throw notWhole();
    await mkdir(dirname(unfinished), { recursive: true, mode: 0o700 });
    const copied = await copyOf(file, unfinished, o.most);
    if (copied.size !== o.said.bytes || copied.sha256 !== o.said.sha256) throw notWhole();
    const mediaType = typeOf(o.name, copied.head);
    // Only now it has the name of a file that somebody may take.
    await rename(unfinished, path);
    return { path, name: o.name, size: copied.size, sha256: copied.sha256, mediaType };
  } catch (error) {
    await rm(unfinished, { force: true });
    throw error;
  } finally {
    await file.close();
  }
}

/** As for what a page gives: documents, pictures and data, and never a program, whatever it is called. */
function typeOf(name: string, head: Uint8Array): string {
  try {
    return kindOf(name, head);
  } catch {
    throw new XinuError('unsupported', 'only documents, pictures and data are taken out of the Mac', {
      notYet: 'kind',
    });
  }
}
const notWhole = (): XinuError => new XinuError('tool_failed', 'the file did not come whole; try again');

/** Never through a link, never a folder, a pipe or a device, and none that has a second name somewhere else. */
async function openPlain(path: string): Promise<FileHandle> {
  const noFile = (): XinuError =>
    new XinuError('unsupported', 'only a plain file is taken out of the Mac', { notYet: 'kind' });
  let file: FileHandle;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw notWhole();
    throw noFile();
  }
  const about = await file.stat();
  if (about.isFile() && about.nlink === 1) return file;
  await file.close();
  throw noFile();
}

/** Its own copy, measured while it is made: whoever wrote the first one may still have it open, and make it longer. */
export async function copyOf(
  file: Pick<FileHandle, 'read'>,
  path: string,
  most: number,
): Promise<{ size: number; sha256: string; head: Uint8Array }> {
  const to = await open(path, 'wx', 0o600);
  try {
    const hash = createHash('sha256');
    const piece = Buffer.alloc(PIECE);
    let head: Uint8Array = new Uint8Array();
    let size = 0;
    for (;;) {
      const { bytesRead } = await file.read(piece, 0, PIECE, size);
      if (bytesRead === 0) return { size, sha256: hash.digest('hex'), head };
      const part = piece.subarray(0, bytesRead);
      if (size === 0) head = Uint8Array.from(part.subarray(0, HEAD));
      size += bytesRead;
      if (size > most) throw tooLarge();
      hash.update(part);
      await to.writeFile(part);
    }
  } finally {
    await to.close();
  }
}
