import { setPriority } from 'node:os';
import type { ReleaseEntry, TryFault, TryStatus } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { WorkerLink } from '../backup/worker-link.ts';
import { SPACES } from '../bots/names.ts';
import { type Reader, isPaused } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { isLocalOnly } from '../policy/settings.ts';
import type { DataDir } from '../store/datadir.ts';
import { freeBytes } from '../update/fetch.ts';
import { FORGED, type Why, whyOf } from '../update/release.ts';
import { TryChild, type TryProgram, programOf, wayIn } from './child.ts';
import { copyForTry, ended } from './copy.ts';
import { Door, LIMIT_MICRO } from './door.ts';
import { TryFolder, type TryNote } from './folder.ts';
import { notOurs } from './laid.ts';
import { TRY_OUT } from './open.ts';
import { LEAST, RESERVE, neededFor, noRoom } from './room.ts';
import { type Wanted, forgottenIn, wantedIn, wantsNone } from './wanted.ts';
import { Way, noTry } from './way.ts';

/** It gives way to everything else on this Mac. */
const LAST_IN_LINE = 10;
/** What it may hold of the memory of this Mac. */
const MEMORY_BYTES = 1024 ** 3;
/** So often it is looked whether the disk is short: what runs there may write as fast as the disk can. */
const WATCH_MS = 1000;
/** What could not be taken away, such as an image that Xinu Host has not let go of yet, is tried again after so long. */
const AGAIN_MS = 5_000;
/** Who deletes one hears that it is gone, unless that takes longer. */
const LEAVE_MS = 2_000;

export interface TryOutParts {
  dir: DataDir;
  host: () => Host;
  version: () => string;
  /** Whatever the switch of the build says. */
  open?: true | undefined;
  /** For tests: the program where it is not this one, that of a build that was laid, and the bytes that are free. */
  program?: TryProgram | undefined;
  laid?: ((program: string) => TryProgram) | undefined;
  free?: (() => Promise<number>) | undefined;
  /** For tests, that write no gigabyte each: how much is kept for the real daemon. */
  reserve?: number | undefined;
}
type TimerName = 'last' | 'watch' | 'again' | 'tell';
interface Running {
  id: string;
  endsAt: number;
  child: TryChild;
  door: Door;
  way: Way;
  isUp: boolean;
}

/**
 * The one try-out that there can be (R-569): a second daemon on a copy of the data. Which one is wanted stands in the
 * store, and `settle` makes it so. It is done one after the other, and an end cuts short whatever is under way.
 */
export class TryOut {
  readonly #p: TryOutParts;
  readonly #folder: TryFolder;
  #now: Running | null = null;
  #steps: Promise<void> = Promise.resolve();
  /** Counts the ends. What was begun before one stops at its next step. */
  #ends = 0;
  /** So many ends are under way. */
  #ending = 0;
  /** Something of the last one could not be taken away yet. */
  #isLeft = false;
  #making: Wanted | null = null;
  /** The one that has ended while the store could not be told: on a full disk nothing is written until the copy is gone. */
  #over: string | null = null;
  #hasStopped = false;
  /** Ends the download of a build, and what is done in a thread of its own. */
  #fetch: AbortController | null = null;
  #worker: WorkerLink | null = null;
  #fault: TryFault | null = null;
  readonly #timers = new Map<TimerName, { cancel(): void }>();

  constructor(p: TryOutParts) {
    this.#p = p;
    this.#folder = new TryFolder(p.dir.root);
  }

