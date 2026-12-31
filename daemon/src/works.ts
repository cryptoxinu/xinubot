import { withDeadline } from './clock.ts';
import { XinuError } from './errors.ts';
import { type Host, type ModuleEntry, sentence } from './host.ts';

const TRY_MS = 10_000;
const SPREAD_MS = 60_000;
/** How long a module that failed waits for its next try; the last wait repeats. */
const RETRY_MS = [1, 5, 30].map((minutes) => minutes * 60_000);

export interface Health {
  module: string;
  state: 'starting' | 'ready' | 'degraded';
  reason?: string;
  /** Of what switched it off. */
  code?: XinuError['code'];
  /** This start is without it, so nobody tries it again before the next one. */
  isOut?: true;
}

interface Part extends ModuleEntry {
  state: Health['state'];
  reason?: string;
  code?: XinuError['code'];
  isOut?: true;
  gen: number;
  failures: number;
  abort: AbortController | null;
  timer: { cancel(): void } | null;
  /** The try under way. */
  now: Promise<'ready' | 'off'> | null;
  first: PromiseWithResolvers<'ready' | 'off'>;
}

/** Stands for a module that ought to be there and is not in the list. */
const absent = (name: string): ModuleEntry => ({
  module: { name, core: false, requires: [], wire: () => undefined },
});

/** Step 8 of a start: begins each module, switches off one that fails, and tries it again later. */
export class Works {
  readonly #host: Host;
  readonly #parts: ReadonlyMap<string, Part>;
  #paused = true;
  #closed = false;
  /** Settles when the stop begins, for everybody who still waits. */
  readonly #stop = Promise.withResolvers<'off'>();

