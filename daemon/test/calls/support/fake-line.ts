import assert from 'node:assert/strict';
import { type IncomingMessage, type ServerResponse, createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import {
  type CallNews,
  type DialOrder,
  FIRST,
  LineClosed,
  type LineNews,
  type LineService,
  type LineSound,
  NotTaken,
  type NumberFacts,
  type Phone,
  type Ringing,
  type TakeOrder,
  type Thought,
} from '../../../src/calls/line.ts';
import type { TokenUsage } from '../../../src/models/types.ts';

/** The questions that the daemon can put to the service and the voice. */
export type Question =
  | ('service' | 'lookUp' | 'dial' | 'ended' | 'ofAction' | 'hangUp' | 'sendCode' | 'voice' | 'used' | 'note')
  | ('news' | 'say' | 'hush' | 'press' | 'ringOwner' | 'letOwnerGo' | 'think' | 'ringing' | 'take')
  | 'forget'
  | ('sound' | 'soundNext' | 'soundSaid' | 'soundSpeaks' | 'soundClose');

/** How a call goes once it is dialled. `stays`: until somebody hangs up or its time is over. */
export type Way = 'talks' | 'stays' | 'busy' | 'no_answer' | 'never_wanted';

/** What the line has of one call, whoever has called whom. */
export interface Held {
  id: string;
  /** Ours, once it has one. */
  actionId: string;
  mostSeconds: number;
  /** What it speaks by itself as soon as somebody is there. */
  first: string;
  /** Seconds that they have talked. */
  seconds: number;
  asked: number;
  isOver: boolean;
  news: LineNews[];
  /** All that the bot has spoken, in its order. */
  said: string[];
  pressed: string[];
  hushed: number;
  owner: 'no' | 'rings' | 'on';
  /** Where they were rung last. */
  ownerAt: string;
  /** What the owner has said in an app while they were let in there. */
  heardOwner: string[];
}
type News = LineNews extends infer N
  ? N extends { n: number; at: number }
    ? Omit<N, 'n' | 'at'>
    : never
  : never;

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
  dialAnswers: 'id' | 'lost' | 'refused' | 'closed';
  /** What it says to a question by our own id. */
  finds: 'call' | 'none' | 'cannot' | 'silent';
  /** What the voice answers before each of its turns. Without it the bot waits. */
  thinks: (t: Thought) => unknown;
  thoughts: Thought[];
  /** Words of the bot take until `spoken`. Without it each is over at once. */
  isSlow: boolean;
  /** The account is closed: whoever asks anything of the line hears so. */
  isClosed: boolean;
  /** The next question to let the owner in, by telephone or in an app, fails. */
  keepsOwnerOut: boolean;
  /** Runs before a question is answered. `n` counts those of this kind from 1. */
  before: (q: Question, n: number) => void | Promise<void>;
  /** The service has answered, but has yet to say so to the daemon. */
  afterTake?: () => void;
  asked: Question[];
  dials: Omit<DialOrder, 'isWanted'>[];
  takes: Omit<TakeOrder, 'isWanted'>[];
  lookUps: string[];
  codes: { number: string; code: string }[];
  hungUp: string[];
  /** So much time passes on the line, whether or not a daemon lives. It ends a call at its longest time by itself. */
  pass(seconds: number): void;
  calls(): readonly Held[];
  /** The newest call. */
  now(): Held;
  /** Something happens on it. */
  tells(news: News): void;
  /** The other side says this. */
  they(text: string, o?: { whole?: boolean; key?: string; on?: Held }): void;
  /** What the bot speaks now is over, or was interrupted. */
  spoken(o?: { cut?: boolean }): void;
  /** The owner answers the telephone that rings, or puts it down. */
  owner(on: boolean): void;
  /** Somebody calls the number of the bot. */
  rings(number: string | null): string;
  /** So many apps listen now. */
  listeners(): number;
}

