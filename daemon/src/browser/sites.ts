import type { Json } from '@xinu/proto';
import { type Reader, readRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { isControlSite, isPrivateHost } from '../policy/hard-blocks.ts';
import { findItem, itemsInForce } from '../policy/signed-items.ts';
import { type Doubt, doubtOf, isBegunByOwner } from '../policy/steps.ts';
import type { Clock } from '../ports.ts';
import { type Store, type Tx, openOf } from '../store/index.ts';
import type { SiteRule } from './classify.ts';
import type { PageView } from './tabs.ts';

/** Who is signed in at a site, as code read it from the page. */
export interface SiteIdentity {
  /** The origin of the site. */
  service: string;
  principal: string;
  shown: string;
}
/** What the connections of L36a do for a site: they alone write the row of an account. */
export interface SiteConnections {
  /** Whether the connection belongs to this person. Null: nobody has signed in there yet. */
  owns(account: string, who: SiteIdentity): boolean | null;
  /**
   * After a sign-in, in the transaction that ends it. With null the site shows no name: the owner confirmed the account, and
   * `binding` rises. `from` is the `binding` that the account had when the sign-in began: when it has another one, or belongs
   * to somebody else, nothing is written. Gives the one that stands after it, or null for an account that is another one since.
   * `isSame`: the owner has said that it is the account of the last time, which the site cannot say. Then `binding` stays.
   */
  signedIn(
    t: Tx,
    account: string,
    who: SiteIdentity | null,
    from: number,
    isSame?: boolean,
  ): number | null;
  /** `rejected`: the site said in clear words that the login is wrong. Both leave the account at `needs_sign_in`. */
  reportFailure(t: Tx, account: string, reason: 'expired' | 'rejected', detail?: string): void;
}
declare module '../host.ts' {
  interface PortMap {
    siteConnections: SiteConnections;
  }
}

/** A site where the owner is signed in: a row of `accounts` of the kind `site`. */
export interface Site {
  account: string;
  /** Rises when the account becomes another one. */
  binding: number;
  space: string;
  label: string;
  origin: string;
  /** Its own and further ones of the same site. */
  origins: ReadonlySet<string>;
  signInUrl: string;
  /** Where the name of whoever is signed in stands. */
  identity: { url: string; selector: string } | null;
  searchUrl: string | null;
  /** What that search finds. Null: the site's own things alone, which is no search of the web. */
  searches: 'web' | 'x' | null;
  isSignedIn: boolean;
  /** Somebody was signed in before, so where the site shows no name the owner is asked whether it is the same account. */
  hadSomebody: boolean;
}

/** Who was seen to be signed in, and under which `binding` of the account. It is noted only in the transaction of the end. */
export interface Seen {
  account: string;
  binding: number;
  who: SiteIdentity | null;
  /** The owner has said beside "Done" that it is the account of the last time. It counts only where the site shows no name. */
  isSame?: true;
}
/** A sign-in that was noted: the `binding` that the account had when it began, and the one that it has by it. */
export interface Claimed {
  from: number;
  to: number;
}

/** The settings of the owner for pages, as keys of `thing_setting`. */
export const SETTINGS = 'browser.';
export const listKey = (account: string): string => PLACES.account + account;
const PLACES = {
  /** Which bots may use this connection: a list of names. Before that only the one to which it was named (rule 39). */
  account: 'browser.account.',
  /** `{ alwaysAsk?, allow?, ads? }` of one origin. */
  site: 'browser.site.',
  /** `true`: a host on which no bot may be. */
  control: 'browser.control_site.',
} as const;

const HOUR = 3_600_000;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const record = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const originOf = (url: string): string | null => {
  const u = URL.parse(url);
  return u?.protocol === 'https:' ? u.origin : null;
};

/** Refuses a setting that nobody could follow, before the owner is asked for it. */
export function checkSetting(key: string, value: Json): void {
  const bad = (why: string): never => {
    throw new XinuError('invalid_argument', why);
  };
  if (value === null) return;
  if (key.startsWith(PLACES.account)) {
    if (!/^acc_[0-9A-Z]{26}$/.test(key.slice(PLACES.account.length))) bad('this names no connection');
    if (!Array.isArray(value) || !value.every((b) => typeof b === 'string' && /^[\w-]{1,64}$/.test(b)))
      bad('a list of bots');
    return;
  }
  if (key.startsWith(PLACES.site)) {
    const origin = key.slice(PLACES.site.length);
    if (originOf(origin) !== origin) bad('this is no site');
    const { alwaysAsk, allow, ads, ...rest } = record(value);
    const names = allow === undefined || (Array.isArray(allow) && allow.every((n) => typeof n === 'string'));
    const flags = [alwaysAsk, ads].every((f) => f === undefined || typeof f === 'boolean');
    if (!names || !flags || Object.keys(rest).length > 0 || Array.isArray(value)) bad('no rule for a site');
    return;
  }
  if (key.startsWith(PLACES.control)) {
    if (value !== true || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(key.slice(PLACES.control.length)))
      bad('a host, and true');
    return;
  }
  bad('the browser has no such setting');
}

/** What the owner said of this site. What only takes away counts without a signature that still holds. */
export function ownRule(r: Reader, origin: string): SiteRule & { ads: boolean } {
  const item = findItem(r, 'thing_setting', PLACES.site + origin);
  const v = record(item?.value);
  const isSigned = item?.trust === 'in_force';
  const allow = isSigned && Array.isArray(v['allow']) ? v['allow'].map(text).filter((n) => n !== '') : [];
  return {
    ...(v['alwaysAsk'] === true ? { alwaysAsk: true } : {}),
    ...(allow.length === 0 ? {} : { allow }),
    ads: isSigned && v['ads'] === true,
  };
}

export interface SitesParts {
  clock: Clock;
  store(): Store;
  connections(): SiteConnections | null;
}

export class Sites {
  readonly #p: SitesParts;
  /** When it was last seen who is signed in. Nothing of it outlives the Chrome that it was seen in. */
  readonly #seen = new Map<string, number>();
  /** Those that asked for a password since the owner said that they are signed in. */
  readonly #asks = new Set<string>();
  /** The answer for each host, for as long as the policy stands. */
  #control: { version: string; hosts: string[] } = { version: '', hosts: [] };

  constructor(p: SitesParts) {
    this.#p = p;
  }

  #read<T>(fn: (r: Reader) => T): T {
    return this.#p.store().readTx(fn);
  }

  /** The connection, when this bot may use it now (rule 39). `signingIn`: also one where nobody is signed in. */
  need(account: string, o: { runId: string | null; space: string; signingIn?: true }): Site {
    const row = this.#read((r) =>
      r
        .prepare("SELECT * FROM accounts WHERE id = ? AND space = ? AND kind = 'site'")
        .get([account, o.space]),
    );
    if (row === undefined) throw new XinuError('not_found', 'this space has no such site');
    if (row['paused'] === 1 || row['state'] === 'removing')
      throw new XinuError('paused', 'the owner has paused this site');
    const { runId } = o;
    const may = runId === null ? 'yes' : this.#read((r) => mayUse(r, account, runId));
    if (may !== 'yes')
      throw new XinuError(
        'policy_blocked',
        WHY_NOT[may],
        ...(may === 'ask' ? [{ reason: 'needs_list' }] : []),
      );
    const site = siteOf(row);
    if (!site.isSignedIn && o.signingIn !== true)
      throw new XinuError('needs_sign_in', `nobody is signed in to ${site.label}: use sign_in`);
    return site;
  }
  /** Every site of a space that this bot may use at this moment and that finds something of this kind. */
  thatSearch(o: { runId: string; space: string; kind: 'web' | 'x' }): Site[] {
    const rows = this.#read((r) =>
      r
        .prepare(
          `SELECT * FROM accounts WHERE space = ? AND kind = 'site' AND state = 'ok' AND paused = 0
           ORDER BY id`,
        )
        .all([o.space])
        .filter((row) => mayUse(r, String(row['id']), o.runId) === 'yes'),
    );
    return rows.map(siteOf).filter((s) => s.searchUrl !== null && s.searches === o.kind);
  }

  /** A page that belongs to the connection itself and does nothing by being opened: its start, or its own search. */
  isOwnPage(account: string, url: string): boolean {
    const row = this.#read((r) =>
      r.prepare("SELECT * FROM accounts WHERE id = ? AND kind = 'site'").get([account]),
    );
    if (row === undefined) return false;
    const { origin, signInUrl, identity } = siteOf(row);
    return [`${origin}/`, origin, signInUrl, identity?.url].includes(url);
  }

  /** The profile folder: one for a space, and one more for each further account of one site (rule 46). */
  profileOf(site: Site): string {
    const [first] = this.#read((r) =>
      r
        .prepare("SELECT id FROM accounts WHERE space = ? AND kind = 'site' AND origin_url = ? ORDER BY id")
        .all([site.space, site.origin]),
    );
    const isFirst = first === undefined || String(first['id']) === site.account;
    return isFirst ? site.space : `${site.space}/${site.account}`;
  }

  /** Why no bot may be at this address; null when it may. */
  why(url: URL, site: Site | null): string | null {
    if (url.protocol === 'about:' && url.href === 'about:blank') return null;
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'it is no address of the web';
    if (url.username !== '' || url.password !== '') return 'it holds a name or a password';
    if (isPrivateHost(url.hostname)) return 'it is inside a private network';
    if (isControlSite(url) || this.#isOwnControl(url.hostname))
      return 'accounts and settings that control Xinu Bot or this Mac are the owner’s alone';
    if (site !== null && !site.origins.has(url.origin))
      return 'it is another site than the one the owner is signed in to; open it without the account';
    return null;
  }
  #isOwnControl(host: string): boolean {
    const version = this.#read((r) =>
      String(r.prepare("SELECT value FROM meta WHERE key = 'policy_version'").get()?.['value']),
    );
    if (this.#control.version !== version) {
      const hosts = this.#read((r) => itemsInForce(r, 'thing_setting')).flatMap((i) =>
        i.key.startsWith(PLACES.control) && i.value === true ? [i.key.slice(PLACES.control.length)] : [],
      );
      this.#control = { version, hosts };
    }
    const name = host.toLowerCase().replace(/\.$/, '');
    return this.#control.hosts.some((h) => name === h || name.endsWith(`.${h}`));
  }

  /** It was seen in the last hour, in the Chrome that is open, that the right person is signed in. */
  isKnown(site: Site): boolean {
    const at = this.#seen.get(site.account);
    return at !== undefined && this.#p.clock.elapsed() - at < HOUR;
  }
  forget(account?: string): void {
    if (account === undefined) this.#seen.clear();
    else this.#seen.delete(account);
  }
  /** The site wanted a password, or led away: whoever was signed in there is so no more. */
  signedOut(account: string): void {
    this.forget(account);
    this.#asks.add(account);
  }
  /** The site itself said that the login is wrong (L18, rule 27): the account waits for its owner. */
  refused(t: Tx, account: string): void {
    this.#connections().reportFailure(t, account, 'rejected');
    openOf(t).afterCommit.push(() => {
      this.signedOut(account);
    });
  }
  /**
   * Whether the owner's word that they are signed in still stands, at a site that shows no name. It does until the site
   * asks for a password.
   */
  isConfirmed(site: Site): boolean {
    return site.isSignedIn && (site.identity !== null || !this.#asks.has(site.account));
  }

  /**
   * Who is signed in, before anything of the site reaches a model, a log or a file (rule 40). Throws `needs_sign_in`
   * for nobody and for somebody else, and then the page is no more to be read.
   */
  async identify(site: Site, page: PageView): Promise<void> {
    if (site.identity === null || this.isKnown(site)) return;
    const who = await this.whoIn(site, page);
    const connections = this.#connections();
    if (who !== null && connections.owns(site.account, who) === true) {
      this.#seen.set(site.account, this.#p.clock.elapsed());
      return;
    }
    this.#p.store().tx((t) => {
      connections.reportFailure(t, site.account, 'expired', ...(who === null ? [] : [who.shown]));
    });
    throw new XinuError(
      'needs_sign_in',
      who === null ? `nobody is signed in to ${site.label}` : `somebody else is signed in to ${site.label}`,
    );
  }
  async whoIn(site: Site, page: PageView, { moves = true } = {}): Promise<SiteIdentity | null> {
    if (site.identity === null) return null;
    try {
      if (moves) await page.open(site.identity.url);
    } catch (e) {
      // It leads to another site when nobody is signed in.
      if (e instanceof XinuError && e.code === 'policy_blocked') return null;
      throw e;
    }
    const shown = (await page.asksForPassword()) ? null : await page.one(site.identity.selector);
    if (shown === null) {
      const { challenge } = await page.snapshot();
      if (challenge?.kind === 'wall' && !challenge.solved)
        throw new XinuError('challenge', `${site.label} asks for a person`, { wall: true });
      return null;
    }
    const principal = shown.normalize('NFKC').toLowerCase().slice(0, 200);
    return principal === '' ? null : { service: site.origin, principal, shown: shown.slice(0, 200) };
  }

  /**
   * After a sign-in: a look, and nothing is written. `moves: false`: a run asks, and the owner may still be at it, so the page
   * stays where it is. Null: it is not the person whom the connection belongs to, or nobody.
   */
  async see(site: Site, page: PageView, { moves = true } = {}): Promise<Seen | null> {
    const connections = this.#connections();
    // Without a move it is only seen where it stands already. Where the site shows no name nobody but the owner can say it,
    // and a name beside a field for a code is a sign-in that is not over.
    if (!moves && (page.url !== site.identity?.url || (await page.asksToSignIn()) === 'form')) return null;
    const who = await this.whoIn(site, page, { moves });
    // Where the site shows no name, the owner has confirmed the account with "Done", unless the page still asks.
    if (site.identity === null ? await isAsking(site, page) : who === null) return null;
    if (who !== null && connections.owns(site.account, who) === false) return null;
    return { account: site.account, binding: site.binding, who };
  }
  /** Notes what was seen, in the transaction that ends the sign-in. Null: the account is another one since. */
  claim(t: Tx, { account, binding: from, who, isSame }: Seen): Claimed | null {
    const to = this.#connections().signedIn(t, account, who, from, isSame === true);
    if (to === null) return null;
    openOf(t).afterCommit.push(() => {
      this.#seen.set(account, this.#p.clock.elapsed());
      this.#asks.delete(account);
    });
    return { from, to };
  }
  /** Throws while the sites are not in this build. */
  requireOpen(): void {
    this.#connections();
  }
  #connections(): SiteConnections {
    const c = this.#p.connections();
    if (c === null)
      throw new XinuError('unsupported', 'signed-in sites are not in this build yet', { notYet: 'sites' });
    return c;
  }
}