  /** `left`: the modules that were left out while they were wired, and why. `expects`: those that ought to be there. */
  constructor(o: {
    host: Host;
    entries: readonly ModuleEntry[];
    left?: ReadonlyMap<string, XinuError>;
    expects?: readonly string[];
  }) {
    this.#host = o.host;
    const there = new Set(o.entries.map((e) => e.module.name));
    const missing = (o.expects ?? []).filter((name) => !there.has(name));
    this.#parts = new Map(
      [...o.entries, ...missing.map(absent)].map((e) => [
        e.module.name,
        {
          ...e,
          ...{ state: 'starting' as const, gen: 0, failures: 0, abort: null, timer: null, now: null },
          first: Promise.withResolvers<'ready' | 'off'>(),
        },
      ]),
    );
    const out = [
      ...[...(o.left ?? [])].map(
        ([name, e]) => [name, `${sentence(e)}. The next start tries it again`] as const,
      ),
      ...missing.map((name) => [name, 'this start is without it'] as const),
    ];
    for (const [name, why] of out) {
      const p = this.#part(name);
      p.state = 'degraded';
      p.isOut = true;
      p.reason = `${name} is off: ${why}.`;
      p.first.resolve('off');
    }
    for (const p of this.#parts.values()) {
      if (p.module.work !== undefined || p.isOut === true) continue;
      // It has nothing to begin, so nothing waits for its turn.
      p.state = 'ready';
      p.first.resolve('ready');
    }
  }

  /** Core modules first, one after another; then those that begin `atOnce`, and the others spread over the first minute. */
  begin(o: { paused: boolean }): void {
    this.#paused = o.paused;
    // Called again on resume, perhaps while the first round is still under way.
    const fresh = (p: Part): boolean => p.state === 'starting' && p.now === null && p.timer === null;
    const waiting = [...this.#parts.values()].filter((p) => fresh(p) && this.#allowed(p));
    const others = waiting.filter((p) => !p.module.core);
    void (async () => {
      for (const p of waiting.filter((w) => w.module.core)) if (!this.#closed && fresh(p)) await this.#try(p);
      for (const [i, p] of others.entries()) {
        if (this.#closed || !fresh(p)) continue;
        const wait = p.atOnce === true ? 0 : (i * SPREAD_MS) / others.length;
        p.timer = this.#host.clock.setTimer(wait, () => void this.#try(p));
      }
    })();
  }

  #allowed(p: Part): boolean {
    return !this.#paused || p.whenPaused === true;
  }

  #part(name: string): Part {
    const p = this.#parts.get(name);
    if (p === undefined) throw new XinuError('not_found', `there is no module ${name}`);
    return p;
  }

  need(name: string): Promise<'ready' | 'off'> {
    const p = this.#part(name);
    if (this.#closed) return Promise.resolve('off');
    if (p.now !== null) return p.now;
    if (p.state !== 'starting') return Promise.resolve(p.state === 'ready' ? 'ready' : 'off');
    // While paused the core still answers: it has been reconciled, and through it the owner resumes.
    if (this.#paused && p.module.core) return Promise.resolve('ready');
    if (!this.#allowed(p)) return Promise.reject(new XinuError('paused', 'Xinu Bot is paused'));
    return this.#try(p);
  }

  /** What `need` would say now, without a wait. */
  ready(name: string): boolean {
    const p = this.#part(name);
    if (this.#closed || p.now !== null) return false;
    return p.state === 'ready' || (p.state === 'starting' && this.#paused && p.module.core);
  }

  async settled(names: readonly string[]): Promise<Record<string, 'ready' | 'off'>> {
    const parts = names.map((n) => this.#part(n));
    return Object.fromEntries(
      await Promise.all(parts.map(async (p) => [p.module.name, await p.first.promise] as const)),
    );
  }

  health(): Health[] {
    return [...this.#parts.values()].map(({ module, state, reason, code, isOut }) => ({
      ...{ module: module.name, state },
      ...(reason === undefined ? {} : { reason }),
      ...(code === undefined ? {} : { code }),
      ...(isOut === undefined ? {} : { isOut }),
    }));
  }

  #try(p: Part): Promise<'ready' | 'off'> {
    p.timer?.cancel();
    p.timer = null;
    p.now = Promise.race([this.#stop.promise, this.#run(p)]).finally(() => (p.now = null));
    return p.now;
  }

  async #run(p: Part): Promise<'ready' | 'off'> {
    const { clock, log } = this.#host;
    const { module } = p;
    const gen = ++p.gen;
    const abort = new AbortController();
    p.abort = abort;
    const live = (): boolean => p.gen === gen && !abort.signal.aborted;
    let result: 'ready' | 'off';
    try {
      const work = (async () => module.work?.(this.#host, { gen, signal: abort.signal, live }))();
      await withDeadline(
        clock,
        TRY_MS,
        work,
        () => new XinuError('timeout', 'it did not start within 10 seconds'),
      );
      // Its work ended because it was told to stop.
      if (this.#closed) return 'off';
      p.state = 'ready';
      delete p.reason;
      delete p.code;
      p.failures = 0;
      result = 'ready';
      log.info('module.ready', { module: module.name, gen });
    } catch (e) {
      abort.abort();
      p.state = 'degraded';
      p.reason = `${module.name} is off: ${sentence(e)}.`;
      if (e instanceof XinuError) p.code = e.code;
      else delete p.code;
      result = 'off';
      log.error('module.off', e, { module: module.name, gen });
      if (!this.#closed) {
        const wait = RETRY_MS[Math.min(p.failures, RETRY_MS.length - 1)] ?? 0;
        p.failures += 1;
        p.timer = clock.setTimer(wait, () => void this.#try(p));
      }
    }
    p.first.resolve(result);
    return result;
  }

  /** From here on no module begins or is offered. Who waits for one is told so, and each that works is told at once. */
  close(): void {
    this.#closed = true;
    this.#stop.resolve('off');
    for (const p of this.#parts.values()) {
      p.first.resolve('off');
      p.timer?.cancel();
      p.abort?.abort();
    }
  }
}
