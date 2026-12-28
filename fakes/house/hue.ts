import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Announced } from './announce.ts';
import { type Json, type JsonObject, type Request, Served, type Told } from './served.ts';

// A Hue bridge as its published interface has it (developers.meethue.com, read 2026-12-28): TLS with a certificate of its
// own that names it, a key for whoever asks within 30 seconds after its button was pressed, and the resources of the second
// version that Xinu Bot reads. No real one was asked.

export interface FakeHueLamp {
  readonly id: string;
  readonly device: string;
  name: string;
  room: string;
  on: boolean;
  brightness: number;
  /** In which of the two it is. */
  look: { xy: { x: number; y: number } } | { mirek: number };
  isPlug: boolean;
  isThere: boolean;
}

/** One that signs for itself, with the name of the bridge as Hue writes it. */
function certificate(name: string): { key: string; cert: string } {
  const folder = mkdtempSync(join(tmpdir(), 'fake-hue-'));
  const file = (n: string): string => join(folder, n);
  try {
    execFileSync(
      'openssl',
      [
        ...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
        ...['-days', '2', '-subj', `/C=NL/O=Philips Hue/CN=${name}`],
        ...['-keyout', file('key'), '-out', file('cert')],
      ],
      { stdio: 'ignore' },
    );
    return { key: readFileSync(file('key'), 'utf8'), cert: readFileSync(file('cert'), 'utf8') };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export class FakeHue {
  readonly lamps: FakeHueLamp[] = [];
  readonly keys = new Set<string>();
  /** What it has handed out, each time the button was pressed. */
  readonly given: JsonObject[] = [];
  /** Somebody has pressed the button a moment ago. */
  isPressed = false;
  /** What it was asked, as method and path, and the body of each act behind it. */
  readonly asked: string[] = [];
  readonly id: string;
  readonly #served = new Served();

  constructor(id = 'ecb5fafffe0a1b2c') {
    this.id = id;
  }

  lamp(name: string, o: Partial<FakeHueLamp> = {}): FakeHueLamp {
    const made: FakeHueLamp = {
      ...{ id: randomUUID(), device: randomUUID(), name, room: 'Study', on: false, brightness: 50 },
      ...{ look: { mirek: 366 }, isPlug: false, isThere: true },
      ...o,
    };
    this.lamps.push(made);
    return made;
  }

  answer({ method, path, headers, text }: Request): Told {
    const body = (text === '' ? {} : JSON.parse(text)) as JsonObject;
    this.asked.push(`${method} ${path}${method === 'PUT' ? ` ${text}` : ''}`);
    if (method === 'POST' && path === '/api') return this.#key(body);
    const key = headers['hue-application-key'];
    if (typeof key !== 'string' || !this.keys.has(key))
      return { status: 403, body: { errors: [{ description: 'unauthorized user' }], data: [] } };
    const [what = '', id] = path.replace('/clip/v2/resource/', '').split('/');
    if (method === 'PUT' && what === 'light') return this.#set(id, body);
    const lists: Readonly<Record<string, () => Json[]>> = {
      light: () => this.lamps.filter((l) => id === undefined || l.id === id).map(light),
      device: () => this.lamps.map(device),
      zigbee_connectivity: () => this.lamps.map(link),
      room: () => this.#rooms(),
    };
    const list = lists[what]?.();
    if (list === undefined || (id !== undefined && list.length === 0))
      return { status: 404, body: { errors: [{ description: 'Not Found' }], data: [] } };
    return { status: 200, body: { errors: [], data: list } };
  }
  #key(body: JsonObject): Told {
    if (typeof body['devicetype'] !== 'string' || !/^[^#]{1,20}#[^#]{1,19}$/.test(body['devicetype']))
      return { status: 200, body: [{ error: { type: 7, address: '/', description: 'invalid value' } }] };
    if (!this.isPressed)
      return {
        status: 200,
        body: [{ error: { type: 101, address: '', description: 'link button not pressed' } }],
      };
    const username = randomBytes(30).toString('base64url').replaceAll('_', '-');
    this.keys.add(username);
    // The second key is for streaming light to it, and comes only when it is asked for.
    const second = body['generateclientkey'] === true ? { clientkey: randomBytes(16).toString('hex') } : {};
    this.given.push({ username, ...second });
    return { status: 200, body: [{ success: { username, ...second } }] };
  }
  #set(id: string | undefined, body: JsonObject): Told {
    const lamp = this.lamps.find((l) => l.id === id);
    if (lamp === undefined)
      return { status: 404, body: { errors: [{ description: 'Not Found' }], data: [] } };
    const { on, dimming, color, color_temperature: white } = body as Record<string, JsonObject | undefined>;
    if (typeof on?.['on'] === 'boolean') lamp.on = on['on'];
    if (typeof dimming?.['brightness'] === 'number') lamp.brightness = dimming['brightness'];
    if (color !== undefined) lamp.look = { xy: color['xy'] as { x: number; y: number } };
    if (typeof white?.['mirek'] === 'number') lamp.look = { mirek: white['mirek'] };
    return { status: 200, body: { errors: [], data: [{ rid: lamp.id, rtype: 'light' }] } };
  }
  #rooms(): Json[] {
    return [...new Set(this.lamps.map((l) => l.room))].map((name) => ({
      ...{ id: randomUUID(), type: 'room', metadata: { name, archetype: 'office' }, services: [] },
      children: this.lamps.filter((l) => l.room === name).map((l) => ({ rid: l.device, rtype: 'device' })),
    }));
  }

  /** It listens, with a new certificate each time, as after it was reset. */
  async on(): Promise<Announced> {
    const port = await this.#served.on((q) => this.answer(q), certificate(this.id));
    return {
      ...{ type: '_hue._tcp', name: `Hue Bridge - ${this.id.slice(-6).toUpperCase()}`, host: this.id, port },
      text: { bridgeid: this.id, modelid: 'BSB002' },
    };
  }
  off = (): Promise<void> => this.#served.off();
}

const light = (l: FakeHueLamp): Json => ({
  ...{ id: l.id, type: 'light', owner: { rid: l.device, rtype: 'device' }, mode: 'normal' },
  metadata: { name: l.name, archetype: l.isPlug ? 'plug' : 'sultan_bulb' },
  on: { on: l.on },
  ...(l.isPlug
    ? {}
    : {
        dimming: { brightness: l.brightness, min_dim_level: 0.2 },
        color: { xy: 'xy' in l.look ? l.look.xy : { x: 0.4573, y: 0.41 }, gamut_type: 'C' },
        color_temperature: {
          mirek: 'mirek' in l.look ? l.look.mirek : null,
          mirek_valid: 'mirek' in l.look,
          mirek_schema: { mirek_minimum: 153, mirek_maximum: 500 },
        },
      }),
});
const device = (l: FakeHueLamp): Json => ({
  ...{
    id: l.device,
    type: 'device',
    metadata: { name: l.name, archetype: l.isPlug ? 'plug' : 'sultan_bulb' },
  },
  product_data: {
    ...{ manufacturer_name: 'Signify Netherlands B.V.', certified: true },
    product_name: l.isPlug ? 'Hue smart plug' : 'Hue color lamp',
  },
  services: [{ rid: l.id, rtype: 'light' }],
});
const link = (l: FakeHueLamp): Json => ({
  ...{ id: randomUUID(), type: 'zigbee_connectivity', owner: { rid: l.device, rtype: 'device' } },
  status: l.isThere ? 'connected' : 'connectivity_issue',
});
