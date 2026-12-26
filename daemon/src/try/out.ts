import { join } from 'node:path';
import { setPriority } from 'node:os';
import { newKey } from '@xinu/proto/keys';
import type { TryFault, TryStatus } from '@xinu/proto';
import { WorkerLink } from '../backup/worker-link.ts';
import { isPaused } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import type { DataDir } from '../store/datadir.ts';
import { dataDir } from '../store/datadir.ts';
import { freeBytes } from '../update/fetch.ts';
import { snapshotSize } from '../update/snapshot.ts';
import { TryChild, type TryProgram } from './child.ts';
import { copyForTry, speaksAs } from './copy.ts';
import { Door, LIMIT_MICRO } from './door.ts';
import { TryFolder, type TryNote } from './folder.ts';
import { Way } from './way.ts';

const GB = 1024 ** 3;
/** Beside the copy itself this much stays free, or none is made. */
const ROOM = 5 * GB;
/** With less than this a try-out goes: the real bots need it more. */
const LEAST = 2 * GB;
/** It gives way to everything else on this Mac. */
const LAST_IN_LINE = 10;

export interface TryOutParts {
  dir: DataDir;
  host: () => Host;
  version: () => string;
  /** For tests: the program where it is not this one, and the bytes that are free. */
  program?: TryProgram | undefined;
  free?: (() => Promise<number>) | undefined;
}
interface Running {
  child: TryChild;
  door: Door;
  way: Way;
  isUp: boolean;
}

/**
 * The one try-out that there can be (R-569): a second daemon on a copy of the data. What is asked for is done one after
 * the other, and an end cuts short whatever is under way.
 */
export class TryOut {
  readonly #p: TryOutParts;
  readonly #folder: TryFolder;
  #now: Running | null = null;
  #steps: Promise<void> = Promise.resolve();
  /** Counts the ends. What was begun before one stops at its next step. */
  #ends = 0;
  /** So many ends are under way. To everybody else it is gone already. */
  #ending = 0;
  #making: { model: boolean } | null = null;
  #fault: TryFault | null = null;
  #last: { cancel(): void } | null = null;

  constructor(p: TryOutParts) {
    this.#p = p;
    this.#folder = new TryFolder(p.dir.root);
  }

