import { ConnectionError } from '../../connections/oauth.ts';
import type { Credentials } from '../../connections/types.ts';
import { EffectNotApplied } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { type Ask, type Got, type Http, retryAfter } from '../../web/http.ts';
import { NOBODY_SAYS, seenBy } from '../calendar/seen.ts';
import { EVERYBODY, type Seen } from '../calendar/types.ts';
import { ProviderRefused } from '../shared/api-reader.ts';
import { ChangedMeanwhile } from '../shared/api-writer.ts';
import { type Entered, type Kind, enteredIn, isSamePlace } from './places.ts';
import { type Said, childIn, childrenIn, hrefsIn, propfind, saidIn } from './xml.ts';

// WebDAV as calendars and address books use it: RFC 4918, with the discovery of RFC 5397 and RFC 6764.

const ANSWER_MS = 60_000;
const MOST_BYTES = 30 * 1024 * 1024;
/** How long to wait before each of the further tries of a read. */
const AGAIN_MS = [1000, 3000, 8000];
const LONGEST_WAIT_MS = 20_000;
const MOST_STEPS = 5;
/** So long the place of somebody's calendars is used again. It holds no secret, and one that moved is looked for anew. */
const HOME_MS = 60 * 60_000;
const MOST_HOMES = 100;
const SENT_ON: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const HOME = { caldav: 'calendar-home-set', carddav: 'addressbook-home-set' } as const;
const PRINCIPAL = {
  caldav: ['c:calendar-home-set', 'c:calendar-user-address-set', 'c:schedule-inbox-URL'],
  carddav: ['a:addressbook-home-set'],
} as const;

/** Where the things of whoever signed in lie. */
export interface Home {
  principal: string;
  homes: string[];
  /** Every mail address by which the server knows them, in small letters. */
  addresses: string[];
  /** Where invitations come in. It knows which calendar is the usual one. */
  inbox: string | null;
}
interface Read {
  method: 'GET' | 'PROPFIND' | 'REPORT';
  url: URL;
  depth?: 0 | 1;
  body?: string;
}
const WORDS = {
  caldav: { service: 'the calendar server', thing: 'event' },
  carddav: { service: 'the address book server', thing: 'person' },
} as const;

/**
 * One server of the owner, by one of the two protocols. The password goes to the site at which the owner has it and to no
 * other, whatever an answer says, and never before that site has asked for one.
 */
export class DavClient {
  readonly kind: Kind;
  readonly #http: Pick<Http, 'ask'>;
  readonly #clock: Clock;
  readonly #homes = new Map<string, { at: number; home: Home }>();

  constructor(o: { http: Pick<Http, 'ask'>; clock: Clock }, kind: Kind) {
    [this.#http, this.#clock, this.kind] = [o.http, o.clock, kind];
  }

  entered(c: Credentials): Entered {
    return enteredIn(c, this.kind);
  }
  /** An address in an answer, as a whole one. */
  at(c: Credentials, href: string, base: string): URL {
    const url = URL.parse(href, base);
    const isTheirs =
      url !== null &&
      [url.protocol === 'https:', url.username === '', url.password === ''].every(Boolean) &&
      isSamePlace(this.entered(c).start, url);
    if (!isTheirs) throw new XinuError('provider_error', `${WORDS[this.kind].service} led to another place`);
    return url;
  }

  // -- Where everything is

  async home(c: Credentials): Promise<Home> {
    const { user, start } = this.entered(c);
    const key = `${start.href} ${user}`;
    const held = this.#homes.get(key);
    if (held !== undefined && this.#clock.now() - held.at < HOME_MS) return held.home;
    const home = await this.#look(c);
    if (this.#homes.size >= MOST_HOMES) this.#homes.clear();
    this.#homes.set(key, { at: this.#clock.now(), home });
    return home;
  }
  /** Looks for it anew the next time. */
  forget(c: Credentials): void {
    const { user, start } = this.entered(c);
    this.#homes.delete(`${start.href} ${user}`);
  }
  async #look(c: Credentials): Promise<Home> {
    const principal = await this.#principal(c);
    const [me] = await this.said(c, {
      ...{ method: 'PROPFIND', url: new URL(principal), depth: 0, body: propfind(PRINCIPAL[this.kind]) },
    });
    const homes = hrefsIn(me?.props.get(HOME[this.kind])).map((h) => this.at(c, h, principal).href);
    // A server may have the one of the two and not the other.
    if (homes.length === 0) throw new ConnectionError('not_supported');
    const [inbox] = hrefsIn(me?.props.get('schedule-inbox-URL'));
    return {
      ...{ principal, homes },
      addresses: hrefsIn(me?.props.get('calendar-user-address-set')).flatMap((h) =>
        /^mailto:./i.test(h) ? [decoded(h.slice(7)).toLowerCase()] : [],
      ),
      inbox: inbox === undefined ? null : this.at(c, inbox, principal).href,
    };
  }
  /** Who the server says that this is. It is asked first without the password, which only a server that wants it gets. */
  async #principal(c: Credentials): Promise<string> {
    const { start, isGuess } = this.entered(c);
    const places = [
      ...(start.pathname === '/' ? [] : [start]),
      new URL(`/.well-known/${this.kind}`, start),
      new URL('/', start),
    ];
    for (const place of places) {
      const met = await this.#ask(
        c,
        {
          ...{ method: 'PROPFIND', url: place, depth: 0 },
          body: propfind([
            'd:current-user-principal',
            `${this.kind === 'caldav' ? 'c' : 'a'}:${HOME[this.kind]}`,
          ]),
        },
        { isLook: true },
      );
      if (met.got.status !== 207) continue;
      const [first] = await saidIn(met.got.body);
      const [href] = hrefsIn(first?.props.get('current-user-principal'));
      if (href !== undefined) return this.at(c, href, met.url.href).href;
      // An older server, whose address is that of the owner's own place already.
      if (first?.props.has(HOME[this.kind]) === true) return met.url.href;
    }
    // There is a site, and it holds no calendars. Where nobody has said which one it is, the owner is asked.
    throw new ConnectionError(isGuess ? 'key_missing' : 'not_supported');
  }

