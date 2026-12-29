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
  issues: { id: string; title: string }[];
}
export const names = { linear: 'Linear', sentry: 'Sentry' };
const object = (v: Json | undefined): JsonObject => (isObject(v) ? v : unreadable());
function idOf(v: Json | undefined): string {
  const id = textIn(object(v), 'id');
  return /^[a-zA-Z0-9_-]{1,64}$/.test(id) ? id : unreadable();
}
const query = `query MyIssues {
 viewer { id organization { id }
 assignedIssues(first:100, orderBy:updatedAt, filter:{state:{type:{nin:["completed","canceled"]}}}) {
 nodes { id title assignee { id } state { type } }
 } }
}`;
function slug(c: Credentials, k: string): string {
  const v = c.entry(k);
  if (!v || !/^[-a-zA-Z0-9_]{1,64}$/.test(v)) throw new ConnectionError('key_missing');
  return v;
}
export async function issuePage(http: Transport, name: Service, c: Credentials): Promise<Page> {
  let principal: string;
  let rows: Json | undefined;
  let belongs: (v: JsonObject) => boolean;
  if (name === 'linear') {
    const result = object(await request(http, name, c, '/graphql', 'POST', JSON.stringify({ query })));
    if (result['errors']) return unreadable();
    const viewer = object(object(result['data'])['viewer']);
    const id = idOf(viewer);
    principal = idOf(viewer['organization']) + ':' + id;
    rows = object(viewer['assignedIssues'])['nodes'];
    belongs = (v) =>
      idOf(v['assignee']) === id &&
      ['started', 'unstarted', 'backlog', 'triage'].includes(textIn(object(v['state']), 'type'));
  } else {
    const org = slug(c, 'organization');
    const project = object(await request(http, name, c, `/api/0/projects/${org}/${slug(c, 'project')}/`));
    const id = idOf(project);
    if (!/^\d+$/.test(id)) return unreadable();
    principal = idOf(project['organization']) + ':' + id;
    rows = await request(
      http,
      name,
      c,
      `/api/0/organizations/${org}/issues/?project=${id}&query=is%3Aunresolved&sort=new&per_page=100`,
    );
    belongs = (v) => idOf(v['project']) === id && v['status'] === 'unresolved';
  }
  if (!Array.isArray(rows) || rows.length > 100) return unreadable();
  const issues = rows
    .map(object)
    .filter(belongs)
    .map((v) => ({ id: idOf(v), title: textIn(v, 'title').slice(0, 500) }));
  return { principal, issues };
}

export const issueKey = (name: Service, account: string, page: Page, id: string): string =>
  [name, account, page.principal, id].join(':');
export function newIssues(name: Service, account: string, space: string, page: Page, state: Json): Look {
  const seen = new Set(Array.isArray(state) ? state : []);
  const ids = [...new Set(page.issues.map((v) => v.id))];
  const labels = readLabels(space, [account]);
  return {
    state: [...new Set([...ids, ...seen])].slice(0, 500),
    firings:
      state === null
        ? []
        : ids
            .filter((id) => !seen.has(id))
            .map((id) => ({ key: issueKey(name, account, page, id), labels, event: { service: name, id } })),
  };
}

export function notices(http: Transport, name: Service): ConnectionDescriptor {
  const id = name + '_notices';
  const linear = name === 'linear';
  const shown = names[name] + ' notices';
  const read = (c: Credentials) => issuePage(http, name, c);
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
    can: { reads: [linear ? 'open issues assigned to you' : 'unresolved issues in one project'], asks: [] },
    note: 'A signed routine checks the first 100 issues every five minutes. It reports each new issue once. It cannot change them.',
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
