import { join } from 'node:path';
import { setPriority } from 'node:os';
import { newKey } from '@xinu/proto/keys';
import type { ReleaseEntry, TryFault, TryStatus } from '@xinu/proto';
import { WorkerLink } from '../backup/worker-link.ts';
import { isPaused } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import type { DataDir } from '../store/datadir.ts';
import { dataDir } from '../store/datadir.ts';
import { freeBytes } from '../update/fetch.ts';
import { FORGED, type Why, whyOf } from '../update/release.ts';
import { snapshotSize } from '../update/snapshot.ts';
import { TryChild, type TryProgram, programOf } from './child.ts';
import { copyForTry, speaksAs } from './copy.ts';
import { Door, LIMIT_MICRO } from './door.ts';
import { TryFolder, type TryNote } from './folder.ts';
import { Way } from './way.ts';

/** The app that Xinu Host lays in the folder of a build. */
const LAID = 'staged.app';

const GB = 1024 ** 3;
/** Beside the copy itself this much stays free, or none is made. */
const ROOM = 5 * GB;
/** With less than this a try-out goes: the real bots need it more. */
const LEAST = 2 * GB;
/** Of a build this lies there for a while: its image twice, and its app, which is not packed. */
const BUILD_ROOM = 6;
/** It gives way to everything else on this Mac. */
const LAST_IN_LINE = 10;

export interface TryOutParts {
  dir: DataDir;
  host: () => Host;
  version: () => string;
  /** For tests: the program where it is not this one, that of an app that was laid, and the bytes that are free. */
  program?: TryProgram | undefined;
  laid?: ((app: string) => TryProgram) | undefined;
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
  #making: { model: boolean; version?: string } | null = null;
  /** Ends the download of a build. */
  #fetch: AbortController | null = null;
  #fault: TryFault | null = null;
  #last: { cancel(): void } | null = null;

  constructor(p: TryOutParts) {
    this.#p = p;
    this.#folder = new TryFolder(p.dir.root);
  }

  status(): TryStatus {
    const limitMicro = LIMIT_MICRO;
    if (this.#making !== null) return { state: 'making', limitMicro, ...this.#making };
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
  async mayBegin(release?: ReleaseEntry): Promise<void> {
    const { dir } = this.#p;
    const needs = ROOM + 2 * snapshotSize(dir.database) + BUILD_ROOM * (release?.size ?? 0);
    if ((await this.#free()) < needs)
      throw new XinuError('conflict', 'there is not enough room on this Mac for a try-out', {
        reason: 'no_room',
      });
  }
  #free(): Promise<number> {
    return (this.#p.free ?? (() => freeBytes(this.#p.dir.root)))();
  }

  /**
   * Begins one, or goes on with the one that is there, and returns at once. `version`: that of the release that is
   * offered, where it is tried before it is installed.
   */
  begin(model: boolean, version?: string): void {
    if (this.#making !== null || (this.#now !== null && this.#ending === 0)) return;
    this.#fault = null;
    const making = { model, ...(version === undefined ? {} : { version }) };
    this.#making = making;
    void this.#inTurn(async (goesOn) => {
      try {
        const note = this.#folder.note() ?? (await this.#copy(model, version));
        if (goesOn()) await this.#run(note, goesOn);
      } catch (e) {
        await this.#halt();
        if (!goesOn()) return;
        if (this.#folder.note() === null) this.#folder.remove();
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
      note.by === this.#p.version() &&
      note.epoch === store.head().epoch
    )
      this.begin(note.model);
    else await this.end();
  }

  /** Every hour: the seven days are over, or the disk is short. */
  async tidy(): Promise<void> {
    const note = this.#folder.note();
    // What Xinu Host still laid there while the daemon ended belongs to nothing.
    if (note === null) return this.#making === null ? this.#clear() : undefined;
    const isShort = (await this.#free()) < LEAST;
    if (!isShort && note.endsAt > this.#p.host().clock.now()) return;
    await this.end();
    if (isShort) this.#fault = 'no_room';
  }

  #clear(): Promise<void> {
    return this.#inTurn(() => {
      if (this.#folder.note() === null) this.#folder.remove();
      return Promise.resolve();
    });
  }

  /** Ends it, and nothing of it is there when this resolves. */
  async end(): Promise<void> {
    this.#ends += 1;
    this.#fetch?.abort();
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
  /** The owner ends it. To them it is gone at once. */
  leave(): Promise<void> {
    return this.#unlessChecked(this.end());
  }
  /** The daemon ends. The copy stays, and the next start goes on with it. */
  stop(): Promise<void> {
    this.#ends += 1;
    this.#fetch?.abort();
    return this.#unlessChecked(this.#inTurn(() => this.#halt()));
  }
  /** Nobody waits while Xinu Host checks a build, which takes minutes: nothing of ours runs then. */
  #unlessChecked(end: Promise<void>): Promise<void> {
    if (this.#fetch === null) return end;
    // What goes wrong in it is in the log.
    end.catch(() => undefined);
    return Promise.resolve();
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

  /** The app of the release that is offered, checked. */
  async #lay(version: string): Promise<void> {
    const updates = this.#p.host().port('updates');
    const release = this.#p.host().store.readTx((r) => updates.offered(r, version));
    const fetching = new AbortController();
    this.#fetch = fetching;
    try {
      await updates.layToTry(release, this.#folder.beginBuild(), fetching.signal);
      fetching.signal.throwIfAborted();
    } finally {
      this.#fetch = null;
    }
  }

  async #copy(model: boolean, version?: string): Promise<TryNote> {
    const { dir, host } = this.#p;
    const h = host();
    const { store, clock } = h;
    const by = this.#p.version();
    if (version !== undefined) await this.#lay(version);
    const worker = new WorkerLink();
    try {
      await copyForTry({
        ...{ root: dir.root, blobs: dir.blobs, store, worker, now: clock.now(), model },
        ...{ by, version: version ?? by },
        history: (commit) => h.port('homeRepo').exportAt(commit),
      });
    } finally {
      await worker.end();
    }
    const note = this.#folder.note();
    if (note === null) throw new XinuError('tool_failed', 'the copy is not whole');
    return note;
  }

  async #run(note: TryNote, goesOn: () => boolean): Promise<void> {
    const { host, laid = programOf } = this.#p;
    const h = host();
    const { clock, log, store } = h;
    const { data, door: path, build } = this.#folder;
    const { version } = note;
    const program = version === note.by ? this.#p.program : laid(join(build, LAID));
    const key = newKey();
    speaksAs(dataDir(data).database, key.publicKey);
    const door = new Door({
      ...{ path, clock, log: () => log, client: () => h.port('modelClient') },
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
      child = new TryChild({ data, door: path, version, ...(program && { program }) });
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

const FAULTS: readonly TryFault[] = ['no_room', 'purge_running', 'not_up', 'fell', 'failed'];
/** What came of a build that was fetched, in the words of an update. */
const OF_A_BUILD: Partial<Record<Why, TryFault>> = {
  ...({ not_reached: 'not_reached', no_release: 'not_reached' } as const),
  ...({ macos_old: 'macos_old', disk_low: 'no_room' } as const),
};
const faultOf = (e: unknown): TryFault => {
  const reason = e instanceof XinuError ? e.details?.['reason'] : undefined;
  const why = whyOf(e, 'not_placed');
  if (FORGED.has(why)) return 'not_ours';
  return OF_A_BUILD[why] ?? FAULTS.find((f) => f === reason) ?? 'failed';
};