  // -- Reading

  async said(c: Credentials, q: Read): Promise<Said[]> {
    const { got } = await this.#ask(c, q);
    if (got.status !== 207) throw this.#refused(got.status);
    return saidIn(got.body);
  }

  /** Asks, follows where it is sent, and asks again what may be asked again. `isLook`: any "no" but that to the password is an answer. */
  async #ask(c: Credentials, q: Read, o: { isLook?: true } = {}): Promise<{ url: URL; got: Got }> {
    let { url } = q;
    let isKnown = o.isLook !== true;
    for (let steps = 0; ;) {
      const got = await this.#tried(c, { ...q, url }, isKnown);
      const { status } = got;
      if (SENT_ON.has(status)) {
        steps += 1;
        const next = steps > MOST_STEPS ? null : URL.parse(got.headers.location ?? '', url);
        if (next === null) throw new XinuError('provider_error', 'the server sends in a circle');
        // To another site the password does not go. The owner may enter that one.
        if (o.isLook === true && !this.#isTheirs(c, next))
          throw new ConnectionError(this.entered(c).isGuess ? 'key_missing' : 'server_unreachable');
        url = this.at(c, next.href, url.href);
        continue;
      }
      if (status === 401 && isKnown) throw new ConnectionError('key_rejected');
      if (!isKnown && (status === 401 || status === 207)) {
        const ways = got.headers['www-authenticate'] ?? '';
        if (status === 401 && ways !== '' && !/\bbasic\b/i.test(ways))
          throw new ConnectionError('not_supported');
        isKnown = true;
        continue;
      }
      if ((status >= 200 && status < 300) || o.isLook === true) return { url, got };
      throw this.#refused(status);
    }
  }
  #isTheirs(c: Credentials, url: URL): boolean {
    try {
      this.at(c, url.href, url.href);
      return true;
    } catch {
      return false;
    }
  }
  /** A line that broke off, and a server that is busy, are tried again: a read changes nothing. */
  async #tried(c: Credentials, q: Read, isKnown: boolean): Promise<Got> {
    const signal = c.signal ?? new AbortController().signal;
    for (let n = 0; ; n += 1) {
      const wait = AGAIN_MS[n];
      let got: Got;
      try {
        got = await this.#http.ask({
          ...this.#question(c, q.method, q.url, signal, isKnown),
          headers: {
            ...(isKnown ? this.#who(c) : {}),
            ...(q.depth === undefined ? {} : { depth: String(q.depth) }),
            ...(q.body === undefined ? {} : { 'content-type': 'application/xml; charset=utf-8' }),
          },
          ...(q.body === undefined ? {} : { body: q.body }),
        });
      } catch (e) {
        const mayPass = e instanceof XinuError && (e.code === 'timeout' || e.code === 'tool_failed');
        if (!mayPass || signal.aborted) throw e;
        if (wait === undefined) throw new ConnectionError('server_unreachable');
        await this.#pause(wait, signal);
        continue;
      }
      const isBusy = got.status === 429 || (got.status >= 500 && ![501, 505, 507].includes(got.status));
      if (!isBusy) return got;
      const asked = retryAfter(got.headers, this.#clock.now()) ?? 0;
      if (wait === undefined || asked > LONGEST_WAIT_MS) throw this.#refused(got.status);
      await this.#pause(Math.max(wait, asked), signal);
    }
  }

  // -- Changing

  /**
   * Asked for exactly once: what comes of a change without an answer is for a look at the server to say. `is`: only over
   * this version. `none`: only where nothing is. `mark`: that of what was written, or null where the server does not say
   * it: it has then put something of its own into it, or somebody else can have written meanwhile.
   */
  async change(
    c: Credentials,
    method: 'PUT' | 'DELETE',
    url: URL,
    o: { body?: string; type?: string; is?: string; none?: true },
  ): Promise<{ mark: string | null; status: number }> {
    const sent = { any: false };
    let got: Got;
    try {
      got = await this.#http.ask({
        ...this.#question(c, method, url, c.signal ?? new AbortController().signal, true),
        onLine: () => (sent.any = true),
        headers: {
          ...this.#who(c),
          ...(o.type === undefined ? {} : { 'content-type': o.type }),
          ...(o.is === undefined ? {} : { 'if-match': o.is }),
          ...(o.none === undefined ? {} : { 'if-none-match': '*' }),
        },
        ...(o.body === undefined ? {} : { body: o.body }),
      });
    } catch (e) {
      if (!sent.any) throw new EffectNotApplied();
      throw e;
    }
    const { status } = got;
    if (status >= 200 && status < 300) {
      const mark = got.headers['etag'];
      const isMark = typeof mark === 'string' && /^"[^"]*"$/.test(mark.trim());
      return { mark: isMark ? mark.trim() : null, status };
    }
    if (status === 412) throw new ChangedMeanwhile(WORDS[this.kind].thing);
    if (status === 401) throw new ConnectionError('key_rejected');
    // It was sent elsewhere and did nothing here.
    if (SENT_ON.has(status)) throw new EffectNotApplied('the server sent it to another place');
    if (status >= 500 || status === 408)
      throw new XinuError('provider_error', `${WORDS[this.kind].service} broke off`, { status });
    throw this.#refused(status);
  }

  // -- What each of them needs

  #question(
    c: Credentials,
    method: NonNullable<Ask['method']>,
    url: URL,
    signal: AbortSignal,
    isKnown: boolean,
  ): Omit<Ask, 'headers' | 'body'> {
    // Nothing goes out with the password but to the one site, wherever the address came from.
    if (isKnown) this.at(c, url.href, url.href);
    return {
      ...{ url, method, signal, asker: { credentialId: this.kind }, totalMs: ANSWER_MS },
      maxBytes: MOST_BYTES,
    };
  }
  #who(c: Credentials): Record<string, string> {
    const { user, password } = this.entered(c);
    return { authorization: `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}` };
  }
  #refused(status: number): Error {
    const { service, thing } = WORDS[this.kind];
    if (status === 404 || status === 410)
      return new XinuError('not_found', `there is no such ${thing} in this account`);
    return new ProviderRefused({ status, codes: [] }, service);
  }
  #pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const end = (): void => {
        timer.cancel();
        reject(new XinuError('tool_failed', 'it was stopped'));
      };
      const timer = this.#clock.setTimer(ms, () => {
        signal.removeEventListener('abort', end);
        resolve();
      });
      if (signal.aborted) end();
      else signal.addEventListener('abort', end, { once: true });
    });
  }
}

