import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { type IncomingHttpHeaders, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { systemClock } from '../../../src/clock.ts';
import { SHIPPED, type VendorList } from '../../../src/models/vendor-list.ts';
import type { SignIn } from '../../support/sign-in.ts';

export type PainterName = 'openai' | 'google';
export interface Order {
  path: string;
  headers: IncomingHttpHeaders;
  body: JsonObject;
}
/** `cut`: the line breaks after the request was read. `status` and `body`: that answer. */
export type Reply = 'cut' | { status: number; body: JsonObject } | { bytes: Buffer };

/** What a vendor draws, with its marks of origin in the file. */
export const drawn = (n: number): Buffer =>
  Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    Buffer.from(`caBX c2pa made by a model, number ${n}`),
  ]);
export const shaOf = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

/** What one picture of each costs by its published prices, for the tokens below. */
export const COST: Readonly<Record<PainterName, number>> = {
  // 20 tokens of words at 5, and 1056 of a picture at 30.
  openai: 20 * 5 + 1056 * 30,
  // 10 of words at 1.5, 1120 of a picture at 30, and 40 of its thoughts at 7.5.
  google: 15 + 1120 * 30 + 300,
};
const ANSWERS: Readonly<Record<PainterName, (data: string) => JsonObject>> = {
  openai: (b64_json) => ({
    ...{ created: 1, data: [{ b64_json }], output_format: 'png', size: '1024x1024' },
    usage: {
      ...{ input_tokens: 20, input_tokens_details: { text_tokens: 20, image_tokens: 0 } },
      ...{ output_tokens: 1056, total_tokens: 1076 },
    },
  }),
  google: (data) => ({
    ...{ id: 'i-1', status: 'completed', model: 'gemini-nano-banana-3' },
    steps: [
      { type: 'thought', content: [{ type: 'image', mime_type: 'image/png', data: 'AAAA' }] },
      { type: 'model_output', content: [{ type: 'image', mime_type: 'image/png', data }] },
    ],
    usage: {
      ...{ total_input_tokens: 10, total_output_tokens: 1120, total_thought_tokens: 40 },
      output_tokens_by_modality: [{ modality: 'image', tokens: 1120 }],
    },
  }),
};

/** Both ways of asking for a picture, played on this Mac after the published pages of 2026-12-27. */
export class Painters {
  /** The requests for a picture. What a list of models is asked for is not among them. */
  readonly orders: Order[] = [];
  /** What the next ones get. Without any left each gets a new picture. */
  readonly replies: Reply[] = [];
  /** Runs when a request is there and before its answer. */
  before: () => Promise<void> | void = () => undefined;
  readonly pictures: Buffer[] = [];
  readonly #port: number;
  constructor(port: number) {
    this.#port = port;
  }

  /** A sign-in with a key, as the owner makes one: every model of it, up to the usual price. */
  signIn(name: PainterName, more: Partial<SignIn> = {}): Omit<SignIn, 'keyName'> {
    return {
      ...{ id: name === 'openai' ? 'A1' : 'B1', label: name, slug: name, wire: name },
      ...{ baseUrl: `http://127.0.0.1:${this.#port}/${name}`, model: `chat-of-${name}` },
      ...{ everyModel: 30, ...more },
    };
  }
  /** The list that ships, as if it had been read today and its vendors were here. */
  get list(): VendorList {
    const on = new Date(systemClock.now()).toISOString().slice(0, 10);
    return {
      ...SHIPPED,
      vendors: SHIPPED.vendors.map((v) =>
        v.makers === undefined
          ? v
          : {
              ...{ ...v, hosts: [`127.0.0.1:${this.#port}`] },
              ...{
                pricesFrom: { ...v.pricesFrom, on },
                makersFrom: { ...(v.makersFrom ?? v.pricesFrom), on },
              },
            },
      ),
    };
  }

  answer(order: Order): Reply {
    this.orders.push(order);
    return this.replies.shift() ?? { bytes: this.#draw() };
  }
  body(path: string, bytes: Buffer): JsonObject {
    return ANSWERS[path.startsWith('/google') ? 'google' : 'openai'](bytes.toString('base64'));
  }
  #draw(): Buffer {
    const bytes = drawn(this.pictures.length + 1);
    this.pictures.push(bytes);
    return bytes;
  }
}

export async function painters(t: TestContext): Promise<Painters> {
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (b: Buffer) => parts.push(b));
    req.on('end', () => {
      const path = req.url ?? '';
      const say = (status: number, body: JsonObject): void => {
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      };
      if (req.method !== 'POST' || !/\/images\/|\/interactions$/.test(path)) return say(404, { error: {} });
      const body = JSON.parse(Buffer.concat(parts).toString('utf8')) as JsonObject;
      const reply = it.answer({ path, headers: req.headers, body });
      void Promise.resolve(it.before()).then(() => {
        if (reply === 'cut') req.socket.destroy();
        else if ('bytes' in reply) say(200, it.body(path, reply.bytes));
        else say(reply.status, reply.body);
      });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const it = new Painters((server.address() as AddressInfo).port);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return it;
}
