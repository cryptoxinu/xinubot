import { createHash } from 'node:crypto';
import type { Duplex } from 'node:stream';
import {
  type FromHouse,
  type HouseEvent,
  type HouseFault,
  type HouseOp,
  type Paired,
  type Requests,
  type ToHouse,
  toHouse,
} from '@xinu/proto/house';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { ABILITIES, isWatched } from '../model.ts';
import type { HouseDriver, SignSource } from '../ports.ts';
import type { Authorities } from './authority.ts';
import { HouseError } from './fault.ts';
import { Finder } from './finder.ts';
import { LocalLooks } from './looks.ts';
import { linesOf } from '../lines.ts';

/** How long each request may take at the devices. An act brings its own. */
const PAIR_MS = 90_000;
const READ_MS = 5_000;
const UNPAIR_MS = 10_000;
/** For all of them, a few at once. Who has not answered by then is not waited for. */
const FORGET_MS = 25_000;
/** An act goes out within this or not at all (R-537, point 7): `xinud` has said by then that nothing answered. */
const TURN_MS = 3_000;

/** So many bytes wait for `xinud`. A picture that comes now would be an old one before it is seen. */
const BEHIND = 1024 * 1024;

export interface ProgramOptions {
  stream: Duplex;
  signs: SignSource;
  drivers: readonly HouseDriver[];
  clock: Clock;
  log: Logger;
  /** Who says whether the owner has signed an act. Without it nothing that needs a signature is done. */
  authorities?: Authorities;
  /** The interface that the home stands on, for whoever dials a thing that was heard here. */
  interface?: () => string | null;
}

/** As `xinud` keeps the address of a thing. */
const hashOf = (address: string): string => createHash('sha256').update(address).digest('hex');

/** What `xinu-house` does: it holds the devices, and speaks with `xinud` over one stream. It keeps no word of its own. */
export class HouseProgram {
  readonly #o: ProgramOptions;
  readonly #finder: Finder;
  /** Two acts on one part keep their order. */
  readonly #turns = new Map<string, Promise<unknown>>();
  readonly #closers: (() => void)[] = [];
  readonly #looks: LocalLooks;
  #stopped: Promise<void> | null = null;

