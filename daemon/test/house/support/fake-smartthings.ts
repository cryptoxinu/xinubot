import type { Json, JsonObject } from '@xinu/proto';
import type { Request, Told } from '../../../../fakes/house/index.ts';

export interface FakeThing {
  deviceId: string;
  label: string;
  category: string;
  roomId: string;
  isOffline?: true;
  /** By capability, then by attribute. */
  status: Record<string, Record<string, { value: Json; unit?: string; timestamp?: string }>>;
}
export const idOf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PLACE = idOf(900);

/**
 * The cloud of SmartThings as its public documents have it (developer.smartthings.com/docs/api/public, read 2026-12-28):
 * devices in pages with their last states, the rooms of a place, and commands, which it only takes and hands on.
 */
export class FakeSmartThings {
  readonly things: FakeThing[] = [];
  readonly tokens = new Set<string>();
  readonly rooms = new Map<string, string>();
  readonly commands: JsonObject[] = [];

  answer({ method, path, headers, text }: Request): Told {
    const token = /^Bearer (.+)$/.exec(headers.authorization ?? '')?.[1] ?? '';
    if (!this.tokens.has(token)) return { status: 401, body: null };
    const url = new URL(path, 'https://api.smartthings.com');
    if (method === 'GET' && url.pathname === '/v1/devices') return this.#page(url.searchParams);
    if (method === 'GET' && url.pathname === `/v1/locations/${PLACE}/rooms`)
      return {
        status: 200,
        body: { items: [...this.rooms].map(([roomId, name]) => ({ roomId, name })), _links: {} },
      };
    const [, id, what] = /^\/v1\/devices\/([^/]+)\/(commands|components\/main\/status)$/.exec(path) ?? [];
    const thing = this.things.find((x) => x.deviceId === id);
    if (thing === undefined) return { status: 403, body: { error: { code: 'ForbiddenError' } } };
    if (what !== 'commands') return { status: 200, body: thing.status };
    const { commands } = JSON.parse(text) as { commands: JsonObject[] };
    this.commands.push(...commands);
    for (const c of commands) this.#does(thing, c);
    return { status: 200, body: { results: commands.map((_, n) => ({ id: idOf(n), status: 'ACCEPTED' })) } };
  }
  #page(q: URLSearchParams): Told {
    const [max, page] = [Number(q.get('max')), Number(q.get('page'))];
    const items = this.things.slice(page * max, (page + 1) * max).map((x) => ({
      ...{ deviceId: x.deviceId, name: 'c2c-device', label: x.label, locationId: PLACE, roomId: x.roomId },
      ...(q.get('includeHealth') === 'true'
        ? { healthState: { state: x.isOffline === true ? 'OFFLINE' : 'ONLINE' } }
        : {}),
      components: [
        {
          ...{ id: 'main', label: 'main', categories: [{ name: x.category, categoryType: 'manufacturer' }] },
          capabilities: Object.entries(x.status).map(([id, status]) => ({ id, version: 1, status })),
        },
      ],
    }));
    const hasMore = (page + 1) * max < this.things.length;
    const next = { href: `https://api.smartthings.com/v1/devices?max=${max}&page=${page + 1}` };
    return { status: 200, body: { items, _links: hasMore ? { next } : {} } };
  }
  #does({ status }: FakeThing, { capability, command, arguments: given }: JsonObject): void {
    if (capability === 'switch') status['switch'] = { switch: { value: command ?? null } };
    if (command === 'setLevel') status['switchLevel'] = { level: { value: (given as Json[])[0] ?? 0 } };
  }
}
