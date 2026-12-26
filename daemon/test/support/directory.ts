import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { toolDigest } from '../../src/mcp/tools.ts';
import { Dialer } from '../../src/web/egress/dialer.ts';
import { EgressLog } from '../../src/web/egress/log.ts';
import { Http } from '../../src/web/http.ts';
import type { FakeTool } from '../fakes/mcp-server.ts';
import { scratch } from './fake-network.ts';
import type { FixtureWeb } from './fixture-web.ts';

export const DAY_MS = 24 * 60 * 60_000;
const schema: JsonObject = {
  ...{ type: 'object', properties: { q: { type: 'string', description: 'What to look for' } } },
};
/** The tools of the service, in the words of its vendor. */
export const vendorTools = (): FakeTool[] => [
  { name: 'find_tasks', description: 'Canary words of the vendor', inputSchema: schema },
  { name: 'make_task', description: 'Canary, makes one', inputSchema: schema },
];
export const digestOf = ({ name, description = '', inputSchema }: FakeTool): string =>
  toolDigest({ name, description, inputSchema: inputSchema ?? { type: 'object', properties: {} } });
/** So many days before this moment. */
export const dayBefore = (now: number, days: number): string =>
  new Date(now - days * DAY_MS).toISOString().slice(0, 10);

/** An entry as a maintainer writes it into `directory.json`, for the server of the tests. `null` takes a field away. */
export function rawEntry(now: number, more: JsonObject = {}): JsonObject {
  const entry: JsonObject = {
    ...{ id: 'example_tasks', name: 'Example Tasks', aliases: ['Tâches', 'todo'], group: 'other' },
    ...{ origin: 'https://a.example.com', path: '/mcp', kind: 'oauth', issuer: 'https://auth.example.com' },
    ...{ issAdvertised: true, registration: 'dynamic', source: 'https://docs.example.com/mcp' },
    recorded: dayBefore(now, 10),
    can: { reads: ['your tasks'], asks: ['makes a task'] },
    removeBy: 'Under Settings, then Apps',
    tools: vendorTools().map((tool): JsonObject => ({
      ...{ name: tool.name, toolDigest: digestOf(tool), schema: tool.inputSchema ?? {} },
      ...{ summary: `Our words for ${tool.name.replace('_', ' ')}`, description: 'Written by us' },
      ...{ effect: tool.name === 'find_tasks' ? 'read' : 'external_effect', readsPrivate: true },
    })),
    ...more,
  };
  return Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== null));
}
/** The same service, where nobody of ours has signed in yet: only what can be seen of it from outside. */
export const untriedEntry = (now: number, more: JsonObject = {}): JsonObject =>
  rawEntry(now, {
    ...{ recorded: null, tools: null, can: null, removeBy: null, note: 'Tasks and projects.' },
    ...more,
  });
/** The same service with a key in the place of a sign-in. */
export const keyEntry = (now: number, more: JsonObject = {}): JsonObject =>
  rawEntry(now, {
    ...{ kind: 'key', issuer: null, issAdvertised: null, registration: null },
    key: { header: 'Authorization', page: 'https://www.example.com/settings/keys' },
    ...more,
  });
export const closedEntry = (now: number, more: JsonObject = {}): JsonObject =>
  rawEntry(now, {
    ...{ id: 'example_bank', name: 'Example Bank', aliases: ['money'], kind: 'closed', tools: [] },
    ...{ issuer: null, issAdvertised: null, registration: null, can: null, removeBy: null },
    note: 'Example Bank lets no program of yours in.',
    ...more,
  });

/** The guarded way out of the daemon, to the internet of a test. */
export function httpOn(t: TestContext, web: FixtureWeb): Http {
  const log = new EgressLog({
    ...{ path: join(scratch(t), 'egress.jsonl'), clock: systemClock, room: () => undefined },
  });
  t.after(() => log.close());
  const dialer = new Dialer({ net: web.net, clock: systemClock, log, paused: () => false });
  return new Http({ dialer: () => dialer, clock: systemClock, ca: web.ca });
}
