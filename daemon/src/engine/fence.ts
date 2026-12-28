import type { Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { PARKING, readRun } from './rows.ts';
import { type Gen, LeaseLost, type Run } from './types.ts';

/** `state_reason` of a run that was cancelled while it worked and has a moment to end. It survives a crash. */
const CANCELLING = 'cancelling:';
export const cancelledBy = (r: Run): string | null =>
  r.state === 'running' && r.stateReason?.startsWith(CANCELLING) === true
    ? r.stateReason.slice(CANCELLING.length)
    : null;

/** For another module: the run starts nothing more from the commit of this on. Its `cancel` follows. */
export function markCancelled(t: Tx, runId: string, by: string): void {
  t.prepare("UPDATE runs SET state_reason = ? WHERE id = ? AND state = 'running'").run([
    ...[CANCELLING + by, runId],
  ]);
}

/** Who may write: the generation of a run that this process holds, or a lease on an action that it holds. */
export class Fence {
  readonly #e: Engine;
  /** The action leases taken by this process, by id. A row alone proves nothing: it may be left from before. */
  readonly #actionLeases = new Set<string>();
  /** Those given back whose row could not be deleted. They keep nobody out. */
  readonly #givenBack = new Set<string>();

  constructor(e: Engine) {
    this.#e = e;
  }

  /** The run, when `gen` is still the one that works on it. `ending`: also for a run that is being cancelled. */
  run(t: Pick<Tx, 'prepare'>, id: string, gen: number, o: { ending?: true } = {}): Run {
    const run = readRun(t, id);
    const owner = t.prepare('SELECT lease_owner FROM runs WHERE id = ?').get([id])?.['lease_owner'];
    // One that is to be put down is still ours, for as long as its worker has something on its way.
    const isOurs = owner === this.#e.self || (owner === PARKING && this.#e.workers.has(id));
    if (run.state !== 'running' || run.generation !== gen || !isOurs) throw new LeaseLost();
    if (o.ending !== true && (cancelledBy(run) !== null || this.#e.workers.isStopped(id, gen)))
      throw new LeaseLost();
    return run;
  }

  check(t: Pick<Tx, 'prepare'>, a: { id: string; runId: string }, gen: NonNullable<Gen>): void {
    if (!('run' in gen)) this.#action(t, a.id, gen.actionLease);
    else {
      if (gen.runId !== undefined && gen.runId !== a.runId) throw new LeaseLost();
      this.run(t, a.runId, gen.run);
    }
  }

  #action(t: Pick<Tx, 'prepare'>, actionId: string, leaseId: string): void {
    const row = t
      .prepare("SELECT expires_at FROM leases WHERE id = ? AND kind = 'action' AND resource = ?")
      .get([leaseId, actionId]);
    const held = row !== undefined && this.#actionLeases.has(leaseId);
    if (!held || Number(row['expires_at']) <= this.#e.clock.now()) throw new LeaseLost();
  }

  /** Takes the lease on an action, or null when somebody has it. */
  takeAction(t: Tx, actionId: string, ttlMs: number): string | null {
    const now = this.#e.clock.now();
    const there = t
      .prepare("SELECT id, expires_at FROM leases WHERE kind = 'action' AND resource = ?")
      .get([actionId]);
    if (there !== undefined) {
      if (Number(there['expires_at']) > now && !this.#givenBack.has(String(there['id']))) return null;
      t.prepare('DELETE FROM leases WHERE id = ?').run([String(there['id'])]);
    }
    const id = this.#e.newId('lse');
    t.prepare(
      `INSERT INTO leases (id, kind, run_id, resource, pinned, expires_at, created_at)
       VALUES (?, 'action', NULL, ?, 0, ?, ?)`,
    ).run([id, actionId, now + ttlMs, now]);
    this.#actionLeases.add(id);
    return id;
  }

  /** Holds from this moment, even when its row cannot be deleted now. */
  dropAction(leaseId: string): void {
    this.#actionLeases.delete(leaseId);
    this.#givenBack.add(leaseId);
    this.#e.store.tx((t) => void t.prepare('DELETE FROM leases WHERE id = ?').run([leaseId]));
    this.#givenBack.delete(leaseId);
  }
}