export const SERVICE: LineService = {
  ...{ accountId: 'acc_line_of_the_test', generation: 1, provider: 'fake-line', model: 'voice-line' },
  ...{ keepsTime: true, keepsPrice: true, recording: 'off', handsOver: true, answers: true },
  rules: 'This service wants a call to say at once that a machine is speaking.',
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
          else if (res.statusCode === 410) reject(new LineClosed('the account is closed'));
          else reject(res.statusCode === 409 ? new NotTaken('it was refused') : new Error('the line failed'));
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });

const soundAt = async (url: string, id: string): Promise<LineSound> => {
  const ear = await ask<number>(url, 'sound', id);
  return {
    async next(signal) {
      const piece = await ask<string | null>(url, 'soundNext', ear, signal);
      return piece === null ? null : Buffer.from(piece, 'base64');
    },
    said: (pcm) =>
      void ask(url, 'soundSaid', { ear, data: Buffer.from(pcm).toString('base64') }).catch(() => undefined),
    speaks: (on) => ask(url, 'soundSpeaks', { ear, on }),
    close: () => void ask(url, 'soundClose', ear).catch(() => undefined),
  };
};
/** The same line for a daemon in this process and for one in a process of its own. */
export const phoneAt = (url: string): Phone => ({
  line: {
    accounts: () => [{ accountId: SERVICE.accountId, label: 'The line of the test' }],
    service: (signal) => ask(url, 'service', null, signal),
    lookUp: (number, signal) => ask(url, 'lookUp', number, signal),
    dial: ({ isWanted, ...order }) =>
      isWanted() ? ask(url, 'dial', order) : Promise.reject(new NotTaken('nobody wants it any more')),
    ended: (id) => ask(url, 'ended', id),
    ofAction: (actionId) => ask(url, 'ofAction', actionId),
    hangUp: (id) => ask(url, 'hangUp', id),
    sendCode: (o) => ask(url, 'sendCode', o),
    news: (id, after, signal) => ask(url, 'news', { id, after }, signal),
    // It reads nothing out, so its words are on the line at once and nobody can call them off.
    say: async (id, o) => {
      await ask(url, 'say', { id, ...o });
      return true;
    },
    hush: (id) => ask(url, 'hush', id),
    press: (id, o) => ask(url, 'press', { id, ...o }),
    ringOwner: (id, number) => ask(url, 'ringOwner', { id, number }),
    letOwnerGo: (id) => ask(url, 'letOwnerGo', id),
    forget: (actionId) => ask(url, 'forget', actionId),
    sound: (id) => soundAt(url, id),
    ringing: (signal) => ask(url, 'ringing', null, signal),
    take: (id, { isWanted, ...order }) =>
      isWanted() ? ask(url, 'take', { id, order }) : Promise.resolve('gone' as const),
  },
  voice: {
    ready: () => ['gemini'],
    service: (signal) => ask(url, 'voice', null, signal),
    most: (seconds) => [
      {
        model: VOICE.model,
        use: { requestBytes: 0, ratio: null, maxOutputTokens: 0, units: { second: seconds } },
      },
    ],
    used: (actionId) => ask(url, 'used', actionId),
    think: (t, signal) => ask(url, 'think', t, signal),
    note: (actionId) => ask(url, 'note', actionId),
  },
});

/** So long a question for news stays open when there are none. */
const NEWS_MS = 400;

