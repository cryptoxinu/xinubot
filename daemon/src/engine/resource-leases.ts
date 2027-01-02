import type { LeaseRecord } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Row, Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { findRun, isActive } from './rows.ts';
import type { Lease, LeaseKind, ResourceLeases } from './types.ts';

const RETRY_MS = 60_000;

const leaseOf = (r: Row): Lease => ({
  ...{ id: String(r['id']), kind: r['kind'] as LeaseRecord['kind'], resource: String(r['resource']) },
  ...{ pinned: r['pinned'] === 1, expiresAt: Number(r['expires_at']) },
  ...(r['run_id'] === null ? {} : { runId: String(r['run_id']) }),
});

/** Tabs, sandboxes, sessions: things a run holds and that somebody must close when it lets go. */
export class Leases implements ResourceLeases {
  readonly #e: Engine;
  readonly #closers = new Map<LeaseKind, (l: Lease) => Promise<void>>();
  readonly #closing = new Set<string>();
  #begun = false;
  /** How long each lease lives without a touch. After a restart it is not known, and `touch` keeps what is left. */
  readonly #ttl = new Map<string, number>();
  /** The places of those that wait for room. A restart ends the waiting, so no row holds them. */
  readonly #places = new Map<string, number>();

  constructor(e: Engine) {
    this.#e = e;
  }

  /** In `wire`, or at the latest before `work`: what closes a thing of this kind when its lease ends. */
  onExpire(kind: LeaseKind, fn: (l: Lease) => Promise<void>): void {
    if (this.#closers.has(kind)) throw new XinuError('conflict', `somebody closes ${kind} already`);
    this.#closers.set(kind, fn);
  }

  acquire(l: { kind: LeaseKind; runId?: string; resource: string; ttlMs: number }): Lease {
    const e = this.#e;
    if (l.kind === 'action') throw new XinuError('invalid_argument', 'only the engine takes an action');
    if (e.barrier) throw new XinuError('paused', 'Xinu Bot is paused');
    const lease = e.store.tx((t) => {
      if (l.runId !== undefined) e.fence.run(t, l.runId, e.workers.generation(l.runId));
      const id = e.newId('lse');
      const now = e.clock.now();
      t.prepare(
        'INSERT INTO leases (id, kind, run_id, resource, pinned, expires_at, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)',
      ).run([id, l.kind, l.runId ?? null, l.resource, now + l.ttlMs, now]);
      return this.#announce(t, id);
    });
    this.#ttl.set(lease.id, l.ttlMs);
    this.#arm();
    return lease;
  }

  touch(id: string): void {
    const ttl = this.#ttl.get(id);
    if (ttl === undefined) return;
    this.#e.store.tx((t) =>
      t
        .prepare('UPDATE leases SET expires_at = max(expires_at, ?) WHERE id = ?')
        .run([this.#e.clock.now() + ttl, id]),
    );
    this.#arm();
  }

  pin(id: string, untilMs: number): void {
    this.#e.store.tx((t) => {
      const { changes } = t
        .prepare('UPDATE leases SET pinned = 1, expires_at = ? WHERE id = ?')
        .run([untilMs, id]);
      if (changes !== 1) throw new XinuError('not_found', 'no such lease');
      this.#announce(t, id);
    });
    this.#arm();
  }

