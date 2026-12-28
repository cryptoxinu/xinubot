import type { Labels } from '@xinu/proto';
import { NONE } from '../tools/labels.ts';
import type { Clock } from '../ports.ts';
import { type CacheKey, DAY_MS, NEWS_MS, type WebCache, whose } from './cache.ts';
import type { Searches } from './history.ts';
import {
  type Answer,
  type Asked,
  type Found,
  type Ladder,
  NotAsked,
  type Question,
  type Rung,
  type Skip,
  SourceFailure,
  type Try,
} from './types.ts';

interface Kept {
  found: Found;
  answeredBy: string;
}
/** What strangers wrote. That the question was private is no matter of the answer, which only the same audience gets. */
const LABELS: Labels = { ...NONE, untrusted: true };

const BROWSER: Try['rung'] = 5;

const keyOf = (q: Asked): CacheKey => {
  const { maxResults, freshness, x } = q.opts;
  const options = { maxResults, freshness: freshness ?? null, ...(x === undefined ? {} : { x }) };
  const query = q.query.replace(/\s+/g, ' ').trim();
  const privateTo = whose(q.audience);
  return { kind: 'search', space: q.space, privateTo, operation: q.kind, query, options };
};

/** Asks one way after the other until one has found something (R-060). It never fails: it tells what was tried. */
export class SearchLadder implements Ladder {
  readonly #rungs: Rung[] = [];
  readonly #cache: WebCache;
  readonly #searches: Searches;
  readonly #clock: Clock;

  constructor(o: { cache: WebCache; searches: Searches; clock: Clock }) {
    this.#cache = o.cache;
    this.#searches = o.searches;
    this.#clock = o.clock;
  }

  register(r: Rung): void {
    this.#rungs.push(r);
    this.#rungs.sort((a, b) => a.n - b.n);
  }

  /** Whether something opens pages as a person would: the first of those rungs is L17's. */
  hasBrowser(): boolean {
    return this.#rungs.some((r) => r.n === BROWSER);
  }

  async ask(q: Asked): Promise<Answer> {
    const key = keyOf(q);
    if (key.privateTo === null) return this.#climb(q, null);
    const kept = await this.#cache.get<Kept>(key);
    if (kept !== null) return { ...kept.value, cached: true, tries: [], retrievedAt: kept.fetchedAt };
    let mine = false;
    const answer = await this.#cache.shared(key, q.opts.signal, (signal) => {
      mine = true;
      return this.#climb({ ...q, opts: { ...q.opts, signal } }, key);
    });
    if (mine) return answer;
    // What an account answered is for the run that may use it. This one asks for itself.
    return answer.account === undefined ? { ...answer, cached: true } : this.#climb(q, key);
  }

  async #climb(q: Question, key: CacheKey | null): Promise<Answer> {
    const tries: Try[] = [];
    for (const rung of this.#rungs) {
      q.opts.signal.throwIfAborted();
      const account = rung.accountFor?.(q) ?? null;
      const { found, ...tried } = await this.#try(rung, q);
      tries.push({ rung: rung.n, provider: rung.name, ...tried });
      if (found === undefined || found.length === 0) continue;
      const news = q.kind === 'x' || q.opts.freshness === 'day';
      const value: Kept = { found, answeredBy: rung.name };
      if (account === null && key !== null)
        this.#cache.put(key, { value, labels: LABELS, ttl: news ? NEWS_MS : DAY_MS });
      const about = { cached: false, tries, retrievedAt: this.#clock.now() };
      return { ...value, ...about, ...(account === null ? {} : { account }) };
    }
    return { found: [], answeredBy: null, cached: false, tries, retrievedAt: this.#clock.now() };
  }

  async #try(rung: Rung, q: Question): Promise<Omit<Try, 'rung' | 'provider'> & { found?: Found }> {
    const skipped = ({ skip, until }: Skip) => ({
      ...{ outcome: 'skipped' as const, reason: skip },
      ...(until === undefined ? {} : { until }),
    });
    const offered = await rung.offers(q);
    if (offered !== true) return skipped(offered === false ? { skip: 'not offered' } : offered);
    let left = false;
    const leaving = (): void => {
      if (left) return;
      if (!this.#searches.begin(q, rung.n, rung.name)) throw new NotAsked({ skip: 'no tries left' });
      left = true;
    };
    if (!this.#searches.hasTry(q, rung.n)) return skipped({ skip: 'no tries left' });
    try {
      const found = await rung.attempt(q, leaving);
      leaving();
      return { outcome: found.length === 0 ? 'empty' : 'answered', found };
    } catch (e) {
      if (q.opts.signal.aborted) throw e;
      if (e instanceof NotAsked) return skipped(e.why);
      leaving();
      return { outcome: 'failed', reason: e instanceof SourceFailure ? e.reason : 'it failed' };
    }
  }
}
