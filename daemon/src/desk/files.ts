import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, mkdir, open, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MOST_OF_A_FILE, MOST_OF_A_RUN, kindOf } from '../browser/files.ts';
import type { QuarantinedFile } from '../browser/types.ts';
import type { Computers } from '../computers/index.ts';
import { XinuError } from '../errors.ts';
import type { GuestNode } from './guest-node.ts';
import type { MacLife } from './lifecycle.ts';
import { macId } from './source.ts';

/** Where a file lies on its way, below `run/`. Xinu Host knows the place by itself, and a message only names the file. */
export const HANDS = 'mac-files';
const RUN = /^run_[0-9A-Z]{26}$/;
const NAME_BYTES = 255;
const PIECE = 1024 * 1024;
/** Beginning of a file, for its kind. */
const HEAD = 4096;

/** For whom: a run of the space that the guest was made for. */
export interface GuestOrder {
  runId: string;
  space: string;
}
export interface GuestFile {
  name: string;
  bytes: number;
}
/** What lies in `~/Xinu`. All of it is the guest's own word, so names and sizes are untrusted. */
export interface GuestFolder {
  /** The number of the control under which it was seen. `put` names it. */
  gen: number;
  files: GuestFile[];
  /** Folders, links, devices and names that no file of ours could have. They are counted and never taken. */
  others: number;
}

export interface GuestFilesParts {
  life: () => Pick<MacLife, 'act' | 'attempt' | 'facts'>;
  /** The view: its gate says whether a bot may look or act now. */
  computers: () => Pick<Computers, 'get'> | null;
  node: GuestNode;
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

const badName = (): XinuError =>
  new XinuError('invalid_argument', 'this is no name of a file in the folder Xinu of the Mac');
const tooLarge = (): XinuError =>
  new XinuError('unsupported', 'the file is larger than 100 MB, or this task has taken 500 MB already', {
    notYet: 'size',
  });
const taken = (): XinuError => new XinuError('owner_in_control', 'the owner has this computer');

/**
 * The one folder of the bot's own Mac, `~/Xinu` (L60, rule 32). A file that comes out was made by whatever runs in there, so
 * nothing that the guest says of it is believed: its name, that it is a file at all, its size, its kind and its digest are
 * looked at here, on a copy that nobody else can write to. It lies in the quarantine and is never opened.
 */
export class GuestFiles {
  readonly #p: GuestFilesParts;
  readonly #cuts = new Set<() => void>();
  /** One at a time, so that what a run has taken is counted before the next one comes. */
  #line: Promise<unknown> = Promise.resolve();

  constructor(p: GuestFilesParts) {
    this.#p = p;
  }

  get isBusy(): boolean {
    return this.#cuts.size > 0;
  }
  /** The owner takes the computer: nobody waits any more for what is on its way, and it is thrown away. */
  cut(): void {
    for (const cut of this.#cuts) cut();
  }
  /** What an earlier process has left on its way. */
  async tidy(): Promise<void> {
    await rm(this.#hands, { recursive: true, force: true });
  }

  async list(o: GuestOrder): Promise<GuestFolder> {
    const { gen, value } = await this.#gate(o).agentObserve(() =>
      this.#act(taken, (attempt) => this.#p.node.files(attempt)),
    );
    const files = value
      .filter((e) => e.kind === 'file' && isPlainName(e.name))
      .map(({ name, bytes }) => ({ name, bytes }));
    return { gen, files, others: value.length - files.length };
  }

  /** Brings one file into the quarantine. The workspace takes it from there, as untrusted as a download. */
  get(o: GuestOrder, name: string): Promise<QuarantinedFile> {
    return this.#next(async () => {
      if (!RUN.test(o.runId)) throw new XinuError('invalid_argument', 'this is no run');
      if (!isPlainName(name)) throw badName();
      const gate = this.#gate(o);
      this.#p.room();
      const most = Math.min(MOST_OF_A_FILE, MOST_OF_A_RUN - (await this.#takenBy(o.runId)));
      if (most <= 0) throw tooLarge();
      return this.#withHand(async (hand, path) => {
        const { value: said } = await gate.agentObserve(() =>
          this.#act(taken, (attempt) => this.#p.node.fetch(attempt, name, hand)),
        );
        if (said.bytes > most) throw tooLarge();
        return this.#keep(path, { name, runId: o.runId, most, said });
      });
    });
  }