const WHY_NOT = {
  ask: 'the owner has not said yet whether a run that begins by itself may use their login there; what is public opens without `account`',
  cli_cap:
    'a command line had a word in this chat, so the owner’s login is not used in it: they can ask in a new chat, or put this bot on the list of the site in Settings',
  device_cap:
    'a device that the owner has not called theirs yet had a word in this chat, so their login is not used in it: they answer the question about that device under “Needs you”, or ask in a new chat',
  no: 'this bot may not use the login there yet: the owner puts it on the list of the site in Settings. What is public there opens without `account`',
} as const;

/**
 * The page that the owner left still wants somebody to sign in, and so does the site when it is opened anew. A page of
 * another site, where they may have signed in for this one, says nothing about it.
 */
async function isAsking(site: Site, page: PageView): Promise<boolean> {
  if (await looksSignedIn(site, page)) return false;
  await page.open(site.signInUrl);
  return (await page.asksToSignIn()) !== null;
}

const looksSignedIn = async (site: Site, page: PageView): Promise<boolean> =>
  site.origins.has(page.origin) && (await page.asksToSignIn()) === null;

/** The owner's own list of who may use a connection. One whose signature no longer holds lets nobody. Null: none. */
export function listOf(r: Reader, account: string): string[] | null {
  const list = findItem(r, 'thing_setting', listKey(account));
  if (list === null) return null;
  return list.trust === 'in_force' && Array.isArray(list.value) ? list.value.map(text) : [];
}
/** The bots to which the owner named this site. */
export function namedTo(r: Reader, account: string): string[] {
  const row = r.prepare('SELECT config FROM accounts WHERE id = ?').get([account]);
  const { namedTo: bots } = record(JSON.parse(text(row?.['config']) || '{}'));
  return Array.isArray(bots) ? bots.map(text) : [];
}
/**
 * By the owner's signature, read anew each time. While there is no such list, the bot to which they named the site may
 * use it, in what their own message began: they signed in there for that (R-498, R-531). `ask`: it is that bot, in an
 * automation, for which only a signed list is enough.
 */