  constructor(o: ProgramOptions) {
    for (const d of o.drivers)
      if (!d.abilities.every((a) => ABILITIES.includes(a)))
        throw new TypeError(`the driver ${d.name} names an ability that is not in the list`);
    this.#o = o;
    this.#looks = new LocalLooks({
      clock: o.clock,
      say: (e) => this.#say(e),
      isBehind: () => o.stream.writableLength > BEHIND,
    });
    this.#finder = new Finder({
      ...o,
      tell: {
        candidate: (candidate, gone) =>
          this.#say({ event: 'candidate', candidate, ...(gone ? { gone: true as const } : {}) }),
        heard: (heard) => this.#say({ event: 'heard', heard }),
      },
    });
  }

  async start(): Promise<void> {
    if (this.#stopped !== null) return;
    const { drivers, stream, log } = this.#o;
    linesOf(stream, (line) => void this.#asked(line));
    stream.once('close', () => void this.stop());
    for (const d of drivers) {
      this.#closers.push(
        d.watch(
          (state, by) => this.#say({ event: 'state', state, ...(by === undefined ? {} : { by }) }),
          (reach) => this.#say({ event: 'reach', reach }),
          (paired) => this.#say({ event: 'paired', paired }),
          () => this.#say({ event: 'anew' }),
        ),
      );
      // One kind of device that cannot be spoken to leaves the others alone.
      await d.start().catch((e: unknown) => log.error('house.driver_failed', e, { driver: d.name }));
      if (this.#stopped !== null) return;
    }
    this.#finder.start();
    this.#say({ event: 'ready' });
  }

  stop(): Promise<void> {
    this.#stopped ??= this.#end();
    return this.#stopped;
  }
  async #end(): Promise<void> {
    this.#looks.endAll();
    this.#finder.stop();
    for (const close of this.#closers) close();
    for (const d of this.#o.drivers)
      await d.stop().catch((e: unknown) => this.#o.log.error('house.stop_failed', e, { driver: d.name }));
    this.#o.stream.end();
  }

  #say(m: HouseEvent | FromHouse): void {
    if (this.#o.stream.writable) this.#o.stream.write(`${JSON.stringify(m)}\n`);
  }

  async #asked(line: string): Promise<void> {
    if (this.#stopped !== null) return;
    let m: ToHouse;
    try {
      m = toHouse(line);
    } catch (e) {
      this.#o.log.error('house.bad_line', e);
      return;
    }
    try {
      const run = this.#ops[m.op] as (m: ToHouse) => Promise<object>;
      this.#say({ id: m.id, ok: (await run(m)) as never });
    } catch (e) {
      const fault: HouseFault = e instanceof HouseError ? e.fault : { code: 'tool_failed' };
      if (!(e instanceof HouseError)) this.#o.log.error('house.op_failed', e, { op: m.op });
      this.#say({ id: m.id, fault });
    }
  }

  readonly #ops: { [O in HouseOp]: (m: Requests[O]['params']) => Promise<Requests[O]['result']> } = {
    find: async ({ seconds }) => {
      await this.#finder.search();
      return { until: this.#o.clock.now() + seconds * 1000 };
    },
    pair: ({ candidate, proof }) =>
      this.#within(PAIR_MS, async (signal) => {
        const c = candidate === undefined ? null : this.#finder.candidate(candidate);
        const driver = this.#o.drivers.find((d) => d.name === (c?.driver ?? 'matter'));
        if (driver === undefined || (candidate !== undefined && c === null))
          throw new HouseError('not_known');
        const paired = await driver.pair(c, proof, signal);
        this.#finder.again();
        needTellers(driver, [paired]);
        return paired;
      }),
    unpair: ({ ref, last = false }) =>
      this.#within(UNPAIR_MS, async (signal) => {
        const held = this.#o.drivers.filter((d) => d.holds(ref));
        const drivers = held.length === 0 && last ? this.#o.drivers : held;
        if (drivers.length === 0) throw new HouseError('not_known');
        let answered = true;
        for (const d of drivers) answered = (await d.unpair(ref, signal, last)) && answered;
        this.#finder.again();
        return { answered };
      }),
    forget: () =>
      this.#within(FORGET_MS, async (signal) => {
        let unanswered = 0;
        for (const d of this.#o.drivers) unanswered += await d.forget(signal);
        this.#finder.again();
        return { unanswered };
      }),
    act: ({ part, ability, value, deadlineMs, quiet = false, authority, sheet }) => {
      const { clock } = this.#o;
      const since = clock.elapsed();
      return this.#inTurn(part, () => {
        // The act before it took too long. A blind that moves now moves behind his back.
        if (clock.elapsed() - since > TURN_MS)
          return Promise.resolve({ result: 'no_answer' as const, at: clock.now() });
        // Looked at when it goes out: a signature may have waited behind another act, and its time is short.
        const isSigned =
          authority !== undefined &&
          this.#o.authorities?.allows({ part, ability, value }, authority, sheet) === true;
        return this.#within(deadlineMs, (signal) =>
          this.#ofPart(part).act(part, ability, value, { signal, quiet, isSigned }),
        );
      });
    },
    read: ({ part }) =>
      this.#within(READ_MS, async (signal) => ({ states: await this.#ofPart(part).read(part, signal) })),
    describe: () => {
      const damaged = (['gone', 'copy'] as const).find((f) => this.#o.drivers.some((d) => d.damaged === f));
      for (const d of this.#o.drivers) needTellers(d, d.paired());
      return Promise.resolve({
        ...(damaged === undefined ? {} : { damaged }),
        ...(this.#o.drivers.some((d) => d.isUnread === true) ? { isUnread: true as const } : {}),
        paired: this.#o.drivers.flatMap((d) => d.paired()),
        states: this.#o.drivers.flatMap((d) => d.states()),
        reach: this.#o.drivers.flatMap((d) => d.reaches()),
      });
    },
    where: async ({ key, known }) => {
      const at = await this.#finder.where(key, (address) => hashOf(address) === known);
      if (typeof at === 'string') return { found: at };
      return { found: 'here', ...at, interface: this.#o.interface?.() ?? null };
    },
    look: ({ look, part, until, sound, again }) => {
      if (again === true) this.#looks.renew(look);
      else this.#looks.begin({ look, part, until, sound }, this.#ofPart(part));
      return Promise.resolve({});
    },
    look_end: ({ look }) => {
      this.#looks.end(look);
      return Promise.resolve({});
    },
    stop: () => {
      // The answer goes out first; what is left of the program is ended by what follows.
      queueMicrotask(() => void this.stop());
      return Promise.resolve({});
    },
  };

  #owner(is: (d: HouseDriver) => boolean): HouseDriver {
    const found = this.#o.drivers.find(is);
    if (found === undefined) throw new HouseError('not_known');
    return found;
  }
  #ofPart = (part: string): HouseDriver =>
    this.#owner((d) => d.paired().some((p) => p.devices.some((x) => x.parts.some((y) => y.id === part))));

  async #within<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const stop = new AbortController();
    const timer = this.#o.clock.setTimer(ms, () => stop.abort());
    try {
      return await work(stop.signal);
    } finally {
      timer.cancel();
    }
  }

  async #inTurn<T>(part: string, work: () => Promise<T>): Promise<T> {
    const before = this.#turns.get(part) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(work);
    this.#turns.set(part, mine);
    try {
      return await mine;
    } finally {
      if (this.#turns.get(part) === mine) this.#turns.delete(part);
    }
  }
}

/**
 * No driver may hold a way into the house, an alarm or a contact that cannot tell by itself (R-537, point 9): its
 * "locked" would stand on an open page for ever. Who builds the first such driver settles there how long its word holds.
 */
function needTellers(d: HouseDriver, all: readonly Paired[]): void {
  const parts = all.flatMap((p) => p.devices.flatMap((x) => x.parts));
  const silent = parts.filter((p) => !p.tells);
  if (silent.length === 0) return;
  const states = d.states();
  for (const { id, kind } of silent)
    if (isWatched({ kind, state: states.filter((s) => s.part === id) }))
      throw new TypeError(`the driver ${d.name} has a ${kind} that cannot tell by itself (R-537, point 9)`);
}
