import { createPublicKey, verify } from 'node:crypto';
import type { Http } from '../../web/http.ts';
import type { NumberFacts } from '../line.ts';
import {
  AccountClosed,
  type Carrier,
  type CarrierNews,
  type Heads,
  type Lent,
  type Meets,
  Refused,
  type Speaks,
  keyOf,
} from './carrier.ts';
import { RATE, Resampler, fromMuLaw, toMuLaw } from './pcm.ts';

const API = 'https://api.telnyx.com/v2';
/** Asked right before each call, so it says whether the account is still there. */
const NUMBERS = '/phone_numbers';
const ASK_MS = 10_000;
const MOST_BYTES = 256 * 1024;
/** Of the telephone network. The same on each end, so nothing has to be guessed of the order of bytes. */
const LINE_RATE = 8000;
/** A signature is good for so long. */
const FRESH_MS = 5 * 60_000;
/** Before the 32 bytes of a key, so that Node reads it (RFC 8410). */
const ED25519 = Buffer.from('302a300506032b6570032100', 'hex');

const KIND: Readonly<Record<string, NumberFacts['line']>> = {
  ...{ 'fixed line': 'landline', mobile: 'mobile', voip: 'internet', 'toll free': 'toll_free' },
  'premium rate': 'premium',
};
type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (typeof x === 'object' && x !== null ? (x as Obj) : {});
const text = (x: unknown): string | null => (typeof x === 'string' && x !== '' ? x : null);
const read = (body: string): Obj => {
  try {
    return obj(JSON.parse(body));
  } catch {
    return {};
  }
};

