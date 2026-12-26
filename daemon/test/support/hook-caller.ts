import { createHmac } from 'node:crypto';
import { request } from 'node:http';
import type { HookKey, JsonObject } from '@xinu/proto';

export interface Answered {
  status: number;
  body: JsonObject;
}
export interface Call {
  body?: string | Buffer;
  delivery?: string;
  /** UTC seconds. */
  at?: number;
  /** In the place of the signature that belongs to it. */
  signature?: string;
  headers?: Record<string, string>;
  method?: string;
  path?: string;
  /** Sends the headers alone. */
  only?: 'head';
}

/** Another program of this Mac, as somebody writes it who has read the card of the key and nothing else. */
export class HookCaller {
  readonly key: HookKey;
  readonly #now: () => number;
  #n = 0;

  constructor(key: HookKey, now: () => number) {
    this.key = key;
    this.#now = now;
  }

  signed(c: Call): { headers: Record<string, string>; body: Buffer } {
    const { body = '{}', delivery = `delivery-${++this.#n}`, at = Math.floor(this.#now() / 1000) } = c;
    const bytes = Buffer.from(body);
    const mac = createHmac('sha256', this.key.key).update(`${at}.${delivery}.`).update(bytes).digest('hex');
    const [time = '', id = '', signature = ''] = this.key.headers;
    return {
      headers: { [time]: String(at), [id]: delivery, [signature]: c.signature ?? `v1=${mac}`, ...c.headers },
      body: bytes,
    };
  }

  call(c: Call = {}): Promise<Answered> {
    const { headers, body } = this.signed(c);
    return this.send(headers, body, c);
  }

  send(headers: Record<string, string>, body: Buffer, c: Call = {}): Promise<Answered> {
    const { promise, resolve, reject } = Promise.withResolvers<Answered>();
    const url = new URL(c.path ?? '', this.key.address);
    const req = request(url, { method: c.method ?? 'POST', headers, agent: false }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (d: Buffer) => parts.push(d));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        try {
          resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) as JsonObject });
        } catch {
          reject(new Error(`${res.statusCode} without JSON: "${text}"`));
        }
        req.destroy();
      });
    });
    req.on('error', reject);
    if (c.only === 'head') req.flushHeaders();
    // Node says nothing of the length of a body behind a GET, so the server would take it for a second, broken request.
    else if (c.method === 'GET') req.end();
    else req.end(body);
    return promise;
  }
}
