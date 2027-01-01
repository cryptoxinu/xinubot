import { XinuError } from '../errors.ts';
import { registrable } from '../trackers/domains.ts';
import { BESIDE_CODE, STAYS_THERE, isElsewhere } from './page/guard.ts';
import type { OpenTab } from './tabs.ts';

const SIGNED_IN =
  'the owner is signed in here, and the site would keep what is typed with that login, so no code is typed: search without it and say so';
const NOT_ALONE =
  'somebody is signed in here, or another page could carry on what is put in, so code goes no learned way';
/** Of any other tab that shares cookies and storage with one in which code goes a learned way. */
const BESIDE_WAY =
  'code goes a learned way at this site in another tab, so no page of it opens here until that is done';

/** The tabs of one room share cookies and storage: those of a run on public sites, or those of an account. */
const roomOf = ({ as, runId, chrome }: Pick<OpenTab, 'as' | 'runId' | 'chrome'>): string =>
  as === 'public' ? `run ${runId ?? ''}` : `account ${chrome}`;

/** A site as cookies see it: `rates.shop.example` and `shop.example` can share one. Null: it has no host. */
function siteOf(address: string): string | null {
  // What a page has made for itself names its origin behind `blob:`.
  const host = URL.parse(URL.parse(address)?.origin ?? '')?.hostname ?? '';
  return host === '' ? null : (registrable(host) ?? host);
}

/** Nothing of it leaves for another origin, whatever another page tells it. */
const isKept = ({ page, above, codeAt }: OpenTab): boolean =>
  page === null ? codeAt !== null : [page, ...above].every((v) => v.keptTo !== null);

/** The same, and the origin that it reaches is this very one. */
const isKeptTo = ({ page, above, codeAt }: OpenTab, origin: string): boolean =>
  page === null ? codeAt === origin : [page, ...above].every((v) => v.keptTo === origin);

/**
 * Where codes of the owner were typed. A page of the same site in another tab can read what the page with the code stores or
 * says there, and one that opened it, or was opened by it, can be led away by it: so either is kept to its site as well, or
 * no code is typed. Nor is one where somebody is signed in: what the site stores of it there would outlast the run, and with
 * it the marks here and whoever takes the code out of what is read. Without an account all of that goes with the run.
 *
 * While code goes a learned way in a tab (`OpenTab.within`) the same holds for it, until the way is done: what it puts into
 * the page stays with the origin of the way.
 */
export class CodeSites {
  readonly #tabs: () => readonly OpenTab[];
  /** `runId`: null once that run is over. */
  #all: { room: string; site: string; runId: string | null }[] = [];

  constructor(tabs: () => readonly OpenTab[]) {
    this.#tabs = tabs;
  }

  /** Throws while another tab could take what stands in this one to somewhere else. */
  requireAlone(o: OpenTab, origin: string): void {
    if (o.as !== 'public') throw new XinuError('policy_blocked', SIGNED_IN);
    const near = this.#near(o, origin, isKept);
    if (near === undefined) return;
    const which = near.runId === o.runId ? `the tab ${near.id}` : 'a tab of other work';
    throw new XinuError(
      'policy_blocked',
      `${which} could read or carry on what is typed here, so no code is typed: close it first`,
    );
  }
  /** Another tab of the room that is at the site of this origin, or that one of the two has opened. */
  #near(o: OpenTab, origin: string, isFine: (x: OpenTab) => boolean): OpenTab | undefined {
    const [room, site] = [roomOf(o), siteOf(origin)];
    const addresses = ({ page, above, codeAt }: OpenTab): string[] =>
      page === null ? [codeAt ?? ''] : [page, ...above].flatMap((v) => [v.url, ...v.frameUrls]);
    const isAtSite = (x: OpenTab): boolean => addresses(x).some((address) => siteOf(address) === site);
    return this.#tabs().find(
      (x) => x !== o && roomOf(x) === room && !isFine(x) && (x.group === o.group || isAtSite(x)),
    );
  }
  /** Whether code can go a way at this origin here: nobody is signed in, and no other page could take along what it puts in. */
  isAloneOnWay(o: OpenTab, origin: string): boolean {
    const isOther = o.above.length > 0 || this.#near(o, origin, (x) => isKeptTo(x, origin)) !== undefined;
    return o.as === 'public' && !isOther;
  }
  requireAloneOnWay(o: OpenTab, origin: string): void {
    if (!this.isAloneOnWay(o, origin)) throw new XinuError('policy_blocked', NOT_ALONE);
  }
  #isBesideWay(o: OpenTab, url: URL): boolean {
    const [room, site] = [roomOf(o), siteOf(url.href)];
    return this.#tabs().some(
      (x) =>
        x !== o &&
        x.within !== null &&
        // One that is kept to the very origin of the way takes nothing anywhere.
        o.codeAt !== x.within &&
        roomOf(x) === room &&
        siteOf(x.within) === site,
    );
  }
  add(o: OpenTab, origin: string): void {
    this.#all.push({ room: roomOf(o), site: siteOf(origin) ?? origin, runId: o.runId });
  }

  /** Why this tab does not go there: it would leave the site of its own code, or come beside a code or a way as it is. */
  why(o: OpenTab, url: URL): string | null {
    if (this.#isBesideWay(o, url)) return BESIDE_WAY;
    if (o.codeAt !== null) return isElsewhere(url.href, o.codeAt) ? STAYS_THERE : null;
    return this.isBeside(o, url) ? BESIDE_CODE : null;
  }
  /** Whether a code was typed at this site in the room of this tab, which is itself not kept to one. */
  isBeside(o: OpenTab, url: URL): boolean {
    const [room, site] = [roomOf(o), siteOf(url.href)];
    return o.codeAt === null && this.#all.some((x) => x.room === room && x.site === site);
  }

  over(runId: string): void {
    this.#all = this.#all.map((x) => (x.runId === runId ? { ...x, runId: null } : x));
    this.tidy();
  }
  /** What the site has stored can be read for as long as the run goes on or a tab stands there. */
  tidy(): void {
    const rooms = new Set(this.#tabs().map(roomOf));
    this.#all = this.#all.filter((x) => x.runId !== null || rooms.has(x.room));
  }
}
