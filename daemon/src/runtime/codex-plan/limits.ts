/** What the plan has left, as the program tells it (`account/rateLimits/*`, rust-v0.180.0). Nothing here asks for more. */
import type { Json, JsonObject } from '@xinu/proto';
import { objectOf } from './rpc.ts';

export interface Room {
  /** Of the fuller of its windows, 0 to 100. */
  usedPct: number;
  /** When that window begins afresh. */
  fullAgainAt?: number;
  /** What the plan includes is used up. */
  isSpent: boolean;
  /** The account has bought credits, so that the vendor would go on and take those. This engine never lets it. */
  hasCredits: boolean;
}

type Buckets = Record<string, JsonObject>;
const MAIN = 'codex';

/** Holds the last word of the program for one account. */
export class Limits {
  #buckets: Buckets = {};
  /** The vendor's own word on whether the included use goes on. Null: it said nothing. */
  #allowed: boolean | null = null;
  #isKnown = false;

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
    this.#isKnown = true;
  }

  /** A rolling update names only what it knows, and what it leaves out stands. */
  update(params: JsonObject): void {
    const news = objectOf(params['rateLimits']);
    if (news === null) return;
    const id = idOf(news);
    const said = Object.fromEntries(Object.entries(news).filter(([, v]) => v !== null));
    this.#buckets[id] = { ...this.#buckets[id], ...said };
    this.#isKnown = true;
  }

  /** For one model: the limit of the whole plan, and one that is that model's alone. Null: nothing was said yet. */
  room(model: string | null): Room | null {
    if (!this.#isKnown) return null;
    const mine = Object.entries(this.#buckets)
      .filter(([id, b]) => id === MAIN || (model !== null && b['normalModelSlug'] === model))
      .map(([, b]) => b);
    const windows = mine
      .flatMap((b) => [b['primary'], b['secondary']])
      .flatMap((w) => windowOf(w ?? null))
      .sort((a, b) => b.used - a.used || (b.resetsAt ?? 0) - (a.resetsAt ?? 0));
    const [fullest] = windows;
    const reached = mine.some((b) => typeof b['rateLimitReachedType'] === 'string');
    return {
      usedPct: Math.min(100, Math.max(0, fullest?.used ?? 0)),
      ...(fullest?.resetsAt === undefined ? {} : { fullAgainAt: fullest.resetsAt }),
      isSpent: this.#allowed === false || reached || (fullest?.used ?? 0) >= 100,
      hasCredits: mine.some((b) => {
        const c = objectOf(b['credits']);
        return c?.['hasCredits'] === true || c?.['unlimited'] === true;
      }),
    };
  }
}

const idOf = (b: JsonObject): string => (typeof b['limitId'] === 'string' ? b['limitId'] : MAIN);
function windowOf(w: Json): { used: number; resetsAt?: number }[] {
  const o = objectOf(w);
  const used = o?.['usedPercent'];
  if (o === null || typeof used !== 'number') return [];
  const at = o['resetsAt'];
  return [{ used, ...(typeof at === 'number' && at > 0 ? { resetsAt: at * 1000 } : {}) }];
}
