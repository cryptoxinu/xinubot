import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';

/** 07, section 11. The gate of the lane measures the first on the host, and it may only go up (R-378). */
export const TABS_IN_ALL = 3;
export const TABS_A_RUN = 3;
/** Of one run while another waits. */
const TABS_WHILE_OTHERS_WAIT = 2;
const LONGEST_WAIT_MS = 15 * 60_000;
/** The other browser gets its turn at the latest after this. */
const TURN_MS = 5 * 60_000;
/** Before that only when nobody has used the open one for so long, so that a run that thinks keeps its page. */
const QUIET_MS = 30_000;

/** What a tab needs before it can open. */
export interface Want {
  /** The lease. */
  id: string;
  /** Null: the owner opened it. */
  runId: string | null;
  /** The profile folder, for only one Chrome is open at a time: `work`, or `work/acc_…` for an account. */
  chrome: string;
  /** The signed-in account that it acts as, or none. One run at a time acts in its session. */
  account: string | null;
}
/**
 * A page without an account is in an empty context of its own, so it also opens in the Chrome of an account of its space.
 * Otherwise nothing could be looked up for as long as somebody has to sign in there.
 */
const fits = (w: Want, open: string): boolean =>
  w.chrome === open || (w.account === null && open.startsWith(`${w.chrome}/`));
interface Waiting extends Want {
  since: number;
  timer: { cancel(): void };
  granted: () => void;
  refused: (e: Error) => void;
}
interface Held extends Want {
  usedAt: number;
  /** Acts under way. */
  busy: number;
}
/** Why the other browser cannot be closed now, however long somebody waits. */
export type Keeps = 'challenge' | 'owner';

export interface LineParts {
  clock: Clock;
  /** How many tabs there may be at this moment. */
  tabs(): number;
  /** A challenge that waits for the owner, or an owner who looks or holds control. */
  keeps(): Keeps | null;
  /** The tabs of the open Chrome lose their places, for another Chrome opens. Their leases stay. */
  onTurn(lost: readonly Want[]): void;
  /** Somebody's place has changed. Null: it has its turn, or has left. */
  onPlace(id: string, place: number | null): void;
}

/**
 * The one line of a person for tabs (rules 8 and 46). It is served run by run in turn, the oldest wish of each run
 * first, so a run with many wishes starves no other.
 */
export class Line {
  readonly #p: LineParts;
  #waiting: Waiting[] = [];
  readonly #held = new Map<string, Held>();
  /** When a run last got a tab, by a count and not a time. */
  readonly #served = new Map<string, number>();
  #count = 0;
  readonly #places = new Map<string, number>();
  #look: { cancel(): void } | null = null;
  #passing = false;
  #again = false;
  /** Accounts that a run keeps for itself, also while it has no tab there. */
  readonly #kept = new Map<string, string>();
  #keepers: { account: string; runId: string; granted: () => void; refused: (e: Error) => void }[] = [];

  constructor(p: LineParts) {
    this.#p = p;
  }

