import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { changeWorkbook, isInExcel } from './excel.ts';
import { Lost, noSuchFile, unreadable } from './line.ts';
import {
  type CloudFile,
  type Drive,
  type NamedReaders,
  type WhoCanOpen,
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

const DRIVE = 'https://graph.microsoft.com/v1.0/me/drive';
const FACTS =
  'id,name,size,file,folder,package,remoteItem,deleted,cTag,eTag,createdDateTime,lastModifiedDateTime,createdBy,shared,parentReference';
/** The search takes no day and no kind, so more is read when the answer has to be looked through. */
const WIDE = 100;
/**
 * The hosts of Microsoft from which a file is handed out: OneDrive for persons, and SharePoint, which holds the files of
 * organisations. An address of the service is a text from outside, and no other host is asked.
 */
const HANDS_OUT = ['1drv.com', 'microsoftpersonalcontent.com', 'sharepoint.com'];
export const handsOut = (url: URL): boolean =>
  url.protocol === 'https:' &&
  url.port === '' &&
  url.username === '' &&
  url.password === '' &&
  HANDS_OUT.some((host) => url.hostname.endsWith(`.${host}`));

/** The words inside `search(q='…')`, in the path of an address: a quotation mark is written twice. */
export const searched = (words: readonly string[]): string =>
  encodeURIComponent(words.join(' ').replaceAll("'", "''"));

function person(set: JsonObject): string {
  const user = objectOf(set['user']);
  return personOf(user['displayName'], user['email']);
}
/** Null for whatever is no file of this drive: a folder, a notebook, or a pointer into the drive of somebody else. */
function fileOf(o: JsonObject): CloudFile | null {
  const id = textOf(o['id']);
  const isOther = ['folder', 'package', 'remoteItem', 'deleted'].some((k) => o[k] !== undefined);
  if (!isFileId(id) || isOther || o['file'] === undefined) return null;
  const shared = objectOf(o['shared']);
  const sharedBy = person(objectOf(shared['sharedBy']));
  const { id: folder, driveType } = objectOf(o['parentReference']);
  return {
    ...{ fileId: id, name: nameOf(o['name']), size: sizeOf(o['size']) },
    mediaType: textOf(objectOf(o['file'])['mimeType']) || 'application/octet-stream',
    // The first one changes with the bytes alone.
    version: textOf(o['cTag']) || textOf(o['eTag']),
    dates: { made: timeOf(o['createdDateTime']), changed: timeOf(o['lastModifiedDateTime']) },
    owner: person(objectOf(shared['owner'])) || person(objectOf(o['createdBy'])),
    ...(sharedBy === '' ? {} : { sharedBy }),
    nativeSheet: false,
    ...(isFileId(textOf(folder)) ? { folder: textOf(folder) } : {}),
    ...(driveType === 'business' ? { isOfOrganisation: true } : {}),
  };
}
/** The address of a name in a folder. A place in the drive goes between two colons. */
const placeOf = (into: CloudFile | 'own', name: string): string => {
  const folder =
    into === 'own' ? 'special/approot' : into.folder === undefined ? 'root' : `items/${into.folder}`;
  return `${DRIVE}/${folder}:/${encodeURIComponent(name)}`;
};

const grantedTo = (p: JsonObject): JsonObject => objectOf(p['grantedToV2'] ?? p['grantedTo']);
const isPerson = (p: JsonObject): boolean =>
  Object.keys(grantedTo(p)).every((k) => k === 'user' || k === 'siteUser') &&
  'user' in grantedTo(p) &&
  !('link' in p) &&
  !('invitation' in p);
const isOwner = (p: JsonObject): boolean => {
  const roles = Array.isArray(p['roles']) ? p['roles'] : [];
  return isPerson(p) && roles.length === 1 && roles[0] === 'owner';
};
/** One entry, and it is that of a person who owns the file. A link, a group, a guest or a second page is more than that. */
export function whoOpens(body: JsonObject): WhoCanOpen {
  const all = listOf(body['value']);
  if (all.length > 1 || all.some((p) => !isOwner(p))) return 'shared';
  return all.length === 1 && body['@odata.nextLink'] === undefined ? 'only_owner' : 'unknown';
}

/** The same list, as far as each entry is one person with an address. Any link is more than that, also one for some people. */
export function whoIsNamed(body: JsonObject): NamedReaders {
  const all = listOf(body['value']);
  const others = all.filter((p) => !isOwner(p));
  if (body['@odata.nextLink'] !== undefined || all.length - others.length !== 1) return 'unknown';
  if (!others.every(isPerson)) return 'open';
  return namedBy(others.map((p) => textOf(objectOf(grantedTo(p)['user'])['email'])));
}

/** The owner's OneDrive, by Microsoft Graph. What others have shared stands in their drives and is not in it. */
export const microsoftDrive: Drive = {
  id: 'microsoft_files',
  by: 'Microsoft',
  suite: 'microsoft',
  reads: 'the files in your OneDrive',
  scope: 'Files.Read',
  writes: { scopes: ['Files.ReadWrite'], asks: 'changes a file that others can open' },

  // It says "accessDenied" for a file and for a missing permission alike.
  meaning: () => null,

  async search(line, q) {
    const inAnswer =
      q.kinds.length > 0 || q.from !== undefined || q.until !== undefined || q.who !== undefined;
    const url = new URL(`${DRIVE}/root/search(q='${searched(q.words)}')`);
    url.searchParams.set('$top', String(inAnswer ? WIDE : q.limit));
    url.searchParams.set('$select', FACTS);
    const body = await line.json(url, 'account');
    if (!Array.isArray(body['value'])) throw unreadable();
    const hits = listOf(body['value'])
      .flatMap((o) => fileOf(o) ?? [])
      .filter((f) => fits(f, q));
    const isMore = body['@odata.nextLink'] !== undefined || hits.length > q.limit;
    return { hits: hits.slice(0, q.limit), truncated: isMore };
  },

  async meta(line, fileId) {
    const url = new URL(`${DRIVE}/items/${fileId}`);
    url.searchParams.set('$select', FACTS);
    const body = await line.json(url, 'file');
    if (body['deleted'] !== undefined) throw noSuchFile();
    const file = fileOf(body);
    if (file?.fileId !== fileId) throw unreadable();
    return file;
  },

  access: async (line, fileId) =>
    whoOpens(await line.json(new URL(`${DRIVE}/items/${fileId}/permissions`), 'file')),
  people: async (line, fileId) =>
    whoIsNamed(await line.json(new URL(`${DRIVE}/items/${fileId}/permissions`), 'file')),

  async bytes(line, fileId, o) {
    const at = await line.leadsTo(new URL(`${DRIVE}/items/${fileId}/content`));
    if (!handsOut(at)) throw unreadable();
    await line.bytes(at, o, { bare: true });
  },

  async change(line, file, o) {
    if (!isInExcel(file)) throw new XinuError('unsupported', 'this file is not changed in its place');
    await changeWorkbook(line, file.fileId, o);
  },

  async beside(line, file, name) {
    const url = new URL(placeOf(file, name));
    url.searchParams.set('$select', FACTS);
    try {
      return fileOf(await line.json(url, 'file'));
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return null;
      throw e;
    }
  },

  async upload(line, into, { name, mediaType, bytes, mayGo }) {
    const { body } = await line.tells(
      new URL(`${placeOf(into, name)}:/createUploadSession`),
      { item: { '@microsoft.graph.conflictBehavior': 'fail', name } },
      { about: 'file', isNew: true },
    );
    const to = URL.parse(textOf(body['uploadUrl']));
    if (to === null || !handsOut(to)) throw unreadable();
    const made = await line.puts(to, bytes, {
      ...{ type: mediaType, bare: true, mayGo: () => mayGo(null) },
      headers: { 'content-range': `bytes 0-${bytes.length - 1}/${bytes.length}` },
    });
    const file = fileOf(made);
    if (file === null) throw new Lost();
    return { file, isBeside: true };
  },

  async removeOwn(line, name) {
    try {
      await line.tells(new URL(placeOf('own', name)), null, { about: 'file', method: 'DELETE' });
    } catch (e) {
      if (!(e instanceof XinuError) || e.code !== 'not_found') throw e;
    }
  },

  async linked(line, link) {
    const mark = Buffer.from(link.href).toString('base64url');
    const url = new URL(`https://graph.microsoft.com/v1.0/shares/u!${mark}/driveItem`);
    url.searchParams.set('$select', 'id');
    const id = textOf((await line.json(url, 'file'))['id']);
    if (!isFileId(id)) throw unreadable();
    return id;
  },

  async newest(line) {
    const url = new URL(`${DRIVE}/root/children`);
    url.searchParams.set('$top', '1');
    url.searchParams.set('$select', 'name');
    url.searchParams.set('$orderby', 'lastModifiedDateTime desc');
    const body = await line.json(url, 'account');
    if (!Array.isArray(body['value'])) throw unreadable();
    return nameOf(listOf(body['value'])[0]?.['name']) || null;
  },
};
