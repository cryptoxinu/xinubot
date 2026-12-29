import { generateKeyPairSync, sign } from 'node:crypto';
import type { TestContext } from 'node:test';
import { WebSocket } from 'ws';
import type { FixtureWeb } from '../../support/fixture-web.ts';
import { until } from '../../support/model-lab.ts';
import { BOTS_NUMBER } from './office.ts';

/** Where the owner's own way from outside leads in. Nothing really goes there: this file knocks at the door itself. */
export const OUTSIDE = 'https://phone.example.com/';
const API = 'api.telnyx.com';
/** The connection that the owner has made there. */
export const APP = '1234567890';
const PIECE = 160;
const QUIET = Buffer.alloc(PIECE, 0xff);
/** A loud tone, as the mu-law has it. */
const LOUD = Buffer.from(Array.from({ length: PIECE }, (_, i) => (i % 16 < 8 ? 0x10 : 0x90)));

export interface FakeCall {
  id: string;
  to: string;
  order: Record<string, unknown>;
  /** What was done with it, in its order. */
  actions: string[];
  /** So many bytes were played to whoever is there. */
  played: number;
  cleared: number;
  isOver: boolean;
  ws: WebSocket | null;
}
export interface FakeTelnyx {
  publicKey: string;
  calls: FakeCall[];
  numbers: string[];
  /** What a look-up says of a number. */
  kind: string;
  /** Every request is refused, as after the account was closed. */
  isClosed: boolean;
  /** It takes an order, and its answer to that is lost. */
  losesAnswer: boolean;
  /** The next questions for a call that runs do not show it yet. */
  hides: number;
  /** The next action of each of these names is done, and the answer to it is lost. */
  loses: string[];
  /** The next action of each of these names is not done, and nobody is told why. */
  fails: string[];
  /** Accept hangup without ending the call or sending an event. */
  ignoresHangup: boolean;
  statusReads: number;
  status: 'offline' | 'incomplete' | 'ok';
  /** Marks come back only when the test says so. */
  isSlow: boolean;
  newest(): FakeCall;
  /** The service tells something. Gives the status of the answer. */
  tells(type: string, payload: Record<string, unknown>, o?: { forged?: true }): Promise<number>;
  /** Somebody answers: the service says so, and its sound comes. */
  picksUp(c: FakeCall): Promise<void>;
  opensSound(c: FakeCall): Promise<void>;
  /** Somebody speaks for so long, and pauses. */
  speaks(c: FakeCall, ms?: number): void;
  presses(c: FakeCall, digit: string): void;
  /** What was played has been heard. */
  heard(c: FakeCall): void;
  hangsUp(c: FakeCall, cause?: string): Promise<void>;
  /** Somebody calls this number of the bot. */
  rings(from: string): Promise<FakeCall>;
}

