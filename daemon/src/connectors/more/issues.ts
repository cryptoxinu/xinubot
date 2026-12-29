import type { Json, JsonObject } from '@xinu/proto';
import type { ConnectionDescriptor, Credentials } from '../../connections/types.ts';
import { ConnectionError } from '../../connections/oauth.ts';
import type { Look } from '../../scheduler/triggers/port.ts';
import { readLabels } from '../../tools/account-answers.ts';
import { isObject, textIn } from '../shared/api-reader.ts';
import { healthOf } from '../shared/suite-part.ts';
import { type Transport, request, unreadable } from './request.ts';

export type Service = 'linear' | 'sentry';
export interface Page {
  principal: string;
  issues: { id: string; title: string; created: number }[];
  limited: boolean;
}
export const names = { linear: 'Linear', sentry: 'Sentry' };
const object = (v: Json | undefined): JsonObject => (isObject(v) ? v : unreadable());
function idOf(v: Json | undefined): string {
  const id = textIn(object(v), 'id');
  return /^[a-zA-Z0-9_-]{1,48}$/.test(id) ? id : unreadable();
}
const query = `query MyIssues($cursor: String, $filter: IssueFilter!) {
 viewer { id organization { id }
 assignedIssues(first:100, after:$cursor, orderBy:updatedAt, filter:$filter) {
 pageInfo { hasNextPage endCursor }
 nodes { id title createdAt assignee { id } state { type } }
 } }
}`;
function slug(c: Credentials, k: string): string {
  const v = c.entry(k);
  if (!v || !/^[-a-zA-Z0-9_]{1,64}$/.test(v)) throw new ConnectionError('key_missing');
  return v;
}
function sentryNext(link: string): string | null {
  const next = link.split(',').find((v) => /rel="next"/.test(v) && /results="true"/.test(v));
  if (!next) return null;
  // Only the cursor comes from the header. Rebuild the URL with the signed project each time.
  return /cursor="([^"]{1,512})"/.exec(next)?.[1] ?? unreadable();
}
export async function issuePage(
  http: Transport,
  name: Service,
  c: Credentials,
  selection: 'all' | 'first' | readonly string[] = 'all',
): Promise<Page> {
  const ids = typeof selection === 'string' ? undefined : selection;
  const filter = { state: { type: { nin: ['completed', 'canceled'] } }, ...(ids ? { id: { in: ids } } : {}) };
  let principal = '';
  let owner = '';
  let path = '';
  const issues: Page['issues'] = [];
  if (name === 'sentry') {
    const org = slug(c, 'organization');
    const project = object(await request(http, name, c, `/api/0/projects/${org}/${slug(c, 'project')}/`));
    owner = idOf(project);
    if (!/^\d+$/.test(owner)) return unreadable();
    principal = idOf(project['organization']) + ':' + owner;
    path = `/api/0/organizations/${org}/issues/`;
    if (ids) {
      for (const id of ids) {
        if (!/^\d+$/.test(id)) return unreadable();
        const v = await request(http, name, c, path + id + '/', 'GET', undefined, { missing: true });
        if (v === null) continue;
        if (!isObject(v) || idOf(v) !== id || !textIn(v, 'status')) return unreadable();
        if (idOf(v['project']) === owner && v['status'] === 'unresolved') issues.push(issue(v, name));
      }
      return { principal, issues, limited: false };
    }
    path += `?project=${owner}&query=is%3Aunresolved&sort=new&limit=100`;
  }
  let cursor: string | null = null;
  for (let page = 0; page < 10; page++) {
    let rows: Json | undefined;
    if (name === 'linear') {
      const result = object(
        await request(
          http,
          name,
          c,
          '/graphql',
          'POST',
          JSON.stringify({ query, variables: { cursor, filter } }),
        ),
      );
      if (result['errors']) return unreadable();
      const viewer = object(object(result['data'])['viewer']);
      owner = idOf(viewer);
      const who = idOf(viewer['organization']) + ':' + owner;
      if (principal && principal !== who) return unreadable();
      principal = who;
      const assigned = object(viewer['assignedIssues']);
      rows = assigned['nodes'];
      const info = object(assigned['pageInfo']);
      cursor = info['hasNextPage'] === false ? null : textIn(info, 'endCursor') || unreadable();
    } else {
      let link = '';
      rows = await request(
        http,
        name,
        c,
        path + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
        'GET',
        undefined,
        {
          headers: (h) => {
            const links = h['link'];
            link = Array.isArray(links) ? links.join(',') : (links ?? '');
          },
        },
      );
      cursor = sentryNext(link);
    }
    if (!Array.isArray(rows) || rows.length > 100) return unreadable();
    for (const row of rows) {
      const v = object(row);
      const belongs =
        name === 'linear'
          ? idOf(v['assignee']) === owner &&
            ['started', 'unstarted', 'backlog', 'triage'].includes(textIn(object(v['state']), 'type'))
          : idOf(v['project']) === owner && v['status'] === 'unresolved';
      if (!belongs) continue;
      issues.push(issue(v, name));
    }
    if (cursor === null || selection !== 'all') break;
  }
  return { principal, issues, limited: cursor !== null };
}

