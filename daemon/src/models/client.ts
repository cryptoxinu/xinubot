import type { ErrorCode } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock, RedactHit, Redactor } from '../ports.ts';
import type { BlobStore } from '../store/index.ts';
import { type Breakers, profileKey, vendorKey } from './breakers.ts';
import type { Catalogue } from './catalogue.ts';
import { type Chain, type Target, effortFor } from './chain.ts';
import { type Failure, classify, movesOn, retryable } from './errors.ts';
import type { Health } from './health.ts';
import { type Clean, placeMarks, redactRequest, sealState, targetOf, toWire } from './outbound.ts';
import type { PriceBook, Quote } from './prices.ts';
import type { Profile } from './profiles.ts';
import { type ShapeCheck, isPlain, shapeCheck } from './schema.ts';
import { Transport, quotaIn } from './transport.ts';
import type {
  AttemptGate,
  Bill,
  ChainOrder,
  ContentBlock,
  Cost,
  ModelClient,
  ModelEvent,
  ModelInfo,
  ModelRef,
  ModelRequest,
  QuotaSeen,
  Skipped,
  TokenUsage,
} from './types.ts';
import { type VendorList, assumedFree, unbilled } from './vendor-list.ts';
import type { AdapterLoader, WireCall, WireEvent } from './wire.ts';

/** A wait this short is worth it: the same model is asked once more. */
const SHORT_WAIT_MS = 5_000;
/** A price that changes this often while one request waits for its budget is not one to pay by. */
const QUOTES = 3;
const UNSETTLED = 'What a request cost could not be written down, so this run asks no model again.';
const NOTHING: TokenUsage = { input: 0, cachedRead: 0, cacheWrite: 0, output: 0, units: {} };

type Outcome =
  | { kind: 'done' }
  | { kind: 'gone' }
  /** Something came in its way while the budget was asked. */
  | { kind: 'passed'; skipped: Skipped }
  /** What it cost could not be written down. */
  | { kind: 'unsettled'; hadOutput: boolean }
  /** The answer had not the shape that was asked for. */
  | { kind: 'shape'; detail: string }
  | { kind: 'failed'; failure: Failure; hadOutput: boolean };
type Finish = Extract<WireEvent, { type: 'finish' }>;

/** What stays the same for every attempt of one request. */
interface Job {
  req: ModelRequest;
  clean: Clean;
  /** Null when no shape was asked for. */
  check: ShapeCheck | null;
  pictures: Map<string, Uint8Array>;
  signal: AbortSignal;
}

/** Whether an entry of the chain speaks for this target; one without a profile speaks for all of its provider's. */
const covers = (c: ModelRef, r: ModelRef): boolean =>
  c.provider === r.provider && c.model === r.model && (c.profile === undefined || c.profile === r.profile);
const nameOf = (r: ModelRef): string => JSON.stringify([r.provider, r.profile, r.model]);
const images = (content: ContentBlock[]): string[] =>
  content.flatMap((b) => (b.type === 'image' ? [b.blob] : b.type === 'tool_result' ? images(b.content) : []));
/** A model asked in words for JSON often puts it in a fence. */
const unfenced = (text: string): string => /^\s*```(?:json)?\s*\n([\s\S]*?)\n```\s*$/.exec(text)?.[1] ?? text;

/** A reserved request: its ticket, its price and what is held for it. */
interface Hold {
  ticket: string;
  quote: Quote;
  held: Cost;
}

class Passed extends Error {
  readonly skipped: Skipped;
  constructor(skipped: Skipped) {
    super('passed over');
    this.skipped = skipped;
  }
}
class Unsettled extends Error {}

interface FallbackClientOptions {
  clock: Clock;
  log: () => Logger;
  redactor: () => Redactor;
  blobs: () => Pick<BlobStore, 'open'>;
  breakers: Breakers;
  prices: PriceBook;
  catalogue: Catalogue;
  list: VendorList;
  health: Health;
  chain: Chain;
  load: AdapterLoader;
  /** Counts what was taken out of a request, by kind. */
  redacted: (hits: RedactHit[]) => void;
}

export class FallbackClient implements ModelClient {
  readonly #o: FallbackClientOptions;
  readonly quota = new Map<string, QuotaSeen>();
  order: ChainOrder | null = null;
  /** Runs of which a cost could not be written down. They ask nobody again. */
  readonly #unsettled = new WeakSet<AttemptGate>();

  constructor(o: FallbackClientOptions) {
    this.#o = o;
  }

