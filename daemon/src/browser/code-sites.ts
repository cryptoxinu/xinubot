import { XinuError } from '../errors.ts';
import { registrable } from '../trackers/domains.ts';
import { BESIDE_CODE, STAYS_THERE, isElsewhere } from './page/guard.ts';
import type { OpenTab } from './tabs.ts';

const SIGNED_IN =
  'the owner is signed in here, and the site would keep what is typed with that login, so no code is typed: search without it and say so';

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

/**
 * Where codes of the owner were typed. A page of the same site in another tab can read what the page with the code stores or
 * says there, and one that opened it, or was opened by it, can be led away by it: so either is kept to its site as well, or
 * no code is typed. Nor is one where somebody is signed in: what the site stores of it there would outlast the run, and with
 * it the marks here and whoever takes the code out of what is read. Without an account all of that goes with the run.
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
    const [room, site] = [roomOf(o), siteOf(origin)];
    const isAtSite = (x: OpenTab): boolean =>
      (x.page === null ? [] : [x.page, ...x.above]).some((v) =>
        [v.url, ...v.frameUrls].some((address) => siteOf(address) === site),
      );
    const near = this.#tabs().find(
      (x) => x !== o && roomOf(x) === room && !isKept(x) && (x.group === o.group || isAtSite(x)),
    );
    if (near === undefined) return;
    const which = near.runId === o.runId ? `the tab ${near.id}` : 'a tab of other work';
    throw new XinuError(
      'policy_blocked',
      `${which} could read or carry on what is typed here, so no code is typed: close it first`,
    );
  }
  add(o: OpenTab, origin: string): void {
    this.#all.push({ room: roomOf(o), site: siteOf(origin) ?? origin, runId: o.runId });
  }

  /** Why this tab does not go there: it would leave the site of its own code, or come beside a code as it is. */
  why(o: OpenTab, url: URL): string | null {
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
