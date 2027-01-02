import { BUILD_KIND } from './build-info.ts';
import { withDeadline } from './clock.ts';
import { XinuError } from './errors.ts';
import type { Logger } from './log.ts';
import { withoutNetwork, withoutNetworkUntil } from './offline.ts';
import { type Clock, type Redactor, isStub } from './ports.ts';
import { emptyRegistries, ownerIn, registeringAs } from './registry.ts';
import type { BlobStore, OpenedStore, Store } from './store/index.ts';
import { type Health, Works } from './works.ts';

/** What modules give each other. Each lane adds its ports by declaration merging. */
export interface PortMap {
  redactor: Redactor;
  blobs: BlobStore;
}
type Port = keyof PortMap;

export interface Host {
  clock: Clock;
  log: Logger;
  /** From step `reconcile` on; reading it in `wire` throws. */
  readonly store: Store;
  /** In `wire` only, once for each port. */
  provide<K extends Port>(k: K, v: PortMap[K]): void;
  /** From `reconcile` on, as `optional`. Of a part that is not there it throws "Not available now". */
  port<K extends Port>(k: K): PortMap[K];
  optional<K extends Port>(k: K): PortMap[K] | null;
  /**
   * In `wire` only: what this module registers with another one's port. All run once every module has been wired and
   * before the registries close, in array order. One for an optional port that nobody provides is dropped (R-137).
   */
  extend<K extends Port>(k: K, fn: (p: PortMap[K]) => void): void;
  /** Resolves when each module, by name, has ended its first try: started, or switched off. */
  settled(modules: string[]): Promise<Record<string, 'ready' | 'off'>>;
  /** For a tool call that needs a module: starts it at once when its turn has not come, and waits for that try. */
  need(module: string): Promise<'ready' | 'off'>;
  /** Whether `need` would say 'ready' at once. It starts nothing and waits for nothing. */
  ready(module: string): boolean;
  /** The state of each module, with the sentence that says why one is off. */
  health(): Health[];
  /** The modules that this start is without: each could not be wired, or is not in the list and ought to be. */
  without(): readonly string[];
  /** The module that registered this, also when this start is without it; null: nobody (R-143). */
  moduleOf(what: 'port' | 'connector' | 'job', key: string): string | null;
}

/** One try of a module's `work`. `live()` is false once a later try began or the module was switched off. */
export interface Try {
  gen: number;
  signal: AbortSignal;
  live(): boolean;
}

export interface DaemonModule {
  name: string;
  /**
   * The daemon never starts without it. Any other module may fail while it is wired, or be missing: then the start goes on
   * without it, and Health says so (R-664).
   */
  core: boolean;
  /** Ports of core modules alone: whoever needs one of another module names it in `wants`. */
  requires: Port[];
  /** Ports of modules that may be off or missing. Whatever needs one then is not available, and the rest works. */
  wants?: Port[];
  wire(h: Host): void;
  /** Core modules only: from local data, without the network. */
  reconcile?(h: Host): Promise<void>;
  work?(h: Host, t: Try): Promise<void>;
  /** `deadline` is the end of this module's own turn, an even part of the 10 seconds that are left or its `stopMs`. */
  stop?(deadline: number): Promise<void>;
  /** As `stopMs` of its entry, for what it has to end at this moment. Nothing is kept for a module that is idle. */
  stopsFor?(): number;
}
/**
 * `whenPaused`: runs also while Xinu Bot is paused, as backup, renewal of sign-ins and housekeeping do.
 * `stopMs`: the least that its `stop` is given, however many modules have a turn and whatever hangs before it.
 * `atOnce`: it begins right behind the core modules and not somewhere in the first minute, as something outside may still
 * run that the last process has left.
 */
export interface ModuleEntry {
  module: DaemonModule;
  whenPaused?: true;
  atOnce?: true;
  stopMs?: number;
}

type Undo = () => void | Promise<void>;
/** The steps that are not about modules. Each may return what takes it back, at a stop or a failed start. */
export interface Steps {
  guard(): void | Promise<void>;
  helper(): Undo | void | Promise<Undo | void>;
  restore(): Undo | void | Promise<Undo | void>;
  store(): OpenedStore | Promise<OpenedStore>;
  serve(h: Host, d: Running): Undo | void | Promise<Undo | void>;
}