  /** Resolves when the tab may open. With `wait: false` it answers at once. */
  enter(w: Want, o: { wait: boolean; signal: AbortSignal }): Promise<void> {
    if (this.#held.has(w.id)) return Promise.resolve();
    if (this.#waiting.some((x) => x.id === w.id)) throw new XinuError('conflict', 'this tab waits already');
    if (o.signal.aborted) return Promise.reject(new XinuError('tool_failed', 'it was stopped'));
    const { clock } = this.#p;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const leave = (e: Error): void => {
      if (!this.#waiting.some((x) => x.id === w.id)) return;
      this.#waiting = this.#waiting.filter((x) => x.id !== w.id);
      mine.timer.cancel();
      o.signal.removeEventListener('abort', stopped);
      reject(e);
      this.pass();
    };
    const stopped = (): void => leave(new XinuError('tool_failed', 'it was stopped'));
    const mine: Waiting = {
      ...{ ...w, since: clock.now(), refused: leave },
      timer: clock.setTimer(LONGEST_WAIT_MS, () => leave(busy())),
      granted: () => {
        mine.timer.cancel();
        o.signal.removeEventListener('abort', stopped);
        resolve();
      },
    };
    o.signal.addEventListener('abort', stopped, { once: true });
    this.#waiting.push(mine);
    this.pass();
    if (!o.wait)
      leave(
        new XinuError('lease_limit', 'no tab is free now: close one, or open the address in one of yours'),
      );
    return promise;
  }

  /** One run at a time acts in the session of an account. Another waits here, as for a tab. */
  async keepAccount(account: string, runId: string): Promise<{ release(): Promise<void> }> {
    if (this.#kept.get(account) !== runId) {
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const mine = { account, runId, granted: resolve, refused: reject };
      this.#keepers.push(mine);
      const timer = this.#p.clock.setTimer(LONGEST_WAIT_MS, () => {
        this.#keepers = this.#keepers.filter((k) => k !== mine);
        reject(busy());
      });
      this.pass();
      await promise.finally(() => timer.cancel());
    }
    return {
      release: () => {
        if (this.#kept.get(account) === runId) this.#kept.delete(account);
        this.pass();
        return Promise.resolve();
      },
    };
  }
  #isTaken(account: string, run: string): boolean {
    const by = this.#kept.get(account);
    return (
      (by !== undefined && by !== run) || this.held.some((h) => h.account === account && runOf(h) !== run)
    );
  }
  #giveAccounts(): void {
    for (const k of [...this.#keepers]) {
      if (this.#isTaken(k.account, k.runId)) continue;
      this.#keepers = this.#keepers.filter((x) => x !== k);
      this.#kept.set(k.account, k.runId);
      k.granted();
    }
  }

  /** The tab is closed, or whoever waited for it has gone. */
  leave(id: string): void {
    this.#held.delete(id);
    this.#waiting.find((w) => w.id === id)?.refused(new XinuError('not_found', 'this tab is closed'));
    this.pass();
  }
  /** The browser is gone and every tab with it but `but`, whose page is just being made. Whoever waits goes on waiting. */
  emptied(but?: string): void {
    for (const id of [...this.#held.keys()]) if (id !== but) this.#held.delete(id);
    this.pass();
  }

  holds(id: string): boolean {
    return this.#held.has(id);
  }
  get held(): readonly Readonly<Held>[] {
    return [...this.#held.values()];
  }
  /** The Chrome that the tabs of this moment need; null when none has a place. */
  get open(): string | null {
    return this.held[0]?.chrome ?? null;
  }
  /** The folder of an account goes: whoever has a place in its Chrome, and is not that account, gets one in that of the space. */
  vacate(chrome: string): void {
    const [space = chrome] = chrome.split('/');
    for (const h of this.#held.values()) if (h.chrome === chrome && h.account === null) h.chrome = space;
    this.pass();
  }
  ofRun(runId: string): string[] {
    return this.held.filter((h) => h.runId === runId).map((h) => h.id);
  }
  /** There is no room left, and all of it is with this run. */
  isFullOf(runId: string): boolean {
    const mine = this.ofRun(runId).length;
    return mine === this.#held.size && mine >= Math.min(this.#p.tabs(), TABS_A_RUN);
  }
  of(runId: string): { place: number; since: number } | null {
    const first = this.#waiting.find((w) => w.runId === runId);
    return first === undefined ? null : { place: this.#places.get(first.id) ?? 1, since: first.since };
  }

  /** An act in this tab. The browser is not taken away from under it. */
  async during<T>(id: string, act: () => Promise<T>): Promise<T> {
    const h = this.#held.get(id);
    if (h === undefined) throw new XinuError('not_found', 'this tab has no place');
    h.busy += 1;
    try {
      return await act();
    } finally {
      h.busy -= 1;
      h.usedAt = this.#p.clock.now();
      this.pass();
    }
  }

  /** Gives out what is free. Called whenever something changed. */
  pass(): void {
    // A grant can lead to the next change at once; the round that runs then goes round again.
    this.#again = true;
    if (this.#passing) return;
    this.#passing = true;
    try {
      while (this.#again) {
        this.#again = false;
        this.#giveAccounts();
        for (let w = this.#next(); w !== null; w = this.#next()) this.#grant(w);
        if (this.#turn()) this.#again = true;
      }
    } finally {
      this.#passing = false;
    }
    this.#tell();
    this.#arm();
  }

  #grant(w: Waiting): void {
    this.#waiting = this.#waiting.filter((x) => x !== w);
    this.#served.set(runOf(w), ++this.#count);
    const { id, runId, account } = w;
    const chrome = this.open ?? w.chrome;
    this.#held.set(id, { id, runId, chrome, account, usedAt: this.#p.clock.now(), busy: 0 });
    w.granted();
  }

  /** The wishes in the order in which they are served if nothing stands in the way. */
  #order(): Waiting[] {
    const served = new Map(this.#served);
    const rest = [...this.#waiting];
    const order: Waiting[] = [];
    for (let n = this.#count; rest.length > 0;) {
      const firsts = rest.filter((w, i) => rest.findIndex((x) => runOf(x) === runOf(w)) === i);
      // `sort` keeps the older one first among runs that were never served.
      const [next] = firsts.sort((a, b) => (served.get(runOf(a)) ?? 0) - (served.get(runOf(b)) ?? 0));
      if (next === undefined) break;
      order.push(next);
      rest.splice(rest.indexOf(next), 1);
      served.set(runOf(next), ++n);
    }
    return order;
  }

  /** The first in the line that fits, or none. */
  #next(): Waiting | null {
    const held = this.held;
    if (held.length >= this.#p.tabs()) return null;
    // Whoever has waited too long for the other browser lets nobody new into this one.
    const due = this.#due();
    for (const w of this.#order()) {
      if (this.open !== null && !fits(w, this.open)) continue;
      if (due !== null && w.since > due.since) continue;
      const mine = held.filter((h) => runOf(h) === runOf(w)).length;
      const others = this.#waiting.some((x) => runOf(x) !== runOf(w));
      if (mine >= (others ? TABS_WHILE_OTHERS_WAIT : TABS_A_RUN)) continue;
      if (w.account !== null && this.#isTaken(w.account, runOf(w))) continue;
      return w;
    }
    return null;
  }

  /** The oldest wish for another Chrome, once its time has come. */
  #due(): Waiting | null {
    const w = this.#stranger();
    return w !== null && this.#p.clock.now() - w.since >= TURN_MS ? w : null;
  }
  #stranger(): Waiting | null {
    const { open } = this;
    return open === null ? null : (this.#waiting.find((w) => !fits(w, open)) ?? null);
  }

  /** Closes the open Chrome for the one that somebody else waits for, when that may be. True when it did. */
  #turn(): boolean {
    const w = this.#stranger();
    if (w === null || this.#p.keeps() !== null) return false;
    const { held, open } = this;
    if (held.some((h) => h.busy > 0)) return false;
    const now = this.#p.clock.now();
    const isQuiet = held.every((h) => now - h.usedAt >= QUIET_MS);
    const olderHere = this.#waiting.some((x) => open !== null && fits(x, open) && x.since < w.since);
    if (now - w.since < TURN_MS && (olderHere || !isQuiet)) return false;
    this.#held.clear();
    this.#p.onTurn(held.map(({ id, runId, chrome, account }) => ({ id, runId, chrome, account })));
    // The turn is that of this one, whatever else came first.
    this.#waiting = [w, ...this.#waiting.filter((x) => x !== w)];
    this.#grant(w);
    return true;
  }

  #tell(): void {
    const now = new Map(this.#order().map((w, i) => [w.id, i + 1]));
    const before = new Map(this.#places);
    this.#places.clear();
    for (const [id, place] of now) this.#places.set(id, place);
    for (const [id, place] of now) if (before.get(id) !== place) this.#p.onPlace(id, place);
    for (const id of before.keys()) if (!now.has(id)) this.#p.onPlace(id, null);
    for (const run of this.#served.keys())
      if (![...this.#waiting, ...this.held].some((w) => runOf(w) === run)) this.#served.delete(run);
  }

  /** Time alone can bring the turn of another Chrome. */
  #arm(): void {
    this.#look?.cancel();
    this.#look = this.#stranger() === null ? null : this.#p.clock.setTimer(QUIET_MS / 6, () => this.pass());
  }

  stop(): void {
    this.#look?.cancel();
    this.#look = null;
    for (const w of [...this.#waiting]) w.refused(new XinuError('tool_failed', 'the browser is off'));
    for (const k of this.#keepers) k.refused(new XinuError('tool_failed', 'the browser is off'));
    this.#keepers = [];
    this.#kept.clear();
    this.#held.clear();
  }
}

const busy = (): XinuError =>
  new XinuError('lease_limit', 'the browser was busy with other tasks for 15 minutes', { reason: 'busy' });
/** Every tab of the owner counts as one run of its own. */
const runOf = (w: Want): string => w.runId ?? 'owner';
