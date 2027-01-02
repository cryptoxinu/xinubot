import type { Announced } from './announce.ts';
import { type JsonObject, type Request, Served, type Told } from './served.ts';

// A Home Assistant by its published REST interface (developers.home-assistant.io/docs/api/rest, read 2026-12-28). It does not
// render a template: it answers the one that Xinu Bot sends with what that gives. No real one was asked.

export interface FakeEntity {
  entity_id: string;
  state: string;
  room: string | null;
  attributes: JsonObject;
}

export class FakeHass {
  readonly entities = new Map<string, FakeEntity>();
  readonly tokens = new Set<string>();
  unit = '°C';
  /** What it was asked to do: the action and what stood beside it. */
  readonly acts: string[] = [];
  /** What a camera shows, by its entity. One that has nothing is on and gives no picture. */
  readonly stills = new Map<string, Uint8Array>();
  /** The cameras that were asked for a still, in their order. */
  readonly looks: string[] = [];
  readonly #served = new Served();

  has(entity_id: string, state: string, attributes: JsonObject, room: string | null = null): FakeEntity {
    const made = { entity_id, state, room, attributes };
    this.entities.set(entity_id, made);
    return made;
  }

  answer({ method, path, headers, text }: Request): Told {
    const token = /^Bearer (.+)$/.exec(headers.authorization ?? '')?.[1] ?? '';
    if (!this.tokens.has(token)) return { status: 401, body: '401: Unauthorized' };
    if (method === 'GET' && path === '/api/config')
      return { status: 200, body: { unit_system: { temperature: this.unit }, location_name: 'Home' } };
    if (method === 'POST' && path === '/api/template')
      return { status: 200, body: [...this.entities.values()].map((e) => ({ ...e })) };
    const one = /^\/api\/states\/(.+)$/.exec(path)?.[1];
    if (method === 'GET' && one !== undefined) {
      const e = this.entities.get(one);
      return e === undefined
        ? { status: 404, body: { message: 'Entity not found.' } }
        : { status: 200, body: { ...e } };
    }
    const camera = /^\/api\/camera_proxy\/([a-z0-9_.]+)(?:\?width=\d+&height=\d+)?$/.exec(path)?.[1];
    if (method === 'GET' && camera !== undefined) return this.#shows(camera);
    const [, domain, name] = /^\/api\/services\/(\w+)\/(\w+)$/.exec(path) ?? [];
    if (method !== 'POST' || domain === undefined || name === undefined) return { status: 404, body: null };
    return this.#does(domain, name, JSON.parse(text) as JsonObject);
  }
  #shows(camera: string): Told {
    this.looks.push(camera);
    const e = this.entities.get(camera);
    if (e === undefined) return { status: 404, body: '404: Not Found' };
    if (e.state === 'off') return { status: 503, body: '503: Service Unavailable' };
    const bytes = this.stills.get(camera);
    return bytes === undefined
      ? { status: 500, body: '500 Internal Server Error' }
      : { status: 200, body: null, bytes };
  }
  #does(domain: string, name: string, data: JsonObject): Told {
    const { entity_id, ...more } = data;
    const e = this.entities.get(typeof entity_id === 'string' ? entity_id : '');
    this.acts.push(`${domain}.${name} ${JSON.stringify(data)}`);
    // An entity that is not there is no fault to it: nothing has changed.
    if (e === undefined || !e.entity_id.startsWith(`${domain}.`)) return { status: 200, body: [] };
    if (e.state === 'unavailable') return { status: 500, body: '500 Internal Server Error' };
    if (name === 'turn_on' || name === 'turn_off') e.state = name === 'turn_on' ? 'on' : 'off';
    if (typeof more['brightness_pct'] === 'number')
      e.attributes['brightness'] = Math.round(more['brightness_pct'] * 2.55);
    if ('hs_color' in more) Object.assign(e.attributes, { hs_color: more['hs_color'], color_mode: 'hs' });
    if ('color_temp_kelvin' in more)
      Object.assign(e.attributes, { color_temp_kelvin: more['color_temp_kelvin'], color_mode: 'color_temp' });
    if (typeof more['temperature'] === 'number') e.attributes['temperature'] = more['temperature'];
    if (typeof more['volume_level'] === 'number') e.attributes['volume_level'] = more['volume_level'];
    if (name === 'media_play') e.state = 'playing';
    if (name === 'media_pause') e.state = 'paused';
    // A blind takes its time, and nothing of it is another yet when the answer goes out.
    if (domain === 'cover') {
      e.state = name === 'close_cover' ? 'closing' : 'opening';
      return { status: 200, body: [] };
    }
    return { status: 200, body: [{ ...e }] };
  }

  async on(): Promise<Announced> {
    // What a template gives is text to it, whatever stands in it.
    const port = await this.#served.on((q) => this.answer(q), undefined, 'text/plain; charset=utf-8');
    return {
      ...{ type: '_home-assistant._tcp', name: 'Home', host: 'homeassistant', port },
      text: { location_name: 'Home', version: '2026.12.3' },
    };
  }
  off = (): Promise<void> => this.#served.off();
}