function issue(v: JsonObject, name: Service) {
  const created = Date.parse(textIn(v, name === 'linear' ? 'createdAt' : 'firstSeen'));
  if (!Number.isFinite(created)) return unreadable();
  return { id: idOf(v), title: textIn(v, 'title').slice(0, 500), created };
}

export const issueKey = (name: Service, account: string, page: Page, id: string): string =>
  [name, account, page.principal, id].join(':');
/** Linear has no assignment timestamp. Only a complete prior list can prove a new assignment of an older issue. */
export function newIssues(
  name: Service,
  account: string,
  space: string,
  page: Page,
  state: Json,
  now: number,
): Look {
  const old = isObject(state) ? state : {};
  const seen = new Set(Array.isArray(old['ids']) ? old['ids'] : []);
  const started = typeof old['started'] === 'number' ? old['started'] : now;
  const issues = new Map(page.issues.map((i) => [i.id, i]));
  const labels = readLabels(space, [account]);
  const complete = old['limited'] === false && Array.isArray(old['ids']);
  const firings = [...issues.values()]
    .filter((i) => !seen.has(i.id) && (i.created > started || (name === 'linear' && complete)))
    .map(({ id }) => ({
      key: issueKey(name, account, page, id),
      labels,
      event: { service: name, id },
    }));
  return {
    state: {
      started,
      ids:
        name === 'linear' && old['limited'] === true && !page.limited
          ? [...issues.keys()]
          : [...new Set([...issues.keys(), ...seen])].slice(0, 1000),
      limited: page.limited,
      next: now + 300000,
    },
    firings: Array.isArray(old['ids']) ? firings : [],
    ...(page.limited && old['limited'] !== true
      ? { tells: ['More than 1,000 issues match. Older issues beyond that limit can be missed.'] }
      : {}),
  };
}
export function notices(http: Transport, name: Service): ConnectionDescriptor {
  const id = name + '_notices';
  const linear = name === 'linear';
  const shown = names[name] + ' notices';
  const read = (c: Credentials) => issuePage(http, name, c, 'first');
  return {
    id,
    accountKind: id,
    name: shown,
    group: 'other',
    route: 'built_in',
    signIn: 'key',
    isUntried: true,
    entries: [
      {
        name: 'token',
        label: linear ? 'Read-only personal API key' : 'Token with project and event read access',
        secret: true,
      },
      ...(linear
        ? []
        : [
            { name: 'organization', label: 'Organization slug', secret: false },
            { name: 'project', label: 'Project slug', secret: false },
          ]),
    ],
    can: {
      reads: [linear ? 'newly seen open issues assigned to me' : 'unresolved issues in one project'],
      asks: [],
    },
    note: 'A signed routine checks the first 1,000 issues every five minutes. It reports each issue once and cannot change it.',
    removeBy: 'revoke the key at ' + names[name] + '.',
    mayUse: () => false,
    granted: (_a, _c, _s, use) => Promise.resolve(use === 'read' ? 'yes' : 'no'),
    async identity(_a, c) {
      const { principal } = await read(c);
      return {
        service: id,
        principal,
        shown: linear
          ? 'Linear member ' + principal
          : `Sentry ${slug(c, 'organization')}/${slug(c, 'project')}`,
      };
    },
    async proof(_a, c, identity) {
      if (!identity) await read(c);
      return { account: identity?.shown ?? shown, item: 'The list of issues is available.' };
    },
    health: (_a, c) => healthOf(() => read(c)),
  };
}
