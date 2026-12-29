import type { Tx } from '../store/index.ts';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import { putNotice } from '../engine/health.ts';
import { openOf } from '../store/index.ts';
import type { Calls } from './calls.ts';
import { family, settleCards } from './cards.ts';
import { reasonOf } from './oauth.ts';
import type { Parts } from './parts.ts';
import { endWithOthers, programWith } from './programs.ts';
import { descriptorNow, descriptorOf, suiteOf } from './registry.ts';
import { type Access, draftOf, serviceOf } from './renewal.ts';
import {
  allRows,
  changeRow,
  deleteRow,
  findRow,
  holderOf,
  isRoot,
  partRows,
  rootOf,
  rowOf,
  stateOf,
} from './rows.ts';
import { Sharing } from './sharing.ts';
import type { Account, Tokens } from './types.ts';
import { forgotten, nameOf, removeByOf } from './words.ts';

FAULT: defineFaultPoints('connections.remove', [
  'removal_stopped',
  'removal_forgotten',
  'removal_bundle_gone',
]);

const [SECOND, MINUTE] = [1000, 60_000];
/** So long a renewal that is under way may still hand over the token that has to be ended. */
const RENEWAL_MS = 5 * SECOND;
/** When the service is asked to end the access, counted from the removal; then every hour. */
const TRIES_MS = [0, 1, 5, 15].map((m) => m * MINUTE);
const HOUR = 60 * MINUTE;
const GIVE_UP_MS = 24 * HOUR;
const tryAt = (n: number): number => TRIES_MS[n] ?? (n - TRIES_MS.length + 1) * HOUR;

/**
 * How one attempt to end a connection settled. `local` and `held` both mean the service was not told (R-141), and part
 * them by what may be cleaned up locally: `local` still runs the descriptor's own `forget` (a plan login's folder and
 * holds, or a stored key), while `held` leaves even that, because another row still holds the same credential.
 */
type Ended = 'ended' | 'again' | 'local' | 'held';

/** Takes a connection away, at the service too (rules 24 and 45). It goes on after a new start. */
export class Removals {
  readonly #p: Parts;
  readonly #access: Access;
  readonly #calls: Calls;
  /** Who signs in now, and could lose the access that they have just got. */
  readonly sharing = new Sharing();
  readonly #running = new Map<string, Promise<void>>();
  readonly #waits = new Set<() => void>();
  #stopped = false;

