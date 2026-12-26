/** What the plan has left, as the program tells it (`account/rateLimits/*`, rust-v0.180.0). Nothing here asks for more. */
import type { Json, JsonObject } from '@xinu/proto';
import { objectOf } from './rpc.ts';

export interface Room {
  /**
   * `some`: the plan includes a further request. `none`: what it includes is used up. `unknown`: the vendor did not say
   * enough to tell, and the account could go on with bought credits.
   */
  left: 'some' | 'none' | 'unknown';
  /** Of the fuller of its windows, 0 to 100. Null: no window was named. */
  usedPct: number | null;
  /** When that window begins afresh. */
  fullAgainAt?: number;
  /** When the plan goes on. Only from a window that is used up: the end of any other says nothing of it. */
  goesOnAt?: number;
}

type Buckets = Record<string, JsonObject>;
interface Window {
  used: number;
  resetsAt?: number;
}
const MAIN = 'codex';

/** Holds the last word of the program for one account. */
export class Limits {
  #buckets: Buckets = {};
  /** The vendor's own word on whether the included use goes on. Null: it said nothing. */
  #allowed: boolean | null = null;

  /** The answer to `account/rateLimits/read`. */
  read(r: JsonObject): void {
    const all = objectOf(r['rateLimitsByLimitId']) ?? {};
    const main = objectOf(r['rateLimits']);
    this.#buckets = Object.fromEntries(
      Object.entries(all).flatMap(([id, b]) => {
        const bucket = objectOf(b);
        return bucket === null ? [] : [[id, bucket]];
      }),
    );
    if (main !== null) this.#buckets[idOf(main)] = main;
    this.#allowed = typeof r['ordinaryUsageAllowed'] === 'boolean' ? r['ordinaryUsageAllowed'] : null;
  }

  /** A rolling update names only what it knows, and what it leaves out stands. */
  update(params: JsonObject): void {
    const news = objectOf(params['rateLimits']);
    if (news === null) return;
    const id = idOf(news);
    const said = Object.fromEntries(Object.entries(news).filter(([, v]) => v !== null));
    this.#buckets[id] = { ...this.#buckets[id], ...said };
  }

  /** For one model: the limit of the whole plan, and one that is that model's alone. */
  room(model: string | null): Room {
    const mine = Object.entries(this.#buckets)
      .filter(([id, b]) => id === MAIN || (model !== null && b['normalModelSlug'] === model))
      .map(([, b]) => b);
    const [fullest] = mine.flatMap(windowsOf).sort(byUse);
    const spent = mine.flatMap((b) => {
      const windows = windowsOf(b).sort(byUse);
      const full = windows.filter((w) => w.used >= 100);
      // The share is rounded, so one that is reached can still stand below 100.
      return full.length === 0 && typeof b['rateLimitReachedType'] === 'string' ? windows.slice(0, 1) : full;
    });
    const isSpent =
      this.#allowed === false ||
      spent.length > 0 ||
      mine.some((b) => typeof b['rateLimitReachedType'] === 'string');
    const goesOnAt = Math.max(0, ...spent.map((w) => w.resetsAt ?? 0));
    return {
      left: isSpent ? 'none' : this.#isFree(mine, fullest) ? 'some' : 'unknown',
      usedPct: fullest === undefined ? null : Math.min(100, Math.max(0, fullest.used)),
      ...(fullest?.resetsAt === undefined ? {} : { fullAgainAt: fullest.resetsAt }),
      ...(goesOnAt === 0 ? {} : { goesOnAt }),
    };
  }

  /**
   * The vendor's yes. Without one, which older services and an account that it cannot match do not get, a share that is
   * known counts, but only where no bought credits could take over unnoticed.
   */
  #isFree(mine: readonly JsonObject[], fullest: Window | undefined): boolean {
    if (this.#allowed === true) return true;
    return fullest !== undefined && !mine.some(hasCredits);
  }
}

const idOf = (b: JsonObject): string => (typeof b['limitId'] === 'string' ? b['limitId'] : MAIN);
const byUse = (a: Window, b: Window): number => b.used - a.used || (b.resetsAt ?? 0) - (a.resetsAt ?? 0);
const windowsOf = (b: JsonObject): Window[] =>
  [b['primary'], b['secondary']].flatMap((w) => windowOf(w ?? null));
function windowOf(w: Json): Window[] {
  const o = objectOf(w);
  const used = o?.['usedPercent'];
  if (o === null || typeof used !== 'number') return [];
  const at = o['resetsAt'];
  return [{ used, ...(typeof at === 'number' && at > 0 ? { resetsAt: at * 1000 } : {}) }];
}
function hasCredits(b: JsonObject): boolean {
  const c = objectOf(b['credits']);
  return c?.['hasCredits'] === true || c?.['unlimited'] === true;
}
