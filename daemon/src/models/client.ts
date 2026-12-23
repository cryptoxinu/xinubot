import type { ErrorCode, JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock, RedactHit, Redactor } from '../ports.ts';
import type { BlobStore } from '../store/index.ts';
import { type Breakers, profileKey, vendorKey } from './breakers.ts';
import type { Catalogue } from './catalogue.ts';
import { type Chain, type Skip, type Target, effortFor } from './chain.ts';
import { type Failure, classify, movesOn, retryable } from './errors.ts';
import type { Health } from './health.ts';
import { type Clean, placeMarks, redactRequest, sealState, targetOf, toWire } from './outbound.ts';
import type { PolicyFilter } from './policy-filter.ts';
import type { PriceBook } from './prices.ts';
import type { Profile } from './profiles.ts';
import { isClosed, shapeFault } from './schema.ts';
import { Transport, quotaIn } from './transport.ts';
import type {
  ChainOrder,
  ContentBlock,
  Cost,
  ModelClient,
  ModelEvent,
  ModelInfo,
  ModelRef,
  ModelRequest,
  QuotaSeen,
  TokenUsage,
} from './types.ts';
import type { AdapterLoader, WireCall, WireEvent } from './wire.ts';

/** A wait this short is worth it: the same model is asked once more. */
const SHORT_WAIT_MS = 5_000;
const NOTHING: TokenUsage = { input: 0, cachedRead: 0, cacheWrite: 0, output: 0, units: {} };

type Outcome =
  | { kind: 'done' }
  | { kind: 'gone' }
  | { kind: 'policy' }
  /** The answer had not the shape that was asked for. */
  | { kind: 'shape'; detail: string }
  | { kind: 'failed'; failure: Failure; hadOutput: boolean };
type Finish = Extract<WireEvent, { type: 'finish' }>;

const sameRef = (a: ModelRef, b: ModelRef): boolean =>
  a.provider === b.provider && a.model === b.model && a.profile === b.profile;
const images = (content: ContentBlock[]): string[] =>
  content.flatMap((b) => (b.type === 'image' ? [b.blob] : b.type === 'tool_result' ? images(b.content) : []));
/** A model asked in words for JSON often puts it in a fence. */
const unfenced = (text: string): string => /^\s*```(?:json)?\s*\n([\s\S]*?)\n```\s*$/.exec(text)?.[1] ?? text;

class NotAllowed extends Error {}

interface FallbackClientOptions {
  clock: Clock;
  log: () => Logger;
  redactor: () => Redactor;
  blobs: () => Pick<BlobStore, 'open'>;
  breakers: Breakers;
  prices: PriceBook;
  catalogue: Catalogue;
  filter: PolicyFilter;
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

  constructor(o: FallbackClientOptions) {
    this.#o = o;
  }

  catalogue(): Promise<ModelInfo[]> {
    return Promise.resolve(this.#o.catalogue.models());
  }

  #ordered(req: ModelRequest): ModelRef[] {
    if (this.order === null) return req.chain;
    try {
      const wanted = this.order([...req.chain], req);
      const known = wanted.filter((r) => req.chain.some((c) => sameRef(c, r)));
      if (known.length < wanted.length)
        this.#o.log().info('models.order_ignored', { entries: wanted.length - known.length });
      return known;
    } catch (e) {
      this.#o.log().error('models.order', e);
      return req.chain;
    }
  }