  catalogue(): Promise<ModelInfo[]> {
    return Promise.resolve(this.#o.catalogue.models());
  }

  /** The entries to try, and those that the part above left out. */
  #ordered(req: ModelRequest): { refs: readonly ModelRef[]; left: Skipped[] } {
    const { health, log } = this.#o;
    if (this.order === null) return { refs: req.chain, left: [] };
    try {
      const copy = Object.freeze(req.chain.map((r) => Object.freeze({ ...r })));
      const { effort } = req;
      const asked = { policy: structuredClone(req.policy), ...(effort === undefined ? {} : { effort }) };
      const said = this.order(copy, asked);
      const { refs, skipped } = 'refs' in said ? said : { refs: said, skipped: [] };
      const known = (r: ModelRef): boolean => req.chain.some((c) => covers(c, r));
      const [wanted, told] = [refs.filter(known), skipped.filter((s) => known(s.ref))];
      const ignored = refs.length - wanted.length + skipped.length - told.length;
      if (ignored > 0) log().info('models.order_ignored', { entries: ignored });
      const named = [...wanted, ...told.map((s) => s.ref)];
      const silent = req.chain.filter((c) => !named.some((r) => covers(c, r)));
      health.set('order', 'ok', '');
      const detail = 'it was left out when the models were put in order';
      return {
        refs: wanted,
        left: [...told, ...silent.map((ref) => ({ ref, why: 'left_out' as const, detail }))],
      };
    } catch (e) {
      log().error('models.order', e);
      health.set(
        'order',
        'misconfigured',
        'The order of the models could not be worked out; the chain is used as it is.',
      );
      return { refs: req.chain, left: [] };
    }
  }

  /** Once the caller has gone, nothing more is delivered. */
  async *stream(req: ModelRequest, signal: AbortSignal): AsyncGenerator<ModelEvent> {
    for await (const e of this.#answer(req, signal)) {
      if (signal.aborted) return;
      yield e;
    }
  }

  async *#answer(req: ModelRequest, signal: AbortSignal): AsyncGenerator<ModelEvent> {
    const failed = (
      code: ErrorCode,
      detail: string,
      o: { ref?: ModelRef; hadOutput?: boolean; skipped?: Skipped[] } = {},
    ): ModelEvent => ({ type: 'error', code, retryable: retryable(code), hadOutput: false, detail, ...o });
    let clean: Clean;
    try {
      clean = redactRequest(this.#o.redactor(), req);
      if (clean.hits.length > 0) this.#o.redacted(clean.hits);
    } catch (e) {
      this.#o.log().error('models.redaction', e);
      yield failed('tool_failed', 'The request could not be checked for secrets, so it was not sent.');
      return;
    }
    let check: ShapeCheck | null = null;
    try {
      if (clean.output !== null) check = shapeCheck(clean.output);
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      yield failed(e.code, e.message);
      return;
    }
    const job: Job = { req, clean, check, pictures: new Map(), signal };
    const { refs, left } = this.#ordered(req);
    const passed: Skipped[] = [];
    const codes = new Map<Skipped, ErrorCode>();
    const asked = new Set<string>();
    let attempt = 0;
    for (const entry of refs) {
      let waited = false;
      let misshapen = false;
      for (let first = true; ; first = false) {
        if (signal.aborted) return;
        if (this.#unsettled.has(req.attempts)) {
          yield failed('accounting_failed', UNSETTLED);
          return;
        }
        let target: Target | Skipped;
        try {
          target = await this.#o.chain.target(entry, req);
        } catch (e) {
          const known = e instanceof XinuError;
          if (!known) this.#o.log().error('models.target', e);
          yield failed(known ? e.code : 'tool_failed', known ? e.message : 'The model could not be chosen.', {
            ref: entry,
          });
          return;
        }
        if (first && asked.has(nameOf(target.ref))) break;
        asked.add(nameOf(target.ref));
        if ('why' in target) {
          passed.push(target);
          break;
        }
        const { ref, profile } = target;
        const out = yield* this.#attempt(target, job, ++attempt);
        if (out.kind === 'done' || out.kind === 'gone') return;
        if (out.kind === 'unsettled') {
          yield failed('accounting_failed', UNSETTLED, { ref, hadOutput: out.hadOutput });
          return;
        }
        if (out.kind === 'passed') {
          passed.push(out.skipped);
          break;
        }
        const fail = (code: ErrorCode, detail: string): void => {
          const s: Skipped = { ref, why: 'failed', detail };
          passed.push(s);
          codes.set(s, code);
        };
        if (out.kind === 'shape') {
          if (misshapen) {
            fail('provider_error', out.detail);
            break;
          }
          misshapen = true;
          continue;
        }
        const { failure, hadOutput } = out;
        if (hadOutput || !movesOn(failure.code)) {
          yield failed(failure.code, `${ref.provider}: ${failure.detail}`, { ref, hadOutput });
          return;
        }
        const wait = (failure.until ?? Infinity) - this.#o.clock.now();
        if (failure.code !== 'provider_capacity' || waited || wait > SHORT_WAIT_MS) {
          fail(failure.code, failure.detail);
          break;
        }
        waited = true;
        this.#o.log().info('models.wait', { provider: ref.provider, profile: profile.profile, ms: wait });
        await this.#pause(wait, signal);
      }
    }
    const { code, detail, ...rest } = this.#o.chain.exhausted([...passed, ...left], codes, req);
    yield failed(code, detail, rest);
  }

