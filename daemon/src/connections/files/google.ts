import type { JsonObject } from '@xinu/proto';
import { changeSheet, readSheet } from './google-sheets.ts';
import { noSuchFile, unreadable } from './line.ts';
import {
  type Asked,
  type CloudFile,
  type Drive,
  type WhoCanOpen,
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
/** The beginning of the kinds that exist at Google alone. Folders and pointers to a file are among them. */
const OWN = 'application/vnd.google-apps.';
const PEOPLE = 'owners(displayName,emailAddress),sharingUser(displayName,emailAddress)';
const FACTS = `id,name,mimeType,size,version,headRevisionId,createdTime,modifiedTime,${PEOPLE}`;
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
  return {
    ...{ fileId: id, name: nameOf(o['name']), mediaType, size: sizeOf(o['size']) },
    // The revision is that of the bytes alone. What exists at Google only has none, and its version counts everything.
    version: textOf(o['headRevisionId']) || textOf(o['version']),
    dates: { made: timeOf(o['createdTime']), changed: timeOf(o['modifiedTime']) },
    owner: personOf(owner['displayName'], owner['emailAddress']),
    ...(sharedBy === '' ? {} : { sharedBy }),
    nativeSheet: mediaType === `${OWN}spreadsheet`,
  };
}

/** Nobody else is named, and nothing says that somebody else may open it. Whatever is missing is not taken for a no. */
export function whoOpens(o: JsonObject): WhoCanOpen {
  const given = o['permissions'];
  const all = listOf(given);
  const isMine = (p: JsonObject): boolean => p['type'] === 'user' && p['role'] === 'owner';
  if (o['ownedByMe'] === false || o['shared'] === true || textOf(o['driveId']) !== '') return 'shared';
  if (all.length > 1 || all.some((p) => !isMine(p))) return 'shared';
  return o['ownedByMe'] === true && o['shared'] === false && all.length === 1 ? 'only_owner' : 'unknown';
}

/** Google Drive, version 3. */
export const googleDrive: Drive = {
  id: 'google_files',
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
    const fields = 'ownedByMe,shared,driveId,permissions(type,role)';
    return whoOpens(await line.json(address(`/${fileId}`, { fields }), 'file'));
  },

  bytes: (line, fileId, o) => line.bytes(address(`/${fileId}`, { alt: 'media' }), o),

  async own(line, { fileId, mediaType, nativeSheet }, o) {
    if (nativeSheet) {
      await readSheet(line, fileId, o);
      return { form: 'gsheet' };
    }
    const made = MADE_OF[mediaType];
    if (made === undefined) return null;
    await line.bytes(address(`/${fileId}/export`, { mimeType: made.type }), o);
    return { suffix: made.suffix };
  },

  change: (line, { fileId }, o) => changeSheet(line, fileId, o),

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
