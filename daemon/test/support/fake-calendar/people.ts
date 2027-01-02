import type { JsonObject } from '@xinu/proto';
import type { Answer } from '../fixture-web.ts';
import { json } from '../fake-mail/box.ts';
import { no as noGraph } from '../fake-mail/graph.ts';
import type { Book, Card, CardGroup } from './book.ts';
import { type Question, no as noGoogle } from './google.ts';

// The address books of Google (People API, version 1) and Microsoft (Graph 1.0) as their public references describe them.

const PEOPLE = 'https://www.googleapis.com/auth/contacts';

export function answerPeople(book: Book, q: Question): Answer {
  if (!q.scopes.some((s) => s === PEOPLE || s === `${PEOPLE}.readonly`))
    return noGoogle(403, 'insufficientPermissions');
  if (q.method === 'GET' && q.path === '/contactGroups') {
    if (!['name', 'groupType'].every((f) => q.query.get('groupFields')?.split(',').includes(f)))
      return noGoogle(400, 'badRequest');
    return json({
      contactGroups: book.cardGroups.map((g) => ({
        ...{ resourceName: g.id, name: g.name },
        groupType: g.system === true ? 'SYSTEM_CONTACT_GROUP' : 'USER_CONTACT_GROUP',
      })),
    });
  }
  if (q.method !== 'GET' || q.path !== '/people/me/connections') return noGoogle(404, 'notFound');
  const fields = (q.query.get('personFields') ?? '').split(',');
  if (!fields.includes('names')) return noGoogle(400, 'badRequest');
  // A program that asks for the notes gets them, and that is a mistake of the program.
  if (fields.includes('biographies')) return noGoogle(400, 'nobodyAsksForNotes');
  const size = Number(q.query.get('pageSize') ?? 100);
  if (size > 1000) return noGoogle(400, 'badRequest');
  const from = Number(q.query.get('pageToken') ?? 0);
  const next = from + Math.min(size, book.page);
  const has = (f: string, v: JsonObject): JsonObject => (fields.includes(f) ? v : {});
  return json({
    ...(book.people.length === 0
      ? {}
      : { connections: book.people.slice(from, next).map((x, n) => googleCard(x, from + n, has)) }),
    ...(book.people.length === 0 ? {} : { totalItems: book.people.length }),
    ...(next < book.people.length ? { nextPageToken: String(next) } : {}),
  });
}
const googleCard = (x: Card, n: number, has: (f: string, v: JsonObject) => JsonObject): JsonObject => ({
  resourceName: `people/c${n + 1}`,
  ...has('names', { names: [{ displayName: x.name }] }),
  ...has('organizations', x.firm === undefined ? {} : { organizations: [{ name: x.firm }] }),
  ...has('emailAddresses', {
    emailAddresses: [
      ...(x.mails ?? []).map((value) => ({ value, metadata: { source: { type: 'CONTACT' } } })),
      ...(x.inProfile ?? []).map((value) => ({ value, metadata: { source: { type: 'PROFILE' } } })),
    ],
  }),
  ...has('memberships', {
    memberships: (x.groups ?? []).map((id) => ({
      contactGroupMembership: { contactGroupId: id.split('/')[1] ?? '', contactGroupResourceName: id },
    })),
  }),
  ...has('phoneNumbers', {
    phoneNumbers: (x.phones ?? []).map((value) => ({
      ...{ value, metadata: { source: { type: 'CONTACT' } } },
      ...(value.startsWith('+') ? { canonicalForm: value.replaceAll(/[^\d+]/g, '') } : {}),
    })),
  }),
});

/** Null when the path is none of the address book. */
export function answerContacts(book: Book, q: Question): Answer | null {
  const path = decodeURIComponent(q.path);
  if (!/^\/contact/.test(path)) return null;
  if (!q.scopes.some((s) => /contacts\.read(?:write)?$/i.test(s))) return noGraph(403, 'ErrorAccessDenied');
  if (q.method !== 'GET') return noGraph(405, 'ErrorInvalidRequest');
  const named: CardGroup[] = book.cardGroups;
  const unnamed = book.people.flatMap((x) => x.folder ?? []).filter((id) => !named.some((g) => g.id === id));
  const places = [...named, ...[...new Set(unnamed)].map((id): CardGroup => ({ id, name: id }))];
  const folders = places.map((g) => g.id);
  const below = /^\/contactFolders\/([^/]+)\/childFolders$/.exec(path)?.[1];
  if (path === '/contactFolders' || below !== undefined)
    return json({
      value: places
        .filter((g) => g.within === below)
        .map((g) => ({ id: g.id, displayName: g.name, parentFolderId: g.within ?? 'the first one' })),
    });
  const folder = /^\/contactFolders\/([^/]+)\/contacts$/.exec(path)?.[1];
  if (path !== '/contacts' && !folders.includes(folder ?? '')) return noGraph(404, 'ErrorItemNotFound');
  const fields = (q.query.get('$select') ?? '').split(',');
  if (fields.includes('') || fields.includes('personalNotes')) return noGraph(400, 'ErrorInvalidRequest');
  // The first folder alone, as Microsoft has it.
  const all = book.people.filter((x) => x.folder === folder);
  const from = Number(q.query.get('$skip') ?? 0);
  const next = from + Math.min(book.page, Number(q.query.get('$top') ?? 10));
  const more = new URLSearchParams(q.query);
  more.set('$skip', String(next));
  return json({
    ...(q.query.get('$count') === 'true' ? { '@odata.count': all.length } : {}),
    value: all.slice(from, next).map((x) => graphCard(x, book.people.indexOf(x), fields)),
    ...(next < all.length
      ? { '@odata.nextLink': `https://graph.microsoft.com/v1.0/me${q.path}?${more.toString()}` }
      : {}),
  });
}
const graphCard = (x: Card, n: number, fields: string[]): JsonObject =>
  Object.fromEntries(
    Object.entries({
      ...{ id: `AAcontact${n}=`, displayName: x.name, companyName: x.firm ?? null },
      emailAddresses: (x.mails ?? []).map((address) => ({ name: x.name, address })),
      categories: x.groups ?? [],
      ...{ mobilePhone: x.phones?.[0] ?? null, businessPhones: x.phones?.slice(1) ?? [], homePhones: [] },
    } as JsonObject).filter(([k]) => fields.includes(k)),
  );
