import type { Answer, Asked, FixtureWeb } from './fixture-web.ts';

// A server of CalDAV and CardDAV as RFC 4791 and RFC 6352 describe it, laid out as iCloud is: one address that everybody
// knows, and another host on which the things of one person lie. It keeps files as they come and reads nothing in them.

export interface Kept {
  body: string;
  version: number;
  /**
   * The server names it and says nothing of what is in it, or says that it lies with somebody else, or says nothing of it
   * when it is asked for, or has no mark for it.
   */
  odd?: 'empty' | 'elsewhere' | 'hollow' | 'silent' | 'unmarked';
}
export interface Collection {
  name: string;
  kind: 'calendar' | 'addressbook' | 'tasks';
  files: Map<string, Kept>;
  version: number;
  /** Without a mark of its own it says nowhere that something in it was changed. */
  hasStamp: boolean;
  /** Who else sees it. Undefined: the server does not say. */
  sharedWith?: string[];
  /** Whose it is, when it is not this person's own. */
  owner?: string;
  /** The server says nothing of whose it is. */
  hidesOwner?: true;
  readOnly?: true;
  /** Where its whole days begin, as it says itself. */
  zone?: string;
  isPublic?: true;
  /** It says who else sees it under a second name too, and nobody there. */
  saysTwice?: true;
}
export interface DavAsked {
  host: string;
  method: string;
  path: string;
  body: string;
  /** Whether the password came with it, whatever it was. */
  signed: boolean;
  status: number;
}
const HOME = '/77/calendars/';
const BOOKS = '/77/carddavhome/';
const PRINCIPAL = '/77/principal/';

const xml = (inner: string): Answer => ({
  ...{ status: 207, type: 'application/xml; charset=utf-8' },
  body: `<?xml version="1.0" encoding="UTF-8"?><multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:A="urn:ietf:params:xml:ns:carddav" xmlns:CS="http://calendarserver.org/ns/">${inner}</multistatus>`,
});
const safe = (s: string): string => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
/** What it has of the properties, and in a second part that it has no others. */
const response = (href: string, props: string): string =>
  `<response><href>${safe(href)}</href><propstat><prop>${props}</prop><status>HTTP/1.1 200 OK</status></propstat><propstat><prop><unknown/></prop><status>HTTP/1.1 404 Not Found</status></propstat></response>`;
const gone = (href: string): string =>
  `<response><href>${safe(href)}</href><status>HTTP/1.1 404 Not Found</status></response>`;

export class FakeDav {
  readonly asked: DavAsked[] = [];
  readonly collections = new Map<string, Collection>();
  user = '';
  password = '';
  /** By which the server knows the owner. */
  addresses: string[] = [];
  /** Said in the place of an answer, each once, to the questions of this method. Nothing is done then. */
  readonly refusals: { method: string; answer: Answer; when?: RegExp }[] = [];
  /** The next change is made, and its answer is lost on the way. */
  losesNext = false;
  /** The next change is taken and its line is cut before anything of it is done. `release` does it, however late. */
  holdsNext = false;
  release: () => void = () => undefined;
  /** It names the mark of what was written. Many do not, and must not where they put something of their own into it. */
  saysMark = false;
  /** It looks for an entry by its number. */
  knowsNumbers = true;
  /** Waited for before each answer, and after what was asked for has been done. */
  before: (one: DavAsked) => Promise<void> = () => Promise.resolve();
  after: (one: DavAsked) => Promise<void> = () => Promise.resolve();
  /** Said to the look that comes right after the next change, which is made. */
  afterWrite: Answer | null = null;
  /** What the server works out itself, by the name of the entry: whole files with every one of a series in them. */
  readonly expanded = new Map<string, string>();
  readonly #front: Readonly<Record<'caldav' | 'carddav', string>>;
  readonly #back: string;

