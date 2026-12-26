import type { BrowserAct, FormFacts, PageNow, TabLease } from '../browser/types.ts';
import { XinuError } from '../errors.ts';
import type { Reader } from '../engine/rows.ts';
import { labelKey } from './controls.ts';
import { mapOf } from './map.ts';
import type { ErrandParts } from './parts.ts';
import { errandsWhere } from './store.ts';
import type { Errand, PageMap } from './types.ts';

/** One look at the page of an errand. Its references hold until the next one. */
export interface Look {
  facts: FormFacts;
  map: PageMap;
}

/** What the last errands on this form taught of its controls, and what the owner has said in this one (rule 6). */
export function knownOf(r: Reader, e: Errand): Record<string, 'step' | 'final'> {
  const before = errandsWhere(r, 'form_key = ? AND space = ? AND id <> ? ORDER BY created_at LIMIT 50', [
    ...[e.formKey, e.space, e.id],
  ]);
  return Object.assign({}, ...before.map((x) => x.plan.classed), e.plan.classed) as Record<
    string,
    'step' | 'final'
  >;
}

/** The tabs that errands hold, and the last look at each. A restart loses them with their pages. */
export class ErrandTabs {
  readonly #p: ErrandParts;
  readonly #open = new Map<string, { lease: TabLease; look: Look | null }>();

  constructor(p: ErrandParts) {
    this.#p = p;
  }
  has(e: Errand): boolean {
    return this.#open.has(e.id);
  }
  lease(e: Errand): TabLease {
    const there = this.#open.get(e.id);
    if (there === undefined) throw new XinuError('not_found', 'the page of this form is not open any more');
    return there.lease;
  }
  last(e: Errand): Look | null {
    return this.#open.get(e.id)?.look ?? null;
  }
  /** The last look, when the model speaks of that one. */
  at(e: Errand, snapshotId: string): Look {
    const look = this.last(e);
    if (look?.map.snapshotId !== snapshotId)
      throw new XinuError('stale_reference', 'the page was read anew since: use the newest `snapshotId`');
    return look;
  }

  /** Opens the address of the errand in a tab that nobody else touches (rule 15). */
  async open(e: Errand, signal: AbortSignal): Promise<TabLease> {
    const browser = this.#p.browser();
    await this.close(e);
    const lease = await browser.lease(e.runId, 'public', { space: e.space, wait: true, signal });
    try {
      browser.pin(lease.id, e.plan.limit.until, 'errand');
      await browser.open(lease, e.address);
    } catch (error) {
      await browser.release(lease.id).catch(() => undefined);
      throw error;
    }
    this.#open.set(e.id, { lease, look: null });
    return lease;
  }
  async look(e: Errand, page = e.plan.at): Promise<Look> {
    const lease = this.lease(e);
    const facts = await this.#p.browser().form(lease);
    const known = this.#p.store().readTx((r) => knownOf(r, e));
    const look = { facts, map: mapOf(facts, { formKey: e.formKey, page, known }) };
    this.#open.set(e.id, { lease, look });
    return look;
  }
  /** The same page a moment before something goes out, under the references of the last look. */
  async again(e: Errand, now: PageNow, known: Record<string, 'step' | 'final'>): Promise<PageMap> {
    return mapOf(await now.form(), { formKey: e.formKey, page: e.plan.at, known });
  }
  async close(e: Errand): Promise<void> {
    const there = this.#open.get(e.id);
    this.#open.delete(e.id);
    if (there === undefined) return;
    try {
      this.#p.browser().unpin(there.lease.id);
      await this.#p.browser().release(there.lease.id);
    } catch {
      // It went with its page.
    }
  }
}

export const refOf = (map: PageMap, field: string, value: string): string => {
  const f = map.fields.find((x) => x.id === field);
  if (f === undefined) throw new XinuError('stale_reference', 'this field is not on the page any more');
  return f.refs?.[value] ?? f.ref;
};
export const click = (ref: string): BrowserAct => ({ kind: 'click', ref });
export const wordOf = labelKey;
