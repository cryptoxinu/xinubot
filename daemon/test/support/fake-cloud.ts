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
  /** The id of its folder, where that is not the top of the drive. */
  folder?: string;
  trashed?: boolean;
  /** A document of Google that everybody can read who has the address of its page on the web. */
  isPublished?: boolean;
  /** Its versions after the first one, with who wrote them. An empty address: somebody who was not signed in. */
  versions?: { id: string; at: string; by: string }[];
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
  /** The same after something was written, so that only its answer is another. */
  after: (path: string, r: Asked) => Answer | null = () => null;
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

  /** `scopes`: any of them is enough. `writes`: what answers a request that is no GET. */
  protected async answer(
    path: string,
    r: Asked,
    scopes: readonly string[],
    usual: () => Promise<Answer> | Answer,
    writes?: { scope: string; answer: () => Promise<Answer> | Answer },
  ): Promise<Answer> {
    const own = await this.instead(path, r);
    if (own !== null) return own;
    const isRead = r.method === 'GET';
    if (!isRead && writes === undefined)
      return json({ error: { code: 405, message: 'nothing is written here' } }, 405);
    const grant = this.auth.grantOf(r);
    if (grant === null) return json({ error: { code: 401, message: 'Invalid Credentials' } }, 401);
    const wanted = isRead || writes === undefined ? scopes : [writes.scope];
    if (!wanted.some((s) => grant.scopes.includes(s))) return this.lacks();
    if (grant.person.id !== this.person.id) return json({ error: { code: 404 } }, 404);
    if (isRead || writes === undefined) return usual();
    const said = await writes.answer();
    return this.after(path, r) ?? said;
  }
  /** A file that somebody puts there, under an id that nobody else has. */
  protected put(o: { id: string; name: string; type: string; body: Uint8Array; folder: string }): Stored {
    return this.add({ ...o, made: this.now(), changed: this.now() });
  }
  /** What the clock of the service says. */
  now = (): string => '2026-12-24T12:00:00Z';
  protected abstract lacks(): Answer;
}

/** The answer of Google to what it does not allow. */
export const googleNo = (reason: string, status = 403): Answer =>
  json(
    { error: { code: status, message: reason, errors: [{ domain: 'global', reason, message: reason }] } },
    status,
  );

/** The folder at the top of a drive. */
const TOP = 'the-top-of-the-drive';
const PDF = 'application/pdf';
const FOLDER = 'application/vnd.google-apps.folder';
/** Drive, version 3, as its reference describes it: it reads the query, and gives only the fields that were asked for. */
export class FakeGoogleDrive extends FakeCloud {
  /** The largest page that Google prints of a document. */
  mostPrinted = 10 * 1024 * 1024;

  constructor(web: FixtureWeb, auth: FakeAuth, person: Person) {
    super(auth, person);
    web.set('www.googleapis.com/*', (_, r) => {
      const url = new URL(`https://${r.host}${r.path}`);
      const path = url.pathname.replace('/drive/v3/files', '');
      const usual = (): Promise<Answer> | Answer => {
        const sees = this.#seenBy(r);
        if (path === '/drive/v3/about') {
          const { id, email } = this.person;
          return json({
            user: { displayName: 'Sam', emailAddress: email, permissionId: `permission-${id}` },
          });
        }
        if (path === '') return this.#list(url.searchParams, sees);
        // An id of its own for each file that somebody is about to make.
        if (path === '/generateIds') return json({ ids: [`made-at-google-${++this.#ids}`] });
        return this.#one(path.slice(1), url.searchParams, sees);
      };
      const reads = ['drive.readonly', 'drive.file'].map((s) => `https://www.googleapis.com/auth/${s}`);
      return this.answer(path, r, reads, usual, {
        scope: 'https://www.googleapis.com/auth/drive.file',
        answer: () => (path === '/upload' ? this.#upload(url, r) : googleNo('notFound', 404)),
      });
    });
  }

  /** What the owner has picked for this program. With `drive.file` alone it sees this, and what it has made itself. */
  readonly #picked = new Set<string>();
  #seenBy(r: Asked): (f: Stored) => boolean {
    const scopes = this.auth.grantOf(r)?.scopes ?? [];
    const has = (s: string): boolean => scopes.includes(`https://www.googleapis.com/auth/${s}`);
    if (has('drive.readonly') || !has('drive.file')) return () => true;
    return (f) => this.#picked.has(f.id) || f.id.startsWith('made-at-google-');
  }
  /** The owner in the window of Google. It opens for this one scope alone, and only when it is asked for. */
  pick(url: string, ids: readonly string[]): void {
    const q = new URL(url).searchParams;
    const isAsked = q.get('trigger_onepick') === 'true' && q.get('prompt') === 'consent';
    if (!isAsked || q.get('scope') !== 'https://www.googleapis.com/auth/drive.file')
      throw new Error('Google shows no window to pick files in');
    for (const id of ids) this.#picked.add(id);
  }

