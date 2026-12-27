import { setPriority } from 'node:os';
import { join } from 'node:path';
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
import { TryChild, type TryProgram, programOf } from './child.ts';
import { copyForTry, ended } from './copy.ts';
import { Door, LIMIT_MICRO } from './door.ts';
import { TryFolder, type TryNote } from './folder.ts';
import { notOurs } from './laid.ts';
import { TRY_OUT } from './open.ts';
import { LEAST, neededFor, noRoom } from './room.ts';
import { type Wanted, forgottenIn, wantedIn, wantsNone } from './wanted.ts';
import { Way } from './way.ts';

/** The app that Xinu Host lays in the folder of a build. */
const LAID = 'staged.app';
/** It gives way to everything else on this Mac. */
const LAST_IN_LINE = 10;
/** So often it is looked whether the disk is short: what runs there may write as fast as the disk can. */
const WATCH_MS = 10_000;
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
  /** For tests: the program where it is not this one, that of an app that was laid, and the bytes that are free. */
  program?: TryProgram | undefined;
  laid?: ((app: string) => TryProgram) | undefined;
  free?: (() => Promise<number>) | undefined;
}
interface Running {
  id: string;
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
  /** Ends the download of a build, and what is done in a thread of its own. */
  #fetch: AbortController | null = null;
  #worker: WorkerLink | null = null;
  #fault: TryFault | null = null;
  readonly #timers = new Map<'last' | 'watch' | 'again', { cancel(): void }>();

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
    if (this.#making !== null) return { state: 'making', limitMicro, ...this.#making };
    if (this.#ending > 0 || this.#isLeft) return { state: 'removing', limitMicro, ...why };
    if (!this.isOpen) return { state: 'off', limitMicro };
    const note = this.#folder.note();
    if (note === null) return { state: 'none', limitMicro, ...why };
    const { id, at, endsAt, version, model } = note;
    const spentMicro = Math.min(limitMicro, note.spentMicro + (this.#now === null ? note.heldMicro : 0));
    const state = this.#now?.isUp === true ? 'on' : this.#now === null ? 'stopped' : 'making';
    return { state, ...{ id, at, endsAt, version, model, spentMicro, limitMicro }, ...why };
  }
  way(): Way | null {
    return this.#now?.isUp === true && this.#ending === 0 ? this.#now.way : null;
  }

  /** Whether there is room for one now. It throws what the owner is told. */
  async mayBegin(release?: ReleaseEntry): Promise<void> {
    const { store } = this.#h;
    const needs = await neededFor(this.#p.dir, (fn) => store.readTx(fn), release?.size);
    if ((await this.#free()) < needs) throw noRoom();
  }
  #free(): Promise<number> {
    return (this.#p.free ?? (() => freeBytes(this.#p.dir.root)))();
  }
  async #mustHaveRoom(): Promise<void> {
    if ((await this.#free()) < LEAST) throw noRoom();
  }

  /**
   * Makes it so, as the store says that the owner wants it: ends a copy that is not the one, and begins the one that is. A
   * second call changes nothing. It resolves when what had to end has ended; what begins goes on by itself.
   */
  settle(): Promise<void> {
    const wanted = this.#h.store.readTx(wantedIn);
    const here = this.#making?.id ?? this.#folder.note()?.id;
    const over = here !== undefined && here !== wanted?.id ? this.#end() : Promise.resolve();
    if (wanted !== null) this.#begin(wanted);
    return over;
  }
  /** The same for whoever waits for an answer: what takes longer goes on, and stands in `status`. */
  async left(): Promise<void> {
    const over = this.settle();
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
    const note = this.#folder.note();
    const { clock, store } = this.#h;
    const wanted = store.readTx(wantedIn);
    const isGood =
      this.isOpen &&
      note !== null &&
      wanted?.id === note.id &&
      note.endsAt > clock.now() &&
      note.by === this.#p.version() &&
      note.epoch === store.head().epoch &&
      note.forgotten === store.readTx(forgottenIn);
    const isShort = isGood && (await this.#free()) < LEAST;
    if (isGood && !isShort) return this.settle();
    await this.end();
    if (isShort) this.#fault = 'no_room';
    // Asked for, and cut off before it was whole.
    else if (wanted !== null && note === null) this.#fault = 'failed';
  }

  /** The seven days are over, or the disk is short. */
  async tidy(): Promise<void> {
    const note = this.#folder.note();
    // What Xinu Host still laid there while the daemon ended belongs to nothing.
    if (note === null) {
      if (this.#making === null && this.#ending === 0 && !this.#folder.isEmpty()) await this.#clear();
      return;
    }
    const isShort = (await this.#free()) < LEAST;
    if (!isShort && note.endsAt > this.#h.clock.now()) return;
    await this.end();
    if (isShort) this.#fault = 'no_room';
  }
  #clear(): Promise<void> {
    return this.#inTurn(async () => {
      if (this.#folder.note() === null) await this.#away();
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

  /** Ends it, whoever wanted it, and nothing of it is there when this resolves. */
  end(): Promise<void> {
    this.#wantNone();
    // Mostly there is none: then no purge waits for it, and nobody is told that one is being removed.
    if (this.#making === null && this.#ending === 0 && this.#folder.isEmpty()) return Promise.resolve();
    return this.#end();
  }
  #wantNone(id?: string): void {
    const { store, clock } = this.#h;
    if (store.readTx(wantedIn) !== null) store.tx((t) => wantsNone(t, clock.now(), id));
  }
  async #drop(id: string): Promise<void> {
    this.#wantNone(id);
    await this.#away();
  }
  async #end(): Promise<void> {
    this.#cutShort();
    this.#ending += 1;
    this.#fault = null;
    this.#making = null;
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
    }
  }
  /** The daemon ends. The copy stays, and the next start goes on with it. */
  stop(): Promise<void> {
    this.#cutShort();
    this.#cancel('again');
    const over = this.#inTurn(() => this.#halt());
    // Nobody waits while Xinu Host checks a build, which takes minutes: nothing of ours runs then.
    if (this.#fetch === null) return over;
    over.catch(() => undefined);
    return Promise.resolve();
  }
  #cutShort(): void {
    this.#ends += 1;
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

  /** The app of the release that is offered, checked, and its digest. */
  async #lay(version: string): Promise<string> {
    const updates = this.#h.port('updates');
    const release = this.#h.store.readTx((r) => updates.offered(r, version));
    const fetching = new AbortController();
    this.#fetch = fetching;
    try {
      const folder = this.#folder.beginBuild();
      await updates.layToTry(release, folder, fetching.signal);
      fetching.signal.throwIfAborted();
      return await this.#inThread((w) => w.do('digestLaid', { app: join(folder, LAID) }));
    } finally {
      this.#fetch = null;
    }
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
    // The download has taken a while, and an update may have needed the disk meanwhile.
    await this.mayBegin();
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

  async #run(given: TryNote, goesOn: () => boolean): Promise<void> {
    const { laid = programOf } = this.#p;
    const h = this.#h;
    const { clock, log, store } = h;
    const { door: path, build } = this.#folder;
    const { id, version, endsAt } = given;
    const data = this.#folder.checked(id);
    const isOwn = version === given.by;
    if (!isOwn) {
      // Xinu Host has checked it when it laid it. It is started only while it is still that very app.
      const now = await this.#inThread((w) => w.do('digestLaid', { app: join(build, LAID) }));
      if (now !== given.laid) throw notOurs('it is another one');
      if (!goesOn()) return;
    }
    if (given.forgotten !== store.readTx(forgottenIn)) throw purged();
    // What was under way when the last daemon ended may have been billed, and nobody can say so.
    const note = { ...given, spentMicro: given.spentMicro + given.heldMicro, heldMicro: 0 };
    this.#folder.write(note);
    const program = isOwn ? this.#p.program : laid(join(build, LAID));
    const key = newKey();
    const door = new Door({
      ...{ path, clock, log: () => log, client: () => h.port('modelClient') },
      shut: () => {
        if (!note.model) return 'this try-out runs without a model';
        return store.readTx(isPaused) ? 'Xinu Bot is paused, and asks no model for a try-out either' : null;
      },
      spaces: () => store.readTx(spacesWithSomething),
      spent: {
        read: () => this.#folder.note() ?? { spentMicro: LIMIT_MICRO, heldMicro: 0 },
        write: ({ spentMicro, heldMicro }) => {
          const now = this.#folder.note();
          if (now?.id === id) this.#folder.write({ ...now, spentMicro, heldMicro });
        },
      },
    });
    await door.listen();
    let child: TryChild;
    try {
      child = new TryChild({
        ...{ data, door: path, key: key.publicKey, version, clock },
        ...(program && { program }),
      });
    } catch (e) {
      door.close();
      throw e;
    }
    const way = new Way({ socket: join(data, 'run', 'gateway.sock'), key, clock });
    const running: Running = { id, child, door, way, isUp: false };
    this.#now = running;
    child.isLast(setPriority, LAST_IN_LINE);
    void child.ended.then(() => {
      if (this.#now !== running) return;
      this.#close();
      if (running.isUp) this.#fault = 'fell';
    });
    this.#watch();
    await child.isUp();
    if (!goesOn()) return;
    // That it listens says nothing yet of whether the two understand each other. A newer build may speak differently.
    const device = store.readTx((r) => someDevice(r, note.at));
    if (device !== null) await way.understands({ deviceId: device, epoch: note.epoch });
    if (!goesOn()) return;
    if (this.#now !== running) throw new XinuError('tool_failed', 'the try-out fell', { reason: 'fell' });
    running.isUp = true;
    log.info('try.on');
    this.#timer('last', Math.max(0, endsAt - clock.now()), () => this.end());
  }

  #watch(): void {
    this.#timer('watch', WATCH_MS, async () => {
      if (this.#now === null) return;
      if ((await this.#free()) >= LEAST) return this.#watch();
      await this.end();
      this.#fault = 'no_room';
    });
  }
  #timer(name: 'last' | 'watch' | 'again', ms: number, work: () => Promise<void> | void): void {
    this.#cancel(name);
    const fire = async (): Promise<void> => {
      this.#timers.delete(name);
      await work();
    };
    const { clock, log } = this.#h;
    const timer = clock.setTimer(ms, () => void fire().catch((e: unknown) => log.error('try.timer', e)));
    this.#timers.set(name, timer);
  }
  #cancel(name: 'last' | 'watch' | 'again'): void {
    this.#timers.get(name)?.cancel();
    this.#timers.delete(name);
  }

  #close(): void {
    this.#cancel('last');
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
  const why = whyOf(e, 'not_placed');
  if (FORGED.has(why)) return 'not_ours';
  return OF_A_BUILD[why] ?? FAULTS.find((f) => f === reason) ?? 'failed';
};