  constructor(p: Parts, access: Access, calls: Calls) {
    [this.#p, this.#access, this.#calls] = [p, access, calls];
  }

  stop(): void {
    this.#stopped = true;
    for (const end of this.#waits) end();
  }

  /** In the transaction of the route. A part goes alone while another one stays; the last one takes the suite with it. */
  remove(t: Tx, id: string): void {
    const a = rowOf(t, id);
    const root = rootOf(t, a);
    const stays = partRows(t, root.id).some((x) => x.id !== a.id && x.state !== 'removing');
    const alone = !isRoot(a) && stays;
    if ((alone ? a : root).state === 'removing') return;
    this.end(t, alone ? a : root, alone);
    this.#p
      .audit()
      ?.append(t, { kind: 'sign_in', body: { account: id, service: stateOf(a).service, removed: true } });
    settleCards(t, this.#p.clock);
    openOf(t).afterCommit.push(() => this.begin(alone ? a.id : root.id));
  }

  /** Marks a row, and with a suite every part of it. `localOnly`: the service hears nothing of it (R-141). */
  end(t: Tx, a: Account, localOnly: boolean): void {
    for (const x of isRoot(a) ? family(t, a) : [a]) {
      changeRow(t, this.#p.clock, x.id, {
        ...{ state: 'removing', ends: true, identityKey: null, binding: x.binding + 1 },
        connection: {
          ...(localOnly ? { localOnly: true } : {}),
          ...(x.identityKey === null ? {} : { held: x.identityKey }),
          reason: undefined,
        },
      });
      descriptorNow(x)?.removing?.(t, x);
      this.#p.signals()?.bindingChanged(t, x.id);
      this.#p.grants()?.suspendAccount(t, x.id);
      this.#p.holds()?.hold(t, x.id);
    }
  }

  /** At a start: every row that was going goes on going. */
  resume(): void {
    const rows = this.#p
      .store()
      .readTx(allRows)
      .filter((a) => a.state === 'removing');
    // The parts of a suite that goes are taken along by it.
    for (const a of rows) if (isRoot(a) || !rows.some((x) => x.id === stateOf(a).suite)) this.begin(a.id);
  }

  begin(id: string): void {
    if (this.#stopped || this.#running.has(id)) return;
    const run = this.#work(id)
      .catch((e: unknown) => this.#p.log().error('connections.remove', e, { account: id }))
      .finally(() => this.#running.delete(id));
    this.#running.set(id, run);
  }

  /** A row that was begun and never worked goes at once, with what was typed for it. */
  async forgetNew(rootId: string): Promise<void> {
    const store = this.#p.store();
    const isNew = store.tx((t) => {
      const root = findRow(t, rootId);
      if (root === null || stateOf(root).inForce > 0) return false;
      // Whatever is still under way for it comes to nothing from here on.
      changeRow(t, this.#p.clock, rootId, { ends: true });
      return true;
    });
    if (!isNew) return;
    await this.#p.bundles.delete(rootId);
    store.tx((t) => {
      const root = findRow(t, rootId);
      if (root === null || stateOf(root).inForce > 0) return;
      for (const x of family(t, root).reverse()) deleteRow(t, x);
    });
  }

  async #work(id: string): Promise<void> {
    const { a, all } = this.#p.store().readTx((r) => {
      const row = rowOf(r, id);
      return { a: row, all: isRoot(row) ? [row, ...partRows(r, row.id)] : [row] };
    });
    // Asked for before anything is awaited: a renewal that ends meanwhile has nobody else to give its token to.
    const newest = isRoot(a) ? this.#newest(id) : undefined;
    await Promise.all(
      all.map(async (x) => {
        const d = await descriptorOf(x);
        await this.#calls.stop(x.id, () => d?.stop?.(x, 'removed') ?? Promise.resolve());
      }),
    );
    if (!isRoot(a)) return this.#gone(id, all, null);
    FAULT: fault('removal_stopped');

    // Said before anything of it goes: with its account a connector may go that alone knows these words.
    const said = forgotten(nameOf(a), removeByOf(a));
    let tokens = await newest;
    this.#access.forget(id);
    const { since } = stateOf(a);
    // After a start: the last try that was due, and not every one that was missed.
    let n = 0;
    while (since + tryAt(n + 1) <= this.#p.clock.now()) n += 1;
    for (; ; n += 1) {
      await this.#until(since + Math.min(tryAt(n), GIVE_UP_MS));
      if (this.#stopped) return;
      // A start after a long time without power tries once more, and that is the last time then.
      const isLast = this.#p.clock.now() >= since + GIVE_UP_MS;
      const met = await this.#endAt(a, tokens, (x) => void (tokens = x));
      if (met === 'again' && !isLast) continue;
      try {
        // Run the descriptor's own local cleanup whenever the row is actually going — a clean end at the service, a
        // local-only removal, or a row that never came into force — so nothing of it is left on disk. Skip it only when
        // another row still holds the same credential (`held`), which would still need the secret (audit, remove.ts).
        for (const x of all) {
          const d = await descriptorOf(x);
          if (met !== 'held' || d?.keepsApart === true) await d?.forget?.(x);
        }
        FAULT: fault('removal_forgotten');
        await this.#p.bundles.delete(id);
        FAULT: fault('removal_bundle_gone');
      } catch (e) {
        // The secrets go before the row does, so that no secret is left which nobody knows of.
        this.#p.log().error('connections.forget', e, { account: id });
        if (!isLast) continue;
        await this.#until(this.#p.clock.now() + HOUR);
        if (this.#stopped) return;
        n -= 1;
        continue;
      }
      const isLocal = met === 'local' || met === 'held';
      return this.#gone(id, all, met === 'ended' || isLocal ? null : said);
    }
  }

  /** The tokens that end the access: those of a renewal under way, when it answers in time. */
  async #newest(id: string): Promise<Tokens | undefined> {
    const under = this.#access.underWay(id)?.then(
      (x) => x.tokens,
      () => null,
    );
    const late = new Promise<null>((resolve) => {
      if (under === undefined) return resolve(null);
      const timer = this.#p.clock.setTimer(RENEWAL_MS, () => resolve(null));
      void under.then(() => timer.cancel());
    });
    const renewed = under === undefined ? null : await Promise.race([under, late]);
    if (renewed !== null) return renewed;
    const unsaved = this.#access.unsaved(id);
    if (unsaved !== undefined) return unsaved;
    const a = this.#p.store().readTx((r) => rowOf(r, id));
    try {
      return (await this.#p.bundles.read(id)).slots[stateOf(a).inForce]?.tokens;
    } catch (e) {
      this.#p.log().error('connections.bundle', e, { account: id });
      return undefined;
    }
  }

  /** One request to the service to end what it gave. */
  async #endAt(
    a: Account,
    tokens: Tokens | undefined,
    renewed: (t: Tokens) => void,
  ): Promise<Ended | 'none'> {
    const p = this.#p;
    // Looked up each time: another row may hold the same identity by now, and works with the same access.
    const now = p.store().readTx((r) => {
      const row = rowOf(r, a.id);
      const { held, localOnly, inForce, staged, ending = 0 } = stateOf(row);
      const isHeld = held !== undefined && holderOf(r, held) !== null;
      const isWaiting = staged !== undefined && staged.ended !== true;
      return { isHeld, localOnly, inForce, isWaiting, isEnding: ending > 0 };
    });
    // Another row still holds this access (a shared credential): leave both the service and the stored secret alone, or
    // the holder loses what it still works with (the service hears nothing either way, R-141).
    if (now.isHeld) return 'held';
    // A local-only removal — a part that goes while its suite stays, or a row a restore brought back (R-141) — or a row
    // that never came into force: the service must hear nothing, but the row's OWN local state still has to be cleaned
    // up by the descriptor's `forget`, or a plan login's folder, its holds and its `meta` would stay on disk after the
    // owner took it away (audit, remove.ts). `forget` is local only; the service call is `revoke`, below, never reached
    // here.
    if (now.localOnly === true) return 'local';
    const suite = suiteOf(stateOf(a).service);
    const d = suite === undefined ? await descriptorOf(a) : null;
    // What waited for a signature is given back by whoever has it in memory. Nobody has it any more after a start, so
    // the owner reads how to end it, in the transaction in which the last note of it goes.
    if (now.inForce === 0) {
      const isLeft = (now.isWaiting && d?.signIn === 'oauth') || now.isEnding;
      return isLeft && !(await this.sharing.hasGivenUp(a.id)) ? 'none' : 'local';
    }
    if (suite === undefined ? d?.revoke === undefined : suite.revoke === undefined) return 'none';
    try {
      const bundle = await p.bundles.read(a.id);
      const program = await programWith(a, bundle.registration);
      // Somebody signs in as the same program, and it is not known yet whether a connection comes of it.
      const waits = (): boolean => program !== null && this.sharing.isShared(program, a.id);
      if (waits()) return 'again';
      // Another connection would go with it, so this one stays at the service, and the owner reads how to end it there.
      if ((await endWithOthers(p.bundles, p.store().readTx(allRows), a.id)).size > 0) return 'none';
      // The helper may have been away when the removal began.
      let last = tokens ?? bundle.slots[now.inForce]?.tokens;
      const isOver = last?.lasts !== undefined && last.at + last.lasts <= p.clock.now();
      if (last !== undefined && isOver) {
        const { q } = await serviceOf(a);
        last = await p.tokens.renew(await this.#access.clientOf(q, bundle.registration), q, last);
        renewed(last);
      }
      if (waits()) return 'again';
      const { entries } = bundle.slots[now.inForce] ?? {};
      const slot = {
        ...(last === undefined ? {} : { tokens: last }),
        ...(entries === undefined ? {} : { entries }),
      };
      const c = draftOf(slot);
      await this.sharing.ending(program, async () => {
        await (suite === undefined ? d?.revoke?.(a, c, bundle.registration) : suite.revoke?.(a, c));
      });
      return 'ended';
    } catch (e) {
      const reason = reasonOf(e);
      // What the service does not know any more has ended.
      if (reason === 'expired' || reason === 'revoked') return 'ended';
      if (reason === null) p.log().error('connections.revoke', e, { account: a.id });
      return 'again';
    }
  }

  #gone(id: string, all: readonly Account[], notice: string | null): void {
    this.#p.store().tx((t) => {
      for (const x of [...all].reverse()) if (findRow(t, x.id) !== null) deleteRow(t, x);
      if (notice !== null) putNotice(t, { code: 'connection_forgotten', text: notice, actions: ['ack'] });
      settleCards(t, this.#p.clock);
    });
    this.#access.forget(id);
  }

  async #until(at: number): Promise<void> {
    const ms = at - this.#p.clock.now();
    if (ms <= 0 || this.#stopped) return;
    await new Promise<void>((resolve) => {
      const end = (): void => {
        timer.cancel();
        this.#waits.delete(end);
        resolve();
      };
      const timer = this.#p.clock.setTimer(ms, end);
      this.#waits.add(end);
    });
  }
}