  constructor(web: FixtureWeb, o: { front?: { caldav: string; carddav: string }; back?: string } = {}) {
    this.#front = o.front ?? { caldav: 'caldav.icloud.com', carddav: 'contacts.icloud.com' };
    this.#back = o.back ?? 'p07-dav.icloud.com';
    const there = web.net.names.get('www.example.com');
    const [address] = Array.isArray(there) ? there : [];
    for (const host of new Set([...Object.values(this.#front), this.#back])) {
      if (address !== undefined) web.net.names.set(host, [address]);
      web.set(`${host}/*`, (_, r) => this.#answer(r));
    }
  }

  calendar(name: string, more: Partial<Collection> = {}): Collection {
    return this.#collection(`${HOME}${name.toLowerCase()}/`, { name, kind: 'calendar', ...more });
  }
  book(name = 'card', more: Partial<Collection> = {}): Collection {
    return this.#collection(`${BOOKS}${name}/`, { name, kind: 'addressbook', ...more });
  }
  #collection(path: string, c: Pick<Collection, 'name' | 'kind'> & Partial<Collection>): Collection {
    const made: Collection = { files: new Map(), version: 1, hasStamp: true, ...c };
    this.collections.set(path, made);
    return made;
  }
  /** An event that is there already, by its lines. */
  put(c: Collection, name: string, ...events: string[][]): void {
    this.keep(
      c,
      name,
      [
        ...['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Another program//EN'],
        ...events.flatMap((lines) => ['BEGIN:VEVENT', `UID:${name}`, ...lines, 'END:VEVENT']),
        ...['END:VCALENDAR', ''],
      ].join('\r\n'),
    );
  }
  keep(c: Collection, name: string, body: string): void {
    c.version += 1;
    c.files.set(name, { body, version: c.version });
  }
  card(c: Collection, name: string, ...lines: string[]): void {
    this.keep(c, name, ['BEGIN:VCARD', 'VERSION:3.0', ...lines, 'END:VCARD', ''].join('\r\n'));
  }
  refuse(method: string, answer: Answer, times = 1, when?: RegExp): void {
    for (let n = 0; n < times; n += 1)
      this.refusals.push({ method, answer, ...(when === undefined ? {} : { when }) });
  }
  /** Everything that could have changed something there, whether it did or not. */
  writes(): DavAsked[] {
    return this.asked.filter((a) => !['PROPFIND', 'REPORT', 'GET', 'OPTIONS'].includes(a.method));
  }

  async #answer(r: Asked): Promise<Answer> {
    const given = r.headers.authorization;
    const right = `Basic ${Buffer.from(`${this.user}:${this.password}`).toString('base64')}`;
    const path = decodeURIComponent(r.path);
    const one: DavAsked = {
      ...{ host: r.host, method: r.method, path, body: r.body, status: 0 },
      signed: given !== undefined,
    };
    this.asked.push(one);
    await this.before(one);
    const isWrite = r.method === 'PUT' || r.method === 'DELETE';
    if (this.holdsNext && isWrite) {
      this.holdsNext = false;
      this.release = () => void this.#said(r, path);
      return { status: 200, body: ' '.repeat(200), stall: 'cut' };
    }
    const answer = ((): Answer => {
      if (/^\/\.well-known\//.test(path)) return { status: 301, headers: { location: '/' }, body: '' };
      if (given !== right)
        return { status: 401, headers: { 'www-authenticate': 'Basic realm="Calendars"' }, body: '' };
      const at = this.refusals.findIndex((x) => x.method === r.method && (x.when?.test(path) ?? true));
      if (at >= 0) return this.refusals.splice(at, 1)[0]?.answer ?? {};
      return this.#said(r, path);
    })();
    one.status = answer.status ?? 200;
    await this.after(one);
    if (this.losesNext && isWrite && one.status < 300) {
      this.losesNext = false;
      return { status: 200, body: ' '.repeat(200), stall: 'cut' };
    }
    if (this.afterWrite !== null && isWrite && one.status < 300) {
      this.refuse('REPORT', this.afterWrite);
      this.afterWrite = null;
    }
    return answer;
  }

  #said(r: Asked, path: string): Answer {
    if (path === '/' && r.method === 'PROPFIND') {
      const back = `https://${this.#back}:443${PRINCIPAL}`;
      return xml(response('/', `<current-user-principal><href>${back}</href></current-user-principal>`));
    }
    if (r.host !== this.#back) return { status: 404, body: '' };
    const depth = r.headers['depth'];
    if (r.method === 'PROPFIND') {
      if (path === PRINCIPAL) return xml(response(PRINCIPAL, this.#principal()));
      if (path === `${HOME}inbox/`) {
        const first = [...this.collections].find(([, c]) => c.kind === 'calendar')?.[0] ?? '';
        return xml(
          response(
            path,
            `<C:schedule-default-calendar-URL><href>${first}</href></C:schedule-default-calendar-URL>`,
          ),
        );
      }
      if (path === HOME || path === BOOKS) {
        const all = [...this.collections].filter(([p]) => p.startsWith(path));
        const top = response(path, '<resourcetype><collection/></resourcetype>');
        return xml(top + (depth === '1' ? all.map(([p, c]) => response(p, this.#about(c))).join('') : ''));
      }
    }
    const c = this.collections.get(path);
    if (c !== undefined && r.method === 'PROPFIND') {
      const files = [...c.files].map(([name, f]) =>
        response(
          `${path}${encodeURIComponent(name)}`,
          `${f.odd === 'unmarked' ? '' : `<getetag>"v${f.version}"</getetag>`}<resourcetype/>`,
        ),
      );
      return xml(response(path, this.#about(c)) + (depth === '1' ? files.join('') : ''));
    }
    if (c !== undefined && r.method === 'REPORT') return this.#report(c, path, r.body);
    const slash = path.lastIndexOf('/') + 1;
    const [holder, name] = [this.collections.get(path.slice(0, slash)), path.slice(slash)];
    if (holder === undefined || name === '') return { status: 404, body: '' };
    return this.#change(holder, name, r);
  }
  #principal(): string {
    const all = this.addresses.map((a) => `<href>mailto:${a}</href>`).join('');
    return [
      `<C:calendar-home-set><href>${HOME}</href></C:calendar-home-set>`,
      `<A:addressbook-home-set><href>${BOOKS}</href></A:addressbook-home-set>`,
      `<C:calendar-user-address-set>${all}<href>${PRINCIPAL}</href></C:calendar-user-address-set>`,
      `<C:schedule-inbox-URL><href>${HOME}inbox/</href></C:schedule-inbox-URL>`,
    ].join('');
  }
  #about(c: Collection): string {
    const kinds = { calendar: '<C:calendar/>', tasks: '<C:calendar/>', addressbook: '<A:addressbook/>' };
    const may = c.readOnly === true ? ['read'] : ['read', 'write', 'write-content', 'bind', 'unbind'];
    const users = (c.sharedWith ?? []).map(
      (a) => `<CS:user><href>mailto:${a}</href><CS:invite-accepted/></CS:user>`,
    );
    const by = c.owner === undefined ? '' : `<CS:organizer><href>mailto:${c.owner}</href></CS:organizer>`;
    return [
      `<resourcetype><collection/>${kinds[c.kind]}${c.owner === undefined ? '' : '<CS:shared/>'}</resourcetype>`,
      `<displayname>${safe(c.name)}</displayname>`,
      c.hidesOwner === true
        ? ''
        : `<owner><href>${c.owner === undefined ? PRINCIPAL : '/88/principal/'}</href></owner>`,
      `<current-user-privilege-set>${may.map((p) => `<privilege><${p}/></privilege>`).join('')}</current-user-privilege-set>`,
      ...(c.kind === 'addressbook'
        ? []
        : [
            `<C:supported-calendar-component-set><C:comp name="${c.kind === 'tasks' ? 'VTODO' : 'VEVENT'}"/></C:supported-calendar-component-set>`,
          ]),
      ...(c.zone === undefined
        ? []
        : [
            `<C:calendar-timezone>${['BEGIN:VCALENDAR', 'BEGIN:VTIMEZONE', `TZID:${c.zone}`, 'END:VTIMEZONE', 'END:VCALENDAR'].join('\n')}</C:calendar-timezone>`,
          ]),
      ...(c.hasStamp ? [`<CS:getctag>tag-${c.version}</CS:getctag>`] : []),
      ...(c.sharedWith === undefined && c.owner === undefined
        ? []
        : [`<CS:invite>${by}${users.join('')}</CS:invite>`]),
      ...(c.saysTwice === true ? ['<O:invite xmlns:O="http://owncloud.org/ns"/>'] : []),
      ...(c.isPublic === true
        ? ['<CS:publish-url><href>https://p07-dav.icloud.com/public/1</href></CS:publish-url>']
        : []),
    ].join('');
  }
  #report(c: Collection, path: string, body: string): Answer {
    const data = (name: string, f: Kept): string => {
      const field = c.kind === 'addressbook' ? 'A:address-data' : 'C:calendar-data';
      if (f.odd === 'silent') return '';
      if (f.odd === 'empty') return response(`${path}${encodeURIComponent(name)}`, '');
      if (f.odd === 'elsewhere') return response(`https://elsewhere.example/${name}`, '');
      const full = /<c:expand /.test(body) ? (this.expanded.get(name) ?? f.body) : f.body;
      // Something stands there, and it is no entry.
      const text = f.odd === 'hollow' ? 'X-NOTHING:here' : full;
      return response(
        `${path}${encodeURIComponent(name)}`,
        `<getetag>"v${f.version}"</getetag><${field}>${safe(text)}</${field}>`,
      );
    };
    // A server may give more than was asked for, and which of them lie in the time is for whoever asks.
    const [, uid] = /<c:prop-filter name="UID"><c:text-match[^>]*>([^<]*)</.exec(body) ?? [];
    if (uid !== undefined)
      return this.knowsNumbers
        ? xml(
            [...c.files]
              .filter(([, f]) => f.body.includes(`\r\nUID:${uid}\r\n`))
              .map(([name, f]) => data(name, f))
              .join(''),
          )
        : { status: 403, body: '' };
    if (/calendar-query/.test(body))
      return /<c:time-range start="\d{8}T\d{6}Z" end="\d{8}T\d{6}Z"\/>/.test(body)
        ? xml([...c.files].map(([name, f]) => data(name, f)).join(''))
        : { status: 400, body: '' };
    if (!/multiget/.test(body)) return { status: 403, body: '' };
    const names = [...body.matchAll(/<d:href>([^<]*)<\/d:href>/g)].map((m) => decodeURIComponent(m[1] ?? ''));
    return xml(
      names
        .map((href) => {
          const name = href.slice(path.length);
          const f = href.startsWith(path) ? c.files.get(name) : undefined;
          return f === undefined ? gone(href) : data(name, f);
        })
        .join(''),
    );
  }
  #change(c: Collection, name: string, r: Asked): Answer {
    const there = c.files.get(name);
    if (c.readOnly === true) return { status: 403, body: '' };
    const { 'if-match': is, 'if-none-match': none } = r.headers;
    if (is !== undefined && is !== `"v${there?.version ?? 0}"`) return { status: 412, body: '' };
    if (none === '*' && there !== undefined) return { status: 412, body: '' };
    if (r.method === 'DELETE') {
      if (there === undefined) return { status: 404, body: '' };
      c.files.delete(name);
      c.version += 1;
      return { status: 204, body: '' };
    }
    if (r.method !== 'PUT') return { status: 405, body: '' };
    this.keep(c, name, r.body);
    return {
      ...{ status: there === undefined ? 201 : 204, body: '' },
      ...(this.saysMark ? { headers: { etag: `"v${c.version}"` } } : {}),
    };
  }
}
