import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { HouseActAnswer, HousePart, JsonObject } from '@xinu/proto';
import type { Tx } from '../../../src/store/index.ts';
import { type Journey, app, journey } from '../../support/connections-journey.ts';
import { until } from '../../support/model-lab.ts';
import type { Turn } from '../../support/scripted-provider/script.ts';
import { act, now } from './with-daemon.ts';

/** As a bot writes it from the documents of a maker that nothing here knows. */
export const HALDEN: JsonObject = {
  ...{ v: 1, slug: 'own_halden', name: 'Halden', origin: 'https://api.example.com' },
  key: {
    ...{ label: 'Halden key', removeBy: 'delete it in the Halden app.' },
    ...{ header: 'X-Halden-Key', value: '{key}' },
  },
  things: {
    request: { method: 'GET', path: '/v1/things' },
    ...{ each: '/things', id: '/id', name: '/name', room: '/room', kind: 'light' },
    answers: { at: '/online', is: [true] },
  },
  abilities: {
    power: {
      set: { method: 'PUT', path: '/v1/things/{thing}', body: { on: '{value}' } },
      slots: { value: { is: { on: true, off: false } } },
      answer: { at: '/done', is: { true: 'confirmed', false: 'no_answer' } },
      read: { at: '/on', is: { true: 'on', false: 'off' } },
    },
  },
};
export const but = (more: JsonObject): JsonObject => ({ ...HALDEN, ...more });
export const keyBut = (more: JsonObject): JsonObject =>
  but({ key: { ...(HALDEN['key'] as JsonObject), ...more } });

export const KEY = 'canary-key-7c21';
export const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
export const describe = (description: JsonObject): Turn =>
  call('tool_call', { op: 'call', name: 'house', operation: 'describe', args: { description } });
export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
export interface FakeThing {
  id: string;
  name: string;
  on: boolean;
  online: boolean;
  room?: string;
}
export const copyIn = (d: Journey['d']): string => join(d.root, 'home/house/connectors/own_halden.json');
/** Signs what waits for a yes, and the bot ends its work. */
export async function signs(d: Journey['d']): Promise<void> {
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
}
/** The owner types the key on the form, and the maker is asked with it. Gives the account. */
export async function connects(d: Journey['d']): Promise<string> {
  const a = app(d.phone);
  const { id } = await a.add('house_maker.own_halden', 'personal');
  await a.enter(id, 'key', KEY);
  assert.equal((await a.check(id))['status'], 'connected');
  return id;
}
/** One tap in Connections, and all of it has gone. */
export async function takesAway(d: Journey['d'], id: string): Promise<void> {
  await d.phone.change('DELETE', `/accounts/${id}`);
  await until('the account is gone', () => d.rows('SELECT 1 FROM accounts WHERE id = ?', id).length === 0);
}
/** As after an update whose check refuses what the owner has signed: it is of a kind that no bot may describe. */
export const unread = (t: Tx): void =>
  void t
    .prepare(
      `UPDATE meta SET value = json_set(value, '$.text', replace(value ->> '$.text', '"kind": "light"', '"kind": "lock"'))
       WHERE key GLOB 'house_connector:*'`,
    )
    .run([]);
export const keptIn = (d: Journey['d']): unknown[] =>
  d.rows("SELECT key FROM meta WHERE key GLOB 'house_connector:*'").map((m) => m['key']);
/** The one lamp, in the hand of the owner and in that of a bot. */
export function hands(d: Journey['d']) {
  const lamp = (): HousePart => now(d).parts[0] ?? assert.fail('there is no lamp');
  const tap = async (value: string): Promise<string | undefined> => {
    const said = await act<HouseActAnswer>(d, { part: lamp().id, ability: 'power', value, tTap: Date.now() });
    return said.outcomes[0]?.result;
  };
  const byBot = async (value: string): Promise<string | undefined> => {
    const { acts } = d.host.port('house');
    const target = { part: lamp().id, ability: 'power' as const, value };
    const started = d.store.tx((x) => acts.start(x, [target], { cause: 'bot:run_1', reach: 'lost' }));
    const [no] = started.outcomes;
    return no?.result ?? (await acts.ended(started.rows[0]?.id ?? 0))?.result;
  };
  return { lamp, tap, byBot };
}
/** The owner says in the app what each thing moves of which only a bot has said it. */
export async function saysWhat(d: Journey['d'], runs = 'a lamp'): Promise<void> {
  for (const { id, limits } of now(d).parts)
    if (limits.unsaid === true) await d.phone.change('PATCH', `/house/parts/${id}`, { runs });
}
/** A connector that the owner has signed and typed his key for, and the maker behind it. */
export async function connected(t: TestContext, turns: Turn[] = [], description = HALDEN, isSaid = true) {
  const j = await journey(t, [describe(description), says('It is described.'), ...turns]);
  const { d, web } = j;
  const things: FakeThing[] = [{ id: 'l1', name: 'Hall lamp', room: 'Hall', on: false, online: true }];
  /** What the maker was asked, in order. */
  const asked: string[] = [];
  const answers = (version: string): void => {
    web.set(`api.example.com/${version}/things`, () => {
      asked.push(`${version} list`);
      return { type: 'application/json', body: JSON.stringify({ things }) };
    });
    web.set(`api.example.com/${version}/things/l1`, (_, q) => {
      const { on } = JSON.parse(q.body) as { on: boolean };
      asked.push(`${version} ${on ? 'on' : 'off'}`);
      if (things[0] !== undefined) things[0].on = on;
      return { type: 'application/json', body: JSON.stringify({ done: true }) };
    });
  };
  answers('v1');
  answers('v2');
  /** The next word on the lamp in this version comes when the test says so. */
  const holds = (version: string): { isAsked: () => boolean; ends: () => void } => {
    const [path, held] = [`api.example.com/${version}/things/l1`, Promise.withResolvers<undefined>()];
    let isAsked = false;
    web.set(path, async () => {
      isAsked = true;
      await held.promise;
      return { type: 'application/json', body: JSON.stringify({ done: true }) };
    });
    return { isAsked: () => isAsked, ends: () => held.resolve(undefined) };
  };
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'I have Halden lamps.'), 'needs_owner', d.lines.slice(-8).join(''));
  await signs(d);
  const a = app(d.phone);
  const id = await connects(d);
  await until('its lamp is in the house', () => now(d).parts.length === 1);
  await until('its copy is in home/', () => existsSync(copyIn(d)));
  if (isSaid) await saysWhat(d);
  return { ...j, ...hands(d), a, id, asked, holds, things, thread };
}
export const services = async (d: Journey['d']): Promise<string[]> =>
  (await app(d.phone).list()).services.map((s) => s.id).filter((s) => s.startsWith('house_maker.own'));
