import { type IncomingMessage, type ServerResponse, createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import {
  type CallNews,
  type DialOrder,
  type LineService,
  NotTaken,
  type NumberFacts,
  type Phone,
} from '../../../src/calls/line.ts';
import type { TokenUsage } from '../../../src/models/types.ts';

/** The questions that the daemon can put to the service and the voice. */
export type Question =
  'service' | 'lookUp' | 'dial' | 'ended' | 'ofAction' | 'hangUp' | 'sendCode' | 'voice' | 'used' | 'note';

/** How a call goes once it is dialled. `stays`: until somebody hangs up or its time is over. */
export type Way = 'talks' | 'stays' | 'busy' | 'no_answer' | 'never_wanted';

interface Held {
  id: string;
  order: DialOrder;
  /** Seconds that they have talked. */
  seconds: number;
  asked: number;
  isOver: boolean;
}

/**
 * A telephone service and a voice that are not real: a small server on this Mac, so that it lives on when a test kills the
 * daemon, as a real one does. It knows what it was asked, and it can lie, lose an answer or forget a call.
 */
export interface FakeLine {
  url: string;
  phone: Phone;
  /** What it says of itself, of a number and of the voice. A test changes these at any time. */
  service: LineService;
  facts: NumberFacts;
  voice: { provider: string; model: string; recording: 'off' | 'on' | 'unknown' };
  /** So many seconds of the voice are used for each second of talk. */
  voicePace: number;
  way: Way;
  /** After a call was taken: `lost` cuts the line before the answer, `refused` takes no call at all. */
  dialAnswers: 'id' | 'lost' | 'refused';
  /** What it says to a question by our own id. */
  finds: 'call' | 'none' | 'cannot' | 'silent';
  /** Runs before a question is answered. `n` counts those of this kind from 1. */
  before: (q: Question, n: number) => void | Promise<void>;
  asked: Question[];
  dials: DialOrder[];
  lookUps: string[];
  codes: { number: string; code: string }[];
  hungUp: string[];
  /** So much time passes on the line, whether or not a daemon lives. It ends a call at its longest time by itself. */
  pass(seconds: number): void;
  calls(): readonly Held[];
}

export const SERVICE: LineService = {
  ...{ accountId: 'acc_line_of_the_test', generation: 1, provider: 'fake-line', model: 'voice-line' },
  ...{ keepsTime: true, keepsPrice: true, recording: 'off' },
};
export const LANDLINE: NumberFacts = {
  ...{ line: 'landline', country: 'US', calledSidePays: false, holder: 'business' },
};
export const VOICE = { provider: 'fake-voice', model: 'talker', recording: 'off' as const };
export const HEARD = 'They have a table for two at seven.';

const ask = <T>(url: string, q: Question, args: unknown, signal?: AbortSignal): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const body = JSON.stringify(args ?? null);
    const req = request(
      `${url}/${q}`,
      { method: 'POST', agent: false, ...(signal === undefined ? {} : { signal }) },
      (res) => {
        let text = '';
        res.setEncoding('utf8').on('data', (x: string) => (text += x));
        res.on('error', reject);
        res.on('end', () => {
          if (res.statusCode === 200) resolve(JSON.parse(text) as T);
          else reject(res.statusCode === 409 ? new NotTaken('it was refused') : new Error('the line failed'));
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });

/** The same line for a daemon in this process and for one in a process of its own. */
export const phoneAt = (url: string): Phone => ({
  line: {
    service: (signal) => ask(url, 'service', null, signal),
    lookUp: (number, signal) => ask(url, 'lookUp', number, signal),
    dial: (order) => ask(url, 'dial', order),
    ended: (id) => ask(url, 'ended', id),
    ofAction: (actionId) => ask(url, 'ofAction', actionId),
    hangUp: (id) => ask(url, 'hangUp', id),
    sendCode: (o) => ask(url, 'sendCode', o),
  },
  voice: {
    service: (signal) => ask(url, 'voice', null, signal),
    most: (seconds) => ({
      ...{ requestBytes: 0, ratio: null, maxOutputTokens: 0 },
      units: { second: seconds },
    }),
    used: (actionId) => ask(url, 'used', actionId),
    note: (actionId) => ask(url, 'note', actionId),
  },
});

export async function startLine(t: TestContext): Promise<FakeLine> {
  const held: Held[] = [];
  const overBySelf = (c: Held): void => {
    if (c.seconds >= c.order.mostSeconds) [c.seconds, c.isOver] = [c.order.mostSeconds, true];
  };
  const byId = (id: unknown): Held | undefined => held.find((c) => c.id === id);
  const byAction = (id: unknown): Held | undefined => held.find((c) => c.order.actionId === id);

  const newsOf = (c: Held | undefined): CallNews => {
    if (c === undefined) return { is: 'not_known' };
    c.asked += 1;
    if (line.way === 'busy' || line.way === 'no_answer') return { is: 'over', how: line.way, seconds: 0 };
    if (c.asked === 1 && !c.isOver) return { is: 'under_way', connected: true };
    if (line.way !== 'stays' && !c.isOver) [c.seconds, c.isOver] = [42, true];
    if (!c.isOver) return { is: 'under_way', connected: true };
    return {
      ...{ is: 'over', how: 'done', seconds: c.seconds },
      ...(line.way === 'never_wanted' ? { wantsNoCalls: true } : {}),
    };
  };
  const used = (c: Held | undefined): TokenUsage => ({
    ...{ input: 0, cachedRead: 0, cacheWrite: 0, output: 0 },
    units: { second: Math.ceil((c?.seconds ?? 0) * line.voicePace) },
  });

  /** `cut`: the line is lost, and nobody hears an answer. */
  const answerTo = (q: Question, a: unknown): { status: number; body: unknown } | 'cut' => {
    const ok = (body: unknown = null): { status: number; body: unknown } => ({ status: 200, body });
    switch (q) {
      case 'service':
        return ok(line.service);
      case 'voice':
        return ok(line.voice);
      case 'lookUp':
        line.lookUps.push(a as string);
        return ok(line.facts);
      case 'sendCode':
        line.codes.push(a as FakeLine['codes'][number]);
        return ok();
      case 'dial': {
        if (line.dialAnswers === 'refused') return { status: 409, body: null };
        const order = a as DialOrder;
        line.dials.push(order);
        const id = `line-${String(line.dials.length)}`;
        held.push({ id, order, seconds: 0, asked: 0, isOver: false });
        return line.dialAnswers === 'lost' ? 'cut' : ok({ id });
      }
      case 'ended':
        return ok(newsOf(byId(a)));
      case 'ofAction': {
        if (line.finds === 'silent') return 'cut';
        const c = byAction(a);
        if (line.finds !== 'call') return ok(line.finds);
        return ok(c === undefined ? 'none' : { id: c.id });
      }
      case 'hangUp': {
        const c = byId(a);
        line.hungUp.push(a as string);
        if (c !== undefined) c.isOver = true;
        return ok();
      }
      case 'used':
        return ok(used(byAction(a)));
      case 'note':
        return ok(HEARD);
    }
  };

  const serve = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    let text = '';
    for await (const part of req) text += String(part);
    const q = (req.url ?? '').slice(1) as Question;
    line.asked.push(q);
    await line.before(q, line.asked.filter((x) => x === q).length);
    const said = answerTo(q, JSON.parse(text));
    if (said === 'cut') {
      req.socket.destroy();
      return;
    }
    res.writeHead(said.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(said.body));
  };
  const server = createServer((req, res) => {
    // Whoever asked was killed meanwhile.
    serve(req, res).catch(() => req.socket.destroy());
  });
  await new Promise<void>((resolve) => server.listen({ host: '127.0.0.1', port: 0 }, resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const line: FakeLine = {
    ...{ url, phone: phoneAt(url), service: { ...SERVICE }, facts: { ...LANDLINE }, voice: { ...VOICE } },
    ...{ voicePace: 1, way: 'talks', dialAnswers: 'id', finds: 'call', before: () => undefined },
    ...{ asked: [], dials: [], lookUps: [], codes: [], hungUp: [] },
    pass(seconds) {
      for (const c of held)
        if (!c.isOver) {
          c.seconds += seconds;
          overBySelf(c);
        }
    },
    calls: () => held,
  };
  return line;
}