  get isOpen(): boolean {
    return this.#p.open === true || TRY_OUT.open;
  }
  get #h(): Host {
    return this.#p.host();
  }

  status(): TryStatus {
    const limitMicro = LIMIT_MICRO;
    const why = this.#fault === null ? {} : { fault: this.#fault };
    if (this.#making !== null) {
      const note = this.#folder.note();
      if (note?.id === this.#making.id && this.#expired(note)) return { state: 'removing', limitMicro };
      return { state: 'making', limitMicro, ...this.#making };
    }
    if (this.#ending > 0 || this.#isLeft) return { state: 'removing', limitMicro, ...why };
    if (!this.isOpen) return { state: 'off', limitMicro };
    const note = this.#folder.note();
    if (note === null) return { state: 'none', limitMicro, ...why };
    if (this.#expired(note)) return { state: 'removing', limitMicro };
    const { id, at, endsAt, version, model } = note;
    const spentMicro = Math.min(limitMicro, note.spentMicro + (this.#now === null ? note.heldMicro : 0));
    const state = this.#now?.isUp === true ? 'on' : this.#now === null ? 'stopped' : 'making';
    return { state, ...{ id, at, endsAt, version, model, spentMicro, limitMicro }, ...why };
  }
  /** `id`: the copy that the app is in. No request that was made for one goes into another. */
  way(id: string): Pick<Way, 'ask' | 'join'> | null {
    const running = this.#now;
    if (running?.id !== id || !running.isUp) return null;
    const open = (): boolean =>
      this.#now === running && !this.#hasStopped && this.#ending === 0 && !this.#expired(running);
    if (!open()) return null;
    // The gateway may still have to read the body. Check again before sending it to this child.
    return {
      ask: (request) => (open() ? running.way.ask(request) : Promise.reject(noTry())),
      join: (app, hello) => {
        if (!open()) throw noTry();
        running.way.join(app, hello, open);
      },
    };
  }
  /** Status and restart can be read inside a store transaction. Refuse now and remove after it closes. */
  #expired({ id, endsAt }: Pick<TryNote, 'id' | 'endsAt'>): boolean {
    if (this.#h.clock.now() < endsAt) return false;
    void Promise.resolve()
      .then(() => {
        if (!this.#hasStopped) return this.#finish(id);
      })
      .catch((e: unknown) => this.#h.log.error('try.end', e));
    return true;
  }
  /** An app cannot restart an expired copy, even if the clock moved ahead of its timer. */
  wanted(r: Reader): Wanted | null {
    const wanted = this.#requested(r);
    if (wanted === null) return null;
    const note = this.#folder.note();
    return note?.id === wanted.id && this.#expired(note) ? null : wanted;
  }
  /** Cleanup still needs the stored id after the deadline. */
  #requested(r: Reader): Wanted | null {
    const wanted = wantedIn(r);
    return wanted?.id === this.#over ? null : wanted;
  }

  /** Whether there is room for one now. It throws what the owner is told. */
  async mayBegin(release?: ReleaseEntry): Promise<void> {
    const { store } = this.#h;
    const needs = await neededFor(this.#p.dir, (fn) => store.readTx(fn), release?.size);
    if ((await this.#free()) < needs) throw noRoom();
    // Only asked for here: it is held from the start of the program on.
    (await this.#memory())();
  }
  /** Throws `host_busy` when this Mac needs its memory for something else. What it returns gives the memory back. */
  async #memory(): Promise<() => void> {
    const pieces = this.#h.optional('bigPieces');
    return pieces === null ? () => undefined : pieces.take('try', { memoryBytes: MEMORY_BYTES });
  }
  #free(): Promise<number> {
    return (this.#p.free ?? (() => freeBytes(this.#p.dir.root)))();
  }
  async #mustHaveRoom(): Promise<void> {
    if ((await this.#free()) < LEAST) throw noRoom();
  }

  /**
   * Ends an unwanted copy, but starts only the one named by this answer or checked at startup.
   * A late repeat must leave a stopped replacement alone. What begins goes on by itself.
   */
  settle(id: string | undefined): Promise<void> {
    if (this.#hasStopped) return Promise.resolve();
    const wanted = this.#h.store.readTx((r) => this.#requested(r));
    const over = this.#endUnwanted(wanted);
    if (wanted !== null && wanted.id === id) this.#begin(wanted);
    return over;
  }
  #endUnwanted(wanted: Wanted | null): Promise<void> {
    const here = this.#making?.id ?? this.#folder.note()?.id;
    return here !== undefined && here !== wanted?.id ? this.#end() : Promise.resolve();
  }
  /** A successful delete can be repeated after another copy has stopped. Finish removal without starting it. */
  async left(): Promise<void> {
    const over = this.#endUnwanted(this.#h.store.readTx((r) => this.#requested(r)));
    // What went wrong is in the log, and is tried again.
    over.catch(() => undefined);
    await Promise.race([
      over.catch(() => undefined),
      new Promise<void>((resolve) => void this.#h.clock.setTimer(LEAVE_MS, resolve)),
    ]);
  }

  #begin(wanted: Wanted): void {
    if (this.#making?.id === wanted.id || this.#now?.id === wanted.id) return;
    this.#fault = null;
    this.#making = wanted;
    void this.#inTurn(async (goesOn) => {
      try {
        let note = this.#folder.note();
        if (note?.id !== wanted.id) {
          await this.#away();
          note = await this.#copy(wanted, goesOn);
        }
        if (goesOn()) await this.#run(note, goesOn);
      } catch (e) {
        await this.#halt();
        if (!goesOn()) return;
        this.#h.log.error('try.begin', e);
        // One that came to nothing goes, and so does one that somebody has changed. One that only fell stays.
        const isBad = ['changed', 'purge_running'].some((r) => r === reasonOf(e));
        if (this.#folder.note() === null || isBad) await this.#drop(wanted.id);
        this.#fault = faultOf(e);
      } finally {
        if (this.#making === wanted) this.#making = null;
      }
    }).catch(() => undefined);
  }

  /** At a start: goes on with a good one, and takes away one that is over or of another build, or older data. */
  async resume(): Promise<void> {
    if (this.#hasStopped) return;
    const note = this.#folder.note();
    const { clock, store } = this.#h;
    const wanted = store.readTx((r) => this.#requested(r));
    const isGood =
      this.isOpen &&
      note !== null &&
      wanted?.id === note.id &&
      note.endsAt > clock.now() &&
      note.by === this.#p.version() &&
      note.epoch === store.head().epoch &&
      note.forgotten === store.readTx(forgottenIn);
    if (isGood) {
      this.#deadline(note);
      const mine = this.#ends;
      const free = await this.#free();
      if (mine !== this.#ends || this.#hasStopped) return;
      if (clock.now() >= note.endsAt) return this.#finish(note.id);
      if (free < LEAST) return this.#finish(note.id, 'no_room');
      return this.settle(note.id);
    }
    const over = this.end();
    // Asked for, and cut off before it was whole.
    if (wanted !== null && note === null) this.#fault = 'failed';
    await over;
  }

  /** The seven days are over, or the disk is short. */
  async tidy(): Promise<void> {
    const note = this.#folder.note();
    // What Xinu Host still laid there while the daemon ended belongs to nothing, nor does one that is over.
    if (note === null || !this.#isWanted(note)) {
      if (this.#making === null && this.#ending === 0 && !this.#folder.isEmpty()) await this.#clear();
      return;
    }
    if (note.endsAt <= this.#h.clock.now()) return this.#finish(note.id);
    const isShort = (await this.#free()) < LEAST;
    if (this.#hasStopped) return;
    if (!isShort && note.endsAt > this.#h.clock.now()) return;
    await this.#finish(note.id, isShort ? 'no_room' : undefined);
  }
  #isWanted({ id }: TryNote): boolean {
    return this.#h.store.readTx((r) => this.#requested(r))?.id === id;
  }
  /** By what is wanted and not by whether its note is there: that may be the very thing that could not be taken away. */
  #clear(): Promise<void> {
    return this.#inTurn(async () => {
      const note = this.#folder.note();
      if (note === null || !this.#isWanted(note)) await this.#away();
    });
  }

  /** Something was forgotten for good. It may stand in the copy, also in one that is just being made. */
  forgot(): void {
    const wasMaking = this.#making !== null;
    const note = this.#folder.note();
    if (!wasMaking && note === null) return;
    if (!wasMaking && note?.forgotten === this.#h.store.readTx(forgottenIn)) return;
    this.end().catch((e: unknown) => this.#h.log.error('try.end', e));
    if (wasMaking) this.#fault = 'purge_running';
  }
  /** The owner has paused everything, so nothing asks a model for a try-out either. */
  paused(): void {
    this.#now?.door.quiet();
  }

  /** Others need the memory of this Mac. The copy stays, and the owner can start it again. */
  short(): void {
    if (this.#now === null) return;
    this.#ends += 1;
    void this.#inTurn(() => this.#halt()).then(
      () => (this.#fault = 'no_memory'),
      () => undefined,
    );
  }

  /**
   * Ends it, whoever wanted it, and nothing of it is there when this resolves. What runs there is stopped before anything is
   * written: it may be the one that has filled the disk.
   */
  end(): Promise<void> {
    return this.#finish();
  }
  /** A disk check or deadline belongs to the copy that started it. */
  #finish(id?: string, fault?: TryFault): Promise<void> {
    const there = this.#h.store.readTx((r) => this.#requested(r));
    if (id !== undefined && there?.id !== id) return Promise.resolve();
    if (there !== null) this.#over = there.id;
    // Mostly there is none: then nobody is told that one is being removed.
    const isNone =
      this.#making === null && this.#now === null && this.#ending === 0 && this.#folder.isEmpty();
    const over = isNone ? Promise.resolve() : this.#end();
    if (fault !== undefined) this.#fault = fault;
    this.#tell();
    return over;
  }
  /**
   * The owner has something forgotten for good. When this resolves, nothing runs any more that could say it, and the copy
   * is on its way out. No purge of the real data waits for its files: what ran there may have made them hard to remove.
   */
  async purged(): Promise<void> {
    const child = this.#now?.child;
    this.end().catch((e: unknown) => this.#h.log.error('try.end', e));
    await child?.end().catch((e: unknown) => this.#h.log.error('try.end', e));
  }
  /** Writes down that the copy has to go, or that it is gone; again and again while that cannot be written. */
  #tell(): void {
    const id = this.#over;
    if (id === null) return;
    const { store, clock, log } = this.#h;
    try {
      store.tx((t) => wantsNone(t, clock.now(), id));
      this.#over = null;
      this.#cancel('tell');
    } catch (e) {
      log.error('try.tell', e);
      this.#timer('tell', AGAIN_MS, () => this.#tell());
    }
  }
  async #drop(id: string): Promise<void> {
    this.#over = id;
    try {
      await this.#away();
    } finally {
      this.#tell();
    }
  }
  async #end(): Promise<void> {
    this.#cutShort();
    this.#ending += 1;
    this.#fault = null;
    this.#making = null;
    // Before its turn comes, and before anything is written.
    this.#now?.child.end().catch(() => undefined);
    this.#folder.release();
    try {
      await this.#inTurn(async () => {
        const wasThere = !this.#folder.isEmpty();
        try {
          await this.#halt();
        } finally {
          await this.#away();
        }
        if (wasThere) this.#h.log.info('try.gone');
      });
    } finally {
      this.#ending -= 1;
      this.#tell();
    }
  }
  /** The daemon ends. The copy stays, and the next start goes on with it. */
  stop(): Promise<void> {
    this.#hasStopped = true;
    this.#cutShort();
    this.#cancel('again');
    this.#cancel('tell');
    const over = this.#inTurn(() => this.#halt());
    // Nobody waits while Xinu Host checks a build, which takes minutes: nothing of ours runs then.
    if (this.#fetch === null) return over;
    over.catch(() => undefined);
    return Promise.resolve();
  }
  #cutShort(): void {
    this.#ends += 1;
    this.#cancel('last');
    this.#folder.cancelCheck();
    this.#fetch?.abort();
    void this.#worker?.end();
  }

  /** `goesOn`: false once an end was asked for. */
  #inTurn(work: (goesOn: () => boolean) => Promise<void>): Promise<void> {
    const mine = this.#ends;
    // It may be waiting for this one to come up, which takes minutes.
    if (this.#now !== null && !this.#now.isUp) this.#now.child.end().catch(() => undefined);
    const step = this.#steps.then(() => work(() => this.#ends === mine));
    this.#steps = step.catch((e: unknown) => this.#h.log.error('try.step', e));
    return step;
  }

  /** Until this has succeeded, everybody is told that it is still being removed. */
  async #away(): Promise<void> {
    this.#cancel('last');
    this.#cancel('again');
    try {
      await this.#folder.remove();
      this.#isLeft = false;
    } catch (e) {
      this.#isLeft = true;
      this.#timer('again', AGAIN_MS, () => this.#clear());
      throw e;
    }
  }

  /** The program of the release that is offered, checked, and its digest. */
  async #lay(version: string): Promise<string> {
    const updates = this.#h.port('updates');
    const release = this.#h.store.readTx((r) => updates.offered(r, version));
    const fetching = new AbortController();
    this.#fetch = fetching;
    try {
      await updates.layToTry(release, await this.#folder.beginBuild(), fetching.signal);
      fetching.signal.throwIfAborted();
      await this.#folder.keepProgram();
      return await this.#digest();
    } finally {
      this.#fetch = null;
    }
  }
  #digest(): Promise<string> {
    return this.#inThread((w) => w.do('digestLaid', { program: this.#folder.program }));
  }
  async #inThread<T>(work: (w: WorkerLink) => Promise<T>): Promise<T> {
    const worker = new WorkerLink();
    this.#worker = worker;
    try {
      return await work(worker);
    } finally {
      this.#worker = null;
      await worker.end();
    }
  }

  async #copy({ id, model, version }: Wanted, goesOn: () => boolean): Promise<TryNote> {
    const { dir } = this.#p;
    const h = this.#h;
    const by = this.#p.version();
    const laid = version === undefined ? undefined : await this.#lay(version);
    if (!goesOn()) throw ended();
    // The download has taken a while, and an update may have needed the disk meanwhile. Else it was asked just now.
    if (laid !== undefined) await this.mayBegin();
    return this.#inThread((worker) =>
      copyForTry({
        ...{ folder: this.#folder, id, blobs: dir.blobs, store: h.store, worker, now: h.clock.now(), model },
        ...{ by, version: version ?? by, ...(laid === undefined ? {} : { laid }), goesOn },
        history: (commit) => h.port('homeRepo').exportAt(commit),
        edits: () => h.port('homeRepo').outsideEdits(),
        missing: async (sha256) => {
          try {
            // One whose transaction has just ended may still wait for its name. Asking for it gives it one.
            for await (const part of h.port('blobs').open(sha256)) if (part.length >= 0) return 'here';
            return 'here';
          } catch {
            const row = 'SELECT refs FROM blobs WHERE sha256 = ? AND refs > 0';
            return h.store.readTx((r) => r.prepare(row).get([sha256])) === undefined ? 'swept' : 'lost';
          }
        },
        room: () => this.#mustHaveRoom(),
      }),
    );
  }

  /** Even a resume that never gets a disk answer must end at the original deadline. */
  #deadline({ id, endsAt }: TryNote): void {
    this.#timer('last', Math.max(0, endsAt - this.#h.clock.now()), () => this.#finish(id));
  }

  async #run(given: TryNote, current: () => boolean): Promise<void> {
    const { laid = programOf, reserve = RESERVE } = this.#p;
    const h = this.#h;
    const { clock, log, store } = h;
    const { door: path, program: newer } = this.#folder;
    const { id, version, endsAt } = given;
    const goesOn = (): boolean => {
      if (!current()) return false;
      if (clock.now() < endsAt) return true;
      // Removal follows this step in the queue, so this step cannot wait for it.
      this.#finish(id).catch((e: unknown) => log.error('try.end', e));
      return false;
    };
    if (!goesOn()) return;
    // The copy keeps its deadline even when it never comes up, falls or gives back its memory.
    this.#deadline(given);
    const data = this.#folder.checked(id);
    const isOwn = version === given.by;
    if (!isOwn) {
      // Xinu Host has checked it when it laid it. It is started only while it is still that very one.
      if ((await this.#digest()) !== given.laid) throw notOurs('it is another one');
      if (!goesOn()) return;
    }
    if (given.forgotten !== store.readTx(forgottenIn)) throw purged();
    // What was under way when the last daemon ended may have been billed, and nobody can say so.
    const note = { ...given, spentMicro: given.spentMicro + given.heldMicro, heldMicro: 0 };
    this.#folder.write(note);
    await this.#folder.reserve(
      reserve,
      async () => {
        if ((await this.#free()) < LEAST + reserve) throw noRoom();
      },
      goesOn,
    );
    if (!goesOn()) return;
    const program = isOwn ? this.#p.program : laid(newer);
    const key = newKey();
    const door = new Door({
      ...{ path, clock, log: () => log, client: () => h.port('modelClient') },
      shut: () => {
        if (this.#expired(note)) return 'this try-out has ended';
        if (!note.model) return 'this try-out runs without a model';
        return store.readTx(isPaused) ? 'Xinu Bot is paused, and asks no model for a try-out either' : null;
      },
      spaces: () => store.readTx(spacesWithSomething),
      spent: {
        read: () => this.#folder.note() ?? { spentMicro: LIMIT_MICRO, heldMicro: 0 },
        write: ({ spentMicro, heldMicro }) => {
          // A later start has counted what this one still held as spent, in full.
          if (this.#now !== null && this.#now.door !== door) return;
          const now = this.#folder.note();
          if (now?.id === id) this.#folder.write({ ...now, spentMicro, heldMicro });
          // While it runs, what is not written down must not pass for written: the door then keeps it as held.
          else if (this.#now !== null) throw new XinuError('tool_failed', 'the note of the try-out is away');
        },
      },
    });
    let givesBack: (() => void) | undefined;
    let child: TryChild | undefined;
    try {
      givesBack = await this.#memory();
      if (!goesOn()) return;
      await door.listen();
      if (!goesOn()) return;
      child = new TryChild({
        ...{ data, door: path, key: key.publicKey, version, clock },
        ...(program && { program }),
      });
    } finally {
      if (child === undefined) {
        door.close();
        givesBack?.();
      }
    }
    void child.ended.then(givesBack);
    const way = new Way({ socket: wayIn(path), key, clock });
    const running: Running = { id, endsAt, child, door, way, isUp: false };
    this.#now = running;
    child.isLast(setPriority, LAST_IN_LINE);
    void child.ended.then(() => {
      if (this.#now !== running) return;
      this.#close();
      if (running.isUp && this.#ending === 0) this.#fault = 'fell';
    });
    this.#watch(running);
    await child.isUp();
    if (!goesOn()) return;
    // That it listens says nothing yet of whether the two understand each other. A newer build may speak differently.
    const device = store.readTx((r) => someDevice(r, note.at));
    if (device !== null) await way.understands({ deviceId: device, epoch: note.epoch });
    if (!goesOn()) return;
    if (this.#now !== running) throw new XinuError('tool_failed', 'the try-out fell', { reason: 'fell' });
    running.isUp = true;
    log.info('try.on');
  }

  /** Keep checking the wall clock even while the one disk check is waiting. */
  #watch(running: Running): void {
    let checking = false;
    const look = async (): Promise<void> => {
      if (this.#now !== running || this.#hasStopped || this.#ending > 0) return;
      if (this.#h.clock.now() >= running.endsAt) return this.#finish(running.id);
      this.#timer('watch', WATCH_MS, look);
      if (checking) return;
      checking = true;
      try {
        const free = await this.#free();
        if (this.#now !== running || this.#hasStopped) return;
        if (this.#h.clock.now() >= running.endsAt) await this.#finish(running.id);
        else if (free < LEAST) await this.#finish(running.id, 'no_room');
      } finally {
        checking = false;
      }
    };
    this.#timer('watch', WATCH_MS, look);
  }
  #timer(name: TimerName, ms: number, work: () => Promise<void> | void): void {
    this.#cancel(name);
    if (this.#hasStopped) return;
    const fire = async (): Promise<void> => {
      this.#timers.delete(name);
      await work();
    };
    const { clock, log } = this.#h;
    const timer = clock.setTimer(ms, () => void fire().catch((e: unknown) => log.error('try.timer', e)));
    this.#timers.set(name, timer);
  }
  #cancel(name: TimerName): void {
    this.#timers.get(name)?.cancel();
    this.#timers.delete(name);
  }

  #close(): void {
    this.#cancel('watch');
    this.#now?.door.close();
    this.#now?.way.close();
    this.#now = null;
  }
  async #halt(): Promise<void> {
    const child = this.#now?.child;
    this.#close();
    await child?.end();
  }
}

/** Every space that the copy has something of, and each that the owner keeps on this Mac. */
const spacesWithSomething = (r: Reader): string[] =>
  SPACES.filter(
    (space) =>
      isLocalOnly(r, space) ||
      r
        .prepare(
          `SELECT 1 FROM messages m JOIN threads h ON h.id = m.thread_id WHERE h.space = ?1
           UNION ALL SELECT 1 FROM facts WHERE space = ?1 LIMIT 1`,
        )
        .get([space]) !== undefined,
  );
/** A device that was there when the copy was made, and that may still speak to Xinu Bot. */
const someDevice = (r: Reader, at: number): string | null => {
  const row = r
    .prepare(
      'SELECT id FROM devices WHERE revoked_at IS NULL AND created_at <= ? ORDER BY created_at LIMIT 1',
    )
    .get([at]);
  return row === undefined ? null : String(row['id']);
};

const purged = (): XinuError =>
  new XinuError('conflict', 'something was forgotten since', { reason: 'purge_running' });
const reasonOf = (e: unknown): unknown => (e instanceof XinuError ? e.details?.['reason'] : undefined);

const FAULTS: readonly TryFault[] = ['no_room', 'purge_running', 'not_up', 'fell', 'failed'];
/** What came of a build that was fetched, in the words of an update. */
const OF_A_BUILD: Partial<Record<Why, TryFault>> = {
  ...({ not_reached: 'not_reached', no_release: 'not_reached' } as const),
  ...({ macos_old: 'macos_old', disk_low: 'no_room' } as const),
};
const faultOf = (e: unknown): TryFault => {
  const reason = reasonOf(e);
  if (reason === 'changed') return 'not_ours';
  if (e instanceof XinuError && e.code === 'disk_low') return 'no_room';
  if (e instanceof XinuError && e.code === 'host_busy') return 'no_memory';
  const why = whyOf(e, 'not_placed');
  if (FORGED.has(why)) return 'not_ours';
  return OF_A_BUILD[why] ?? FAULTS.find((f) => f === reason) ?? 'failed';
};