  status(): TryStatus {
    const limitMicro = LIMIT_MICRO;
    if (this.#making !== null) return { state: 'making', limitMicro, model: this.#making.model };
    const note = this.#ending > 0 ? null : this.#folder.note();
    const why = this.#fault === null ? {} : { fault: this.#fault };
    if (note === null) return { state: 'none', limitMicro, ...why };
    const { at, endsAt, version, model, spentMicro } = note;
    const state = this.#now?.isUp === true ? 'on' : this.#now === null ? 'stopped' : 'making';
    return { state, ...{ at, endsAt, version, model, spentMicro, limitMicro }, ...why };
  }
  way(): Way | null {
    return this.#now?.isUp === true && this.#ending === 0 ? this.#now.way : null;
  }

  /** Whether there is room for one now. It throws what the owner is told. */
  async mayBegin(): Promise<void> {
    const { dir } = this.#p;
    if ((await this.#free()) < ROOM + 2 * snapshotSize(dir.database))
      throw new XinuError('conflict', 'there is not enough room on this Mac for a try-out', {
        reason: 'no_room',
      });
  }
  #free(): Promise<number> {
    return (this.#p.free ?? (() => freeBytes(this.#p.dir.root)))();
  }

  /** Begins one, or goes on with the one that is there, and returns at once. */
  begin(model: boolean): void {
    if (this.#making !== null || (this.#now !== null && this.#ending === 0)) return;
    this.#fault = null;
    const making = { model };
    this.#making = making;
    this.#inTurn(async (goesOn) => {
      try {
        const note = this.#folder.note() ?? (await this.#copy(model));
        if (goesOn()) await this.#run(note, goesOn);
      } catch (e) {
        await this.#halt();
        if (!goesOn()) return;
        this.#p.host().log.error('try.begin', e);
        this.#fault = faultOf(e);
      } finally {
        if (this.#making === making) this.#making = null;
      }
    });
  }

  /** At a start: goes on with a good one, and takes away one that is over or of another build, or older data. */
  async resume(): Promise<void> {
    const note = this.#folder.note();
    const { clock, store } = this.#p.host();
    if (
      note !== null &&
      note.endsAt > clock.now() &&
      note.version === this.#p.version() &&
      note.epoch === store.head().epoch
    )
      this.begin(note.model);
    else await this.end();
  }

  /** Every hour: the seven days are over, or the disk is short. */
  async tidy(): Promise<void> {
    const note = this.#folder.note();
    if (note === null) return;
    const isShort = (await this.#free()) < LEAST;
    if (!isShort && note.endsAt > this.#p.host().clock.now()) return;
    await this.end();
    if (isShort) this.#fault = 'no_room';
  }

  /** Ends it, and nothing of it is there when this resolves. */
  async end(): Promise<void> {
    this.#ends += 1;
    this.#ending += 1;
    this.#fault = null;
    this.#making = null;
    try {
      await this.#inTurn(async () => {
        await this.#halt();
        if (this.#folder.remove()) this.#p.host().log.info('try.gone');
      });
    } finally {
      this.#ending -= 1;
    }
  }
  /** The daemon ends. The copy stays, and the next start goes on with it. */
  stop(): Promise<void> {
    this.#ends += 1;
    return this.#inTurn(() => this.#halt());
  }

  /** `goesOn`: false once an end was asked for. */
  #inTurn(work: (goesOn: () => boolean) => Promise<void>): Promise<void> {
    const mine = this.#ends;
    // It may be waiting for this one to come up, which takes minutes.
    if (this.#now !== null && !this.#now.isUp) void this.#now.child.end();
    const step = this.#steps.then(() => work(() => this.#ends === mine));
    this.#steps = step.catch((e: unknown) => this.#p.host().log.error('try.step', e));
    return step;
  }

  async #copy(model: boolean): Promise<TryNote> {
    const { dir, host, version } = this.#p;
    const { store, clock, port } = bound(host());
    const worker = new WorkerLink();
    try {
      await copyForTry({
        ...{ root: dir.root, blobs: dir.blobs, store, worker, now: clock.now(), version: version(), model },
        history: (commit) => port('homeRepo').exportAt(commit),
      });
    } finally {
      await worker.end();
    }
    const note = this.#folder.note();
    if (note === null) throw new XinuError('tool_failed', 'the copy is not whole');
    return note;
  }

  async #run(note: TryNote, goesOn: () => boolean): Promise<void> {
    const { host, version, program } = this.#p;
    const { clock, log, store, port } = bound(host());
    const { data, door: path } = this.#folder;
    const key = newKey();
    speaksAs(dataDir(data).database, key.publicKey);
    const door = new Door({
      ...{ path, clock, log: () => log, client: () => port('modelClient') },
      shut: () => {
        if (!note.model) return 'this try-out runs without a model';
        return store.readTx(isPaused) ? 'Xinu Bot is paused, and asks no model for a try-out either' : null;
      },
      spent: {
        read: () => this.#folder.note()?.spentMicro ?? LIMIT_MICRO,
        write: (spentMicro) => {
          const now = this.#folder.note();
          if (now !== null) this.#folder.write({ ...now, spentMicro });
        },
      },
    });
    await door.listen();
    let child: TryChild;
    try {
      child = new TryChild({ data, door: path, version: version(), ...(program && { program }) });
    } catch (e) {
      door.close();
      throw e;
    }
    const way = new Way({ socket: join(data, 'run', 'gateway.sock'), key, clock });
    const running: Running = { child, door, way, isUp: false };
    this.#now = running;
    child.isLast(setPriority, LAST_IN_LINE);
    void child.ended.then(() => {
      if (this.#now !== running) return;
      this.#close();
      if (running.isUp) this.#fault = 'fell';
    });
    await child.isUp(clock);
    if (!goesOn()) return;
    running.isUp = true;
    log.info('try.on');
    this.#last?.cancel();
    this.#last = clock.setTimer(Math.max(0, note.endsAt - clock.now()), () => {
      this.end().catch((e: unknown) => log.error('try.end', e));
    });
  }

  #close(): void {
    this.#last?.cancel();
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

/** The methods of the host, to be taken apart. */
const bound = (h: Host) => ({
  ...{ store: h.store, clock: h.clock, log: h.log },
  port: h.port.bind(h) as Host['port'],
});

const FAULTS: readonly TryFault[] = ['no_room', 'purge_running', 'not_up', 'fell', 'failed'];
const faultOf = (e: unknown): TryFault => {
  const reason = e instanceof XinuError ? e.details?.['reason'] : undefined;
  if (e instanceof XinuError && e.code === 'disk_low') return 'no_room';
  return FAULTS.find((f) => f === reason) ?? 'failed';
};