function mayUse(r: Reader, account: string, runId: string): 'yes' | 'no' | 'ask' | Doubt {
  const run = readRun(r, runId);
  const { bot, rootId } = run;
  const list = listOf(r, account);
  if (list !== null) return list.includes(bot) ? 'yes' : 'no';
  if (!namedTo(r, account).includes(bot)) return 'no';
  const root = readRun(r, rootId);
  if (root.automation !== undefined) return 'ask';
  if (!isBegunByOwner(r, root)) return 'no';
  return doubtOf(r, run) ?? 'yes';
}

function siteOf(row: Record<string, unknown>): Site {
  const config = record(JSON.parse(text(row['config']) || '{}'));
  const origin = originOf(text(row['origin_url'])) ?? '';
  const more = Array.isArray(config['origins']) ? config['origins'].map((o) => originOf(text(o))) : [];
  const { url, selector } = record(config['identity']);
  const searchUrl = text(config['searchUrl']) || null;
  const { inForce } = record(config['connection']);
  const isSignedIn = row['state'] === 'ok';
  const isX = /^https:\/\/(?:www\.)?(?:x|twitter)\.com$/.test(origin);
  return {
    ...{ account: text(row['id']), binding: Number(row['binding']), space: text(row['space']) },
    ...{ label: text(row['label']), origin },
    origins: new Set([origin, ...more].filter((o) => o !== null && o !== '') as string[]),
    signInUrl: text(config['signInUrl']) || `${origin}/`,
    identity: text(url) === '' || text(selector) === '' ? null : { url: text(url), selector: text(selector) },
    searchUrl,
    searches: isX ? 'x' : config['searches'] === 'web' ? 'web' : null,
    isSignedIn,
    hadSomebody: isSignedIn || (typeof inForce === 'number' && inForce > 0),
  };
}
