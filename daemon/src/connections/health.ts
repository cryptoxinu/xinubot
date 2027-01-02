import { putNotice } from '../engine/health.ts';
import { isPaused } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { type Calls, Ended, credentialsFor, during } from './calls.ts';
import { settleCards } from './cards.ts';
import { plain } from './identity.ts';
import { reasonOf } from './oauth.ts';
import type { Parts } from './parts.ts';
import { beginning, descriptorNamed, descriptorNow, descriptorOf, suiteOf } from './registry.ts';
import type { Access } from './renewal.ts';
import {
  allRows,
  changeRow,
  findRow,
  isCovered,
  isRoot,
  partRows,
  rootOf,
  rowOf,
  type Stamp,
  stampOf,
  stateOf,
  stillHolds,
} from './rows.ts';
import { type Account, type ConnectionReason, type Credentials, type Questions, mayPass } from './types.ts';
import { movedIssuer, nameOf } from './words.ts';

const MINUTE = 60_000;
/** A service that did not answer is asked again after these times, and then as often as the last one (rule 19). */
const AGAIN_MS = [1, 5, 15].map((m) => m * MINUTE);
/** So many tries until the owner hears of it: those three, and one hour of the last. */
const TRIES = AGAIN_MS.length + 4;
/** An account that no poll has touched for so long is looked at. */
const QUIET_MS = 6 * 60 * MINUTE;
/** Of a token that is refused so soon after a renewal nobody knows whether it was the new one. */
const FRESH_MS = MINUTE;

/** How a connection is, and what follows from it. A connector says only what it met (rule 19). */
export class Health {
  readonly #p: Parts;
  readonly #access: Access;
  readonly #calls: Calls;
  readonly #tries = new Map<string, { n: number; timer: { cancel(): void } }>();
  /** Ends what runs for a row that was stopped here, and not by its owner. */
  onStopped: (t: Tx, id: string) => void = () => undefined;
  readonly #renewed = new Map<string, number>();
  readonly #catching = new Set<string>();
  readonly #looking = new Set<string>();
  #stopped = false;