/** Telnyx, by its documents: its requests, its signed messages, and the sound of a call. */
export function fakeTelnyx(t: TestContext, web: FixtureWeb, port: number): FakeTelnyx {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const strange = generateKeyPairSync('ed25519').privateKey;
  const marks = new Map<FakeCall, string[]>();
  const heads = (rest: string, key = privateKey): Record<string, string> => {
    const at = String(Math.floor(Date.now() / 1000));
    const signature = sign(null, Buffer.from(`${at}|${rest}`), key).toString('base64');
    return { 'telnyx-signature-ed25519': signature, 'telnyx-timestamp': at };
  };
  const json = (data: unknown, status = 200) => ({
    ...{ status, type: 'application/json', body: JSON.stringify({ data }) },
  });
  const made = (to: string, order: Record<string, unknown>): FakeCall => {
    const c: FakeCall = {
      ...{ id: `v3:made-up-${String(x.calls.length + 1)}`, to, order, actions: [] },
      ...{ played: 0, cleared: 0, isOver: false, ws: null },
    };
    x.calls.push(c);
    return c;
  };
  const sends = (c: FakeCall, m: unknown): void => c.ws?.send(JSON.stringify(m));
  const plays = (c: FakeCall, piece: Buffer, n: number): void => {
    for (let i = 0; i < n; i += 1)
      sends(c, { event: 'media', media: { track: 'inbound', payload: piece.toString('base64') } });
  };
  const back = (c: FakeCall): void => {
    for (const name of marks.get(c)?.splice(0) ?? []) sends(c, { event: 'mark', mark: { name } });
  };

  const x: FakeTelnyx = {
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64'),
    ...{ calls: [], numbers: [BOTS_NUMBER], kind: 'fixed line', isClosed: false, isSlow: false },
    ...{
      losesAnswer: false,
      hides: 0,
      loses: [],
      fails: [],
      ignoresHangup: false,
      statusReads: 0,
      status: 'ok',
    },
    newest: () => x.calls.at(-1) ?? raise('nobody was called'),
    async tells(type, payload, o = {}) {
      const body = JSON.stringify({ data: { record_type: 'event', event_type: type, payload } });
      const { status } = await fetch(`http://127.0.0.1:${String(port)}/v1/phone/events`, {
        ...{ method: 'POST', body, headers: heads(body, o.forged === true ? strange : privateKey) },
      });
      return status;
    },
    async picksUp(c) {
      await x.tells('call.answered', { call_control_id: c.id });
      await x.opensSound(c);
    },
    async opensSound(c) {
      const { host } = new URL(OUTSIDE);
      const ws = new WebSocket(`ws://127.0.0.1:${String(port)}/v1/phone/sound`, {
        headers: heads(`wss://${host}/v1/phone/sound`),
      });
      t.after(() => ws.terminate());
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      ws.on('error', () => undefined);
      c.ws = ws;
      ws.on('message', (data: Buffer) => {
        const m = JSON.parse(data.toString()) as Record<string, Record<string, string> | string>;
        if (m['event'] === 'media')
          c.played += Buffer.from((m['media'] as Record<string, string>)['payload'] ?? '', 'base64').length;
        else if (m['event'] === 'mark') {
          marks.set(c, [...(marks.get(c) ?? []), (m['mark'] as Record<string, string>)['name'] ?? '']);
          if (!x.isSlow) back(c);
        } else if (m['event'] === 'clear') {
          c.cleared += 1;
          back(c);
        }
      });
      sends(c, { event: 'connected', version: '1.0.0' });
      sends(c, { event: 'start', start: { call_control_id: c.id } });
      // Its sound never stops, whether or not anybody speaks.
      const quiet = setInterval(() => plays(c, QUIET, 5), 100);
      ws.on('close', () => clearInterval(quiet));
    },
    speaks(c, ms = 600) {
      plays(c, LOUD, ms / 20);
      plays(c, QUIET, 40);
    },
    presses: (c, digit) => sends(c, { event: 'dtmf', dtmf: { digit } }),
    heard: back,
    async hangsUp(c, cause = 'normal_clearing') {
      if (c.isOver) return;
      c.isOver = true;
      await x.tells('call.hangup', { call_control_id: c.id, hangup_cause: cause });
      c.ws?.close();
    },
    async rings(from) {
      const c = made(BOTS_NUMBER, {});
      const who = { from, to: BOTS_NUMBER, direction: 'incoming' };
      await x.tells('call.initiated', { call_control_id: c.id, ...who });
      return c;
    },
  };

  web.set(`${API}/*`, (_n, { method, path, body }) => {
    if (x.isClosed) return json(null, 401);
    const at = path.replace(/^\/v2/, '').replace(/\?.*$/, '');
    if (at === '/phone_numbers') return json(x.numbers.map((n) => ({ phone_number: n, status: 'active' })));
    if (at.startsWith('/number_lookup/'))
      return json({ country_code: 'US', valid_number: true, carrier: { type: x.kind } });
    const said = body === '' ? {} : (JSON.parse(body) as Record<string, unknown>);
    if (at === '/calls' && method === 'POST') {
      const known = x.calls.find((c) => c.order['command_id'] === said['command_id']);
      const c = known ?? made(String(said['to']), said);
      if (x.losesAnswer) return json(null, 502);
      return json({ call_control_id: c.id, is_alive: true });
    }
    if (at === `/connections/${APP}/active_calls`) {
      if (x.hides > 0) {
        x.hides -= 1;
        return json([]);
      }
      return json(
        x.calls
          .filter((c) => !c.isOver)
          .map((c) => ({ call_control_id: c.id, client_state: c.order['client_state'] })),
      );
    }
    const [, id = '', action] = /^\/calls\/([^/]+)(?:\/actions\/(\w+))?$/.exec(at) ?? [];
    const c = x.calls.find((one) => one.id === decodeURIComponent(id));
    if (c === undefined || (c.isOver && action !== undefined)) return json(null, 422);
    if (action === undefined) {
      x.statusReads += 1;
      if (x.status === 'offline') return json(null, 503);
      if (x.status === 'incomplete') return json({ call_control_id: c.id });
      return json({ call_control_id: c.id, is_alive: !c.isOver });
    }
    if (takes(x.fails, action)) return json(null, 503);
    c.actions.push(action === 'send_dtmf' ? `${action} ${String(said['digits'])}` : action);
    if (action === 'answer') {
      c.order = said;
      later(x.picksUp(c));
    }
    if (action === 'hangup' && !x.ignoresHangup) later(x.hangsUp(c));
    if (takes(x.loses, action)) return json(null, 502);
    return json({ result: 'ok' });
  });
  return x;
}
/** Whether it stands there, and then once less. */
function takes(all: string[], one: string): boolean {
  const at = all.indexOf(one);
  if (at >= 0) all.splice(at, 1);
  return at >= 0;
}
/** The daemon may have ended meanwhile. */
const later = (work: Promise<unknown>): void => void work.catch(() => undefined);
const raise = (why: string): never => {
  throw new Error(why);
};
export const isPlayed = (c: () => FakeCall | undefined): Promise<void> =>
  until('something is played', () => (c()?.played ?? 0) > 0);
