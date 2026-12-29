import type { Announced } from './announce.ts';
import { type Json, type JsonObject, type Request, Served, type Told } from './served.ts';

// A device of Shelly from its second generation on, as its published interface has it (shelly-api-docs.shelly.cloud, read
// 2026-12-28): JSON-RPC over plain HTTP at /rpc. No real one was asked.

export interface FakeOutput {
  sort: 'switch' | 'light' | 'cover';
  name: string | null;
  status: JsonObject;
}

export class FakeShelly {
  readonly id: string;
  readonly outputs: FakeOutput[];
  readonly app: string;
  name: string | null;
  /** The owner has given it a password. */
  isShut = false;
  /** What it was asked to do, by method and parameters. */
  readonly acts: string[] = [];
  readonly #served = new Served();

  constructor(id: string, app: string, outputs: FakeOutput[], name: string | null = null) {
    [this.id, this.app, this.outputs, this.name] = [id, app, outputs, name];
  }

  answer({ method, path, text }: Request): Told {
    if (this.isShut) return { status: 401, body: null };
    if (method !== 'POST' || path !== '/rpc') return { status: 404, body: null };
    const {
      id,
      method: asks,
      params,
    } = JSON.parse(text) as { id: number; method: string; params: JsonObject };
    const result = this.#does(asks, params);
    const said =
      result === undefined
        ? { error: { code: -105, message: 'Argument id, value 9 not found!' } }
        : { result };
    return { status: 200, body: { id, src: this.id, ...said } };
  }
  /** Undefined: there is no such thing on it. */
  #does(method: string, params: JsonObject): Json | undefined {
    const all = (of: (o: FakeOutput, n: number) => Json): JsonObject =>
      Object.fromEntries(
        this.outputs.map((o, i) => [`${o.sort}:${this.#number(i)}`, of(o, this.#number(i))]),
      );
    if (method === 'Shelly.GetDeviceInfo')
      return { name: this.name, id: this.id, mac: 'A8032ABE54DC', gen: 2, app: this.app, auth_en: false };
    if (method === 'Shelly.GetStatus')
      return { ...all((o, id) => ({ id, ...o.status })), sys: { uptime: 60 } };
    if (method === 'Shelly.GetConfig') return { ...all((o, id) => ({ id, name: o.name })), sys: {} };
    const [sort = '', what = ''] = method.split('.');
    const at = this.outputs.findIndex(
      (o, i) => o.sort === sort.toLowerCase() && this.#number(i) === params['id'],
    );
    const o = this.outputs[at];
    if (o === undefined) return undefined;
    if (what === 'GetStatus') return { id: this.#number(at), ...o.status };
    this.acts.push(`${method} ${JSON.stringify(params)}`);
    const was = o.status['output'] ?? null;
    if (what === 'Set') {
      if (typeof params['on'] === 'boolean') o.status['output'] = params['on'];
      if (typeof params['brightness'] === 'number') o.status['brightness'] = params['brightness'];
      return sort === 'Light' ? null : { was_on: was };
    }
    if (sort !== 'Cover') return undefined;
    if (what === 'Stop') o.status['state'] = 'stopped';
    else o.status['state'] = what === 'Open' ? 'opening' : 'closing';
    return null;
  }
  /** Each sort is counted by itself. */
  #number(at: number): number {
    return this.outputs.slice(0, at).filter((o) => o.sort === this.outputs[at]?.sort).length;
  }

  async on(): Promise<Announced> {
    const port = await this.#served.on((q) => this.answer(q));
    return {
      ...{ type: '_shelly._tcp', name: this.id, host: this.id, port },
      text: { gen: '2', app: this.app, ver: '1.4.4' },
    };
  }
  off = (): Promise<void> => this.#served.off();
}