  constructor(p: Parts, access: Access, calls: Calls) {
    [this.#p, this.#access, this.#calls] = [p, access, calls];
    access.onFailed = (id, reason, slot) => {
      if (!this.#stopped && !this.#isOld(id, slot)) this.#met(id, reason);
    };
  }

  /** The owner has signed in again since: what was met with the access before says nothing of this one. */
  #isOld(id: string, slot: number | undefined): boolean {
    const a = this.#p.store().readTx((r) => findRow(r, id));
    return slot !== undefined && a !== null && stateOf(a).inForce !== slot;
  }

  stop(): void {
    this.#stopped = true;
    for (const { timer } of this.#tries.values()) timer.cancel();
    this.#tries.clear();
  }
  isCatchingUp(id: string): boolean {
    return this.#catching.has(id);
  }

  /**
   * What a connector met. A token that was refused is renewed once before anybody is asked to sign in. `slot`: of the
   * access that it was met with. What was met with an earlier one, or with nobody knows which, is not believed of the
   * one in force: the service is asked.
   */
  report(accountId: string, reason: ConnectionReason, slot?: number): void {
    if (this.#stopped) return;
    const row = this.#p.store().readTx((r) => {
      const a = findRow(r, accountId);
      return a === null ? null : { a, root: rootOf(r, a) };
    });
    if (row === null || row.a.state === 'removing' || row.a.paused || row.root.paused) return;
    const { a, root } = row;
    if (mayPass(reason)) return this.#met(a.id, reason);
    if (this.#isOld(root.id, slot) || (reason === 'key_rejected' && slot === undefined))
      return this.#lookOnce(root.id);
    if (reason !== 'expired' && reason !== 'revoked') return this.#met(a.id, reason);
    this.#refused(root.id, reason, slot).catch((e: unknown) =>
      this.#p.log().error('connections.refused', e, { account: root.id }),
    );
  }
  async #refused(id: string, reason: ConnectionReason, slot: number | undefined): Promise<void> {
    const isRenewable = await this.#access.isRenewable(id);
    if (this.#stopped) return;
    if (!isRenewable) {
      if (slot === undefined || this.#isOld(id, slot)) return this.#lookOnce(id);
      return this.#met(id, reason);
    }
    const at = this.#renewed.get(id);
    // It may have been refused with the token before that one, so the service is asked, and the report not believed.
    if (at !== undefined && this.#p.clock.elapsed() - at < FRESH_MS) return this.#lookOnce(id);
    await this.#access.renew(id).then(
      () => void this.#renewed.set(id, this.#p.clock.elapsed()),
      // `onFailed` has heard why.
      () => undefined,
    );
  }

  /** However many parts report the same at once, the service is asked once. */
  #lookOnce(id: string): void {
    if (this.#stopped || this.#looking.has(id)) return;
    this.#looking.add(id);
    this.look(id)
      .catch((e: unknown) => this.#lookFailed(id, e))
      .finally(() => this.#looking.delete(id));
  }

  /** A look that was ended has found out nothing, and is no fault. */
  #lookFailed(id: string, e: unknown): void {
    if (!(e instanceof Ended)) this.#p.log().error('connections.look', e, { account: id });
  }

  #met(id: string, reason: ConnectionReason): void {
    if (this.#stopped) return;
    if (mayPass(reason)) return this.#again(id);
    this.#p.store().tx((t) => this.lost(t, id, reason));
  }

  /** In the transaction that finds out that something needs the owner. */
  lost(t: Tx, id: string, reason: ConnectionReason): void {
    const { clock } = this.#p;
    const a = findRow(t, id);
    if (a === null || a.state === 'removing') return;
    const own: ConnectionReason[] = ['more_access_needed', 'admin_must_approve', 'access_unknown'];
    // What the sign-in as a whole has lost, every part has lost.
    const row = own.includes(reason) ? a : rootOf(t, a);
    if (mayPass(reason) && descriptorNow(row)?.isOftenOff === true) return;
    if (stateOf(row).reason === reason && (row.state !== 'ok' || reason === 'more_access_needed')) return;
    if (reason === 'more_access_needed') {
      // The rest goes on: what is missing was asked for by one action.
      changeRow(t, clock, row.id, { connection: { reason } });
    } else {
      const moved = reason === 'issuer_changed';
      changeRow(t, clock, row.id, {
        ...{ state: 'needs_sign_in', connection: { reason } },
        ...(moved ? { paused: true, ends: true } : {}),
      });
      for (const part of isRoot(row) ? partRows(t, row.id) : [])
        if (part.state === 'ok') changeRow(t, clock, part.id, { state: 'needs_sign_in' });
      for (const x of [row, ...(isRoot(row) ? partRows(t, row.id) : [])]) this.#p.holds()?.hold(t, x.id);
      // A paused connection has no card, and this one was not paused by its owner.
      if (moved) {
        this.onStopped(t, row.id);
        putNotice(t, { code: 'connection_moved', text: movedIssuer(nameOf(row)), actions: ['open', 'ack'] });
      }
    }
    settleCards(t, clock);
  }

  #again(id: string): void {
    // Nothing leaves this Mac while Xinu Bot is paused, so that no service has failed to answer.
    if (this.#tries.has(id) || this.#stopped || this.#p.store().readTx(isPaused)) return;
    this.#plan(id, 0);
  }
  #plan(id: string, n: number): void {
    const ms = AGAIN_MS[Math.min(n, AGAIN_MS.length - 1)] ?? MINUTE;
    const timer = this.#p.clock.setTimer(ms, () => {
      this.#look(id).then(
        ({ reason, stamp }) => {
          if (this.#stopped) return;
          // Whatever it was, it is known now; `#look` has written it.
          if (reason === null || !mayPass(reason)) return void this.#tries.delete(id);
          const isStill = this.#p.store().tx((t) => {
            if (!this.#isStill(t, id, stamp)) return false;
            if (n + 1 === TRIES) this.lost(t, id, reason);
            return true;
          });
          if (isStill) this.#plan(id, n + 1);
          // Since a new sign-in there can be tries of its own.
          else if (this.#tries.get(id)?.timer === timer) this.#tries.delete(id);
        },
        (e: unknown) => {
          this.#tries.delete(id);
          this.#lookFailed(id, e);
        },
      );
    });
    this.#tries.set(id, { n, timer });
  }
  /** Whether what was asked with this stamp is still of the account as it is: not paused, going or signed in again. */
  #isStill(t: Tx, id: string, stamp: Stamp): boolean {
    const a = findRow(t, id);
    if (a === null) return false;
    const isOff = [a, rootOf(t, a)].some((x) => x.paused || x.state === 'removing');
    return !isOff && stillHolds(t, stamp);
  }

  /**
   * Asks the service how one account is, and writes what it says. The answer is null when all is well. A pause, a
   * removal or a new sign-in meanwhile makes the answer count for nothing. Throws `Ended` when the question itself was
   * ended, also by a stop of the daemon: then nothing is written, as the service has not failed to answer.
   */
  async look(id: string): Promise<ConnectionReason | null> {
    return (await this.#look(id)).reason;
  }
  /** `stamp`: of the rows that the answer is about. */
  async #look(id: string): Promise<{ reason: ConnectionReason | null; stamp: Stamp }> {
    const p = this.#p;
    const [a, root] = p.store().readTx((r) => {
      const row = rowOf(r, id);
      return [row, rootOf(r, row)] as const;
    });
    const stamp = stampOf(a.id === root.id ? [a] : [a, root]);
    if (a.paused || root.paused || a.state === 'removing' || root.state === 'removing')
      return { reason: null, stamp };
    const met = await this.#calls.run([a.id, root.id], async (s) => {
      const said = await this.#ask(a, root, s);
      if (s.aborted) throw new Ended();
      return said;
    });
    if (this.#stopped) throw new Ended();
    if (met.reason !== null) {
      const holds = p.store().readTx((r) => stillHolds(r, stamp));
      if (holds && mayPass(met.reason)) this.#again(id);
      else if (holds) p.store().tx((t) => this.lost(t, id, met.reason ?? 'expired'));
      return { reason: met.reason, stamp };
    }
    const back = p.store().tx((t) => {
      if (!stillHolds(t, stamp)) return [];
      const now = rowOf(t, root.id);
      const named = stateOf(now).named === true || met.shown === undefined;
      changeRow(t, p.clock, a.id, { connection: { lastCheck: p.clock.now() } });
      if (met.shown !== undefined && met.shown !== stateOf(now).shown)
        changeRow(t, p.clock, root.id, {
          ...{ connection: { shown: met.shown } },
          ...(named ? {} : { label: met.shown }),
        });
      if (now.state !== 'needs_sign_in' || stateOf(now).inForce === 0) return [];
      return this.working(t, root.id);
    });
    this.catchUp(back);
    return { reason: null, stamp };
  }

  async #ask(
    a: Account,
    root: Account,
    signal: AbortSignal,
  ): Promise<{ reason: ConnectionReason | null; shown?: string }> {
    const credentials = (): Promise<Credentials> =>
      credentialsFor(signal, () => this.#access.credentials(a.id, true));
    const isRenewable = async (): Promise<boolean> =>
      !signal.aborted && (await this.#access.isRenewable(root.id));
    try {
      const d = suiteOf(stateOf(a).service) === undefined ? await descriptorOf(a) : null;
      const asks = d === null ? null : beginning(d, a);
      const c = await credentials();
      let reason = await this.#healthOf(a, root, { c, asks }, signal);
      if (reason === 'expired' && (await isRenewable())) {
        // The stop can have come while the Keychain was asked.
        if (signal.aborted) throw new Ended();
        await this.#access.renew(root.id);
        reason = await this.#healthOf(a, root, { c: await credentials(), asks }, signal);
      }
      if (reason !== null) return { reason };
      const shown = (await this.identityOf(root, c))?.shown;
      return { reason, ...(shown === undefined ? {} : { shown: plain(shown) }) };
    } catch (e) {
      const reason = reasonOf(e);
      if (reason === null && !signal.aborted) this.#p.log().error('connections.health', e, { account: a.id });
      return { reason: reason ?? 'server_unreachable' };
    }
  }
  async #healthOf(
    a: Account,
    root: Account,
    { c, asks }: { c: Credentials; asks: Questions | null },
    signal: AbortSignal,
  ): Promise<ConnectionReason | null> {
    const one = async (x: Account, with_: Credentials): Promise<ConnectionReason | null> => {
      const d = await descriptorOf(x);
      return d === null ? 'not_supported' : d.health(x, with_);
    };
    if (suiteOf(stateOf(a).service) === undefined) return asks?.health(a, c) ?? 'not_supported';
    // The health of a suite is that of its parts. One that is paused meanwhile is not asked, and its answer is nobody's.
    for (const { id } of this.#p.store().readTx((r) => partRows(r, a.id))) {
      const x = this.#p.store().readTx((r) => findRow(r, id));
      if (x === null || x.paused || !isCovered(x, root)) continue;
      const ask = async (s: AbortSignal): Promise<ConnectionReason | null> => {
        const isAlone = (): boolean => s.aborted && !signal.aborted;
        try {
          const met = await one(x, during(s, c));
          return isAlone() ? null : met;
        } catch (e) {
          if (isAlone()) return null;
          throw e;
        }
      };
      const reason = await this.#calls.run([id], ask, signal);
      if (reason !== null) return reason;
    }
    return null;
  }
  async identityOf(root: Account, c: Credentials) {
    const suite = suiteOf(stateOf(root).service);
    if (suite !== undefined) return suite.identity(root, c);
    return (await (await descriptorOf(root))?.identity?.(root, c)) ?? null;
  }

  /**
   * In the transaction in which a sign-in works again: every part that it covers goes on, and the hold of these rows
   * ends, and no other. Gives the rows that catch up after the commit.
   */
  working(t: Tx, rootId: string): string[] {
    const { clock } = this.#p;
    const root = changeRow(t, clock, rootId, { state: 'ok', connection: { reason: undefined } });
    const back = [root];
    for (const part of partRows(t, rootId)) {
      const c = stateOf(part);
      if (part.state === 'removing' || !isCovered(part, root) || c.reason !== undefined) continue;
      back.push(part.state === 'ok' ? part : changeRow(t, clock, part.id, { state: 'ok' }));
    }
    for (const x of back) if (!root.paused && !x.paused) this.#p.holds()?.release(t, x.id);
    settleCards(t, clock);
    this.#tries.get(rootId)?.timer.cancel();
    this.#tries.delete(rootId);
    return back.map((x) => x.id);
  }

  /** In the transaction that ends a pause: the row, and with a suite each part that is not paused by itself. */
  goesOn(t: Tx, a: Account): string[] {
    const root = rootOf(t, a);
    if (root.paused) return [];
    const back = [a, ...(isRoot(a) ? partRows(t, a.id) : [])].filter((x) => !x.paused && x.state === 'ok');
    for (const x of back) this.#p.holds()?.release(t, x.id);
    return back.map((x) => x.id);
  }

  /** After a commit: each of these goes on from where it was (rule 23). Runs that waited for it are looked at. */
  catchUp(ids: readonly string[]): void {
    if (ids.length === 0 || this.#stopped) return;
    this.#p.signals()?.limitChanged();
    for (const id of ids) void this.#catch(id);
  }
  async #catch(id: string): Promise<void> {
    const p = this.#p;
    let slot: number | undefined;
    try {
      const [a, root] = p.store().readTx((r) => {
        const row = rowOf(r, id);
        return [row, rootOf(r, row)] as const;
      });
      if (a.paused || root.paused || a.state !== 'ok') return;
      slot = stateOf(root).inForce;
      const d = await descriptorOf(a);
      if (this.#stopped || d?.catchUp === undefined || this.#catching.has(id)) return;
      this.#catching.add(id);
      this.#touch(id);
      try {
        await this.#calls.run([a.id, root.id], (s) => d.catchUp?.(a, s) ?? Promise.resolve());
      } finally {
        this.#catching.delete(id);
        this.#touch(id);
      }
    } catch (e) {
      if (this.#stopped || e instanceof Ended) return;
      const reason = reasonOf(e);
      if (reason === null) p.log().error('connections.catch_up', e, { account: id });
      else this.report(id, reason, slot);
    }
  }
  /** What memory alone holds has changed, and the apps read the row again. */
  #touch(id: string): void {
    if (this.#stopped) return;
    this.#p.store().tx((t) => {
      if (findRow(t, id) !== null) changeRow(t, this.#p.clock, id, {});
    });
  }

  /** The accounts that nobody has read for six hours (rule 22). */
  async lookAtQuiet(): Promise<void> {
    const now = this.#p.clock.now();
    for (const a of this.#p.store().readTx((r) => (isPaused(r) ? [] : allRows(r)))) {
      const c = a.connection;
      if (c === null || a.state !== 'ok' || a.paused || suiteOf(c.service) !== undefined) continue;
      if (now - Math.max(c.lastSync ?? 0, c.lastCheck ?? 0) < QUIET_MS || this.#tries.has(a.id)) continue;
      if (this.#stopped) return;
      if (descriptorNamed(c.service)?.deferQuiet?.(a.id)) continue;
      await this.look(a.id).catch((e: unknown) => {
        if (!(e instanceof Ended)) throw e;
      });
    }
  }
}
