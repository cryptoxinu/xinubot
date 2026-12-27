import { mayBegin } from './background.ts';
import type { Engine } from './engine.ts';
import { automationGateOwner } from './registry.ts';
import type { Run } from './types.ts';

/** Where others keep the processor busy for hours, work that nobody waits for would never begin (R-168). */
const PATIENCE_MS = 10 * 60_000;

/** Whether a queued run may start at this moment (rules 2, 25 and 36). */
export class Admission {
  readonly #e: Engine;
  /** Automation runs whose modules have had their first try. */
  readonly #settled = new Set<string>();
  readonly #asked = new Set<string>();

  constructor(e: Engine) {
    this.#e = e;
  }

  mayStart(run: Run): boolean {
    const { host } = this.#e;
    if (host.room === 'none') return false;
    if (host.room === 'low' && !(run.source === 'owner' && run.attended)) return false;
    // What the owner waits for goes on: a bot that another one asked for them is part of their own run.
    const awaited = run.source === 'owner' || (run.link !== undefined && run.attended);
    if (!awaited) {
      // On a low battery the owner is still answered, and nothing else begins (L85b, rule 12).
      if (!mayBegin(this.#e.h, 'run')) return false;
      if (this.#e.pieces.level !== 'calm') return false;
      if (host.tooBusy && this.#e.clock.now() - run.createdAt < PATIENCE_MS) return false;
    }
    return run.automation === undefined || this.#modulesSettled(run);
  }

  /** The scheduler, and the module of every account that the automation names, each ready or off (R-137). */
  #modulesSettled(run: Run): boolean {
    if (this.#settled.has(run.id)) return true;
    if (this.#asked.has(run.id)) return false;
    this.#asked.add(run.id);
    const gate = automationGateOwner();
    const modules = new Set(gate === null ? [] : [gate]);
    for (const kind of this.#e.accountKindsOf(run)) {
      const module = this.#e.h.moduleOf('connector', kind);
      if (module !== null) modules.add(module);
    }
    this.#e.h.settled([...modules]).then(
      () => {
        this.#settled.add(run.id);
        this.#e.queue.pulse();
      },
      (error: unknown) => this.#e.log.error('engine.settled', error, { run: run.id }),
    );
    return false;
  }

  forget(runId: string): void {
    this.#settled.delete(runId);
    this.#asked.delete(runId);
  }
}