export async function startLine(t: TestContext): Promise<FakeLine> {
  const held: Held[] = [];
  const overBySelf = (c: Held): void => {
    if (c.seconds >= c.mostSeconds) [c.seconds, c.isOver] = [c.mostSeconds, true];
  };
  /** The test is over. Nobody can tell this line any more that a call has ended or that an app has gone. */
  let isShut = false;
  /** Whoever waits for something to happen. */
  const waiters = new Set<() => void>();
  const wake = (): void => {
    for (const go of [...waiters]) go();
  };
  const something = (): Promise<void> =>
    new Promise((resolve) => {
      const go = (): void => {
        clearTimeout(timer);
        waiters.delete(go);
        resolve();
      };
      const timer = setTimeout(go, NEWS_MS);
      waiters.add(go);
    });
  const tell = (c: Held, news: News): void => {
    c.news.push({ n: c.news.length + 1, at: Date.now(), ...news });
    wake();
  };
  const ringing: Ringing[] = [];
  /** The apps that listen, by a number of their own. */
  const ears = new Map<number, { call: Held; speaks: boolean; pieces: string[]; isClosed: boolean }>();
  let lastEar = 0;
  /** What the bot speaks now. */
  let speaking: { call: Held; key: string; text: string } | null = null;
  const spoken = (cut = false): void => {
    if (speaking === null) return;
    const { call, key, text } = speaking;
    speaking = null;
    tell(call, { is: 'spoken', key, text, cut });
  };
  const byId = (id: unknown): Held | undefined => held.find((c) => c.id === id);
  const byAction = (id: unknown): Held | undefined => held.find((c) => c.actionId === id);
  const hold = (o: Pick<Held, 'id' | 'actionId' | 'mostSeconds' | 'first'>): void => {
    held.push({
      ...{ ...o, seconds: 0, asked: 0, isOver: false, news: [], said: [], pressed: [], hushed: 0 },
      ...{ owner: 'no', ownerAt: '', heardOwner: [] },
    });
  };
  const begins = (c: Held): void => {
    c.said.push(c.first);
    tell(c, { is: 'begins' });
    speaking = { call: c, key: FIRST, text: c.first };
    if (!line.isSlow) spoken();
  };

  const newsOf = (c: Held | undefined): CallNews => {
    if (c === undefined) return { is: 'not_known' };
    c.asked += 1;
    if (line.way === 'busy' || line.way === 'no_answer') return { is: 'over', how: line.way, seconds: 0 };
    if (c.asked === 1 && !c.isOver) {
      begins(c);
      return { is: 'under_way', connected: true };
    }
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
  const answerTo = async (q: Question, a: unknown): Promise<{ status: number; body: unknown } | 'cut'> => {
    const ok = (body: unknown = null): { status: number; body: unknown } => ({ status: 200, body });
    const o = (typeof a === 'object' && a !== null ? a : {}) as Record<string, unknown>;
    const call = byId(o['id'] ?? a);
    const ear = ears.get(Number(o['ear'] ?? a));
    if (line.isClosed && (q === 'service' || q === 'dial' || q === 'take' || q === 'ringing'))
      return { status: 410, body: null };
    switch (q) {
      case 'news': {
        const after = Number(o['after']);
        const fresh = (): LineNews[] => (call?.news ?? []).filter((x) => x.n > after);
        if (fresh().length === 0) await something();
        return ok(fresh());
      }
      case 'say': {
        if (call === undefined || call.isOver) return 'cut';
        call.said.push(String(o['text']));
        speaking = { call, key: String(o['key']), text: String(o['text']) };
        if (!line.isSlow) spoken();
        return ok();
      }
      case 'hush':
        if (call !== undefined) call.hushed += 1;
        spoken(true);
        return ok();
      case 'press':
        call?.pressed.push(String(o['keys']));
        return ok();
      case 'ringOwner':
        if (line.keepsOwnerOut || call === undefined) return { status: 500, body: null };
        [call.owner, call.ownerAt] = ['rings', String(o['number'])];
        return ok();
      case 'forget':
        return ok();
      case 'letOwnerGo':
        if (call !== undefined) call.owner = 'no';
        return ok();
      case 'think':
        line.thoughts.push(a as Thought);
        return ok(await line.thinks(a as Thought));
      case 'ringing':
        if (ringing.length === 0) await something();
        return ok(ringing);
      case 'take': {
        const at = ringing.findIndex((x) => x.id === o['id']);
        if (at < 0) return ok('gone');
        ringing.splice(at, 1);
        const order = o['order'] as FakeLine['takes'][number];
        line.takes.push(order);
        hold({
          id: String(o['id']),
          actionId: order.actionId,
          mostSeconds: order.mostSeconds,
          first: order.greeting,
        });
        line.afterTake?.();
        return ok('taken');
      }
      case 'sound':
        if (call === undefined || call.isOver) return 'cut';
        lastEar += 1;
        ears.set(lastEar, {
          call,
          speaks: false,
          pieces: [Buffer.from([1, 2]).toString('base64')],
          isClosed: false,
        });
        return ok(lastEar);
      case 'soundNext':
        while (!isShut && ear !== undefined && !ear.isClosed && !ear.call.isOver) {
          const piece = ear.pieces.shift();
          if (piece !== undefined) return ok(piece);
          await something();
        }
        return ok(null);
      case 'soundSaid':
        if (ear?.speaks === true)
          ear.call.heardOwner.push(Buffer.from(String(o['data']), 'base64').toString());
        return ok();
      case 'soundSpeaks':
        if (line.keepsOwnerOut && o['on'] === true) return { status: 500, body: null };
        if (ear !== undefined) ear.speaks = o['on'] === true;
        return ok();
      case 'soundClose':
        if (ear !== undefined) ear.isClosed = true;
        ears.delete(Number(a));
        wake();
        return ok();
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
        if (line.dialAnswers === 'closed') return { status: 410, body: null };
        if (line.dialAnswers === 'refused') return { status: 409, body: null };
        const order = a as FakeLine['dials'][number];
        line.dials.push(order);
        const id = `line-${String(line.dials.length)}`;
        hold({ id, actionId: order.actionId, mostSeconds: order.mostSeconds, first: order.opening });
        return line.dialAnswers === 'lost' ? 'cut' : ok({ id });
      }
      case 'ended':
        if (ringing.some((r) => r.id === a)) return ok({ is: 'under_way', connected: false });
        return ok(newsOf(byId(a)));
      case 'ofAction': {
        if (line.finds === 'silent') return 'cut';
        const c = byAction(a);
        if (line.finds !== 'call') return ok(line.finds);
        return ok(c === undefined ? 'none' : { id: c.id });
      }
      case 'hangUp': {
        line.hungUp.push(a as string);
        const at = ringing.findIndex((r) => r.id === a);
        if (at >= 0) ringing.splice(at, 1);
        if (call !== undefined) call.isOver = true;
        wake();
        return ok();
      }
      case 'used':
        return ok([{ model: line.voice.model, usage: used(byAction(a)) }]);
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
    const said = await answerTo(q, JSON.parse(text));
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
        isShut = true;
        wake();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const line: FakeLine = {
    ...{ url, phone: phoneAt(url), service: { ...SERVICE }, facts: { ...LANDLINE }, voice: { ...VOICE } },
    ...{ voicePace: 1, way: 'talks', dialAnswers: 'id', finds: 'call', before: () => undefined },
    ...{ asked: [], dials: [], takes: [], lookUps: [], codes: [], hungUp: [] },
    ...{ thinks: () => ({}), thoughts: [], isSlow: false, isClosed: false, keepsOwnerOut: false },
    pass(seconds) {
      for (const c of held)
        if (!c.isOver) {
          c.seconds += seconds;
          overBySelf(c);
        }
    },
    calls: () => held,
    now: () => held.at(-1) ?? assert.fail('there was no call'),
    tells: (news) => tell(line.now(), news),
    they: (text, { on = line.now(), whole = true, key = `t${String(on.news.length)}` } = {}) =>
      tell(on, { is: 'heard', who: 'them', key, text, whole }),
    spoken: ({ cut = false } = {}) => spoken(cut),
    owner(on) {
      line.now().owner = on ? 'on' : 'no';
      tell(line.now(), { is: 'owner', on });
    },
    rings(number) {
      const id = `in-${String(ringing.length + held.length + 1)}`;
      ringing.push({ id, number });
      wake();
      return id;
    },
    listeners: () => ears.size,
  };
  return line;
}