  /**
   * Lays one file into the guest: the bytes that the owner's yes was for, by their digest. `gen`: of the look on which it
   * rests. One that was cut off may be there or not, and nobody sends it again.
   */
  put(o: GuestOrder, gen: number, file: { name: string; data: Uint8Array; sha256: string }): Promise<void> {
    return this.#next(async () => {
      if (!isPlainName(file.name)) throw badName();
      if (file.data.byteLength > MOST_OF_A_FILE) throw tooLarge();
      if (createHash('sha256').update(file.data).digest('hex') !== file.sha256)
        throw new XinuError('approval_mismatch', 'this is another file than the one that was asked about');
      const gate = this.#gate(o);
      this.#p.room();
      await this.#withHand(async (hand, path) => {
        await writeFile(path, file.data, { mode: 0o600, flag: 'wx' });
        const whole = { bytes: file.data.byteLength, sha256: file.sha256 };
        await gate.agentAct(gen, () =>
          this.#act(
            () => new XinuError('outcome_unknown', 'the owner took the computer while this was under way'),
            (attempt) => this.#p.node.lay(attempt, file.name, hand, whole),
          ),
        );
      });
    });
  }

  // -- Whether it may be

  #gate({ space }: GuestOrder): ReturnType<Computers['get']>['gate'] {
    const there = this.#p.life().facts?.guestSpace ?? null;
    if (there === null) throw new XinuError('unsupported', 'there is no Mac of the bots here');
    if (there !== space) throw new XinuError('policy_blocked', 'this Mac was made for another space');
    const computers = this.#p.computers();
    // Without the view nobody could take the Mac away from a bot, so no bot gets at it.
    if (computers === null) throw new XinuError('unsupported', 'the view of the computers is not there');
    return computers.get(macId(space)).gate;
  }
  /** One act in the guest. It holds up a rest and an end, and `cut` ends the waiting for it. */
  async #act<T>(why: () => XinuError, act: (attempt: number) => Promise<T>): Promise<T> {
    const life = this.#p.life();
    const attempt = life.attempt;
    const done = life.act();
    if (done === null || attempt === null) {
      done?.();
      throw new XinuError('node_offline', "the bot's Mac is not awake");
    }
    const over = Promise.withResolvers<never>();
    const cut = (): void => over.reject(why());
    this.#cuts.add(cut);
    try {
      return await Promise.race([act(attempt.id), over.promise]);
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
  get #quarantine(): string {
    return join(this.#p.folder, 'quarantine');
  }
  async #withHand<T>(work: (hand: string, path: string) => Promise<T>): Promise<T> {
    const hand = randomUUID();
    const path = join(this.#hands, hand);
    // Only one is on its way at a time. What still came for one that was cut off goes here.
    await this.tidy();
    await mkdir(this.#hands, { recursive: true, mode: 0o700 });
    try {
      return await work(hand, path);
    } finally {
      await rm(path, { recursive: true, force: true });
    }
  }
  /** What this run has in the quarantine already, wherever it came from. */
  async #takenBy(runId: string): Promise<number> {
    const names = await readdir(this.#quarantine).catch(() => []);
    const own = names.filter((n) => n.startsWith(`${runId}-`));
    const sizes = await Promise.all(
      own.map((n) =>
        stat(join(this.#quarantine, n)).then(
          (s) => s.size,
          () => 0,
        ),
      ),
    );
    return sizes.reduce((a, b) => a + b, 0);
  }

  async #keep(
    from: string,
    o: { name: string; runId: string; most: number; said: { bytes: number; sha256: string } },
  ): Promise<QuarantinedFile> {
    const file = await openPlain(from);
    const path = join(this.#quarantine, `${o.runId}-${randomUUID()}`);
    try {
      const { size } = await file.stat();
      if (size > o.most) throw tooLarge();
      if (size !== o.said.bytes) throw notWhole();
      await mkdir(this.#quarantine, { recursive: true, mode: 0o700 });
      const copied = await copyOf(file, path, o.most);
      if (copied.size !== o.said.bytes || copied.sha256 !== o.said.sha256) throw notWhole();
      return {
        ...{ path, name: o.name, size: copied.size, sha256: copied.sha256 },
        mediaType: typeOf(o.name, copied.head),
      };
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    } finally {
      await file.close();
    }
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

/** Its own copy, measured while it is made: whoever wrote the first one may still have it open. */
async function copyOf(
  file: FileHandle,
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