/** Telnyx, by its Call Control (developers.telnyx.com, read 2026-12-28). It reads and writes, and keeps nothing. */
export function telnyx(http: Pick<Http, 'ask'>): Carrier {
  async function ask(
    l: Lent,
    method: 'GET' | 'POST',
    path: string,
    body?: Obj,
  ): Promise<{ status: number; data: Obj; all: unknown }> {
    const { status, body: got } = await http.ask({
      ...{ url: new URL(`${API}${path}`), method, signal: l.signal, totalMs: ASK_MS, maxBytes: MOST_BYTES },
      headers: {
        ...{ authorization: `Bearer ${keyOf(l)}`, accept: 'application/json' },
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      asker: { credentialId: 'phone' },
    });
    const said = read(got.toString('utf8'));
    // No for the key itself ends every call. A 403 to one order can be about that number alone, so it says nothing more.
    if (status === 401 || (status === 403 && path.startsWith(NUMBERS)))
      throw new AccountClosed('Telnyx does not take this account or its key any more.');
    return { status, data: obj(said['data']), all: said['data'] };
  }
  const must = (status: number): void => {
    if (status >= 200 && status < 300) return;
    // It has read the order and did not take it. Of anything else nobody knows.
    if (status >= 400 && status < 500 && status !== 408 && status !== 429)
      throw new Refused('Telnyx did not take the order');
    throw new Error('Telnyx does not answer as it should');
  };
  const action = async (l: Lent, id: string, name: string, body: Obj): Promise<number> =>
    (await ask(l, 'POST', `/calls/${encodeURIComponent(id)}/actions/${name}`, body)).status;

  return {
    ...{ id: 'telnyx', name: 'Telnyx', model: 'call-control', keepsTime: true },
    rules:
      'Telnyx forbids calls in which a made voice leads anybody to believe that a person is speaking, and it can close the account for that and take the number back.',

    async facts(l) {
      const { status, all } = await ask(l, 'GET', `${NUMBERS}?page[size]=50&filter[status]=active`);
      must(status);
      const numbers = Array.isArray(all) ? all.flatMap((x) => text(obj(x)['phone_number']) ?? []) : [];
      return { numbers };
    },
    async lookUp(l, number) {
      const { status, data } = await ask(
        l,
        'GET',
        `/number_lookup/${encodeURIComponent(number)}?type=carrier`,
      );
      must(status);
      const kinds = [obj(data['carrier'])['type'], obj(data['portability'])['line_type']].filter(
        (x) => text(x) !== null && x !== 'unknown' && x !== 'fixed line or mobile',
      );
      // What they say has to be the same: the first knows who gave the number out, and the second where it leads now.
      const [first] = kinds;
      const line = kinds.every((x) => x === first) ? (KIND[String(first)] ?? 'unknown') : 'unknown';
      return {
        line: data['valid_number'] === false ? 'unknown' : line,
        country: text(data['country_code'])?.toUpperCase() ?? null,
        calledSidePays: line === 'landline' ? false : line === 'toll_free' ? true : 'unknown',
        holder: 'unknown',
      };
    },
    async dial(l, o) {
      const { status, data } = await ask(l, 'POST', '/calls', {
        ...{ connection_id: l.c.entry('app'), to: o.to, from: o.from, command_id: o.command },
        ...{ time_limit_secs: o.mostSeconds, timeout_secs: o.ringSeconds, client_state: stateOf(o.command) },
        ...streams(o.meets),
        ...(o.hearsTone ? { answering_machine_detection: 'detect_beep' } : {}),
      });
      must(status);
      const id = text(data['call_control_id']);
      if (id === null) throw new Error('Telnyx gave the call no name');
      return { id };
    },
    async answer(l, id, o) {
      const status = await action(l, id, 'answer', { command_id: o.command, ...streams(o.meets) });
      if (status === 404 || status === 422) return false;
      must(status);
      return true;
    },
    async hangUp(l, id) {
      const status = await action(l, id, 'hangup', {});
      // It is over already.
      if (status !== 404 && status !== 422) must(status);
    },
    async press(l, id, o) {
      must(await action(l, id, 'send_dtmf', { command_id: o.command, digits: o.keys }));
    },
    async find(l, command) {
      const app = l.c.entry('app') ?? '';
      const at = `/connections/${encodeURIComponent(app)}/active_calls?page[limit]=250`;
      const { status, all } = await ask(l, 'GET', at);
      must(status);
      if (!Array.isArray(all)) throw new Error('Telnyx does not answer as it should');
      const found = all.map(obj).find((c) => c['client_state'] === stateOf(command));
      return found === undefined ? null : text(found['call_control_id']);
    },
    async isAlive(l, id) {
      const { status, data } = await ask(l, 'GET', `/calls/${encodeURIComponent(id)}`);
      must(status);
      if (
        typeof data['is_alive'] !== 'boolean' ||
        (data['call_control_id'] !== undefined && data['call_control_id'] !== id)
      )
        throw new Error('Telnyx did not give the state of this call');
      return data['is_alive'];
    },
    news({ key, heads, body, now }) {
      return isSigned({ key, heads, rest: body, now }) ? newsIn(body) : null;
    },
    isTheirs: ({ key, heads, url, now }) => isSigned({ key, heads, rest: url, now }),
    sound,
  };
}

/** Our own name of an order, in the form in which the service keeps it with the call. */
const stateOf = (command: string): string => Buffer.from(command).toString('base64');

/** Both ways in the sound of the network, and nothing of it is written down there (`record` stays away). */
const streams = ({ sound: url, events }: Meets): Obj => ({
  ...{ webhook_url: events, webhook_url_method: 'POST' },
  ...{ stream_url: url, stream_track: 'inbound_track', stream_codec: 'PCMU' },
  ...{ stream_bidirectional_mode: 'rtp', stream_bidirectional_codec: 'PCMU' },
  ...{ stream_bidirectional_sampling_rate: LINE_RATE, stream_bidirectional_target_legs: 'self' },
});

function isSigned({
  key,
  heads,
  rest,
  now,
}: {
  key: string;
  heads: Heads;
  rest: string;
  now: number;
}): boolean {
  const [signature, at] = [heads['telnyx-signature-ed25519'], heads['telnyx-timestamp']];
  if (typeof signature !== 'string' || typeof at !== 'string' || !/^\d{1,12}$/.test(at)) return false;
  if (Math.abs(now - Number(at) * 1000) > FRESH_MS) return false;
  const raw = Buffer.from(key, 'base64');
  if (raw.length !== 32) return false;
  const pub = createPublicKey({ key: Buffer.concat([ED25519, raw]), format: 'der', type: 'spki' });
  return verify(null, Buffer.from(`${at}|${rest}`), pub, Buffer.from(signature, 'base64'));
}

const ENDED: Readonly<Record<string, 'done' | 'busy' | 'no_answer'>> = {
  // Its own limit cuts a talk off, and is no end of one.
  ...{ normal_clearing: 'done', normal_release: 'done', originator_cancel: 'done' },
  ...{ user_busy: 'busy', call_rejected: 'busy', timeout: 'no_answer', no_answer: 'no_answer' },
};
function newsIn(body: string): CarrierNews | null {
  const data = obj(read(body)['data']);
  const p = obj(data['payload']);
  const call = text(p['call_control_id']);
  if (call === null) return null;
  switch (data['event_type']) {
    case 'call.initiated':
      return p['direction'] === 'incoming'
        ? { call, is: 'rings', from: text(p['from']), to: text(p['to']) ?? '' }
        : null;
    case 'call.answered':
      return { call, is: 'answered' };
    case 'call.machine.greeting.ended':
      return p['result'] === 'beep_detected' ? { call, is: 'tone' } : null;
    case 'call.hangup':
      return { call, is: 'over', how: ENDED[String(p['hangup_cause'])] ?? 'failed' };
    default:
      return null;
  }
}

const sound: Speaks = {
  read(message) {
    const m = read(message);
    switch (m['event']) {
      case 'start': {
        const call = text(obj(m['start'])['call_control_id']);
        return call === null ? null : { is: 'begin', call };
      }
      case 'media': {
        const { track, payload } = obj(m['media']);
        return track === 'inbound' && typeof payload === 'string'
          ? { is: 'sound', pcm: Buffer.from(payload, 'base64') }
          : null;
      }
      case 'mark': {
        const name = text(obj(m['mark'])['name']);
        return name === null ? null : { is: 'mark', name };
      }
      case 'dtmf':
        return { is: 'key' };
      case 'stop':
        return { is: 'end' };
      default:
        return null;
    }
  },
  sound() {
    const down = new Resampler(RATE, LINE_RATE);
    return (pcm) =>
      JSON.stringify({
        event: 'media',
        media: { payload: Buffer.from(toMuLaw(down.take(pcm))).toString('base64') },
      });
  },
  hears() {
    const up = new Resampler(LINE_RATE, RATE);
    return (piece) => up.take(fromMuLaw(piece));
  },
  mark: (name) => JSON.stringify({ event: 'mark', mark: { name } }),
  clear: JSON.stringify({ event: 'clear' }),
};
