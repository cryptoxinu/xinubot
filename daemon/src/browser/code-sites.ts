import { XinuError } from '../errors.ts';
import { registrable } from '../trackers/domains.ts';
import { BESIDE_CODE, STAYS_THERE, isElsewhere } from './page/guard.ts';
import type { OpenTab } from './tabs.ts';

const SIGNED_IN =
  'the owner is signed in here, and the site would keep what is typed with that login, so no code is typed: search without it and say so';
const NO_WAY =
  'somebody is signed in here, or another page could carry on what is put in, so code goes no learned way';
const HAS_STRAY =
  'another page of this run is just coming or going, so nothing is put in by code here: try it once more';
/** The reason in such an error, by which it is known that the page itself has nothing to do with it. */
export const NOT_ALONE = 'not_alone';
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

/** Nothing of it leaves for another origin, whatever another page tells it. `at`: and it is kept to this very one. */
const isKept = ({ page, above, codeAt }: OpenTab, at?: string): boolean =>
  (page === null ? [codeAt] : [page, ...above].map((v) => v.keptTo)).every(
    (to) => to !== null && (at === undefined || to === at),
  );

/**
 * Where codes of the owner were typed. A page of the same site in another tab can read what the page with the code stores or
 * says there, and one that opened it, or was opened by it, can be led away by it: so either is kept to its site as well, or
 * no code is typed. Any other page can be on its way to the site without a sign of it, so none of them is there either when
 * the code comes. Whatever opens or goes on after that is judged by `why` before it asks for anything. Nor is a code typed
 * where somebody is signed in: what the site stores of it there would outlast the run, and with it the marks here and
 * whoever takes the code out of what is read. Without an account all of that goes with the run.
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
    const near = this.#near(o, origin);
    if (near === undefined) return;
    const which = near.runId === o.runId ? `the tab ${near.id}` : 'a tab of other work';
    throw new XinuError(
      'policy_blocked',
      `${which} could read or carry on what is typed here, so no code is typed: close it first`,
    );
  }
  /** The other tabs of the room that are not kept to one origin. `at`: or to another one than this. */
  #loose(o: OpenTab, at?: string): OpenTab[] {
    const room = roomOf(o);
    return this.#tabs().filter((x) => x !== o && roomOf(x) === room && !isKept(x, at));
  }
  /**
   * One of them that is at the site of this origin or can still come there. Where its page stands says nothing of that: what
   * it has asked for can be on its way, and was judged when nothing spoke against it. One without a page has asked for
   * nothing yet.
   */
  #near(o: OpenTab, origin: string, at?: string): OpenTab | undefined {
    const site = siteOf(origin);
    return this.#loose(o, at).find(
      (x) => x.group === o.group || x.page !== null || siteOf(x.codeAt ?? '') === site,
    );
  }
  /** Whether code can go a way at this origin here: nobody is signed in, and no other page could take along what it puts in. */
  isAloneOnWay(o: OpenTab, origin: string): boolean {
    const isOther = o.above.length > 0 || this.#near(o, origin, origin) !== undefined;
    return o.as === 'public' && !isOther;
  }
  requireAloneOnWay(o: OpenTab, origin: string): void {
    if (!this.isAloneOnWay(o, origin)) throw new XinuError('policy_blocked', NO_WAY, { reason: NOT_ALONE });
  }
  /**
   * The same of the pages that Chrome itself has beside this one (`names`): a window that has just come, or a page that is
   * not closed yet, is in no tab. Asked once the code or the way is written down here, since what comes later is judged by
   * that. `at`: a tab may be kept to this origin alone.
   */
  requireNoStray(o: OpenTab, names: readonly string[], at?: string): void {
    const kept = this.#tabs()
      .filter((x) => x !== o && isKept(x, at))
      .flatMap(({ page, above }) => (page === null ? [] : [page, ...above]).map((v) => v.name));
    if (names.some((name) => !kept.includes(name)))
      throw new XinuError('policy_blocked', HAS_STRAY, { reason: NOT_ALONE });
  }
  /** Until the way is done no other tab comes to its site, and this is looked at before each act all the same. */
  requireNoneThere(o: OpenTab, origin: string): void {
    const site = siteOf(origin);
    const isThere = ({ page, above }: OpenTab): boolean =>
      (page === null ? [] : [page, ...above])
        .flatMap((v) => [v.url, ...v.frameUrls])
        .some((address) => siteOf(address) === site);
    if (o.above.length > 0 || this.#loose(o, origin).some(isThere))
      throw new XinuError('policy_blocked', NO_WAY, { reason: NOT_ALONE });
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
