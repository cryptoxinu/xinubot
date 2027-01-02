import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Engine } from './engine.ts';
import { noteUnknown, noteUnsure, toldActions, unknownActions } from './health.ts';
import { findSpec } from './registry.ts';
import { isBlanked, readAction } from './rows.ts';
import { type Action, type Applied, type LookedUp, comesLate } from './types.ts';

/** When the engine asks by itself what became of an effect: at once, and this long after that. */
const TRIES_MS = [0, 5000, 30_000];
/** So many looks, after which nobody but the owner says it. */
export const LOOKS = TRIES_MS.length;
/** What is older than this is left to the owner, whose card is there. */
const LATEST_MS = 7 * 24 * 60 * 60_000;
/** The pause before the next look is as long as the effect is old, within these. So it grows, also over a stop. */
const SOONEST_MS = 60_000;
const SELDOM_MS = 12 * 60 * 60_000;

/** Finds out what an effect did whose result was lost, by reading alone (rule 15). Nothing is ever sent again. */
export class Lookups {
  readonly #e: Engine;
  readonly #asking = new Map<string, Promise<Action>>();
  readonly #settling = new Map<string, Promise<Action>>();
  /** Those that wait for their next look, and no others: what is over, or was looked at in vain, is not in here. */
  readonly #late = new Set<string>();

  constructor(e: Engine) {
    this.#e = e;
  }

  #read(id: string): Action {
    return this.#e.store.readTx((r) => readAction(r, id));
  }

  /** One look-up. A second call while it runs joins it. */
  once(id: string): Promise<Action> {
    if (this.#e.barrier) return Promise.reject(new XinuError('paused', 'Xinu Bot is paused'));
    let asking = this.#asking.get(id);
    if (asking === undefined) {
      asking = this.#ask(id).finally(() => this.#asking.delete(id));
      this.#asking.set(id, asking);
    }
    return asking;
  }

  async #ask(id: string): Promise<Action> {
    const e = this.#e;
    const a = this.#read(id);
    const spec = findSpec(a.tool, a.operation);
    if (a.state !== 'unconfirmed' || isBlanked(a) || spec?.lookup === undefined) return a;
    const late = comesLate(spec, a);
    let found: LookedUp = 'unknown';
    try {
      found = await withDeadline(
        ...([e.clock, spec.timeoutMs, spec.lookup(a)] as const),
        () => new XinuError('timeout', 'the look-up took too long'),
      );
    } catch (error) {
      e.log.error('engine.lookup', error, { action: id });
    }
    if (e.stopping) return this.#read(id);
    if (found === 'unknown') {
      // The way to the service was shut, which says nothing of what is there.
      if (late) this.#wait(a);
      return this.#read(id);
    }
    if (typeof found === 'object' && found.state === 'not_yet') {
      this.#wait(a, found.until);
      return this.#read(id);
    }
    if (typeof found === 'object' && found.state === 'unsure') {
      const { text, no } = found;
      this.#wait(a);
      return e.store.tx((t) => {
        const now = readAction(t, id);
        if (now.state === 'unconfirmed') noteUnsure(t, now, { text, no });
        return now;
      });
    }
    const { state, ref, keep }: Applied | { state: string; ref?: never; keep?: never } =
      typeof found === 'object' ? found : { state: found };
    return e.store.tx((t) => {
      const now = readAction(t, id);
      // The owner was first, and what the owner said stands.
      if (now.state !== 'unconfirmed') return now;
      const to = state === 'not_applied' ? 'failed' : 'confirmed';
      // Resolution announces the outcome. Give the tool's own card precedence in the same transaction.
      if (!isBlanked(now)) keep?.(t);
      e.states.resolve(t, id, to, 'lookup', state === 'in_part' ? { part: true } : ref);
      e.effects.noteReceipt(t, id);
      return readAction(t, id);
    });
  }

  /** The next look by itself, at `until` at the latest. After a pause or a stop in between, `pass` sees to it. */
  #wait(a: Action, until?: number): void {
    const { clock, wakes } = this.#e;
    const now = clock.now();
    const age = now - (a.dispatchedAt ?? a.createdAt);
    if (age >= LATEST_MS) return;
    const next = Math.min(until ?? Infinity, now + Math.min(SELDOM_MS, Math.max(SOONEST_MS, age)));
    this.#late.add(a.id);
    wakes.set(`late:${a.id}`, Math.max(next, now + 1), () => void this.#later(a.id));
  }

  async #later(id: string): Promise<void> {
    this.#late.delete(id);
    try {
      if (!this.#e.barrier) await this.once(id);
    } catch (error) {
      this.#e.log.error('engine.lookup', error, { action: id });
    }
  }

  /** Asks up to three times. Whatever is still unknown then gets one card. */
  settle(id: string): Promise<Action> {
    let settling = this.#settling.get(id);
    if (settling === undefined) {
      settling = this.#tries(id).finally(() => this.#settling.delete(id));
      this.#settling.set(id, settling);
    }
    return settling;
  }

  async #tries(id: string): Promise<Action> {
    const e = this.#e;
    const began = e.clock.now();
    const first = this.#read(id);
    const can = findSpec(first.tool, first.operation)?.lookup !== undefined && !isBlanked(first);
    for (const after of can ? TRIES_MS : []) {
      if (after > 0) await e.sleep(`lookup:${id}`, began + after - e.clock.now());
      // It goes on after the resume, or at the next start.
      if (e.barrier) return this.#read(id);
      const a = await this.once(id);
      if (a.state !== 'unconfirmed') return a;
    }
    return e.store.tx((t) => {
      const a = readAction(t, id);
      if (a.state === 'unconfirmed') noteUnknown(t, a, 'outcome_unknown');
      return a;
    });
  }

  /** Every unknown result that was not looked up to the end: at the start, after a resume, and when a run ended in the middle. */
  pass(): void {
    const since = this.#e.clock.now() - LATEST_MS;
    const { open, told } = this.#e.store.readTx((r) => ({
      ...{ open: unknownActions(r), told: toldActions(r, since) },
    }));
    for (const a of told) {
      if (this.#late.has(a.id) || !comesLate(findSpec(a.tool, a.operation), a)) continue;
      void this.#later(a.id);
    }
    for (const a of open) {
      if (this.#settling.has(a.id)) continue;
      this.settle(a.id).catch((error: unknown) => {
        this.#e.log.error('engine.lookup', error, { action: a.id });
      });
    }
  }
}