  #ids = 0;
  readonly #uploads = new Map<string, { facts: JsonObject; fields: string }>();
  /** Folders into which this app may put nothing: `drive.file` opens only what the app has made itself. */
  readonly closed = new Set<string>();
  /** First the facts, then the bytes to the address that is given for them. */
  #upload(url: URL, r: Asked): Answer {
    const known = this.#uploads.get(url.searchParams.get('upload_id') ?? '');
    if (r.method === 'POST' && url.searchParams.get('uploadType') === 'resumable') {
      const facts = JSON.parse(r.body) as JsonObject;
      const [folder] = (facts['parents'] as string[] | undefined) ?? [];
      if (folder !== undefined && this.closed.has(folder)) return googleNo('insufficientFilePermissions');
      const id = String(this.#uploads.size + 1);
      this.#uploads.set(id, { facts, fields: url.searchParams.get('fields') ?? 'id' });
      const location = `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${id}`;
      return { status: 200, headers: { location }, body: '' };
    }
    if (r.method !== 'PUT' || known === undefined) return googleNo('notFound', 404);
    const { id, name, mimeType, parents } = known.facts as {
      id: string;
      name: string;
      mimeType: string;
      parents?: string[];
    };
    if (this.files.some((f) => f.id === id)) return googleNo('fileIdInUse', 409);
    const file = this.put({ id, name, type: mimeType, body: r.bytes, folder: parents?.[0] ?? TOP });
    return json(this.#facts(file, known.fields));
  }

  protected lacks(): Answer {
    return googleNo('insufficientPermissions');
  }

  #list(q: URLSearchParams, sees: (f: Stored) => boolean): Answer {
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
      .filter(
        (f) => (f.drive === undefined || q.get('includeItemsFromAllDrives') === 'true') && sees(f) && fits(f),
      )
      .sort((a, b) => time(b.changed) - time(a.changed));
    const most = Number(q.get('pageSize') ?? 100);
    const fields = q.get('fields') ?? '';
    const more = all.length > most && fields.includes('nextPageToken') ? { nextPageToken: 'more' } : {};
    return json({ ...more, files: all.slice(0, most).map((f) => this.#facts(f, fields)) });
  }

  async #one(path: string, q: URLSearchParams, sees: (f: Stored) => boolean): Promise<Answer> {
    const [id = '', what] = path.split('/');
    // A folder that no test speaks of is one of Sam alone.
    const isFolder = id === TOP || this.files.some((x) => x.folder === id);
    const f = this.files.find((x) => x.id === id) ?? (isFolder ? this.#folder(id) : undefined);
    if (f === undefined || !sees(f) || (f.drive !== undefined && q.get('supportsAllDrives') !== 'true'))
      return googleNo('notFound', 404);
    if (what === 'revisions') {
      const isDoc = f.type.startsWith('application/vnd.google-apps.') && f.type !== FOLDER;
      if ((!isDoc && f.versions === undefined) || f.owner.email !== this.person.email)
        return googleNo('insufficientFilePermissions');
      const first = { id: '1', published: false };
      const written = (f.versions ?? []).map(({ id, at, by }) => ({
        ...{ id, published: false, modifiedTime: at },
        ...(by === '' ? {} : { lastModifyingUser: { me: by === this.person.email, emailAddress: by } }),
      }));
      return json({ revisions: [first, { id: '2', published: f.isPublished ?? false }, ...written] });
    }
    if (what === 'export') {
      const type = q.get('mimeType') ?? '';
      const isOffice = type.startsWith('application/vnd.openxmlformats-officedocument.');
      if (!/apps\.(?:document|presentation|drawing|spreadsheet)$/.test(f.type) || !(isOffice || type === PDF))
        return googleNo('badRequest', 400);
      if (f.body.length > this.mostPrinted) return googleNo('exportSizeLimitExceeded');
      await this.beforeBytes(f);
      return { type, body: f.body };
    }
    if (q.get('alt') !== 'media') return json(this.#facts(f, q.get('fields') ?? 'id,name,mimeType'));
    if (f.type.startsWith('application/vnd.google-apps.')) return googleNo('fileNotDownloadable');
    await this.beforeBytes(f);
    return this.files.includes(f) ? { type: f.type, body: f.body } : googleNo('notFound', 404);
  }

  #folder(id: string): Stored {
    return {
      ...{ id, name: 'a folder', type: FOLDER, body: Buffer.alloc(0), text: '', rev: 1, others: [] },
      ...{ made: '2026-01-02T03:04:05Z', changed: '2026-01-02T03:04:05Z' },
      owner: { name: 'Sam Example', email: this.person.email },
    };
  }

  #facts(f: Stored, fields: string): JsonObject {
    const isMine = f.owner.email === this.person.email && f.drive === undefined;
    const isNative = f.type.startsWith('application/vnd.google-apps.');
    const person = ({ name, email }: { name: string; email: string }): JsonObject => ({
      ...{ displayName: name, emailAddress: email },
    });
    const permissions: JsonObject[] = [
      { type: 'user', role: 'owner' },
      ...f.others.map(({ role, kind, email }) => ({
        ...{ role, type: kind === 'link' ? 'anyone' : kind },
        ...(email === undefined || !fields.includes('emailAddress') ? {} : { emailAddress: email }),
      })),
    ];
    const all: JsonObject = {
      ...{ id: f.id, name: f.name, mimeType: f.type, version: String(f.rev + 40) },
      ...(isNative ? {} : { size: String(f.size ?? f.body.length), headRevisionId: `revision-${f.rev}` }),
      ...{ createdTime: f.made, modifiedTime: f.changed, trashed: f.trashed ?? false },
      parents: [f.folder ?? TOP],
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
      if (list === 'parents')
        return (f) => [f.folder ?? TOP, ...(f.folder === undefined ? ['root'] : [])].includes(who);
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
    if (field === 'name' && op === '=') return (f) => f.name.toLowerCase() === v.toLowerCase();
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

const OFFICE = 'application/vnd.openxmlformats-officedocument.';
const ROOT = 'the-root';
/** The folder that OneDrive keeps for this app alone. */
export const OWN = 'the-folder-of-the-app';
const OWNER = {
  ...{ id: '1', roles: ['owner'] },
  grantedToV2: { user: { id: 'u1', displayName: 'Sam Example' } },
};
const NO_ITEM = json({ error: { code: 'itemNotFound', message: 'Item not found' } }, 404);
const TAKEN = json({ error: { code: 'nameAlreadyExists', message: 'The name is taken' } }, 409);

/** OneDrive by Microsoft Graph: bytes are handed out at another host, at an address that is the permission itself. */
export class FakeOneDrive extends FakeCloud {
  /** Where `/content` leads. */
  handsOutAt = 'https://files.1drv.com/y4m';
  /** `business`: the drive of an organisation, where Excel for the web can be told what to do. */
  driveType: 'personal' | 'business' = 'personal';
  /** Answers what is asked of the inside of a workbook (`fake-excel.ts`). */
  workbooks: ((f: Stored, path: string, r: Asked) => Answer | Promise<Answer>) | null = null;
  /** What becomes of the bytes of a new file. The drive of an organisation writes marks of its own into them. */
  marks: (f: Stored) => void = () => undefined;
  readonly #uploads = new Map<string, { name: string; folder: string }>();

  constructor(web: FixtureWeb, auth: FakeAuth, person: Person) {
    super(auth, person);
    web.set('graph.microsoft.com/*', (_, r) => {
      const url = new URL(`https://${r.host}${r.path}`);
      const path = decodeURIComponent(url.pathname).replace('/v1.0/me/drive', '');
      return this.answer(
        path,
        r,
        ['Files.Read', 'Files.ReadWrite'],
        () => this.#at(path, url.searchParams, r),
        { scope: 'Files.ReadWrite', answer: () => this.#write(path, r) },
      );
    });
    for (const host of ['files.1drv.com', 'files.sharepoint.com'])
      web.set(`${host}/*`, async (_, r) => {
        // It takes the address alone, and refuses whoever shows a token.
        if (r.headers.authorization !== undefined) return { status: 401 };
        if (r.method === 'PUT') return this.#bytes(r);
        const f = this.files.find((x) => r.path.endsWith(`/${encodeURIComponent(x.id)}`));
        if (f === undefined) return { status: 404 };
        await this.beforeBytes(f);
        return this.files.includes(f) ? { type: f.type, body: f.body } : { status: 404 };
      });
  }

  protected lacks(): Answer {
    return json({ error: { code: 'accessDenied', message: 'Access denied' } }, 403);
  }

  /** A file by the name that it has in a folder: `/items/{folder}:/{name}`. */
  #named(path: string): { folder: string; name: string; rest: string; file: Stored | undefined } | null {
    const m = /^\/(items\/[^:/]+|root|special\/approot):\/([^:]+)(?::\/(\w+))?$/.exec(path);
    if (m === null) return null;
    const [, at = '', name = '', rest = ''] = m;
    const folder = at === 'root' ? ROOT : at === 'special/approot' ? OWN : at.slice('items/'.length);
    const file = this.files.find(
      (f) => (f.folder ?? ROOT) === folder && f.name.toLowerCase() === name.toLowerCase(),
    );
    return { folder, name, rest, file };
  }
  #write(path: string, r: Asked): Answer | Promise<Answer> {
    const inside = /^\/items\/([^/:]+)\/workbook\/(.+)$/.exec(path);
    const f = this.files.find((x) => x.id === inside?.[1]);
    if (path === '/v1.0/$batch' || (f !== undefined && this.driveType === 'business')) {
      const file = f ?? this.#ofBatch(r);
      if (this.workbooks !== null && file !== undefined)
        return this.workbooks(file, inside?.[2] ?? '$batch', r);
    }
    const at = this.#named(path);
    if (at === null) return NO_ITEM;
    if (r.method === 'DELETE' && at.rest === '') {
      if (at.file === undefined) return NO_ITEM;
      this.remove(at.file);
      return { status: 204, body: '' };
    }
    if (r.method !== 'POST' || at.rest !== 'createUploadSession') return NO_ITEM;
    // Without this word it would write over the file that has the name.
    if (!r.body.includes('"@microsoft.graph.conflictBehavior":"fail"'))
      throw new Error('it would replace a file');
    if (at.file !== undefined) return TAKEN;
    const id = `up-${this.#uploads.size + 1}`;
    this.#uploads.set(id, at);
    return json({ uploadUrl: `https://files.1drv.com/${id}`, expirationDateTime: '2026-12-31T00:00:00Z' });
  }
  #ofBatch(r: Asked): Stored | undefined {
    const [, id] = /\/items\/([^/]+)\/workbook\//.exec(r.body) ?? [];
    return this.files.find((f) => f.id === decodeURIComponent(id ?? ''));
  }
  #bytes(r: Asked): Answer {
    const id = r.path.slice(1);
    const to = this.#uploads.get(id);
    if (to === undefined || r.headers['content-range'] !== `bytes 0-${r.bytes.length - 1}/${r.bytes.length}`)
      return { status: 404 };
    if (this.files.some((f) => (f.folder ?? ROOT) === to.folder && f.name === to.name)) return TAKEN;
    this.#uploads.delete(id);
    const type = to.name.endsWith('.xlsx')
      ? `${OFFICE}spreadsheetml.sheet`
      : `${OFFICE}wordprocessingml.document`;
    const file = this.put({ ...to, id: `made-at-microsoft-${this.files.length + 1}`, type, body: r.bytes });
    this.marks(file);
    return this.after('/bytes', r) ?? json(this.#facts(file, new URLSearchParams()), 201);
  }

  #at(path: string, q: URLSearchParams, r: Asked): Answer | Promise<Answer> {
    const no = NO_ITEM;
    const named = this.#named(path);
    if (named !== null)
      return named.file === undefined || named.rest !== '' ? no : json(this.#facts(named.file, q));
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
    const [, items, id = '', what] = path.split('/');
    const f = this.files.find((x) => x.id === id);
    // A folder that no test speaks of is one of Sam alone.
    if (f === undefined && what === 'permissions' && (id === ROOT || this.files.some((x) => x.folder === id)))
      return json({ value: [OWNER] });
    if (items !== 'items' || f === undefined) return no;
    if (what === undefined) return json(this.#facts(f, q));
    const inside = /\/workbook\/(.+)$/.exec(path)?.[1];
    if (inside !== undefined && this.driveType === 'business' && this.workbooks !== null)
      return this.workbooks(f, inside, r);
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
      parentReference: { id: f.folder ?? ROOT, driveType: this.driveType },
      ...(f.others.length === 0
        ? {}
        : { shared: { owner: person(f.owner), ...(f.by === undefined ? {} : { sharedBy: person(f.by) }) } }),
    };
    const asked = q.get('$select')?.split(',');
    return Object.fromEntries(Object.entries(all).filter(([k]) => asked?.includes(k) !== false));
  }

  #permissions(f: Stored): JsonObject[] {
    return [
      OWNER,
      ...f.others.map(({ role, kind, email }, i): JsonObject => {
        const roles = [role === 'reader' ? 'read' : 'write'];
        if (kind === 'link') return { id: `l${i}`, roles, link: { scope: 'anonymous', type: 'view' } };
        const who = {
          ...{ id: `x${i}`, displayName: 'Somebody' },
          ...(email === undefined ? {} : { email }),
        };
        return { id: `p${i}`, roles, grantedToV2: { [kind]: who } };
      }),
    ];
  }
}
