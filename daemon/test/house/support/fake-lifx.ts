import type { Json, JsonObject } from '@xinu/proto';
import type { Answer, Asked, FixtureWeb } from '../../support/fixture-web.ts';

const HOST = 'api.lifx.com';
const json = (status: number, body: Json, headers: Record<string, string> = {}): Answer => ({
  ...{ status, type: 'application/json', body: JSON.stringify(body), headers },
});

export interface FakeLamp {
  id: string;
  label: string;
  group: string;
  power: 'on' | 'off';
  brightness: number;
  color: { hue: number; saturation: number; kelvin: number };
  connected: boolean;
  /** Without one it has whites alone. */
  hasColour: boolean;
}
const COLOUR = /^hue:([\d.]+) saturation:([\d.]+)$/;
const KELVIN = /^kelvin:(\d+)$/;

/**
 * The account of somebody with lamps of this maker, as its public documents have it (api.developer.lifx.com, read
 * 2026-12-25): the list of lights, the state of one, and what is answered to a wrong token, too many requests, a light
 * that nobody has and a body that nobody understands. What a real account does beside that nobody here has seen.
 */
export class FakeLifx {
  readonly lamps = new Map<string, FakeLamp>();
  readonly tokens = new Set<string>();
  /** Answers with this in the place of its own, for as long as it is set. */
  instead: Answer | null = null;
  /** Waited for before a light is set. */
  before: () => Promise<void> = () => Promise.resolve();
  /** What it was asked to set, in order. */
  readonly sets: { id: string; body: JsonObject }[] = [];
  lists = 0;
  readonly #web: FixtureWeb;

  constructor(web: FixtureWeb) {
    this.#web = web;
    web.set(`${HOST}/v1/lights/all`, (_, q) => {
      const no = this.#refused(q, 'GET');
      if (no !== null) return no;
      this.lists += 1;
      // A switch of theirs stands in the same list and has nothing of a light.
      const relay = { id: 'd073d5ffffff', label: 'Wall', connected: true, product: { name: 'LIFX Switch' } };
      return json(200, [...[...this.lamps.values()].map(told), relay]);
    });
  }

  has(id: string, label: string, more: Partial<FakeLamp> = {}): FakeLamp {
    const lamp: FakeLamp = {
      ...{ id, label, group: 'Study', power: 'off', brightness: 0.5, connected: true, hasColour: true },
      color: { hue: 0, saturation: 0, kelvin: 3500 },
      ...more,
    };
    this.lamps.set(id, lamp);
    this.#web.set(`${HOST}/v1/lights/id:${id}/state`, async (_, q) => {
      const no = this.#refused(q, 'PUT');
      if (no !== null) return no;
      await this.before();
      return this.#set(id, JSON.parse(q.body) as JsonObject);
    });
    return lamp;
  }

  #refused(q: Asked, method: string): Answer | null {
    if (this.instead !== null) return this.instead;
    const token = /^Bearer (.+)$/.exec(q.headers.authorization ?? '')?.[1] ?? '';
    if (!this.tokens.has(token)) return json(401, { error: 'Invalid token' });
    return q.method === method ? null : json(404, { error: 'Not found' });
  }
  #set(id: string, body: JsonObject): Answer {
    this.sets.push({ id, body });
    const lamp = this.lamps.get(id);
    if (lamp === undefined) return json(404, { error: 'Could not find light' });
    const said = (status: string): Answer => json(207, { results: [{ id, label: lamp.label, status }] });
    const { power, brightness, color, duration } = body;
    const isWhole =
      (power === undefined || power === 'on' || power === 'off') &&
      (brightness === undefined || (typeof brightness === 'number' && brightness >= 0 && brightness <= 1)) &&
      (color === undefined || (typeof color === 'string' && (COLOUR.test(color) || KELVIN.test(color)))) &&
      (duration === undefined || typeof duration === 'number') &&
      Object.keys(body).every((k) => ['power', 'brightness', 'color', 'duration'].includes(k));
    if (!isWhole) return json(422, { error: 'Validation failed' });
    if (!lamp.connected) return said('offline');
    if (power === 'on' || power === 'off') lamp.power = power;
    if (typeof brightness === 'number') lamp.brightness = brightness;
    if (typeof color === 'string') {
      const [, hue, saturation] = COLOUR.exec(color) ?? [];
      const kelvin = KELVIN.exec(color)?.[1];
      if (hue !== undefined) lamp.color = { ...lamp.color, hue: Number(hue), saturation: Number(saturation) };
      if (kelvin !== undefined) lamp.color = { ...lamp.color, saturation: 0, kelvin: Number(kelvin) };
    }
    return said('ok');
  }
}

/** One entry of the list, with the fields of the documents. */
const told = (l: FakeLamp): JsonObject => ({
  ...{ id: l.id, uuid: `0000-${l.id}`, label: l.label, connected: l.connected, power: l.power },
  ...{ color: l.color, brightness: l.brightness, effect: 'OFF' },
  group: { id: `g-${l.group}`, name: l.group },
  location: { id: 'l-1', name: 'Home' },
  product: {
    ...{ name: l.hasColour ? 'Color 1000' : 'White 800', identifier: 'lifx_a19', company: 'LIFX' },
    capabilities: {
      ...{ has_color: l.hasColour, has_variable_color_temp: true, has_ir: false, has_multizone: false },
      ...{ min_kelvin: 2500, max_kelvin: 9000 },
    },
  },
  ...{ last_seen: '2026-12-25T10:00:00Z', seconds_since_seen: l.connected ? 0 : 90_000 },
});