  #pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const end = (): void => {
        timer.cancel();
        signal.removeEventListener('abort', end);
        resolve();
      };
      const timer = this.#o.clock.setTimer(Math.max(0, ms), end);
      signal.addEventListener('abort', end, { once: true });
    });
  }

  async #call(t: Target, { req, clean, pictures }: Job, transport: Transport) {
    for (const blob of clean.messages.flatMap((m) => images(m.content))) {
      if (pictures.has(blob)) continue;
      const chunks: Uint8Array[] = [];
      for await (const c of this.#o.blobs().open(blob)) chunks.push(c);
      pictures.set(blob, Buffer.concat(chunks));
    }
    const { profile, entry, key } = t;
    const to = targetOf(profile, entry.model, key);
    const marked = placeMarks(clean.system, toWire(clean.messages, to, pictures), entry.cache?.maxMarks ?? 0);
    const native = clean.output !== null && entry.structured && isPlain(clean.output);
    if (clean.output !== null && !native) {
      const words = `Answer with one JSON value and nothing else. It must match this JSON Schema:\n${JSON.stringify(clean.output)}`;
      marked.messages.push({ role: 'user', content: [{ type: 'text', text: words }], mark: false });
    }
    const call: WireCall = {
      ...{ baseUrl: profile.baseUrl, key, model: entry.model, ...marked, tools: clean.tools, transport },
      maxOutputTokens: Math.min(req.maxOutputTokens, entry.maxOutputTokens),
      effort: effortFor(entry.efforts, req.effort ?? 'medium'),
      longCache: req.cacheTtl === 'long',
      schema: native ? clean.output : null,
    };
    return { call, to };
  }

  /**
   * Asks the budget for one request, and looks again at everything that may have changed while it thought. Gives the
   * ticket only when the request may go; any other ticket is handed back here.
   */
  async #reserve(
    t: Target,
    { req, clean, pictures }: Job,
    o: { attempt: number; bytes: number; gone: () => boolean },
  ): Promise<Hold> {
    const { ref, profile, entry } = t;
    const { chain, prices } = this.#o;
    const shown = clean.messages.flatMap((m) => images(m.content));
    const pictureBytes = shown.reduce((n, b) => n + Math.ceil((pictures.get(b)?.length ?? 0) / 3) * 4, 0);
    const requestBytes = Math.max(0, o.bytes - pictureBytes);
    const maxOutputTokens = Math.min(req.maxOutputTokens, entry.maxOutputTokens);
    for (let n = 0; n < QUOTES; n++) {
      const quote = prices.quote(ref, req.cacheTtl);
      // Nothing is learned from a request of which no token was counted.
      const ratio = req.attempts.ratio(ref) || null;
      const held = quote.worst({ requestBytes, ratio, images: shown.length, maxOutputTokens });
      const { micro: worstCaseMicro, priceVersion } = held;
      const ticket = await req.attempts.before({
        ...{ ref, attempt: o.attempt, requestBytes, worstCaseMicro, priceVersion },
      });
      const now = chain.look(ref, req.policy, req);
      const same =
        !('why' in now) && now.profile.baseUrl === profile.baseUrl && now.profile.keyName === profile.keyName;
      if (!o.gone() && same && quote.stands()) return { ticket, quote, held };
      if (!(await this.#settled(req.attempts, ticket, null, ref))) throw new Unsettled();
      if (o.gone()) throw new Error('the caller has gone');
      if ('why' in now) throw new Passed(now);
      if (!same) throw new Passed({ ref, why: 'failed', detail: 'its settings were changed' });
    }
    throw new Passed({ ref, why: 'price', detail: 'its price does not stay the same' });
  }

  /** False when the budget could not write it down. The hold then stays, and the run asks nobody again. */
  async #settled(gate: AttemptGate, ticket: string, bill: Bill | null, ref: ModelRef): Promise<boolean> {
    try {
      await gate.after(ticket, bill);
      return true;
    } catch (e) {
      this.#unsettled.add(gate);
      this.#o.log().error('models.settle', e, { provider: ref.provider, model: ref.model, ticket });
      return false;
    }
  }

  /** What was sent counts in full, unless its cost is known, or its end is free or taken to be. */
  #bill(p: Profile, transport: Transport, finish: Finish | null, { quote, held }: Hold): Bill {
    const usage = finish?.usage ?? NOTHING;
    const end = {
      ...{ status: transport.failure?.status ?? null },
      ...(finish?.early === undefined ? {} : { early: finish.early }),
    };
    if (unbilled(this.#o.list, p, end)) return { usage, costMicro: 0, estimated: false };
    if (assumedFree(end.status))
      return { usage, costMicro: 0, estimated: true, assumedFreeMicro: held.micro };
    if (usage !== NOTHING)
      try {
        const { micro, estimated } = quote.exact(usage);
        return { usage, costMicro: micro, estimated };
      } catch (e) {
        this.#o.log().error('models.cost', e, { provider: p.provider });
      }
    return { usage, costMicro: held.micro, estimated: true };
  }

  /** One request to one model. Whatever happens, its ticket is settled once and its connection is closed. */
  async *#attempt(t: Target, job: Job, attempt: number): AsyncGenerator<ModelEvent, Outcome> {
    const { clock, breakers, log } = this.#o;
    const { req, check, signal } = job;
    const { ref, profile, entry } = t;
    const began = clock.now();
    const heard = breakers.heard(profile);
    let hold: Hold | null = null;
    const transport: Transport = new Transport({
      ...{ clock, baseUrl: profile.baseUrl, signal },
      gate: async (bytes) => {
        hold = await this.#reserve(t, job, { attempt, bytes, gone: () => transport.signal.aborted });
      },
      onHeaders: (h) => {
        const seen = quotaIn(h, clock.now());
        if (seen !== null) this.quota.set(profileKey(profile), seen);
      },
    });

    /** Runs once. Null when there is nothing to pay; false when it could not be written down. */
    const settle = async (
      finish: Finish | null,
    ): Promise<Extract<ModelEvent, { type: 'usage' }> | null | false> => {
      const own = hold;
      hold = null;
      if (own === null) return null;
      const bill = transport.sent ? this.#bill(profile, transport, finish, own) : null;
      const written = await this.#settled(req.attempts, own.ticket, bill, ref);
      const { input, cachedRead, cacheWrite, output } = finish?.usage ?? {};
      log().info('models.attempt', {
        ...{ provider: ref.provider, profile: profile.profile, model: ref.model, attempt },
        ...{ ms: clock.now() - began, status: transport.failure?.status ?? null },
        ...{
          costMicro: bill?.costMicro ?? 0,
          assumedFreeMicro: bill?.assumedFreeMicro,
          input,
          cachedRead,
          cacheWrite,
          output,
        },
      });
      if (!written) return false;
      return bill === null ? null : { type: 'usage', ref, ...bill };
    };

    const watching = new AbortController();
    const gone = new Promise<'gone'>((resolve) => {
      if (signal.aborted) resolve('gone');
      signal.addEventListener('abort', () => resolve('gone'), { once: true, signal: watching.signal });
    });
    let events: AsyncIterator<WireEvent> | null = null;
    let hadOutput = false;
    /** Held back while the next model could still take over, or while the shape of the answer is not checked. */
    const held: ModelEvent[] = [];
    const shaped = check !== null;
    let answer = '';
    try {
      let finish: Finish | null = null;
      let failure: Failure | null = null;
      try {
        const ready = await Promise.race([this.#call(t, job, transport), gone]);
        if (ready === 'gone') return { kind: 'gone' };
        const { call, to } = ready;
        const adapter = await this.#o.load(profile.wire);
        events = adapter.stream(call)[Symbol.asyncIterator]();
        while (finish === null && failure === null) {
          const next = await Promise.race([events.next(), gone]);
          if (next === 'gone' || signal.aborted) return { kind: 'gone' };
          if (next.done === true) break;
          const e = next.value;
          if (e.type === 'finish') finish = e;
          else if (e.type === 'failure') failure = classify({ ...e, headers: null }, clock.now());
          else if (e.type === 'state')
            held.push({ type: 'opaque', block: sealState(profile, entry.model, to, e.state) });
          else if (shaped && e.type === 'text') answer += e.text;
          else {
            held.push(e);
            if (!shaped) hadOutput = true;
          }
          if (hadOutput) for (const h of held.splice(0)) yield h;
        }
      } catch (e) {
        if (signal.aborted) return { kind: 'gone' };
        if (transport.refused instanceof Passed)
          return { kind: 'passed', skipped: transport.refused.skipped };
        if (transport.refused instanceof Unsettled) return { kind: 'unsettled', hadOutput };
        failure = this.#failureOf(transport, e, profile);
      }
      const bill = await settle(finish);
      if (signal.aborted) return { kind: 'gone' };
      if (bill === false) return { kind: 'unsettled', hadOutput };
      if (bill !== null) yield bill;
      failure ??= brokenBy(finish, {
        shaped,
        hadOutput: hadOutput || held.some((h) => h.type === 'tool_call') || answer !== '',
      });
      if (failure !== null) {
        this.#note(profile, ref, failure);
        return { kind: 'failed', failure, hadOutput };
      }
      const { newer } = breakers.clear(heard);
      if (!newer.includes(profileKey(profile))) this.#o.health.set(profileKey(profile), 'ok', '');
      const reason = finish?.reason;
      if (check !== null && reason !== 'tool_calls') {
        const text = unfenced(answer);
        const fault = reason === 'end' ? check(text) : `it ended with ${reason}`;
        if (fault !== null)
          return { kind: 'shape', detail: `the answer has not the shape asked for: ${fault}` };
        held.push({ type: 'text', index: 0, text, done: true });
      }
      yield* held;
      yield { type: 'stop', ref, reason: reason as 'end' | 'tool_calls' | 'length' | 'refused' };
      return { kind: 'done' };
    } finally {
      watching.abort();
      transport.close();
      events?.return?.()?.catch(() => undefined);
      await settle(null);
    }
  }

  #failureOf(transport: Transport, e: unknown, p: Profile): Failure {
    if (transport.refused !== null) {
      const { refused } = transport;
      if (!(refused instanceof XinuError)) this.#o.log().error('models.gate', refused);
      const code = refused instanceof XinuError ? refused.code : 'tool_failed';
      const detail = refused instanceof XinuError ? refused.message : 'the cost could not be reserved';
      return { code, cools: null, detail };
    }
    if (transport.timedOut) return { code: 'timeout', cools: null, detail: 'it stopped answering' };
    if (transport.failure !== null) return classify(transport.failure, this.#o.clock.now());
    if (transport.unreachable)
      return {
        code: 'provider_capacity',
        cools: 'vendor',
        detail: `${new URL(p.baseUrl).host} cannot be reached`,
      };
    // The message of a library can quote the request, so only the kind is logged.
    this.#o
      .log()
      .info('models.stream_error', { provider: p.provider, kind: e instanceof Error ? e.name : 'unknown' });
    const detail = transport.sent ? 'the stream broke' : 'the request could not be written for it';
    return { code: 'provider_error', cools: null, detail };
  }

  /** What a failure means for the next requests, from this chain and from others. */
  #note(p: Profile, ref: ModelRef, f: Failure): void {
    const { breakers, health, catalogue, chain } = this.#o;
    if (f.code === 'provider_auth') chain.signInLost(p, f.detail);
    if (f.code === 'provider_quota') {
      breakers.trip(profileKey(p), 'quota', 'quota', f.until);
      health.set(profileKey(p), 'quota', `The credit or quota of this profile is used up (${f.detail}).`);
    } else if (f.cools !== null) {
      breakers.trip(f.cools === 'vendor' ? vendorKey(p) : profileKey(p), 'cooling', f.code, f.until);
    }
    if (f.modelMissing === true) catalogue.deny(p, ref.model);
    if (f.nothingThere === true)
      health.set(profileKey(p), 'misconfigured', `There is nothing at its address (${f.detail}).`);
  }
}

/** An end that is no answer: the stream broke, or reasoning is seen to have used up the room. */
function brokenBy(f: Finish | null, o: { shaped: boolean; hadOutput: boolean }): Failure | null {
  const broken = (detail: string): Failure => ({ code: 'provider_error', cools: null, detail });
  if (f === null || f.reason === 'broken') return broken('the stream ended before the answer did');
  if (f.reason === 'bad_shape' && !o.shaped) return broken('it could not keep to the shape of a tool');
  if (f.reason === 'length' && !o.hadOutput && f.reasoned === true)
    return broken('reasoning used up the output limit, so there is no answer');
  return null;
}