export interface Running {
  /** As `Host.need`. */
  need(module: string): Promise<'ready' | 'off'>;
  health(): Health[];
  /** Begins the modules that a paused start left out. The event `system.resumed` does the same. */
  resume(): void;
  stop(): Promise<void>;
}

export interface StartOptions {
  clock: Clock;
  log: Logger;
  entries: readonly ModuleEntry[];
  /** The modules that ought to be there, by name. One that is not in `entries` is off, and Health says so. */
  expects?: readonly string[];
  steps: Steps;
  buildKind?: typeof BUILD_KIND;
}

const STOP_MS = 10_000;
/** The part of it that is kept for letting go of the helper, the lock and the store. */
const CLOSE_MS = 500;

/** Keeps the ports. They are handed over while the modules are wired and used from then on. */
class Wiring implements Host {
  readonly clock: Clock;
  readonly log: Logger;
  readonly #release: boolean;
  readonly #ports = new Map<Port, { value: unknown; module: string }>();
  #extensions: { module: string; port: Port; fn: (p: never) => void }[] = [];
  /** The ports that a module which was left out had provided. */
  readonly #gone = new Map<Port, string>();
  /** The modules that this start is without, and why. */
  readonly left = new Map<string, XinuError>();
  #store: Store | null = null;
  #current: string | null = null;
  readonly #expects: readonly string[];
  #missing: readonly string[] = [];
  /** Set when the modules have been reconciled. */
  works: Works | null = null;

  constructor(o: { clock: Clock; log: Logger; release: boolean; expects?: readonly string[] }) {
    this.clock = o.clock;
    this.log = o.log;
    this.#release = o.release;
    this.#expects = o.expects ?? [];
  }