export function decoded(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
/** Whether a collection is of this kind. */
export const isOfKind = (x: Said, kind: string): boolean =>
  childIn(x.props.get('resourcetype'), kind) !== undefined;
export const textOfProp = (x: Said, name: string): string => (x.props.get(name)?.text ?? '').trim();

/** Who beside the owner sees a collection, as far as the server says it (rule 37). */
export function readersOf(x: Said, principal: string, base: string): Seen {
  const owners = [...hrefsIn(x.props.get('owner')), ...hrefsIn(x.props.get('owner-principal'))];
  if (owners.some((o) => !samePlace(o, principal, base))) return NOBODY_SAYS;
  const [access, invite] = [x.props.get('share-access'), x.props.get('invite')];
  const guests = [...childrenIn(invite, 'user'), ...childrenIn(invite, 'sharee')].filter(
    (u) => !['invite-declined', 'invite-deleted'].some((n) => childIn(u, n) !== undefined),
  );
  const names = guests.map(
    (u) => decoded(hrefsIn(u)[0]?.replace(/^mailto:/i, '') ?? '').toLowerCase() || 'somebody',
  );
  // An address at which anybody at all can read it.
  if (hrefsIn(x.props.get('publish-url')).length > 0) names.push(EVERYBODY);
  if (names.length > 0) return seenBy(names);
  const isShared =
    isOfKind(x, 'shared') ||
    isOfKind(x, 'shared-owner') ||
    (access !== undefined && childIn(access, 'not-shared') === undefined && access.children.length > 0);
  // It is shared, and the server does not say with whom.
  return isShared || (access === undefined && invite === undefined) ? NOBODY_SAYS : seenBy([]);
}
/** Two addresses of one thing: servers write them with and without the last stroke, whole or not. */
export function samePlace(a: string, b: string, base: string): boolean {
  const plain = (s: string): string => {
    const url = URL.parse(s, base);
    return url === null ? s : `${url.host}${decoded(url.pathname).replace(/\/+$/, '')}`;
  };
  return plain(a) === plain(b);
}
