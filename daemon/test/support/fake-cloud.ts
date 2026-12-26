import type { JsonObject } from '@xinu/proto';
import type { FakeAuth, Person } from './fake-auth/server.ts';
import type { Answer, Asked, FixtureWeb } from './fixture-web.ts';

/** Who else may open a file. */
export interface Other {
  role: 'reader' | 'writer';
  /** `link`: anybody who knows the address. */
  kind: 'user' | 'group' | 'link';
  email?: string;
}
export interface Stored {
  id: string;
  name: string;
  type: string;
  body: Uint8Array;
  /** What its text says, for the search. */
  text: string;
  rev: number;
  made: string;
  changed: string;
  owner: { name: string; email: string };
  others: Other[];
  /** The one of others who shared it with this person. */
  by?: { name: string; email: string };
  /** The id of the shared drive in which it is. */
  drive?: string;
  trashed?: boolean;
  /** Said in the place of the length of the body. */
  size?: number;
}

const json = (body: JsonObject, status = 200): Answer => ({
  ...{ status, type: 'application/json', body: JSON.stringify(body) },
});
const time = (text: string): number => Date.parse(text);

/** The files of one person, as both services show them. */
abstract class FakeCloud {
  readonly files: Stored[] = [];
  readonly person: Person;
  protected readonly auth: FakeAuth;
  /** An answer in the place of the usual one, for a test. Null: the usual one. */
  instead: (path: string, r: Asked) => Answer | null | Promise<Answer | null> = () => null;
  /** Called before the bytes of a file go out. */
  beforeBytes: (f: Stored) => void | Promise<void> = () => undefined;

  constructor(auth: FakeAuth, person: Person) {
    [this.auth, this.person] = [auth, person];
  }

  add(f: Partial<Stored> & { id: string; name: string }): Stored {
    const file: Stored = {
      ...{ type: 'application/pdf', body: Buffer.from(`the bytes of ${f.id}`), text: '', rev: 1, others: [] },
      ...{ made: '2026-01-02T03:04:05Z', changed: '2026-02-03T04:05:06Z' },
      owner: { name: 'Sam Example', email: this.person.email },
      ...f,
    };
    this.files.push(file);
    return file;
  }
  /** Somebody writes to it. */
  change(f: Stored, body = 'other bytes'): void {
    [f.body, f.rev] = [Buffer.from(body), f.rev + 1];
  }
  remove(f: Stored): void {
    this.files.splice(this.files.indexOf(f), 1);
  }

  protected async answer(path: string, r: Asked, scope: string, usual: () => Promise<Answer> | Answer) {
    const own = await this.instead(path, r);
    if (own !== null) return own;
    if (r.method !== 'GET') return json({ error: { code: 405, message: 'nothing is written here' } }, 405);
    const grant = this.auth.grantOf(r);
    if (grant === null) return json({ error: { code: 401, message: 'Invalid Credentials' } }, 401);
    if (!grant.scopes.includes(scope)) return this.lacks();
    return grant.person.id === this.person.id ? usual() : json({ error: { code: 404 } }, 404);
  }
  protected abstract lacks(): Answer;
}

/** The answer of Google to what it does not allow. */
export const googleNo = (reason: string, status = 403): Answer =>
  json(
    { error: { code: status, message: reason, errors: [{ domain: 'global', reason, message: reason }] } },
    status,
  );

const PDF = 'application/pdf';
/** Drive, version 3, as its reference describes it: it reads the query, and gives only the fields that were asked for. */
export class FakeGoogleDrive extends FakeCloud {
  /** The largest page that Google prints of a document. */
  mostPrinted = 10 * 1024 * 1024;

  constructor(web: FixtureWeb, auth: FakeAuth, person: Person) {
    super(auth, person);
    web.set('www.googleapis.com/*', (_, r) => {
      const url = new URL(`https://${r.host}${r.path}`);
      const path = url.pathname.replace('/drive/v3/files', '');
      const scope = 'https://www.googleapis.com/auth/drive.readonly';
      return this.answer(path, r, scope, () =>
        path === '' ? this.#list(url.searchParams) : this.#one(path.slice(1), url.searchParams),
      );
    });
  }

  protected lacks(): Answer {
    return googleNo('insufficientPermissions');
  }

