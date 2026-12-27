import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { changeSheet, readSheet } from './google-sheets.ts';
import { type Line, Lost, noSuchFile, unreadable } from './line.ts';
import {
  type Asked,
  type CloudFile,
  type Drive,
  type NewFile,
  type Taking,
  type NamedReaders,
  type WhoCanOpen,
  changedIn,
  namedBy,
  fits,
  isFileId,
  listOf,
  nameOf,
  objectOf,
  personOf,
  sizeOf,
  textOf,
  timeOf,
} from './types.ts';

const FILES = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
/** The beginning of the kinds that exist at Google alone. Folders and pointers to a file are among them. */
const OWN = 'application/vnd.google-apps.';
const PEOPLE = 'owners(displayName,emailAddress),sharingUser(displayName,emailAddress)';
const FACTS = `id,name,mimeType,size,version,headRevisionId,createdTime,modifiedTime,parents,${PEOPLE}`;
/** Of a text and a deck of its own Google makes a file of Office when it is asked to. */
const MADE_OF: Readonly<Record<string, { type: string; suffix: string } | undefined>> = {
  [`${OWN}document`]: {
    ...{ type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', suffix: '.docx' },
  },
  [`${OWN}presentation`]: {
    ...{ type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', suffix: '.pptx' },
  },
};
/** So many are read when a name has to be looked for in the answer. */
const WIDE = 100;

const address = (path: string, q: Record<string, string>): URL => {
  const url = new URL(FILES + path);
  for (const [k, v] of Object.entries({ supportsAllDrives: 'true', ...q })) url.searchParams.set(k, v);
  return url;
};
/** A text inside a query of Drive. Nothing in it ends the quotation. */
export const quoted = (text: string): string =>
  `'${text.replaceAll('\\', '\\\\').replaceAll("'", String.raw`\'`)}'`;
const isAddress = (who: string): boolean => /^[^\s@]+@[^\s@]+$/.test(who);

export function queryOf({ words, kinds, from, until, who }: Asked): string {
  const day = (ms: number): string => quoted(new Date(ms).toISOString());
  const kind = (k: string): string => `mimeType ${k.endsWith('/') ? 'contains' : '='} ${quoted(k)}`;
  return [
    'trashed = false',
    ...['folder', 'shortcut'].map((k) => `mimeType != ${quoted(OWN + k)}`),
    ...words.map((w) => `fullText contains ${quoted(w)}`),
    ...(kinds.length === 0 ? [] : [`(${kinds.map(kind).join(' or ')})`]),
    ...(from === undefined ? [] : [`modifiedTime >= ${day(from)}`]),
    ...(until === undefined ? [] : [`modifiedTime <= ${day(until)}`]),
    ...(who === undefined || !isAddress(who)
      ? []
      : [`(${quoted(who)} in owners or ${quoted(who)} in writers)`]),
  ].join(' and ');
}

function fileOf(o: JsonObject): CloudFile | null {
  const [id, mediaType] = [textOf(o['id']), textOf(o['mimeType'])];
  if (!isFileId(id) || mediaType === '') return null;
  const [owner, by] = [objectOf(listOf(o['owners'])[0]), objectOf(o['sharingUser'])];
  const sharedBy = personOf(by['displayName'], by['emailAddress']);
  const folder = textOf(Array.isArray(o['parents']) ? o['parents'][0] : undefined);
  return {
    ...{ fileId: id, name: nameOf(o['name']), mediaType, size: sizeOf(o['size']) },
    // The revision is that of the bytes alone. What exists at Google only has none, and its version counts everything.
    version: textOf(o['headRevisionId']) || textOf(o['version']),
    dates: { made: timeOf(o['createdTime']), changed: timeOf(o['modifiedTime']) },
    owner: personOf(owner['displayName'], owner['emailAddress']),
    ...(sharedBy === '' ? {} : { sharedBy }),
    nativeSheet: mediaType === `${OWN}spreadsheet`,
    ...(isFileId(folder) ? { folder } : {}),
  };
}

const isMine = (p: JsonObject): boolean => p['type'] === 'user' && p['role'] === 'owner';
/** Nobody else is named, and nothing says that somebody else may open it. Whatever is missing is not taken for a no. */
export function whoOpens(o: JsonObject): WhoCanOpen {
  const given = o['permissions'];
  const all = listOf(given);
  if (o['ownedByMe'] === false || o['shared'] === true || textOf(o['driveId']) !== '') return 'shared';
  if (all.length > 1 || all.some((p) => !isMine(p))) return 'shared';
  return o['ownedByMe'] === true && o['shared'] === false && all.length === 1 ? 'only_owner' : 'unknown';
}

/** The same list, as far as each entry is one person with an address. */
export function whoIsNamed(o: JsonObject): NamedReaders {
  if (o['ownedByMe'] === false || textOf(o['driveId']) !== '') return 'open';
  const all = listOf(o['permissions']);
  const others = all.filter((p) => !isMine(p));
  if (o['ownedByMe'] !== true || all.length - others.length !== 1) return 'unknown';
  if (others.some((p) => p['type'] !== 'user' || p['view'] !== undefined)) return 'open';
  // It says that others can open it, and names nobody.
  if (others.length === 0 && o['shared'] !== false) return 'unknown';
  return namedBy(others.map((p) => textOf(p['emailAddress'])));
}

/** So many pages of its versions are looked through, a thousand to a page. */
const MOST_PAGES = 5;
/** The versions of a file, the oldest first, as far as Google still has them. Null: this is no list of them. */
async function versionsOf(
  line: Line,
  fileId: string,
  what: string,
): Promise<{ all: JsonObject[]; isWhole: boolean } | null> {
  const all: JsonObject[] = [];
  let page = '';
  for (let n = 0; n < MOST_PAGES; n++) {
    const url = address(`/${fileId}/revisions`, {
      ...{ pageSize: '1000', fields: `nextPageToken,revisions(${what})` },
      ...(page === '' ? {} : { pageToken: page }),
    });
    const body = await line.json(url, 'file');
    if (!Array.isArray(body['revisions'])) return null;
    all.push(...listOf(body['revisions']));
    page = textOf(body['nextPageToken']);
    if (page === '') return { all, isWhole: true };
  }
  return { all, isWhole: false };
}
/**
 * "Publish to the web" shows a sheet to everybody who has its address, and the list of permissions says nothing of it:
 * its versions do.
 */
async function whoReads(line: Line, fileId: string): Promise<WhoCanOpen> {
  const versions = await versionsOf(line, fileId, 'published,publishAuto');
  if (versions === null) return 'unknown';
  if (versions.all.some((r) => r['published'] === true || r['publishAuto'] === true)) return 'shared';
  return versions.isWhole ? 'only_owner' : 'unknown';
}

/**
 * Who beside the owner is named by the versions after a state. Google puts edits that lie close together into one version,
 * which names the last of its writers alone, so nobody in it is no proof that there was nobody.
 */
export function writersIn(versions: readonly JsonObject[], since: string): NamedReaders {
  const at = changedIn(since);
  const known = versions.findIndex((r) => r['id'] === since);
  if (at === null && known === -1) return 'unknown';
  const later =
    at === null ? versions.slice(known + 1) : versions.filter((r) => timeOf(r['modifiedTime']) > at);
  const others = later.map((r) => objectOf(r['lastModifyingUser'])).filter((who) => who['me'] !== true);
  // Of somebody who is not signed in there is no name at all.
  return namedBy(others.map((who) => textOf(who['emailAddress'])));
}

/** Only what exists at Google alone, as a sheet of theirs, has a page on the web. */
function canBePublished(body: JsonObject): boolean {
  const type = textOf(body['mimeType']);
  return type.startsWith(OWN) && type !== `${OWN}folder`;
}

/** The id that a new file will have, so that a lost answer leaves no doubt which one it is. */
async function newId(line: Line): Promise<string> {
  const url = new URL(`${FILES}/generateIds`);
  for (const [k, v] of Object.entries({ count: '1', space: 'drive' })) url.searchParams.set(k, v);
  const { ids } = await line.json(url, 'account');
  const id = textOf(Array.isArray(ids) ? ids[0] : undefined);
  if (!isFileId(id)) throw unreadable();
  return id;
}
/** Where the bytes of a new file go. Until they are all there, there is no file. */
async function opened(line: Line, facts: JsonObject, o: NewFile): Promise<URL> {
  const url = new URL(UPLOAD);
  for (const [k, v] of Object.entries({ uploadType: 'resumable', supportsAllDrives: 'true', fields: FACTS }))
    url.searchParams.set(k, v);
  const { headers } = await line.tells(url, facts, {
    ...{ about: 'file', isNew: true },
    headers: { 'x-upload-content-type': o.mediaType, 'x-upload-content-length': String(o.bytes.length) },
  });
  const to = URL.parse(headers.location ?? '');
  if (to?.origin !== url.origin) throw unreadable();
  return to;
}

/** The bytes of what Google makes of something that exists there alone. */
async function exported(
  line: Line,
  fileId: string,
  { type, as }: { type: string; as: string },
  o: Taking,
): Promise<void> {
  try {
    await line.bytes(address(`/${fileId}/export`, { mimeType: type }), o);
  } catch (e) {
    // It is there, for its facts were just read. Google makes nothing that would be larger than ten megabytes.
    if (e instanceof XinuError && e.code === 'not_found')
      throw new XinuError('unsupported', `this is too large for Google to make ${as} of it`);
    throw e;
  }
}

/** Google Drive, version 3. */
export const googleDrive: Drive = {
  id: 'google_files',
  by: 'Google',
  suite: 'google',
  reads: 'the files in your Google Drive',
  scope: 'https://www.googleapis.com/auth/drive.readonly',
  // The second one opens nothing that is there: with it a file that Xinu Bot makes itself can be put into the drive.
  writes: {
    scopes: ['https://www.googleapis.com/auth/spreadsheets', 'https://www.googleapis.com/auth/drive.file'],
    asks: 'changes a sheet that others can open',
  },

  meaning(body) {
    const error = objectOf(objectOf(body)['error']);
    const said = [...listOf(error['errors']), ...listOf(error['details'])].map((x) => textOf(x['reason']));
    const has = (...names: string[]): boolean => said.some((s) => names.includes(s));
    if (has('rateLimitExceeded', 'userRateLimitExceeded', 'RATE_LIMIT_EXCEEDED')) return 'busy';
    if (has('insufficientPermissions', 'insufficientScopes', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'))
      return 'more_access_needed';
    // Drive was not switched on in the owner's project.
    if (has('accessNotConfigured', 'SERVICE_DISABLED')) return 'setup_incomplete';
    return has('domainPolicy') ? 'admin_must_approve' : null;
  },

  async search(line, q) {
    const inAnswer = q.who !== undefined && !isAddress(q.who);
    const url = address('', {
      ...{ q: queryOf(q), pageSize: String(inAnswer ? WIDE : q.limit), corpora: 'user' },
      ...{ includeItemsFromAllDrives: 'true', fields: `nextPageToken,incompleteSearch,files(${FACTS})` },
    });
    const body = await line.json(url, 'account');
    if (!Array.isArray(body['files'])) throw unreadable();
    const known = listOf(body['files']).flatMap((o) => fileOf(o) ?? []);
    const hits = inAnswer ? known.filter((f) => fits(f, { kinds: [], who: q.who ?? '' })) : known;
    const isMore = textOf(body['nextPageToken']) !== '' || body['incompleteSearch'] === true;
    return { hits: hits.slice(0, q.limit), truncated: isMore || hits.length > q.limit };
  },

  async meta(line, fileId) {
    const body = await line.json(address(`/${fileId}`, { fields: `${FACTS},trashed` }), 'file');
    if (body['trashed'] === true) throw noSuchFile();
    const file = fileOf(body);
    if (file?.fileId !== fileId) throw unreadable();
    return file;
  },

  async access(line, fileId) {
    const fields = 'mimeType,ownedByMe,shared,driveId,permissions(type,role,view)';
    const url = address(`/${fileId}`, { fields, includePermissionsForView: 'published' });
    const body = await line.json(url, 'file');
    const who = whoOpens(body);
    return who === 'only_owner' && canBePublished(body) ? whoReads(line, fileId) : who;
  },
  async people(line, fileId) {
    const fields = 'mimeType,ownedByMe,shared,driveId,permissions(type,role,view,emailAddress)';
    const url = address(`/${fileId}`, { fields, includePermissionsForView: 'published' });
    const body = await line.json(url, 'file');
    const who = whoIsNamed(body);
    if (typeof who === 'string' || !canBePublished(body)) return who;
    const readers = await whoReads(line, fileId);
    return readers === 'only_owner' ? who : readers === 'shared' ? 'open' : readers;
  },
  async writers(line, fileId, since) {
    const what = 'id,modifiedTime,lastModifyingUser(me,emailAddress)';
    const versions = await versionsOf(line, fileId, what);
    return versions === null ? 'unknown' : writersIn(versions.all, since);
  },

  bytes: (line, fileId, o) => line.bytes(address(`/${fileId}`, { alt: 'media' }), o),

  async own(line, { fileId, mediaType, nativeSheet }, o) {
    if (nativeSheet) {
      await readSheet(line, fileId, o);
      return { form: 'gsheet' };
    }
    const made = MADE_OF[mediaType];
    if (made === undefined) return null;
    await exported(line, fileId, { type: made.type, as: 'a file' }, o);
    return { suffix: made.suffix };
  },

  change: (line, { fileId }, o) => changeSheet(line, fileId, o),

  async beside(line, { folder }, name) {
    const url = address('', {
      q: ['trashed = false', `name = ${quoted(name)}`, `${quoted(folder ?? 'root')} in parents`].join(
        ' and ',
      ),
      ...{ pageSize: '1', includeItemsFromAllDrives: 'true', fields: `files(${FACTS})` },
    });
    const body = await line.json(url, 'account');
    if (!Array.isArray(body['files'])) throw unreadable();
    const [first] = listOf(body['files']);
    return first === undefined ? null : fileOf(first);
  },

  async upload(line, into, o) {
    const id = await newId(line);
    const facts = { id, name: o.name, mimeType: o.mediaType };
    const folder = into === 'own' ? undefined : into.folder;
    let [to, isBeside]: [URL | null, boolean] = [null, folder !== undefined];
    if (folder !== undefined)
      try {
        to = await opened(line, { ...facts, parents: [folder] }, o);
      } catch (e) {
        // The permission is one for files of ours alone, and there are folders that it does not open.
        if (!(e instanceof XinuError) || (e.code !== 'not_found' && e.code !== 'policy_blocked')) throw e;
        isBeside = false;
      }
    to ??= await opened(line, facts, o);
    const made = fileOf(await line.puts(to, o.bytes, { type: o.mediaType, mayGo: () => o.mayGo(id) }));
    if (made?.fileId !== id) throw new Lost();
    return { file: made, isBeside };
  },

  asPdf: (line, fileId, o) => exported(line, fileId, { type: PDF, as: 'a PDF' }, o),

  async newest(line) {
    const url = address('', {
      ...{ q: `trashed = false and mimeType != ${quoted(`${OWN}folder`)}`, pageSize: '1' },
      ...{ orderBy: 'modifiedTime desc', fields: 'files(name)' },
    });
    const body = await line.json(url, 'account');
    if (!Array.isArray(body['files'])) throw unreadable();
    return nameOf(listOf(body['files'])[0]?.['name']) || null;
  },
};

/** What Google makes a file of only when it is asked to. */
export const isOnlyThere = (f: CloudFile): boolean => f.mediaType.startsWith(OWN);
/** Of these, what can be printed, so that a page of it says the same. */
export const isPrinted = (f: CloudFile): boolean =>
  ['document', 'presentation', 'drawing'].some((k) => f.mediaType === OWN + k);
export const PDF = 'application/pdf';