  async *stream(req: ModelRequest, signal: AbortSignal): AsyncGenerator<ModelEvent> {
    const failed = (code: ErrorCode, detail: string, ref?: ModelRef, hadOutput = false): ModelEvent => ({
      ...{ type: 'error', code, retryable: retryable(code), hadOutput, detail },
      ...(ref === undefined ? {} : { ref }),
    });
    let clean: Clean;
    try {
      clean = redactRequest(this.#o.redactor(), req);
      if (clean.hits.length > 0) this.#o.redacted(clean.hits);
    } catch (e) {
      this.#o.log().error('models.redaction', e);
      yield failed('tool_failed', 'The request could not be checked for secrets, so it was not sent.');
      return;
    }
    const pictures = new Map<string, Uint8Array>();
    const skips: Skip[] = [];
    let last: { ref: ModelRef; failure: Failure } | null = null;
    let attempt = 0;
    for (const entry of this.#ordered(req)) {
      let waited = false;
      let misshapen = false;
      for (;;) {
        if (signal.aborted) return;
        let target: Target | Skip;
        try {
          target = await this.#o.chain.target(entry, req);
        } catch (e) {
          const known = e instanceof XinuError;
          if (!known) this.#o.log().error('models.target', e);
          yield failed(
            known ? e.code : 'tool_failed',
            known ? e.message : 'The model could not be chosen.',
            entry,
          );
          return;
        }
        if ('why' in target) {
          skips.push(target);
          break;
        }
        const { ref, profile } = target;
        const out = yield* this.#attempt(target, req, clean, pictures, ++attempt, signal);
        if (out.kind === 'done' || out.kind === 'gone') return;
        if (out.kind === 'policy') {
          skips.push({ ref, why: 'policy', detail: 'the policy changed' });
          break;
        }
        if (out.kind === 'shape') {
          last = { ref, failure: { code: 'provider_error', cools: null, detail: out.detail } };
          if (misshapen) break;
          misshapen = true;
          continue;
        }
        const { failure, hadOutput } = out;
        if (hadOutput || !movesOn(failure.code)) {
          yield failed(failure.code, `${ref.provider}: ${failure.detail}`, ref, hadOutput);
          return;
        }
        last = { ref, failure };
        const wait = (failure.until ?? Infinity) - this.#o.clock.now();
        if (failure.code !== 'provider_capacity' || waited || wait > SHORT_WAIT_MS) break;
        waited = true;
        this.#o.log().info('models.wait', { provider: ref.provider, profile: profile.profile, ms: wait });
        await this.#pause(wait, signal);
      }
    }
    if (last === null) {
      const { code, detail } = this.#o.chain.nothingSent(skips, req);
      yield failed(code, detail);
      return;
    }
    const { ref, failure } = last;
    const until = [failure.until, ...skips.map((s) => s.until)].filter((u) => u !== undefined);
    const when =
      failure.code !== 'provider_capacity' || until.length === 0
        ? ''
        : `; the earliest is free at ${new Date(Math.min(...until)).toISOString()}`;
    yield failed(failure.code, `${ref.provider}: ${failure.detail}${when}`, ref);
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

  async #call(
    t: Target,
    req: ModelRequest,
    clean: Clean,
    pictures: Map<string, Uint8Array>,
    transport: Transport,
  ) {
    for (const blob of clean.messages.flatMap((m) => images(m.content))) {
      if (pictures.has(blob)) continue;
      const chunks: Uint8Array[] = [];
      for await (const c of this.#o.blobs().open(blob)) chunks.push(c);
      pictures.set(blob, Buffer.concat(chunks));
    }
    const { profile, entry, key } = t;
    const to = targetOf(profile, entry.model, key);
    const marked = placeMarks(clean.system, toWire(clean.messages, to, pictures), entry.cache?.maxMarks ?? 0);
    const native = clean.output !== null && entry.structured && isClosed(clean.output);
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

  /** One request to one model. Whatever happens, its ticket is settled once and its connection is closed. */
  async *#attempt(
    t: Target,
    req: ModelRequest,
    clean: Clean,
    pictures: Map<string, Uint8Array>,
    attempt: number,
    signal: AbortSignal,
  ): AsyncGenerator<ModelEvent, Outcome> {
    const { clock, prices, filter, log } = this.#o;
    const { ref, profile, entry } = t;
    const began = clock.now();
    const shown = clean.messages.flatMap((m) => images(m.content));
    let ticket: string | null = null;
    let worst: Cost | null = null;
    let settled = false;
    const transport = new Transport({
      ...{ clock, baseUrl: profile.baseUrl, signal },
      gate: async (bytes) => {
        const pictureBytes = shown.reduce((n, b) => n + Math.ceil((pictures.get(b)?.length ?? 0) / 3) * 4, 0);
        const requestBytes = Math.max(0, bytes - pictureBytes);
        const maxOutputTokens = Math.min(req.maxOutputTokens, entry.maxOutputTokens);
        const size = { requestBytes, ratio: req.attempts.ratio(ref), images: shown.length, maxOutputTokens };
        worst = prices.worstCase(ref, size, req.cacheTtl);
        const { micro: worstCaseMicro, priceVersion } = worst;
        ticket = await req.attempts.before({ ref, attempt, requestBytes, worstCaseMicro, priceVersion });
        // The last look at the policy, as the budget may have taken its time.
        if (filter.allowed([ref], req.policy).length === 0) throw new NotAllowed();
      },
      onHeaders: (h) => {
        const seen = quotaIn(h, clock.now());
        if (seen !== null) this.quota.set(profileKey(profile), seen);
      },
    });

    /** Runs once. Null usage: what was sent counts in full, unless the provider refused it before it did any work. */
    const settle = async (
      usage: TokenUsage | null,
    ): Promise<Extract<ModelEvent, { type: 'usage' }> | null> => {
      if (settled || ticket === null) return null;
      settled = true;
      let bill: { usage: TokenUsage; costMicro: number; estimated: boolean } | null = null;
      if (transport.sent) {
        const status = transport.failure?.status ?? 200;
        const refused = status >= 300 && (status < 500 || status === 503 || status === 529);
        bill = { usage: NOTHING, costMicro: refused ? 0 : (worst?.micro ?? 0), estimated: true };
        if (usage !== null) {
          const { micro, estimated } = prices.exact(ref, usage, req.cacheTtl);
          bill = { usage, costMicro: micro, estimated };
        }
      }
      try {
        await req.attempts.after(ticket, bill);
      } catch (e) {
        log().error('models.settle', e, { provider: ref.provider, model: ref.model });
      }
      log().info('models.attempt', {
        ...{
          provider: ref.provider,
          profile: profile.profile,
          model: ref.model,
          attempt,
          ms: clock.now() - began,
        },
        ...{ status: transport.failure?.status ?? null, costMicro: bill?.costMicro ?? 0 },
        ...{
          input: usage?.input,
          cachedRead: usage?.cachedRead,
          cacheWrite: usage?.cacheWrite,
          output: usage?.output,
        },
      });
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
    const shaped = clean.output !== null;
    let answer = '';
    try {
      let finish: Finish | null = null;
      let failure: Failure | null = null;
      try {
        const ready = await Promise.race([this.#call(t, req, clean, pictures, transport), gone]);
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
        if (transport.refused instanceof NotAllowed) return { kind: 'policy' };
        failure = this.#failureOf(transport, e, profile);
      }
      const bill = await settle(finish?.usage ?? null);
      if (bill !== null) yield bill;
      if (signal.aborted) return { kind: 'gone' };
      failure ??= brokenBy(finish, {
        shaped,
        hadOutput: hadOutput || held.some((h) => h.type === 'tool_call') || answer !== '',
      });
      if (failure !== null) {
        this.#note(profile, ref, failure);
        return { kind: 'failed', failure, hadOutput };
      }
      this.#o.breakers.clear(profileKey(profile), vendorKey(profile));
      this.#o.health.set(profileKey(profile), 'ok', '');
      const reason = finish?.reason;
      if (shaped && reason !== 'tool_calls') {
        const text = unfenced(answer);
        const fault =
          reason === 'end' ? shapeFault(clean.output as JsonObject, text) : `it ended with ${reason}`;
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
    if (f.modelMissing === true) {
      health.set(
        `${profileKey(p)}/${ref.model}`,
        'retired',
        `${ref.provider} says it has no model ${ref.model}.`,
      );
      catalogue.soon(p);
    }
  }
}

/** An end that is no answer: the stream broke, or reasoning used up the room before the first word. */
function brokenBy(f: Finish | null, o: { shaped: boolean; hadOutput: boolean }): Failure | null {
  const broken = (detail: string): Failure => ({ code: 'provider_error', cools: null, detail });
  if (f === null || f.reason === 'broken') return broken('the stream ended before the answer did');
  if (f.reason === 'bad_shape' && !o.shaped) return broken('it could not keep to the shape of a tool');
  if (f.reason === 'length' && !o.hadOutput)
    return broken('reasoning used up the output limit, so there is no answer');
  return null;
}