  #list(q: URLSearchParams): Answer {
    const query = q.get('q') ?? '';
    // Drive sorts what a search in the texts finds by itself.
    if (query.includes('fullText') && q.has('orderBy')) return googleNo('badRequest', 400);
    let fits: (f: Stored) => boolean;
    try {
      fits = readQuery(query);
    } catch {
      return googleNo('invalid', 400);
    }
    const all = this.files
      .filter((f) => (f.drive === undefined || q.get('includeItemsFromAllDrives') === 'true') && fits(f))
      .sort((a, b) => time(b.changed) - time(a.changed));
    const most = Number(q.get('pageSize') ?? 100);
    const fields = q.get('fields') ?? '';
    const more = all.length > most && fields.includes('nextPageToken') ? { nextPageToken: 'more' } : {};
    return json({ ...more, files: all.slice(0, most).map((f) => this.#facts(f, fields)) });
  }

  async #one(path: string, q: URLSearchParams): Promise<Answer> {
    const [id, what] = path.split('/');
    const f = this.files.find((x) => x.id === id);
    if (f === undefined || (f.drive !== undefined && q.get('supportsAllDrives') !== 'true'))
      return googleNo('notFound', 404);
    if (what === 'export') {
      if (!/apps\.(?:document|presentation|drawing|spreadsheet)$/.test(f.type) || q.get('mimeType') !== PDF)
        return googleNo('badRequest', 400);
      if (f.body.length > this.mostPrinted) return googleNo('exportSizeLimitExceeded');
      await this.beforeBytes(f);
      return { type: PDF, body: f.body };
    }
    if (q.get('alt') !== 'media') return json(this.#facts(f, q.get('fields') ?? 'id,name,mimeType'));
    if (f.type.startsWith('application/vnd.google-apps.')) return googleNo('fileNotDownloadable');
    await this.beforeBytes(f);
    return this.files.includes(f) ? { type: f.type, body: f.body } : googleNo('notFound', 404);
  }

  #facts(f: Stored, fields: string): JsonObject {
    const isMine = f.owner.email === this.person.email && f.drive === undefined;
    const isNative = f.type.startsWith('application/vnd.google-apps.');
    const person = ({ name, email }: { name: string; email: string }): JsonObject => ({
      ...{ displayName: name, emailAddress: email },
    });
    const permissions: JsonObject[] = [
      { type: 'user', role: 'owner' },
      ...f.others.map(({ role, kind }) => ({ role, type: kind === 'link' ? 'anyone' : kind })),
    ];
    const all: JsonObject = {
      ...{ id: f.id, name: f.name, mimeType: f.type, version: String(f.rev + 40) },
      ...(isNative ? {} : { size: String(f.size ?? f.body.length), headRevisionId: `revision-${f.rev}` }),
      ...{ createdTime: f.made, modifiedTime: f.changed, trashed: f.trashed ?? false },
      ...(f.drive === undefined
        ? { ownedByMe: isMine, shared: f.others.length > 0 || !isMine, owners: [person(f.owner)] }
        : { driveId: f.drive }),
      ...(f.by === undefined ? {} : { sharingUser: person(f.by) }),
      // Only who may share a file reads the list, and never that of a shared drive.
      ...(isMine ? { permissions } : {}),
    };
    return Object.fromEntries(
      Object.entries(all).filter(([k]) => new RegExp(String.raw`(^|[,(])${k}([,()]|$)`).test(fields)),
    );
  }
}

/** Reads a query of Drive by its grammar, and throws for one that is broken. */
export function readQuery(query: string): (f: Stored) => boolean {
  const tokens = [...query.matchAll(/\s*(?:'((?:[^'\\]|\\.)*)'|([()])|([^\s()']+))/gy)];
  if (tokens.map((m) => m[0]).join('').length !== query.trimEnd().length) throw new Error('no query');
  let at = 0;
  const word = (): string => tokens[at]?.[2] ?? tokens[at]?.[3] ?? '';
  const take = (what?: string): string => {
    const w = word();
    if (w === '' || (what !== undefined && w !== what)) throw new Error(`${what ?? 'a word'} is missing`);
    at += 1;
    return w;
  };
  const text = (): string => {
    const t = tokens[at]?.[1];
    if (t === undefined) throw new Error('a text is missing');
    at += 1;
    return t.replaceAll(/\\(.)/g, '$1');
  };
  type Test = (f: Stored) => boolean;
  const term = (): Test => {
    if (word() === '(') {
      take();
      const inner = all();
      take(')');
      return inner;
    }
    if (tokens[at]?.[1] !== undefined) {
      const who = text();
      take('in');
      const list = take();
      if (list === 'owners') return (f) => f.owner.email === who;
      if (list !== 'writers') throw new Error(`no such list: ${list}`);
      return (f) => f.others.some((o) => o.role === 'writer' && o.email === who);
    }
    const [field, op] = [take(), take()];
    if (field === 'trashed') {
      const is = take() === 'true';
      return (f) => (f.trashed ?? false) === is;
    }
    const v = text();
    if (field === 'fullText' && op === 'contains')
      return (f) => `${f.name} ${f.text}`.toLowerCase().includes(v.toLowerCase());
    if (field === 'mimeType' && op === '=') return (f) => f.type === v;
    if (field === 'mimeType' && op === '!=') return (f) => f.type !== v;
    if (field === 'mimeType' && op === 'contains') return (f) => f.type.startsWith(v);
    if (field === 'modifiedTime' && op === '>=') return (f) => time(f.changed) >= time(v);
    if (field === 'modifiedTime' && op === '<=') return (f) => time(f.changed) <= time(v);
    throw new Error(`no such question: ${field} ${op}`);
  };
  const all = (): Test => {
    let left = term();
    while (word() === 'and' || word() === 'or') {
      const isAnd = take() === 'and';
      const [before, right] = [left, term()];
      left = isAnd ? (f) => before(f) && right(f) : (f) => before(f) || right(f);
    }
    return left;
  };
  const test = all();
  if (at !== tokens.length) throw new Error('there is more behind the query');
  return test;
}

