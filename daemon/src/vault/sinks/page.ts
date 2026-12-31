import { createHmac, randomBytes } from 'node:crypto';
import type { ServicePlace } from '@xinu/proto';
import type { Judged } from '../../browser/page/tab.ts';
import type { Browser } from '../../browser/service.ts';
import type { OpenTab } from '../../browser/tabs.ts';
import { XinuError } from '../../errors.ts';
import { requireGoing } from '../../tools/limits.ts';
import type { ToolContext } from '../../tools/types.ts';
import type { Kind } from '../kinds.ts';
import { type KeptItem, PAGE_FIELD } from '../use/items.ts';
import type { Sink } from '../use/give.ts';

/** One field of the page that stands open in a tab of the run, as the last snapshot names it. */
export interface PageArgs {
  tab: string;
  snapshotId: string;
  ref: string;
}
/** What lowers a price or counts points, and opens nothing. A login goes in by `sign_in` alone. */
export const CODE_KINDS: readonly Kind[] = ['code', 'membership'];
const FIELDS: ReadonlySet<string> = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);

export interface PlannedField {
  place: ServicePlace;
  host: string;
  tab: OpenTab;
  args: PageArgs;
}
const no = (why: string): never => {
  throw new XinuError('policy_blocked', why);
};

/**
 * A code goes only into the site of its own company, whoever wants it elsewhere (L89 rule 78): the item is kept for the
 * very origin of the document in which the field stands.
 */
export function planField(
  browser: Browser,
  args: PageArgs,
  kept: Pick<KeptItem, 'kind' | 'places'>,
  runId: string,
): PlannedField {
  if (!CODE_KINDS.includes(kept.kind)) return no('only a code or a member number goes into a page');
  const tab = browser.tabs.get(args.tab, runId);
  const now = browser.judged(tab, args.snapshotId, { kind: 'type', ref: args.ref, text: '' });
  requireField(now, kept);
  browser.requireAlone(tab, now.origin);
  return {
    // Beside a header or a field of a request it is one more place at a service, and one that is always asked for.
    place: { kind: 'service', origin: now.origin, field: PAGE_FIELD },
    ...{ host: new URL(now.origin).host, tab, args },
  };
}
function requireField({ origin, line, facts }: Judged, { places }: Pick<KeptItem, 'places'>): void {
  const isIts = places.some((p) => (p.kind === 'site' || p.kind === 'service') && p.origin === origin);
  if (!isIts) return no('this code is kept for another site, and it is typed nowhere else');
  if (facts?.inputType === 'password' || !FIELDS.has(line?.role ?? '') || facts?.takesText === false)
    return no('this is no field that takes a code');
}

/** What was typed into which tab, for as long as the run goes. No value: a mark of it, with a key of this process. */
export class TypedCodes {
  readonly #key = randomBytes(32);
  readonly #of = new Map<string, { tab: string; origin: string; mark: string }[]>();

  #mark(text: string): string {
    return createHmac('sha256', this.#key).update(text.replace(/\s+/g, ' ').trim()).digest('hex');
  }
  add(runId: string, at: { tab: string; origin: string }, text: string): void {
    this.#of.set(runId, [...(this.#of.get(runId) ?? []), { ...at, mark: this.#mark(text) }]);
  }
  /** Whether a field holds just what the owner let go there, so that the search with it is still a search. */
  isIts = (runId: string, origin: string, text: string): boolean => {
    const all = this.#of.get(runId);
    if (all === undefined) return false;
    const mark = this.#mark(text);
    return all.some((x) => x.origin === origin && x.mark === mark);
  };
  isIn = (runId: string, tab: string): boolean => this.#of.get(runId)?.some((x) => x.tab === tab) === true;
  over(runId: string): void {
    this.#of.delete(runId);
  }
}

/** Types it, and presses nothing. What the page shows then is looked through by Xinu Host like every result. */
export function fieldSink(
  browser: Browser,
  { place, tab, args }: PlannedField,
  kept: Pick<KeptItem, 'places'>,
  typed: TypedCodes,
  ctx: ToolContext,
): Sink {
  return async (value, sending) => {
    const text = new TextDecoder().decode(value);
    const { snapshotId: id, ref } = args;
    let looks = 0;
    const check = (now: Judged): void => {
      requireGoing(ctx);
      requireField(now, kept);
      looks += 1;
      // The first look is before the page is touched, and the second one right before the letters.
      if (looks !== 2) return;
      typed.add(ctx.runId, { tab: tab.id, origin: place.origin }, text);
      sending();
    };
    const done = await browser.carry(
      tab,
      { id, act: { kind: 'type', ref, text, replace: true }, only: place.origin, check },
      ctx.signal,
    );
    const { seen } = done;
    const note =
      'The code stands in its field. Search now, and say at `read` which line shows that it counted.';
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ typed: true, tab: tab.id, snapshotId: seen?.snapshotId ?? id, note }),
        },
        ...(seen === undefined ? [] : [{ type: 'text' as const, text: seen.outline }]),
      ],
      ...{ origin: 'untrusted', labels: browser.labelsOf(tab) },
    };
  };
}