  without(): readonly string[] {
    return [...this.left.keys(), ...this.#missing];
  }

  get store(): Store {
    if (this.#store === null)
      throw new XinuError('conflict', 'the store is not read while the modules are wired');
    return this.#store;
  }

  #wiringNow(what: string): string {
    if (this.#current === null)
      throw new XinuError('conflict', `${what} came after the registries had closed`);
    return this.#current;
  }

  provide<K extends Port>(k: K, v: PortMap[K]): void {
    const module = this.#wiringNow(`the port ${k}`);
    const there = this.#ports.get(k);
    if (there !== undefined) {
      throw new XinuError('conflict', `the port ${k} belongs to ${there.module}; ${module} provides it too`);
    }
    if (this.#release && isStub(v))
      throw new XinuError('unsupported', `the port ${k} of ${module} is a stand-in`);
    this.#ports.set(k, { value: v, module });
  }

  port<K extends Port>(k: K): PortMap[K] {
    const p = this.optional(k);
    if (p !== null) return p;
    const module = this.#gone.get(k);
    throw new XinuError(
      'unsupported',
      module === undefined
        ? `Not available now: no part of this start provides ${k}`
        : `Not available now: ${module} is off`,
    );
  }

  optional<K extends Port>(k: K): PortMap[K] | null {
    if (this.#store === null)
      throw new XinuError('conflict', `the port ${k} is not used while the modules are wired`);
    return (this.#ports.get(k)?.value as PortMap[K] | undefined) ?? null;
  }

  #begun(): Works {
    if (this.works === null) throw new XinuError('conflict', 'no module has started yet');
    return this.works;
  }

  async settled(modules: string[]): Promise<Record<string, 'ready' | 'off'>> {
    return this.#begun().settled(modules);
  }

  async need(module: string): Promise<'ready' | 'off'> {
    return this.#begun().need(module);
  }

  ready(module: string): boolean {
    return this.#begun().ready(module);
  }

  health(): Health[] {
    return this.#begun().health();
  }

  extend<K extends Port>(k: K, fn: (p: PortMap[K]) => void): void {
    this.#extensions.push({ module: this.#wiringNow(`an extension of ${k}`), port: k, fn });
  }

  moduleOf(what: 'port' | 'connector' | 'job', key: string): string | null {
    if (what !== 'port') return ownerIn(what, key);
    return this.#ports.get(key as Port)?.module ?? this.#gone.get(key as Port) ?? null;
  }

  #as(module: string, fn: () => unknown): void {
    this.#current = module;
    try {
      const result = withoutNetwork(() => registeringAs(module, fn));
      if (result instanceof Promise) {
        result.catch(() => undefined);
        throw new XinuError('invalid_argument', 'wiring must be synchronous');
      }
    } finally {
      this.#current = null;
    }
  }

  /**
   * This start is without the module. Its ports go, so nobody works with half of it. What it has registered stays, as a
   * floor or a check of its own must not fall away with it, and its routes and tools answer that it is off.
   */
  #leaveOut(module: string, e: unknown): void {
    this.left.set(module, e instanceof XinuError ? e : new XinuError('tool_failed', sentence(e)));
    for (const [k, p] of this.#ports)
      if (p.module === module) {
        this.#ports.delete(k);
        this.#gone.set(k, module);
      }
    this.#extensions = this.#extensions.filter((x) => x.module !== module);
    this.log.error('module.left_out', e, { module });
  }

  /** Until each module that is left has all that it requires. The start ends when a core module has not. */
  #withoutMissing(modules: readonly DaemonModule[]): void {
    for (let again = true; again;) {
      again = false;
      for (const m of modules) {
        const missing = this.left.has(m.name) ? undefined : m.requires.find((k) => !this.#ports.has(k));
        if (missing === undefined) continue;
        const e = new XinuError('unsupported', `nobody provides the port ${missing} it needs`);
        if (m.core) throw named(m.name, e);
        this.#leaveOut(m.name, e);
        again = true;
      }
    }
  }

  wire(modules: readonly DaemonModule[], store: Store): void {
    emptyRegistries();
    const names = new Set<string>();
    for (const m of modules) {
      if (names.has(m.name)) throw named(m.name, new XinuError('conflict', 'it is in the list twice'));
      names.add(m.name);
      if (!m.core && m.reconcile !== undefined) {
        throw named(m.name, new XinuError('invalid_argument', 'only a core module may reconcile'));
      }
    }
    this.#missing = this.#expects.filter((name) => !names.has(name));
    const byName = new Map(modules.map((m) => [m.name, m]));
    const attempt = (m: DaemonModule, fn: () => unknown): void => {
      try {
        this.#as(m.name, fn);
      } catch (e) {
        if (m.core) throw named(m.name, e);
        this.#leaveOut(m.name, e);
      }
    };
    for (const m of modules) attempt(m, () => m.wire(this));
    this.#withoutMissing(modules);
    for (const x of [...this.#extensions]) {
      const [m, p] = [byName.get(x.module), this.#ports.get(x.port)];
      if (m !== undefined && p !== undefined && !this.left.has(m.name))
        attempt(m, () => x.fn(p.value as never));
    }
    // One that was left out just now may have had a port that another one requires.
    this.#withoutMissing(modules);
    this.#store = store;
  }
}

/** One sentence that is safe to show and to log: our own message, or only the kind of the error. */
export function sentence(e: unknown): string {
  if (e instanceof XinuError) return e.message;
  const code = (e as { code?: unknown } | null)?.code;
  return `it failed with ${typeof code === 'string' ? code : e instanceof Error ? e.name : 'an unknown error'}`;
}
const codeOf = (e: unknown): XinuError['code'] => (e instanceof XinuError ? e.code : 'tool_failed');
const named = (module: string, e: unknown): XinuError =>
  new XinuError(codeOf(e), `${module}: ${sentence(e)}`);

/**
 * The modules in the order they stop, the last of the list first. Core modules build on one another, so each has a turn
 * of its own; the others are told together.
 */
function stopTurns(modules: readonly DaemonModule[]): DaemonModule[][] {
  const turns: DaemonModule[][] = [];
  let open = false;
  for (const m of modules.filter((x) => x.stop !== undefined).toReversed()) {
    if (open && !m.core) turns.at(-1)?.push(m);
    else turns.push([m]);
    open = !m.core;
  }
  return turns;
}

const reconcile = (host: Host, modules: readonly DaemonModule[]): Promise<void> =>
  withoutNetworkUntil(async () => {
    for (const m of modules) {
      try {
        await m.reconcile?.(host);
      } catch (e) {
        throw named(m.name, e);
      }
    }
  });

/**
 * The steps `wire` and `reconcile` alone, on a store that nobody else uses: what the test of a backup needs of a start.
 * Nothing serves, no module works, and the network is cut. A real start goes on without a part that is broken; this one
 * ends, since a test may not look better than it is.
 */
export async function rehearse(
  o: Pick<StartOptions, 'clock' | 'log' | 'entries'> & { store: Store },
): Promise<void> {
  const modules = o.entries.map((e) => e.module);
  const host = new Wiring({ clock: o.clock, log: o.log, release: BUILD_KIND === 'release' });
  host.wire(modules, o.store);
  const [out] = host.left;
  if (out !== undefined) throw named(...out);
  await reconcile(host, modules);
}

/** Starts the daemon in the eight steps of R-101. A failure before `work` takes everything back and names itself. */
export async function start(o: StartOptions): Promise<Running> {
  const { clock, log, steps } = o;
  const modules = o.entries.map((e) => e.module);
  const undo: Undo[] = [];
  const step = async <T>(name: string, fn: () => T | Promise<T>): Promise<T> => {
    const began = clock.now();
    try {
      const result = await fn();
      log.info('start.step', { step: name, ms: clock.now() - began });
      return result;
    } catch (e) {
      const reason = e instanceof XinuError ? e.details?.['reason'] : undefined;
      log.error('start.failed', e, { step: name, ...(typeof reason === 'string' ? { reason } : {}) });
      for (const back of undo.reverse()) {
        try {
          await back();
        } catch (failure) {
          log.error('start.undo', failure, { step: name });
        }
      }
      throw new XinuError(
        codeOf(e),
        `The start stopped at the step ${name}. ${sentence(e)}`,
        e instanceof XinuError ? e.details : undefined,
      );
    }
  };
  const keep = async (made: Undo | void | Promise<Undo | void>): Promise<void> => {
    const back = await made;
    if (back !== undefined) undo.push(back);
  };

  const host = new Wiring({
    clock,
    log,
    release: (o.buildKind ?? BUILD_KIND) === 'release',
    expects: o.expects ?? [],
  });
  await step('guard', () => steps.guard());
  await step('helper', () => keep(steps.helper()));
  await step('restore', () => keep(steps.restore()));
  const store = await step('store', () => steps.store());
  undo.push(() => store.close());
  await step('wire', () => host.wire(modules, store));
  await step('reconcile', () => reconcile(host, modules));

  const works = new Works({ host, entries: o.entries, left: host.left, expects: o.expects ?? [] });
  host.works = works;
  store.onCommit((events) => {
    if (events.some((e) => e.type === 'system.resumed')) works.begin({ paused: false });
  });
  let stopping: Promise<void> | null = null;
  let stopServing: Undo | void;
  const running: Running = {
    need: (name) => works.need(name),
    health: () => works.health(),
    resume: () => works.begin({ paused: false }),
    stop: () => (stopping ??= stop()),
  };
  async function stop(): Promise<void> {
    const deadline = clock.now() + STOP_MS;
    const late = (): Error => new XinuError('timeout', 'it was left behind');
    const end = async (name: string, until: number, fn: () => void | Promise<void>): Promise<void> => {
      try {
        const work = Promise.resolve(fn());
        await withDeadline(clock, Math.max(0, until - clock.now()), work, late);
      } catch (e) {
        log.error('stop.failed', e, { module: name });
      }
    };
    works.close();
    const turns = stopTurns(modules);
    const leastOf = new Map(o.entries.map((e) => [e.module, e.stopMs ?? 0]));
    const least = (turn: DaemonModule[]): number =>
      Math.max(0, ...turn.map((m) => Math.max(leastOf.get(m) ?? 0, m.stopsFor?.() ?? 0)));
    // What a turn has as its least is set aside for it, and the rest that is left is shared evenly, so one that hangs takes
    // nothing from those after it, however many there are. It is asked anew for each turn: work may begin or end meanwhile.
    const share = (turn: number): number => {
      const [own = 0, ...later] = [[], ...turns].slice(turn).map(least);
      const rest = Math.max(0, deadline - CLOSE_MS - clock.now());
      const free = Math.max(0, rest - own - later.reduce((sum, ms) => sum + ms, 0));
      return clock.now() + Math.min(rest, own + Math.floor(free / (later.length + 1)));
    };
    await end('serve', share(0), () => stopServing?.());
    for (const [i, turn] of turns.entries()) {
      const until = share(i + 1);
      await Promise.all(turn.map((m) => end(m.name, until, () => m.stop?.(until))));
    }
    for (const back of undo.reverse()) await end('store', deadline, back);
    log.info('stop.done', { ms: clock.now() - deadline + STOP_MS });
  }
  await step('serve', async () => {
    stopServing = await steps.serve(host, running);
  });
  const paused = store.readTx(
    (r) => r.prepare("SELECT value FROM meta WHERE key = 'paused'").get()?.['value'] === '1',
  );
  works.begin({ paused });
  log.info('start.step', { step: 'work', paused });
  return running;
}