/** OneDrive by Microsoft Graph: bytes are handed out at another host, at an address that is the permission itself. */
export class FakeOneDrive extends FakeCloud {
  /** Where `/content` leads. */
  handsOutAt = 'https://files.1drv.com/y4m';

  constructor(web: FixtureWeb, auth: FakeAuth, person: Person) {
    super(auth, person);
    web.set('graph.microsoft.com/*', (_, r) => {
      const url = new URL(`https://${r.host}${r.path}`);
      const path = decodeURIComponent(url.pathname).replace('/v1.0/me/drive', '');
      return this.answer(path, r, 'Files.Read', () => this.#at(path, url.searchParams));
    });
    for (const host of ['files.1drv.com', 'files.sharepoint.com'])
      web.set(`${host}/*`, async (_, r) => {
        // It takes the address alone, and refuses whoever shows a token.
        if (r.headers.authorization !== undefined) return { status: 401 };
        const f = this.files.find((x) => r.path.endsWith(`/${encodeURIComponent(x.id)}`));
        if (f === undefined) return { status: 404 };
        await this.beforeBytes(f);
        return this.files.includes(f) ? { type: f.type, body: f.body } : { status: 404 };
      });
  }

  protected lacks(): Answer {
    return json({ error: { code: 'accessDenied', message: 'Access denied' } }, 403);
  }

  #at(path: string, q: URLSearchParams): Answer {
    const no = json({ error: { code: 'itemNotFound', message: 'Item not found' } }, 404);
    const some = (all: Stored[]): Answer => {
      const most = Number(q.get('$top') ?? 200);
      const more = all.length > most ? { '@odata.nextLink': 'https://graph.microsoft.com/v1.0/more' } : {};
      return json({ ...more, value: all.slice(0, most).map((f) => this.#facts(f, q)) });
    };
    const newest = [...this.files].sort((a, b) => time(b.changed) - time(a.changed));
    if (path === '/root/children') return some(newest);
    const words = /^\/root\/search\(q='((?:[^']|'')*)'\)$/.exec(path)?.[1];
    if (words !== undefined) {
      const wanted = words.replaceAll("''", "'").toLowerCase().split(' ');
      return some(newest.filter((f) => wanted.every((w) => `${f.name} ${f.text}`.toLowerCase().includes(w))));
    }
    const [, items, id, what] = path.split('/');
    const f = this.files.find((x) => x.id === id);
    if (items !== 'items' || f === undefined) return no;
    if (what === undefined) return json(this.#facts(f, q));
    if (what === 'permissions') return json({ value: this.#permissions(f) });
    if (what !== 'content') return no;
    return { status: 302, headers: { location: `${this.handsOutAt}/${encodeURIComponent(f.id)}` } };
  }

  #facts(f: Stored, q: URLSearchParams): JsonObject {
    const person = ({ name, email }: { name: string; email: string }): JsonObject => ({
      user: { displayName: name, email },
    });
    const all: JsonObject = {
      ...{ id: f.id, name: f.name, size: f.size ?? f.body.length },
      ...(f.type === 'folder' ? { folder: { childCount: 1 } } : { file: { mimeType: f.type } }),
      ...{ cTag: `content-${f.rev}`, eTag: `anything-${f.rev}`, createdBy: person(f.owner) },
      ...{ createdDateTime: f.made, lastModifiedDateTime: f.changed },
      ...(f.others.length === 0
        ? {}
        : { shared: { owner: person(f.owner), ...(f.by === undefined ? {} : { sharedBy: person(f.by) }) } }),
    };
    const asked = q.get('$select')?.split(',');
    return Object.fromEntries(Object.entries(all).filter(([k]) => asked?.includes(k) !== false));
  }

  #permissions(f: Stored): JsonObject[] {
    return [
      { id: '1', roles: ['owner'], grantedToV2: { user: { id: 'u1', displayName: f.owner.name } } },
      ...f.others.map(({ role, kind }, i): JsonObject => {
        const roles = [role === 'reader' ? 'read' : 'write'];
        if (kind === 'link') return { id: `l${i}`, roles, link: { scope: 'anonymous', type: 'view' } };
        return { id: `p${i}`, roles, grantedToV2: { [kind]: { id: `x${i}`, displayName: 'Somebody' } } };
      }),
    ];
  }
}