  unpin(id: string, ttlMs: number): void {
    this.#e.store.tx((t) => {
      const row = t.prepare('SELECT run_id FROM leases WHERE id = ?').get([id]);
      if (row === undefined) return;
      const run = row['run_id'] === null ? null : findRun(t, String(row['run_id']));
      const now = this.#e.clock.now();
      const until = run !== null && !isActive(run.state) ? now : now + ttlMs;
      t.prepare('UPDATE leases SET pinned = 0, expires_at = ? WHERE id = ?').run([until, id]);
      this.#announce(t, id);
    });
    this.#ttl.set(id, ttlMs);
    this.#arm();
  }

  note(id: string, o: { resource?: string; place?: number | null }): void {
    this.#e.store.tx((t) => {
      const row = t.prepare('SELECT resource FROM leases WHERE id = ?').get([id]);
      if (row === undefined) return;
      const place = o.place === undefined ? this.#places.get(id) : (o.place ?? undefined);
      const resource = o.resource ?? String(row['resource']);
      if (place === this.#places.get(id) && resource === row['resource']) return;
      if (place === undefined) this.#places.delete(id);
      else this.#places.set(id, place);
      t.prepare('UPDATE leases SET resource = ? WHERE id = ?').run([resource, id]);
      this.#announce(t, id);
    });
  }

  /** The caller has closed the thing itself. */
  release(id: string): void {
    this.#e.store.tx((t) => this.#remove(t, id));
    this.#arm();
  }

  #announce(t: Tx, id: string): Lease {
    const row = t.prepare('SELECT * FROM leases WHERE id = ?').get([id]);
    if (row === undefined) throw new XinuError('not_found', 'no such lease');
    const place = this.#places.get(id);
    const lease = { ...leaseOf(row), ...(place === undefined ? {} : { place }) };
    t.append({ type: 'lease.changed', payload: { lease } });
    return lease;
  }

  #remove(t: Tx, id: string): void {
    const row = t.prepare('SELECT * FROM leases WHERE id = ?').get([id]);
    this.#ttl.delete(id);
    this.#places.delete(id);
    if (row === undefined) return;
    t.prepare('DELETE FROM leases WHERE id = ?').run([id]);
    t.append({ type: 'lease.changed', payload: { lease: { ...leaseOf(row), expiresAt: 0 } } });
  }

  /** The run has ended: what it held and nobody pinned ends too, now. */
  endOf(t: Tx, runId: string): void {
    this.#endWhere(t, 'run_id = ?', [runId]);
  }
  /** Everything but what is pinned: on a pause, and at a start for what the last process held. */
  endAll(t: Tx): void {
    this.#endWhere(t, '1', []);
  }
  #endWhere(t: Tx, where: string, p: string[]): void {
    t.prepare(`UPDATE leases SET expires_at = 0 WHERE pinned = 0 AND kind <> 'action' AND ${where}`).run(p);
    if (this.#begun) this.#e.wakes.set('leases', this.#e.clock.now(), () => this.sweep());
  }

  /** From `work` on things are closed; until then their rows wait. */
  begin(): void {
    this.#begun = true;
    this.sweep();
  }

  /** Closes what has run out. A row goes only after its thing is closed; one that fails is tried again. */
  sweep(): void {
    const e = this.#e;
    const due = e.store.readTx((r) =>
      r
        .prepare("SELECT * FROM leases WHERE kind <> 'action' AND expires_at <= ?")
        .all([e.clock.now()])
        .map(leaseOf),
    );
    for (const l of due) {
      if (this.#closing.has(l.id)) continue;
      this.#closing.add(l.id);
      void (async () => this.#closers.get(l.kind)?.(l))()
        .then(() => e.store.tx((t) => this.#remove(t, l.id)))
        .catch((error: unknown) => {
          e.log.error('engine.lease', error, { lease: l.id, kind: l.kind });
          this.#delay(l.id);
        })
        .finally(() => {
          this.#closing.delete(l.id);
          this.#arm();
        });
    }
    this.#arm();
  }

  #delay(id: string): void {
    try {
      this.#e.store.tx((t) =>
        t.prepare('UPDATE leases SET expires_at = ? WHERE id = ?').run([this.#e.clock.now() + RETRY_MS, id]),
      );
    } catch (error) {
      this.#e.log.error('engine.lease', error, { lease: id });
    }
  }

  #arm(): void {
    const e = this.#e;
    if (e.stopping || !this.#begun) return;
    const closing = [...this.#closing];
    const next = e.store.readTx((r) =>
      r
        .prepare(
          `SELECT min(expires_at) AS at FROM leases
           WHERE kind <> 'action' AND id NOT IN (SELECT value FROM json_each(?))`,
        )
        .get([JSON.stringify(closing)]),
    )?.['at'];
    e.wakes.set('leases', typeof next === 'number' ? next : null, () => this.sweep());
  }
}
